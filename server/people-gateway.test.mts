// People, roles and invites (organizations stage 2) through the real gateway and CLI, on a temp machine: the link's page
// without any sign-in, a person's session, and what is still closed to them until the gatekeeper opens it. The rules are in
// people.test.mts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ANA, browser } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { testDir } from "./testdirs.mts";

const script = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };
const BRUNO = { name: "Bruno", email: "bruno@example.com", password: "bruno has a password" };

async function machine(t: TestContext) {
  const root = testDir("people-gateway-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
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
    BOTS_ROOT: path.join(kinbotHome, "bots"),
    STATIC_DIR: dist,
    T3_URL: `http://127.0.0.1:${t3.port}`,
    T3_TOKEN: "fixture-only",
    BOT_MCP_TOKEN: "fixture-bots",
    T3_SECRETS_DIR: path.join(root, "secrets"),
    KINBOT_MEMORY: "off",
  };
  const running = new Set<() => Promise<void>>();
  t.after(async () => {
    for (const stop of running) await stop();
    await t3.close();
  });
  return {
    keys: appKeysDir(home, kinbotHome),
    cli(...args: string[]) {
      return spawnSync(process.execPath, [script("cli.mts"), ...args], {
        encoding: "utf8",
        env: { ...env, PORT: "4567" },
        timeout: 60_000,
        input: "typed on stdin\n",
      });
    },
    async start() {
      let log = "";
      const child = spawn(process.execPath, [script("gateway.mts")], {
        env: { ...env, PORT: "0" },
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
      return { base, log: () => log, page: () => browser(base) };
    },
  };
}

async function handshake(base: string, cookie: string, key: string | null): Promise<string> {
  const { port, host } = new URL(base);
  const raw = net.connect(Number(port), "127.0.0.1");
  raw.write(
    `GET /t3/ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}\r\nCookie: ${cookie}\r\n${key ? `Sec-WebSocket-Protocol: kinbot, kinbot-key.${key}\r\n` : ""}\r\n`,
  );
  const [data] = await once(raw, "data");
  raw.destroy();
  return String(data).split(" ")[1]!;
}

test(
  "a person comes by a link through the gateway, and reaches nothing the gatekeeper hasn't opened",
  posix,
  async (t) => {
    const pc = await machine(t);
    void randomBytes;
    const gateway = await pc.start();
    const owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;

    // The link: an admin's names no rooms; the owner is the one who makes it.
    const link = await owner.post(`/api/organizations/${org}/invites`, {
      role: "admin",
      rooms: [],
      validityMs: 3600_000,
      uses: 1,
    });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const secret = (link.body.link as string).split("#invite=")[1]!;
    assert.ok((link.body.link as string).startsWith(`${gateway.base}/#invite=`), link.body.link);

    // Its page needs no sign-in, and learns only what it needs.
    const stranger = gateway.page();
    const info = await stranger.get("/api/invites/info", { "x-kinbot-invite": secret });
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.deepEqual([info.body.invitedBy.name, info.body.role, info.body.usesLeft], ["Ana", "admin", 1]);
    assert.equal((await stranger.get("/api/invites/info", { "x-kinbot-invite": "nope" })).status, 404);
    assert.equal((await stranger.get("/api/bots")).status, 401);

    const bruno = gateway.page();
    const joined = await bruno.post("/api/invites/accept", { secret, ...BRUNO, password2: BRUNO.password });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.equal((await bruno.get("/api/account")).body.person.name, "Bruno");

    // Deny by default: a person's session opens none of the owner's routes yet, nor T3.
    for (const route of [
      "/api/bots",
      "/api/rooms",
      "/api/settings",
      "/api/access",
      "/api/organizations",
      "/api/vault",
      "/t3/.well-known/t3/environment",
    ])
      assert.equal((await bruno.get(route)).status, 401, route);
    assert.equal(await handshake(gateway.base, bruno.cookie(), bruno.key()), "401");
    // What an admin does about people, through the person's own routes.
    const list = await bruno.get(`/api/organizations/${org}/people`);
    assert.deepEqual(
      list.body.people.map((p: any) => [p.name, p.role, p.you]),
      [
        ["Ana", "owner", false],
        ["Bruno", "admin", true],
      ],
    );
    assert.equal((await bruno.get(`/api/organizations/${org}/invites`)).status, 200);
    // The owner is the owner still; a person can't remove them.
    const ana = list.body.people[0].id;
    assert.equal((await bruno.delete(`/api/organizations/${org}/people/${ana}`)).body.code, "protected");
    assert.equal((await owner.get("/api/bots")).status, 200);
    assert.equal(
      (await bruno.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
      200,
    );

    // The terminal's link for a person who lost their password, once; signed out everywhere; and the owner's own is another.
    const reset = pc.cli("password", "--person", BRUNO.email, "--url", gateway.base);
    assert.equal(reset.status, 0, reset.stderr);
    assert.ok(reset.stdout.startsWith(`${gateway.base}/#password=`), reset.stdout);
    const token = new URL(reset.stdout.trim()).hash.split("=")[1]!;
    assert.equal(
      (await gateway.page().post("/api/account/password/reset", { token, password: "a new one for bruno" })).status,
      200,
    );
    assert.equal(
      (await gateway.page().post("/api/account/password/reset", { token, password: "and again" })).body.code,
      "bad-link",
    );
    const after = await bruno.get("/api/account/me");
    assert.equal(after.status, 401, JSON.stringify(after.body));
    assert.equal(pc.cli("password", "--person", "nobody@example.com").status, 1);
    assert.equal(pc.cli("password", "--person", ANA.email).status, 1); // the owner's own is `password`
    assert.equal(pc.cli("password", "--person").status, 1); // never the owner's link by mistake

    // Removed: the person's session is gone while the owner's stays.
    const again = gateway.page();
    await again.post("/api/account/sign-in", { email: BRUNO.email, password: "a new one for bruno" });
    const id = (await again.get("/api/account/me")).body.person.id;
    assert.equal((await owner.delete(`/api/organizations/${org}/people/${id}`)).body.left, true);
    assert.equal((await again.get("/api/account/me")).status, 401);
    assert.equal((await owner.get("/api/bots")).status, 200);
  },
);
