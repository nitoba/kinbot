// The owner's account (issue #240) through the real gateway and the real CLI, on a temp machine: what is closed, what
// keeps working, and the ways back in. The routes' own rules are in account.test.mts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ACCOUNT_DB, openAccountStore } from "./account-store.mts";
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
    env,
    /** What every release leaves once it ran: its folder among the bots, and its keys. */
    ranBefore() {
      mkdirSync(path.join(botsRoot, ".botapp"), { recursive: true });
      mkdirSync(keys, { recursive: true, mode: 0o700 });
      for (const name of ["session-secret", "device-secret"])
        writeFileSync(path.join(keys, name), randomBytes(32).toString("hex"), { mode: 0o600 });
    },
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
async function socket(base: string, cookie: string, key: string | null = null) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/t3/ws`, key ? ["kinbot", `kinbot-key.${key}`] : [], {
    headers: { cookie, origin: base },
  });
  const result = await new Promise<"open" | number>((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => resolve(0));
  });
  return { result, closed: once(ws, "close"), ws };
}

/** The raw status of a WebSocket handshake, on any runtime's client. */
async function handshake(base: string, cookie: string, key: string | null = null): Promise<string> {
  const { port, host } = new URL(base);
  const raw = net.connect(Number(port), "127.0.0.1");
  raw.write(
    `GET /t3/ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}${key ? `Sec-WebSocket-Protocol: kinbot, kinbot-key.${key}\r\n` : ""}\r\n`,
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

/** The gateway answers, and to nobody who didn't open a setup link. */
async function closed(gateway: { page: () => ReturnType<typeof browser> }, why: string) {
  const refused = await gateway.page().get("/api/bots");
  assert.deepEqual([refused.status, refused.body.code], [401, "not-set-up"], why);
}

test("a first start that fails leaves nothing that opens the next one", posix, async (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  const pc = await machine(t);
  const config = path.join(pc.home, ".config");
  mkdirSync(config);
  chmodSync(config, 0o500);
  await assert.rejects(pc.start(), /EACCES|permission/i);
  chmodSync(config, 0o700);
  // The keys' folder is there now, but the account can't be opened.
  mkdirSync(path.join(pc.keys, ACCOUNT_DB), { recursive: true });
  await assert.rejects(pc.start(), /not a regular file/);
  assert.ok(!existsSync(path.join(pc.botsRoot, ".botapp")) && !existsSync(path.join(pc.keys, "session-secret")));
  rmSync(path.join(pc.keys, ACCOUNT_DB), { recursive: true });
  await closed(await pc.start(), "after two failures");
});

test("a first start cut off at any point still waits for its link", posix, async (t) => {
  const pc = await machine(t);
  const there = [
    path.join(pc.keys, ACCOUNT_DB),
    path.join(pc.botsRoot, ".botapp"),
    path.join(pc.keys, "session-secret"),
    path.join(pc.keys, "device-secret"),
  ];
  for (const sign of there) {
    for (const each of [pc.kinbotHome, path.join(pc.home, ".config")]) rmSync(each, { recursive: true, force: true });
    mkdirSync(pc.kinbotHome);
    const child = spawn(process.execPath, [script("gateway.mts")], {
      env: { ...pc.env, PORT: "0" },
      stdio: "ignore",
    });
    for (let waited = 0; !existsSync(sign) && waited < 20_000; waited += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    if (sign !== there[0] && existsSync(sign)) {
      const store = openAccountStore(pc.keys);
      assert.equal(store.meta("setup"), "required", `recorded before ${path.basename(sign)} is made`);
      store.close();
    }
    const over = once(child, "exit");
    child.kill("SIGKILL");
    await over;
    assert.ok(existsSync(sign));
    const gateway = await pc.start();
    await closed(gateway, `cut off at ${path.basename(sign)}`);
    await gateway.stop();
  }
});

test("an install with no account that lost its data or its keys asks for a link", posix, async (t) => {
  for (const lost of ["data", "keys"]) {
    const pc = await machine(t);
    pc.ranBefore();
    let gateway = await pc.start();
    assert.equal((await gateway.page().get("/api/bots")).status, 200);
    await gateway.stop();
    rmSync(lost === "data" ? pc.kinbotHome : pc.keys, { recursive: true });
    mkdirSync(pc.kinbotHome, { recursive: true });
    gateway = await pc.start();
    await closed(gateway, lost);
    const link = pc.cli("setup-link", "--if-needed");
    assert.match(link.stdout, /#setup=/, "and the installer opens one");
    assert.equal((await gateway.page().post("/api/account", { ...ANA, token: pc.tokenIn(link.stdout) })).status, 201);
  }
});

test("an update of an install with no account changes nothing, however often it restarts", posix, async (t) => {
  const pc = await machine(t);
  pc.ranBefore();
  for (let start = 0; start < 2; start++) {
    const gateway = await pc.start();
    const page = gateway.page();
    assert.equal((await page.get("/api/bots")).status, 200);
    assert.equal((await page.get("/api/account")).body.status, "none");
    assert.equal(pc.cli("setup-link", "--if-needed").stdout, "");
    await gateway.stop();
  }
});

test(
  "a damaged access.json never opens an install with the app password: it stays locked until another is set",
  posix,
  async (t) => {
    for (const text of ['{"password":', "null"]) {
      const pc = await machine(t);
      pc.ranBefore();
      assert.equal(pc.cli("password").status, 0);
      const file = path.join(pc.keys, "access.json");
      writeFileSync(file, text);
      const names = () => readdirSync(pc.keys).filter((name) => name.startsWith("access.json"));
      for (const command of [["status"], ["status", "--json"], ["tailscale", "status"], ["tunnel", "status"]])
        assert.equal(pc.cli(...command).status, 0, command.join(" "));
      assert.match(pc.cli("status").stdout, /damaged.*stays locked/);
      assert.deepEqual([names(), readFileSync(file, "utf8")], [["access.json"], text], "asking changes nothing");
      for (let start = 0; start < 2; start++) {
        const gateway = await pc.start();
        const page = gateway.page();
        assert.equal((await page.get("/api/bots")).status, 401);
        assert.equal(await handshake(gateway.base, ""), "401");
        assert.equal((await page.post("/api/login", { password: "typed on stdin" })).status, 401);
        await gateway.stop();
      }
      assert.equal(names().length, 2, "one copy");
      assert.equal(pc.cli("password").status, 0);
      const gateway = await pc.start();
      const page = gateway.page();
      assert.equal((await page.post("/api/login", { password: "typed on stdin" })).status, 200);
      const { checks } = (await page.get("/api/health/report?fresh=1")).body;
      const row = checks.find((check: { id: string }) => check.id === "set-aside:access.json");
      assert.equal(row?.needsYou, true);
      await gateway.stop();
    }
  },
);

test("BOT_PASSWORD stands in for the link only while it is set", posix, async (t) => {
  const pc = await machine(t);
  let gateway = await pc.start({ BOT_PASSWORD: "from the service" });
  let page = gateway.page();
  assert.equal((await page.get("/api/bots")).status, 401);
  assert.equal((await page.post("/api/login", { password: "from the service" })).status, 200);
  assert.equal((await page.get("/api/bots")).status, 200);
  await gateway.stop();
  gateway = await pc.start();
  await closed(gateway, "without it");
  await gateway.stop();
  gateway = await pc.start({ BOT_PASSWORD: "from the service" });
  page = gateway.page();
  assert.equal((await page.post("/api/login", { password: "from the service" })).status, 200);
  writeFileSync(path.join(pc.kinbotHome, ".env"), "BOT_PASSWORD=from the service\n");
  assert.equal(pc.cli("setup-link", "--if-needed").stdout, "", "nobody waits for a link");
});

const t3Url = (t3: { port: number }) => `http://127.0.0.1:${t3.port}`;
/** A request to a profile's own name, which not every system resolves. */
async function ask(
  url: string,
  { method = "GET", body, headers = {} }: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const target = new URL(url);
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }>((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: target.port,
        path: target.pathname,
        method,
        agent: false,
        headers: {
          host: target.host,
          ...(method === "GET" ? {} : { origin: target.origin, "content-type": "application/json" }),
          ...headers,
        },
      },
      async (res) => {
        let text = "";
        for await (const chunk of res) text += chunk;
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* no JSON */
        }
        resolve({ status: res.statusCode!, headers: res.headers, body: parsed });
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test(
  "a new profile opens only with the link its owner gets on the way to it; one that already ran is as it was",
  posix,
  async (t) => {
    const pc = await machine(t);
    pc.ranBefore();
    const lab = await startFakeT3(path.join(pc.root, "t3"), 0, { environmentId: "test-lab" });
    const old = await startFakeT3(path.join(pc.root, "t3"), 0, { environmentId: "test-old" });
    t.after(() => Promise.all([lab.close(), old.close()]));
    // A profile from before: its folder, its keys and its line in the list.
    const oldHome = path.join(pc.kinbotHome, "profiles", "old");
    mkdirSync(path.join(oldHome, "bots", ".botapp"), { recursive: true });
    writeFileSync(path.join(oldHome, "t3-token"), "fixture-renewed\n");
    const oldKeys = appKeysDir(pc.home, oldHome);
    mkdirSync(oldKeys, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(oldKeys, "session-secret"), randomBytes(32).toString("hex"), { mode: 0o600 });
    const free = net.createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const oldPort = (free.address() as net.AddressInfo).port;
    free.close();
    const before = [{ id: "old", name: "Old", port: oldPort, t3Url: t3Url(old), environmentId: "test-old" }];
    writeFileSync(path.join(pc.kinbotHome, "profiles.json"), JSON.stringify(before));

    const gateway = await pc.start();
    const page = gateway.page();
    assert.equal((await page.post("/api/account", ANA)).status, 201);
    assert.equal((await page.put("/api/settings", { beta: { profiles: true } })).status, 200);
    const made = await page.post("/api/profiles", {
      name: "Lab",
      color: "purple",
      avatar: "code",
      t3Url: t3Url(lab),
      token: "fixture-renewed",
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const urlOf = (id: string): string => made.body.entries.find((each: { id: string }) => each.id === id).url;
    const up = async (id: string) => {
      for (let waited = 0; ; waited += 100) {
        if ((await ask(`${urlOf(id)}/api/health`).catch(() => null))?.status === 200) return;
        assert.ok(waited < 20_000, `${id} starts\n${gateway.log()}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    await Promise.all([up("lab"), up("old")]);

    assert.equal((await ask(`${urlOf("old")}/api/bots`)).status, 200, "as it was");
    const refused = await ask(`${urlOf("lab")}/api/bots`);
    assert.deepEqual([refused.status, refused.body.code], [401, "not-set-up"]);
    assert.equal(
      (await ask(`${urlOf("lab")}/api/account`, { method: "POST", body: ANA })).body.code,
      "not-set-up",
      "whoever comes first doesn't get it",
    );

    const open = (id: string, headers: Record<string, string> = {}) => page.get(`/api/profiles/${id}/open`, headers);
    assert.equal((await gateway.page().get("/api/profiles/lab/open")).status, 401, "only who is signed in");
    assert.equal((await open("lab", { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await open("nothing")).status, 404);
    assert.equal((await open("old")).headers.get("location"), `${urlOf("old")}/`, "nothing to set up there");
    const handed = await open("lab", { "sec-fetch-site": "same-origin" });
    assert.equal(handed.status, 302);
    const link = new URL(handed.headers.get("location")!);
    assert.equal(link.origin, urlOf("lab"));
    const token = link.hash.replace("#setup=", "");
    const owner = await ask(`${urlOf("lab")}/api/account`, { method: "POST", body: { ...ANA, token } });
    assert.equal(owner.status, 201, JSON.stringify(owner.body));
    const asked = await open("lab", { accept: "application/json" });
    assert.deepEqual(
      [asked.status, asked.body],
      [200, { url: `${urlOf("lab")}/` }],
      "the app asks, and goes by itself",
    );
    assert.equal((await open("lab")).headers.get("location"), `${urlOf("lab")}/`, "once");
    assert.ok(!gateway.log().includes(token));
  },
);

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
    pc.ranBefore();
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
    for (const what of ["tunnel", "tailscale"])
      assert.match(pc.cli(what, "on").stderr, /Create your account first/, what);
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
    // The tool server answers itself, past the sign-in: the shared key is no bot's there (#306), and says so.
    const shared = await tools("fixture-bots");
    assert.equal(shared.status, 401);
    assert.match(String(shared.body.error), /shared bot key no longer opens the bot tools/);
    assert.equal((await tools("wrong")).status, 401);
    assert.equal((await bystander.get("/api/health")).status, 200);
    // And the signed-in page its T3, its stream and its socket.
    assert.equal((await page.get("/t3/.well-known/t3/environment")).status, 200);
    assert.equal(await handshake(gateway.base, ""), "401");
    assert.equal(await handshake(gateway.base, page.cookie()), "401", "the cookie alone isn't enough (#245)");
    assert.equal(await handshake(gateway.base, page.cookie(), page.key()), "101");
    // Another site's page still can't use the session.
    assert.equal((await page.post("/api/account/sign-out", {}, { origin: "https://evil.example" })).status, 403);
    assert.equal((await page.get("/api/bots")).status, 200);
  },
);

test("an install with the app password: that password makes the account, and old sign-ins end", posix, async (t) => {
  const pc = await machine(t);
  pc.ranBefore();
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
    pc.ranBefore();
    let gateway = await pc.start();
    const page = gateway.page();
    await page.post("/api/account", ANA);
    const phone = gateway.page();
    await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
    const mine = await socket(gateway.base, page.cookie(), page.key());
    const theirs = await socket(gateway.base, phone.cookie(), phone.key());
    assert.deepEqual([mine.result, theirs.result], ["open", "open"]);
    const events = await fetch(`${gateway.base}/api/events`, {
      headers: { cookie: phone.cookie(), "x-kinbot-key": phone.key()! },
    });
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
    back.setKey(page.key());
    assert.equal((await back.get("/api/bots")).status, 200);
  },
);

test(
  "`kinbot password`, with the service running or stopped: a link for a new password, and the way out of two steps",
  posix,
  async (t) => {
    const pc = await machine(t);
    pc.ranBefore();
    let gateway = await pc.start();
    const page = gateway.page();
    await page.post("/api/account", ANA);
    const begun = await page.post("/api/account/two-steps", { password: ANA.password });
    assert.equal((await page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) })).status, 200);
    const running = pc.cli("password");
    assert.match(running.stdout, /^http:\/\/127\.0\.0\.1:4567\/#password=[\w-]{43}\n$/);
    // The next sign-in asks for the e-mail: said at a terminal, and only there.
    assert.ok(!running.stderr.includes(ANA.email));
    const quoted = [process.execPath, script("cli.mts"), "password"].map((part) => `'${part}'`).join(" ");
    const terminal = spawnSync("script", ["-qec", quoted, "/dev/null"], {
      encoding: "utf8",
      env: { ...pc.env, PORT: "4567" },
      timeout: 60_000,
    });
    if (!terminal.error && terminal.status === 0) assert.match(terminal.stdout, /ana@example\.com/);
    else t.diagnostic("no util-linux `script` here: the terminal's line is not tested");
    // That was another link, which replaced the one before.
    const latest = pc.cli("password");
    const stranger = gateway.page();
    const reset = (token: string, password: string) =>
      stranger.post("/api/account/password/reset", { token, password });
    assert.equal((await reset(pc.tokenIn(latest.stdout), "second password")).status, 200);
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
    pc.ranBefore();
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
  pc.ranBefore();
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
  pc.ranBefore();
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
    pc.ranBefore();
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
  for (const pc of [one, two]) pc.ranBefore();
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
