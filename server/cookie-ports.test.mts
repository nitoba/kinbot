// (#245) A page on another port of the same host receives the owner's sign-in cookie. Through the real gateway, with an
// account and with the password from before accounts: that cookie, sent back alone, opens nothing (HTTP, the event stream,
// files, WebSocket), and the owner's own page keeps working with its key. The key's own rules are in page-key.test.mts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ACCOUNT_DB } from "./account-store.mts";
import { ANA, browser, totp } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { testDir } from "./testdirs.mts";

const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };

async function gatewayOn(t: TestContext, extra: Record<string, string> = {}) {
  const root = testDir("cookie-ports-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const dist = path.join(root, "dist");
  for (const dir of [kinbotHome, dist, path.join(root, "t3"), path.join(kinbotHome, "bots", ".botapp")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  // What every release leaves once it ran: no setup link is waited for.
  const keys = appKeysDir(home, kinbotHome);
  mkdirSync(keys, { recursive: true, mode: 0o700 });
  for (const name of ["session-secret", "device-secret"])
    writeFileSync(path.join(keys, name), randomBytes(32).toString("hex"), { mode: 0o600 });
  const t3 = await startFakeT3(path.join(root, "t3"));
  let log = "";
  const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mts", import.meta.url))], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      KINBOT_HOME: kinbotHome,
      CODEX_HOME: path.join(root, "codex"),
      HOST: "127.0.0.1",
      PORT: "0",
      BOTS_ROOT: path.join(kinbotHome, "bots"),
      STATIC_DIR: dist,
      T3_URL: `http://127.0.0.1:${t3.port}`,
      T3_TOKEN: "fixture-only",
      BOT_MCP_TOKEN: "fixture-bots",
      T3_SECRETS_DIR: path.join(root, "secrets"),
      KINBOT_MEMORY: "off",
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    await t3.close();
  });
  for (let waited = 0; !/bot gateway on/.test(log); waited += 50) {
    assert.ok(waited < 20_000 && child.exitCode === null, `the gateway starts\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const base = `http://127.0.0.1:${/bot gateway on http:\/\/[^:]+:(\d+)/.exec(log)![1]}`;
  return { base, keys, log: () => log };
}

/** The raw status of a WebSocket handshake to T3's socket, as any client (another port's page, a program) could send it. */
async function handshake(
  base: string,
  { cookie = "", key = null, origin = base }: { cookie?: string; key?: string | null; origin?: string },
) {
  const { port, host } = new URL(base);
  const raw = net.connect(Number(port), "127.0.0.1");
  const lines = [
    "GET /t3/ws HTTP/1.1",
    `Host: ${host}`,
    `Origin: ${origin}`,
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    `Sec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}`,
    ...(cookie ? [`Cookie: ${cookie}`] : []),
    ...(key ? [`Sec-WebSocket-Protocol: kinbot, kinbot-key.${key}`] : []),
  ];
  raw.write(`${lines.join("\r\n")}\r\n\r\n`);
  const [data] = await once(raw, "data");
  raw.destroy();
  const head = String(data);
  return { status: head.split(" ")[1], protocol: /sec-websocket-protocol: *([^\r\n]*)/i.exec(head)?.[1] ?? null };
}

/** What the server on the other port can do with the cookie it received: send it back, alone, as anything. */
async function replay(base: string, cookie: string) {
  const plain = (route: string, init: RequestInit = {}) =>
    fetch(base + route, { redirect: "manual", ...init, headers: { cookie, ...init.headers } }).then(
      async (res) => (await res.body?.cancel(), res.status),
    );
  return {
    api: await plain("/api/bots"),
    vault: await plain("/api/vault/export.csv"),
    write: await plain("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ helperBots: "always" }),
      headers: { "content-type": "application/json" },
    }),
    events: await plain("/api/events", { headers: { accept: "text/event-stream" } }),
    file: await plain("/api/push/badge.png"),
    t3: await plain("/t3/.well-known/t3/environment"),
    socket: (await handshake(base, { cookie })).status,
  };
}
const REFUSED = { api: 401, vault: 401, write: 401, events: 401, file: 401, t3: 401, socket: "401" };

test(
  "with an account: a stolen cookie replayed over HTTP, the stream, files and WebSocket opens nothing",
  posix,
  async (t) => {
    const { base, keys } = await gatewayOn(t);
    const page = browser(base);
    assert.equal((await page.post("/api/account", ANA)).status, 201);
    const key = page.key();
    assert.ok(key, "the sign-in gave the page its key");
    assert.ok(!page.cookie().includes(key!), "never in a cookie");

    assert.deepEqual(await replay(base, page.cookie()), REFUSED);
    // A key that isn't this session's, or one shaped like a ticket, is no better.
    assert.equal((await page.get("/api/bots", { "x-kinbot-key": "A".repeat(43) })).status, 401);

    // The owner's page: the cookie and its key, for everything.
    assert.equal((await page.get("/api/bots")).status, 200);
    const events = await fetch(`${base}/api/events`, { headers: { cookie: page.cookie(), "x-kinbot-key": key! } });
    assert.equal(events.status, 200);
    await events.body?.cancel();
    const socket = await handshake(base, { cookie: page.cookie(), key });
    assert.deepEqual(socket, { status: "101", protocol: "kinbot" }, "the key never comes back in the answer");
    // (#245, Origin) Even with the key, a socket opened from another port's page is refused.
    const otherPort = `http://127.0.0.1:${Number(new URL(base).port) + 1}`;
    assert.equal((await handshake(base, { cookie: page.cookie(), key, origin: otherPort })).status, "403");
    assert.equal((await page.post("/api/account/sign-out", {}, { origin: otherPort })).status, 403);

    // What the browser loads by itself carries a read ticket: good for reading, with this session's cookie only.
    const session = await page.get("/api/session");
    const ticket = session.headers.get("x-kinbot-ticket");
    assert.ok(ticket, "/api/session answers a read ticket to a page with its key");
    const withTicket = (route: string) => `${route}${route.includes("?") ? "&" : "?"}kinbot_ticket=${ticket}`;
    const read = (route: string, cookie: string, init: RequestInit = {}) =>
      fetch(base + withTicket(route), {
        redirect: "manual",
        ...init,
        headers: { cookie, ...init.headers },
      }).then(async (res) => (await res.body?.cancel(), res.status));
    assert.equal(await read("/api/push/badge.png", page.cookie()), 200);
    assert.notEqual(
      await read("/api/thread-link?environmentId=e&threadId=t", page.cookie()),
      401,
      "asked, and not found",
    );
    // Nothing else, so a link the owner copied to somebody tells nothing: no passwords, no account, no way out or in.
    for (const route of [
      "/api/vault/export.csv",
      "/api/vault",
      "/api/account/me",
      "/api/settings",
      "/api/bots",
      "/api/profiles/lab/open",
      "/api/account/sign-out",
      "/t3/.well-known/t3/environment",
    ])
      assert.equal(await read(route, page.cookie()), route.endsWith("sign-out") ? 404 : 401, route);
    await read("/api/logout", page.cookie());
    assert.equal((await page.get("/api/bots")).status, 200, "a ticket signs nobody out");
    assert.equal(await read("/api/push/badge.png", ""), 401, "a ticket without the cookie is nothing");
    const write = await read("/api/settings", page.cookie(), {
      method: "PUT",
      body: JSON.stringify({ helperBots: "always" }),
      headers: { "content-type": "application/json", origin: base },
    });
    assert.equal(write, 401, "a ticket never writes");
    assert.equal(
      (await fetch(`${base}/api/session`, { headers: { cookie: page.cookie() } })).headers.get("x-kinbot-ticket"),
      null,
    );
    const ticketed = await fetch(base + withTicket("/api/session"), { headers: { cookie: page.cookie() } });
    assert.equal(ticketed.headers.get("x-kinbot-ticket"), null, "a ticket doesn't make another");

    // A file T3 signed needs no ticket: T3's own signature is the second secret, so a page a bot wrote has none to read.
    const signed = await fetch(`${base}/t3/api/assets/claims.signature/page.html`, {
      headers: { cookie: page.cookie() },
    });
    await signed.body?.cancel();
    assert.notEqual(signed.status, 401);
    for (const route of [
      "/t3/api/assets/unsigned/page.html",
      "/t3/api/assets/a.b/..%2f..%2f..%2fapi/projects",
      "/t3/api/assets/a.b/../../projects",
      "/t3/api/projects",
    ])
      assert.equal((await fetch(base + route, { headers: { cookie: page.cookie() } })).status, 401, route);

    // A second tab shares the storage; the device signed in at another address keeps both.
    const tab = browser(base);
    for (const [name, value] of page.jar) tab.jar.set(name, value);
    tab.setKey(key);
    assert.equal((await tab.get("/api/bots")).status, 200);
    const elsewhere = browser(base);
    for (const [name, value] of page.jar) elsewhere.jar.set(name, value);
    assert.equal((await elsewhere.get("/api/bots")).status, 401);
    const asked = (await elsewhere.get("/api/account")).body;
    assert.deepEqual([asked.signedIn, asked.needs], [false, "password"], "a known device: only the password");
    assert.equal(
      (await elsewhere.post("/api/account/sign-in", { password: ANA.password, remember: true })).status,
      200,
    );
    assert.notEqual(elsewhere.key(), key);
    assert.equal((await elsewhere.get("/api/bots")).status, 200);
    for (const [name, value] of elsewhere.jar) page.jar.set(name, value);
    assert.equal((await page.get("/api/bots")).status, 200, "the first address's key moved to the new session");

    // Two steps on: better-auth replaces the session; the page's key follows it.
    const begun = await page.post("/api/account/two-steps", { password: ANA.password });
    assert.equal((await page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) })).status, 200);
    assert.equal((await page.get("/api/bots")).status, 200);
    assert.equal(await read("/api/push/badge.png", page.cookie()), 200, "and its pictures still load");

    // Only the keys' hashes are kept, with their session.
    const db = new DatabaseSync(path.join(keys, ACCOUNT_DB), { readOnly: true });
    const rows = db.prepare("SELECT key_hash, session_id FROM kinbot_page_key").all() as { key_hash: string }[];
    const live = db.prepare(`SELECT id FROM "session"`).all() as { id: string }[];
    db.close();
    assert.ok(rows.length >= 2 && rows.every((row) => /^[0-9a-f]{64}$/.test(row.key_hash) && row.key_hash !== key));

    // Signing out ends the key with the session: the cookie and key a thief kept are both dead.
    const stolen = { cookie: page.cookie(), key: page.key()! };
    assert.equal((await page.post("/api/account/sign-out")).status, 200);
    const after = await fetch(`${base}/api/bots`, { headers: { cookie: stolen.cookie, "x-kinbot-key": stolen.key } });
    assert.equal(after.status, 401);
    assert.equal(live.length, 1);
  },
);

test("an account's session from before the update signs in again once, and is never locked out", posix, async (t) => {
  const { base, keys } = await gatewayOn(t);
  const page = browser(base);
  await page.post("/api/account", ANA);
  // What a page signed in before this version has: the cookie, and no key in its storage.
  const db = new DatabaseSync(path.join(keys, ACCOUNT_DB));
  db.exec("DELETE FROM kinbot_page_key");
  db.close();
  assert.equal((await page.get("/api/bots")).status, 401);
  const state = (await page.get("/api/account")).body;
  assert.deepEqual([state.signedIn, state.needs], [false, "password"]);
  assert.equal((await page.post("/api/account/sign-in", { password: ANA.password })).status, 200);
  assert.equal((await page.get("/api/bots")).status, 200);
  // Storage cleared or blocked: the same way back in, again and again, never a loop of refusals.
  for (let i = 0; i < 3; i++) {
    page.setKey(null);
    assert.equal((await page.get("/api/account")).body.needs, "password");
    assert.equal((await page.post("/api/account/sign-in", { password: ANA.password })).status, 200);
    assert.equal((await page.get("/api/bots")).status, 200);
  }
});

test(
  "with the password from before accounts (BOT_PASSWORD): the cookie alone is refused, the page's key opens",
  posix,
  async (t) => {
    const { base } = await gatewayOn(t, { BOT_PASSWORD: "fixture-password-1" });
    const page = browser(base);
    assert.equal((await page.get("/api/bots")).status, 401);
    assert.equal((await page.post("/api/login", { password: "fixture-password-1" })).status, 200);
    assert.ok(page.key());
    assert.deepEqual(await replay(base, page.cookie()), REFUSED);
    assert.equal((await page.get("/api/bots")).status, 200);
    assert.equal((await page.get("/api/session")).body.authenticated, true);
    assert.equal((await handshake(base, { cookie: page.cookie(), key: page.key() })).status, "101");
    // A page whose storage is gone is asked for the password, and that works.
    page.setKey(null);
    assert.equal((await page.get("/api/session")).body.authenticated, false);
    assert.equal((await page.post("/api/login", { password: "fixture-password-1" })).status, 200);
    assert.equal((await page.get("/api/bots")).status, 200);
  },
);

test("signing in again gives this page a new key, and that key its own ticket", posix, async (t) => {
  const { base } = await gatewayOn(t);
  const page = browser(base);
  await page.post("/api/account", ANA);
  const ticketOf = async () => (await page.get("/api/session")).headers.get("x-kinbot-ticket");
  const badge = async (ticket: string | null) =>
    (await fetch(`${base}/api/push/badge.png?kinbot_ticket=${ticket}`, { headers: { cookie: page.cookie() } })).status;
  const before = await ticketOf();
  assert.equal(await badge(before), 200);
  assert.equal(await ticketOf(), before, "the same one while it lasts, so addresses don't change");
  const changed = await page.post("/api/account/sign-in", { password: ANA.password, remember: true });
  assert.equal(changed.status, 200);
  assert.notEqual(await ticketOf(), before);
  assert.equal(await badge(await ticketOf()), 200);
});

const ipv6 = Object.values(networkInterfaces()).some((list) => list?.some((one) => one.address === "::1"));
const bothAddresses = { skip: posix.skip || (!ipv6 && "this computer has no ::1") };

test("localhost is Kinbot at both its addresses, and nobody else can be there", bothAddresses, async (t) => {
  const { base } = await gatewayOn(t);
  const port = Number(new URL(base).port);
  const there = `http://[::1]:${port}`;
  const health = (await (await fetch(`${there}/api/health`)).json()) as { product: string; localhostTaken?: boolean };
  assert.deepEqual([health.product, health.localhostTaken], ["kinbot", undefined]);
  assert.equal((await fetch(`${there}/api/health/ready`)).status, 200, "this computer, as at 127.0.0.1");
  const page = browser(there);
  assert.equal((await page.post("/api/account", ANA, { origin: there })).status, 201);
  assert.equal((await page.get("/api/bots")).status, 200);
  assert.equal((await replay(there, page.cookie())).api, 401);
  const squatter = net.createServer();
  const outcome = await new Promise((resolve) => {
    squatter.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
    squatter.listen(port, "::1", () => resolve("bound"));
  });
  assert.equal(outcome, "EADDRINUSE");
});

test(
  "another program on localhost's other address: Kinbot starts, says so, and takes no sign-in by that name",
  bothAddresses,
  async (t) => {
    const squatter = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => squatter.listen(0, "::1", resolve));
    t.after(() => squatter.close());
    const { port } = squatter.address() as AddressInfo;
    const { base, log } = await gatewayOn(t, { PORT: String(port) });
    // It tries the other address just after it says it is up.
    let taken = false;
    for (let tries = 0; !taken && tries < 50; tries++) {
      taken = ((await (await fetch(`${base}/api/health`)).json()) as { localhostTaken: boolean }).localhostTaken;
      if (!taken) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(taken, true);
    assert.match(log(), /\[localhost\] Another program is using port \d+ of \[::1\]/);
    const byName = (route: string, body: unknown) =>
      new Promise<{ status: number; code: string }>((resolve, reject) => {
        const data = JSON.stringify(body);
        const request = http.request(
          base + route,
          {
            method: "POST",
            headers: { host: `localhost:${port}`, "content-type": "application/json", "content-length": data.length },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () => resolve({ status: response.statusCode!, code: JSON.parse(text).code }));
          },
        );
        request.on("error", reject);
        request.end(data);
      });
    for (const route of ["/api/account", "/api/account/sign-in", "/api/account/code", "/api/login"])
      assert.deepEqual(await byName(route, ANA), { status: 409, code: "localhost-taken" }, route);
    const page = browser(base);
    assert.equal((await page.post("/api/account", ANA)).status, 201, "at 127.0.0.1 it is as ever");
    const row = (await page.get("/api/health/report")).body.checks.find(
      (each: { id: string }) => each.id === "localhost",
    );
    assert.equal(row?.state, "problem");
  },
);

test("with no account and no password, the open local setup is as it was", posix, async (t) => {
  const { base } = await gatewayOn(t);
  assert.equal((await fetch(`${base}/api/bots`)).status, 200);
  assert.equal((await handshake(base, {})).status, "101");
  // Its sockets still refuse a page of another port.
  const otherPort = `http://127.0.0.1:${Number(new URL(base).port) + 1}`;
  assert.equal((await handshake(base, { origin: otherPort })).status, "403");
  const posted = await fetch(`${base}/api/settings`, {
    method: "PUT",
    headers: { origin: otherPort, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(posted.status, 403);
});
