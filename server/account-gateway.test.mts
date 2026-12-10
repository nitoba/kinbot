// The owner's account (issue #240) through the real gateway and the real CLI, on a temp machine: what is closed, what
// keeps working, and the ways back in. The routes' own rules are in account.test.mts.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ACCOUNT_DB } from "./account-store.mts";
import { ANA, browser, totp } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { requestAuthed } from "./isolation-control.mts";
import { createAccessStore, verifyPassword } from "./remote-access.mts";
import { testDir } from "./testdirs.mts";

const script = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };

async function machine(t: TestContext, { env: extra = {} }: { env?: Record<string, string> } = {}) {
  const root = testDir("account-gateway-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const dist = path.join(root, "dist");
  for (const dir of [kinbotHome, dist, path.join(root, "t3")]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  const t3 = await startFakeT3(path.join(root, "t3"));
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    KINBOT_HOME: kinbotHome,
    CODEX_HOME: path.join(root, "codex"),
    HOST: "127.0.0.1",
    BOTS_ROOT: botsRoot,
    STATIC_DIR: dist,
    T3_URL: `http://127.0.0.1:${t3.port}`,
    T3_TOKEN: "fixture-only",
    BOT_MCP_TOKEN: "fixture-bots",
    T3_SECRETS_DIR: path.join(root, "secrets"),
    KINBOT_MEMORY: "off",
    ...extra,
  };
  const running = new Set<() => Promise<void>>();
  t.after(async () => {
    for (const stop of running) await stop();
    await t3.close();
  });
  const keys = appKeysDir(home, kinbotHome);
  return {
    root,
    home,
    keys,
    botsRoot,
    kinbotHome,
    /** Starts the gateway. */
    async start(more: Record<string, string> = {}) {
      let log = "";
      const child = spawn(process.execPath, [script("gateway.mts")], {
        env: { ...env, PORT: "0", ...more },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
      for (let waited = 0; !/bot gateway on/.test(log); waited += 50) {
        assert.ok(waited < 20_000 && child.exitCode === null, `the gateway starts\n${log}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const base = `http://127.0.0.1:${/bot gateway on http:\/\/[^:]+:(\d+)/.exec(log)![1]}`;
      const stop = async () => {
        running.delete(stop);
        if (child.exitCode !== null) return;
        child.kill("SIGTERM");
        await once(child, "exit");
      };
      running.add(stop);
      return { base, stop, log: () => log, page: () => browser(base) };
    },
    cli(...args: string[]) {
      return spawnSync(process.execPath, [script("cli.mts"), ...args], {
        encoding: "utf8",
        env: { ...env, PORT: "4567" },
        timeout: 60_000,
        input: "typed on stdin\n",
      });
    },
    tokenIn: (out: string) => new URL(out.trim()).hash.split("=")[1],
  };
}

/** Opens a socket as a page of the app does; resolves once T3's end would answer, or with the refusal's status. */
async function socket(base: string, cookie: string) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/t3/ws`, { headers: { cookie, origin: base } });
  const result = await new Promise<"open" | number>((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => resolve(0));
  });
  return { result, closed: once(ws, "close"), ws };
}

/** The raw status of a WebSocket handshake, on any runtime's client. */
async function handshake(base: string, cookie: string): Promise<string> {
  const { port, host } = new URL(base);
  const raw = net.connect(Number(port), "127.0.0.1");
  raw.write(
    `GET /t3/ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`,
  );
  const [data] = await once(raw, "data");
  raw.destroy();
  return String(data).split(" ")[1];
}

test("a new install: not set up for anyone, this computer included, until its link is used", posix, async (t) => {
  const pc = await machine(t);
  const gateway = await pc.start();
  const page = gateway.page();
  for (const route of ["/api/bots", "/api/settings", "/api/access", "/t3/.well-known/t3/environment"]) {
    const refused = await page.get(route);
    assert.deepEqual([refused.status, refused.body.code], [401, "not-set-up"], route);
  }
  assert.equal(await handshake(gateway.base, ""), "401");
  assert.equal((await page.get("/api/health")).status, 200);
  assert.match(String((await page.get("/")).body), /<title>app/, "the page itself loads: it says so");
  assert.equal((await page.post("/api/login", { password: "" })).body.code, "not-set-up");

  const status = JSON.parse(pc.cli("status", "--json").stdout);
  assert.equal(status.account, "setup");
  const link = pc.cli("setup-link", "--if-needed", "--url", `${gateway.base}/?welcome=1`);
  assert.equal(link.status, 0, link.stderr);
  assert.ok(link.stdout.startsWith(`${gateway.base}/?welcome=1#setup=`), link.stdout);
  const made = await page.post("/api/account", { ...ANA, token: pc.tokenIn(link.stdout) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await page.get("/api/bots")).status, 200);
  for (let waited = 0; (await page.get("/api/settings")).body.userName !== "Ana"; waited += 50) {
    assert.ok(waited < 5000, "the name is the app's too");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(pc.cli("setup-link", "--if-needed").stdout, "", "nobody waits for one now");
  const refused = pc.cli("setup-link");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already has an account/);
  assert.equal(JSON.parse(pc.cli("status", "--json").stdout).account, "ready");
});

test("KINBOT_ACCOUNT_SETUP=off opens a new install with no account, for development", posix, async (t) => {
  const pc = await machine(t, { env: { KINBOT_ACCOUNT_SETUP: "off" } });
  const page = (await pc.start()).page();
  assert.equal((await page.get("/api/bots")).status, 200);
  assert.deepEqual((await page.get("/api/account")).body.canCreate, true);
});

test(
  "an install from before accounts is as it was, until its owner makes one: then nobody is in without it",
  posix,
  async (t) => {
    const pc = await machine(t);
    mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true }); // it ran before
    const gateway = await pc.start();
    const page = gateway.page();
    const bystander = gateway.page();
    assert.equal((await bystander.get("/api/bots")).status, 200);
    assert.deepEqual((await page.get("/api/session")).body, {
      authenticated: true,
      passwordRequired: false,
      accessLogin: false,
    });
    // Opening it to the internet asks for the account first.
    for (const what of ["tunnel", "tailscale"]) {
      const refused = await page.post(`/api/access/${what}`, { on: true });
      assert.deepEqual([refused.status, refused.body.code], [409, "needs-account"], what);
    }
    assert.match(pc.cli("tunnel", "on").stderr, /Create your account first/);
    const open = await socket(gateway.base, "");
    assert.equal(open.result, "open");

    assert.equal((await page.post("/api/account", ANA)).status, 201);
    await open.closed;
    const refused = await bystander.get("/api/bots");
    assert.deepEqual([refused.status, refused.body.code], [401, "signed-out"]);
    assert.equal((await page.get("/api/bots")).status, 200);
    assert.deepEqual((await bystander.get("/api/session")).body, {
      authenticated: false,
      passwordRequired: true,
      accessLogin: false,
    });
    assert.equal((await page.get("/api/session")).body.authenticated, true);
    assert.equal((await page.put("/api/access/password", { password: "another one" })).status, 409);

    // What isn't a person keeps its own way in.
    const tools = (token: string) =>
      bystander.post("/mcp/bot", { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${token}` });
    assert.equal((await tools("fixture-bots")).status, 200);
    assert.equal((await tools("wrong")).status, 401);
    assert.equal((await bystander.get("/api/health")).status, 200);
    // And the signed-in page its T3, its stream and its socket.
    assert.equal((await page.get("/t3/.well-known/t3/environment")).status, 200);
    assert.equal(await handshake(gateway.base, ""), "401");
    assert.equal(await handshake(gateway.base, page.cookie()), "101");
    // Another site's page still can't use the session.
    assert.equal((await page.post("/api/account/sign-out", {}, { origin: "https://evil.example" })).status, 403);
    assert.equal((await page.get("/api/bots")).status, 200);
  },
);

test("an install with the app password: that password makes the account, and old sign-ins end", posix, async (t) => {
  const pc = await machine(t);
  mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
  assert.equal(pc.cli("password").status, 0); // "typed on stdin"
  const gateway = await pc.start();
  const page = gateway.page();
  const tablet = gateway.page();
  assert.equal((await page.get("/api/bots")).status, 401);
  assert.equal((await tablet.post("/api/login", { password: "typed on stdin" })).status, 200);
  assert.equal((await page.post("/api/login", { password: "typed on stdin" })).status, 200);
  const { password: _, ...fields } = ANA;
  assert.equal((await page.post("/api/account", { ...fields, appPassword: "wrong wrong" })).status, 401);
  assert.equal((await page.post("/api/account", { ...fields, appPassword: "typed on stdin" })).status, 201);
  assert.equal((await tablet.get("/api/bots")).status, 401);
  assert.equal((await page.get("/api/bots")).status, 200);
});

test(
  "ending a device closes its socket and its event stream at once; a restart keeps the others in",
  posix,
  async (t) => {
    const pc = await machine(t);
    mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
    let gateway = await pc.start();
    const page = gateway.page();
    await page.post("/api/account", ANA);
    const phone = gateway.page();
    await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
    const mine = await socket(gateway.base, page.cookie());
    const theirs = await socket(gateway.base, phone.cookie());
    assert.deepEqual([mine.result, theirs.result], ["open", "open"]);
    const events = await fetch(`${gateway.base}/api/events`, { headers: { cookie: phone.cookie() } });
    const reader = events.body!.getReader();
    await reader.read();
    const streamOver = (async () => {
      try {
        while (!(await reader.read()).done);
      } catch {
        /* cut */
      }
    })();
    const { devices } = (await page.get("/api/account/me")).body;
    const from = Date.now();
    await page.delete(`/api/account/devices/${devices.find((each: { current: boolean }) => !each.current).id}`);
    await Promise.all([theirs.closed, streamOver]);
    assert.ok(Date.now() - from < 5000, "not at the next sweep");
    assert.equal(mine.ws.readyState, WebSocket.OPEN);
    assert.equal((await phone.get("/api/bots")).status, 401);

    await gateway.stop();
    gateway = await pc.start();
    const back = gateway.page();
    for (const [name, value] of page.jar) back.jar.set(name, value);
    assert.equal((await back.get("/api/bots")).status, 200);
  },
);

test(
  "`kinbot password`, with the service running or stopped: a link for a new password, and the way out of two steps",
  posix,
  async (t) => {
    const pc = await machine(t);
    mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
    let gateway = await pc.start();
    const page = gateway.page();
    await page.post("/api/account", ANA);
    const begun = await page.post("/api/account/two-steps", { password: ANA.password });
    assert.equal((await page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) })).status, 200);
    const running = pc.cli("password");
    assert.match(running.stdout, /^http:\/\/127\.0\.0\.1:4567\/#password=[\w-]{43}\n$/);
    const stranger = gateway.page();
    const reset = (token: string, password: string) =>
      stranger.post("/api/account/password/reset", { token, password });
    assert.equal((await reset(pc.tokenIn(running.stdout), "second password")).status, 200);
    assert.equal((await page.get("/api/bots")).status, 401);
    const half = await stranger.post("/api/account/sign-in", { email: ANA.email, password: "second password" });
    assert.equal(half.body.needs, "code");

    await gateway.stop();
    const stopped = pc.cli("password", "--reset-2fa", "--url", "https://kinbot.example.com");
    assert.match(stopped.stdout, /^https:\/\/kinbot\.example\.com\/#password=/);
    gateway = await pc.start();
    const again = gateway.page();
    const token = pc.tokenIn(stopped.stdout);
    assert.equal((await again.post("/api/account/password/reset", { token, password: "third password" })).status, 200);
    const entered = await again.post("/api/account/sign-in", { email: ANA.email, password: "third password" });
    assert.equal(entered.body.signedIn, true);
    assert.ok(!gateway.log().includes(ANA.email) && !gateway.log().includes(token));
  },
);

test(
  "an older Kinbot, which knows no accounts, finds a password nobody knows; coming back, the account is there",
  posix,
  async (t) => {
    const pc = await machine(t);
    mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
    let gateway = await pc.start();
    const page = gateway.page();
    const before = page.jar.size;
    await page.post("/api/account", ANA);
    assert.ok(page.jar.size > before);
    await gateway.stop();
    const file = path.join(pc.keys, "access.json");
    const { password } = await createAccessStore(file).read();
    assert.ok(password, "an app password, which is all an older version looks at");
    assert.equal(await verifyPassword(ANA.password, password), false);
    // The older version's whole rule: with a password set, only its own session.
    const old = { isolated: false, tailnet: false, tailnetUser: () => false, hasAccess: false };
    assert.equal(
      await requestAuthed({
        ...old,
        accessToken: async () => false,
        passwordSet: async () => true,
        session: () => false,
      }),
      false,
    );
    // An older version can take the password off: it is put back.
    writeFileSync(file, "{}");
    gateway = await pc.start();
    assert.ok(JSON.parse(readFileSync(file, "utf8")).password);
    assert.equal((await gateway.page().get("/api/bots")).status, 401);
    assert.equal(
      (await gateway.page().post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status,
      200,
    );
  },
);

test("an account that can't be read opens nothing, and says why", posix, async (t) => {
  const pc = await machine(t);
  mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
  let gateway = await pc.start();
  await gateway.page().post("/api/account", ANA);
  await gateway.stop();
  const db = new DatabaseSync(path.join(pc.keys, ACCOUNT_DB));
  db.exec("PRAGMA user_version = 99");
  db.close();
  gateway = await pc.start();
  const page = gateway.page();
  for (const [method, route] of [
    ["get", "/api/bots"],
    ["get", "/api/account"],
    ["post", "/api/login"],
    ["get", "/t3/.well-known/t3/environment"],
  ] as const) {
    const refused = await page[method](route);
    assert.deepEqual([refused.status, refused.body.code], [503, "account-unreadable"], route);
  }
  assert.equal(await handshake(gateway.base, ""), "401");
  assert.match(gateway.log(), /newer version of Kinbot/);
  assert.equal((await page.get("/api/health")).status, 200);
  assert.equal(JSON.parse(pc.cli("status", "--json").stdout).account, "unreadable");
});

test("the account is in the keys' folder, outside everything a bot writes or a cluster syncs", posix, async (t) => {
  const pc = await machine(t);
  mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
  await (await pc.start()).page().post("/api/account", ANA);
  assert.ok(existsSync(path.join(pc.keys, ACCOUNT_DB)));
  assert.ok(pc.keys.startsWith(path.join(pc.home, ".config", "kinbot", "keys") + path.sep));
  const inside = readdirSync(pc.kinbotHome, { recursive: true }).map(String);
  assert.deepEqual(
    inside.filter((name) => name.includes("account")),
    [".has-account"],
    "which only says there is one",
  );
});

test(
  "data that lost its keys' folder asks for a setup link: it never opens to whoever comes first",
  posix,
  async (t) => {
    const pc = await machine(t);
    mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
    let gateway = await pc.start();
    await gateway.page().post("/api/account", ANA);
    await gateway.stop();
    rmSync(pc.keys, { recursive: true });
    gateway = await pc.start();
    assert.equal((await gateway.page().get("/api/bots")).body.code, "not-set-up");
  },
);

test("two installs of one person have an account each, and cookies that don't mix", posix, async (t) => {
  const one = await machine(t);
  const two = await machine(t);
  for (const pc of [one, two]) mkdirSync(path.join(pc.botsRoot, ".botapp"), { recursive: true });
  const first = (await one.start()).page();
  const second = (await two.start()).page();
  assert.equal((await first.post("/api/account", ANA)).status, 201);
  assert.equal((await second.get("/api/account")).body.status, "none");
  assert.equal((await second.post("/api/account", { ...ANA, email: "b@example.com" })).status, 201);
  for (const name of first.jar.keys()) assert.ok(!second.jar.has(name), name);
  for (const [name, value] of first.jar) second.jar.set(name, value);
  assert.equal((await second.get("/api/account")).body.person.email, "b@example.com");
});

test(
  "with no account `kinbot password` is what it was, and --reset-2fa says there is nothing to reset",
  posix,
  async (t) => {
    const pc = await machine(t);
    const reset = pc.cli("password", "--reset-2fa");
    assert.equal(reset.status, 1);
    assert.match(reset.stderr, /no account yet/);
    const set = pc.cli("password");
    assert.equal(set.status, 0, set.stderr);
    assert.match(set.stdout, /Password set/);
    assert.match(pc.cli("setup-link", "--url", "not an address").stderr, /Not an address/);
  },
);
