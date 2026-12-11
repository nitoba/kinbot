// Access keys through the real gateway and the real CLI, on a temp machine: every route a key is refused, the few it has,
// pages, sockets, streams that end with their key, and a bot's sandbox that gets none.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { keyMay } from "./access-keys.mts";
import { ANA, browser } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { bwrapStatus, isolationPlan } from "./isolation.mts";
import { createIsolation } from "./isolation-control.mts";
import { testDir } from "./testdirs.mts";

const here = fileURLToPath(new URL(".", import.meta.url));
const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };
const CASA = "0a0b0c0d";
const OBRA = "1a1b1c1d";

const settings = { mode: "panel", defaultResponder: "lead", lead: "alpha", model: "inherit" };
const room = (id: string, name: string) => ({
  id,
  name,
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings,
  // Bots that aren't there any more: a message is kept, and nobody is asked to answer it.
  members: ["alpha", "beta"].map((slug) => ({
    slug,
    name: slug,
    threadId: null,
    status: "pending",
    model: null,
    runtimeMode: "inherit",
    lastTurnAt: null,
    addedAt: "2026-12-01T00:00:00.000Z",
  })),
  formerMembers: [],
  turns: [],
});

async function machine(t: TestContext, { isolated = false } = {}) {
  const root = testDir("access-keys-gateway-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const appDir = path.join(kinbotHome, "bots", ".botapp");
  const dist = path.join(root, "dist");
  const keysDir = appKeysDir(home, kinbotHome);
  for (const dir of [appDir, dist, path.join(root, "t3"), path.join(kinbotHome, "bin")])
    mkdirSync(dir, { recursive: true });
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  // An install that already ran, from before accounts: the owner's today.
  for (const name of ["session-secret", "device-secret"])
    writeFileSync(path.join(keysDir, name), randomBytes(32).toString("hex"), { mode: 0o600 });
  writeFileSync(
    path.join(appDir, "rooms.json"),
    JSON.stringify({ version: 1, rooms: [room(CASA, "casa"), room(OBRA, "obra")] }),
  );
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  if (isolated) writeFileSync(path.join(kinbotHome, "bin", "isolation-state.json"), JSON.stringify({ enabled: true }));
  const t3 = await startFakeT3(path.join(root, "t3"));
  const env: Record<string, string> = {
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
    KINBOT_WEBHOOK_TOKEN: "fixture-hooks",
    T3_SECRETS_DIR: path.join(root, "secrets"),
    KINBOT_MEMORY: "off",
  };
  let log = "";
  const child = spawn(process.execPath, [path.join(here, "gateway.mts")], {
    env: { ...env, PORT: "0" },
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
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(here, "cli.mts"), ...args], {
      encoding: "utf8",
      env: { ...env, PORT: "4567" },
      timeout: 60_000,
      input: "",
    });
  const add = (name: string, ...scope: string[]) => {
    const run = cli("key", "add", name, "--quiet", ...scope);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^kk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}\n$/, "the key and nothing else");
    return run.stdout.trim();
  };
  /** A script: no cookie, no origin, the key and what it asks. */
  const script = async (
    key: string,
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(base + route, {
      method,
      redirect: "manual",
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status: res.status, body: parsed, headers: res.headers };
  };
  return { root, home, kinbotHome, env, base, cli, add, script, log: () => log, page: () => browser(base) };
}

async function until(what: () => boolean, ms = 5_000) {
  for (let waited = 0; !what() && waited < ms; waited += 25) await new Promise((resolve) => setTimeout(resolve, 25));
  return what();
}

/** An open event stream: the events it got, and when it closed. */
async function listen(base: string, key: string) {
  const { port, host } = new URL(base);
  const socket = net.connect(Number(port), "127.0.0.1");
  let got = "";
  let closed = false;
  socket.on("data", (data) => (got += data));
  socket.on("error", () => {});
  socket.on("close", () => (closed = true));
  socket.write(`GET /api/events HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${key}\r\n\r\n`);
  assert.ok(await until(() => got.includes("event: hello")), got);
  return {
    socket,
    closed: () => closed,
    events: () => [...got.matchAll(/^event: (.+)$/gm)].map((match) => match[1]),
  };
}

/** Every path the gateway's code names, so a route made later is tried too. */
function everyRoute() {
  const found = new Set<string>();
  for (const dir of [here, path.join(here, "routes")])
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".mts") || name.endsWith(".test.mts")) continue;
      const source = readFileSync(path.join(dir, name), "utf8");
      for (const [, route] of source.matchAll(/["'`(^\s](\/(?:api|mcp|t3|oauth)\/[A-Za-z0-9/_-]*[A-Za-z0-9])/g))
        found.add(route!);
      // A pattern's fixed part, with a name where it asks for one.
      for (const [, pattern] of source.matchAll(/\^(\\\/api\\\/[^$]*)\$\//g))
        found.add(
          pattern!
            .replace(/\\\//g, "/")
            .replace(/\((?:\?:|\?<\w+>)?[^()]*\)\??/g, "x")
            .replace(/[^A-Za-z0-9/_-]/g, ""),
        );
    }
  return [...found];
}

test("a key does its few things and is refused every other route, whatever else it carries", posix, async (t) => {
  const pc = await machine(t);
  const all = pc.add("all of them", "--all-rooms");
  const one = pc.add("discord", "--room", "casa");

  const routes = [
    ...everyRoute(),
    "/",
    "/index.html",
    "/api/vault",
    "/api/settings",
    "/api/account",
    "/api/account/me",
    "/api/account/keys",
    "/api/account/keys/0123456789ab",
    "/api/isolation",
    "/api/profiles",
    "/api/secrets/reveal",
    "/api/approval-rules",
    "/api/helper-requests",
    "/api/bots",
    "/api/bots/alpha",
    "/api/bots/alpha/files",
    "/api/thread-previews",
    "/api/webhooks/routines/x/run",
    `/api/rooms/${CASA}/stop`,
    `/api/rooms/${CASA}/reset`,
    `/api/rooms/${CASA}/discussions`,
    `/api/rooms/${CASA}/messages/x`,
    `/api/rooms/${CASA}%2fmessages`,
    "/t3/ws",
    "/t3/.well-known/t3/environment",
    "/t3/api/assets/x.y/z",
    "/mcp/bot",
    "/mcp/executor",
  ].filter((route) => !/^\/api\/health(\/ready)?$/.test(route)); // what `kinbot up` waits on: no sign-in, nothing to see
  assert.ok(routes.length > 120, `only ${routes.length} routes found`);
  const open = [];
  for (const route of new Set(routes))
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (keyMay({ rooms: "all" }, method, route)) continue;
      const refused = await pc.script(all, method, route, method === "GET" ? undefined : {});
      if (refused.status !== 403 || refused.body.code !== "key-scope")
        open.push(`${method} ${route} ${refused.status}`);
    }
  assert.deepEqual(open, []);

  // With no account and no password this install is open; a key is still only a key.
  assert.equal((await pc.page().get("/api/bots")).status, 200);
  assert.equal((await pc.script(one, "GET", "/api/rooms")).status, 403);
  assert.equal((await pc.script(one, "GET", `/api/rooms/${OBRA}`)).status, 403);
  assert.equal((await pc.script(one, "POST", `/api/rooms/${OBRA}/messages`, { text: "hi" })).status, 403);
  assert.equal((await pc.script(all, "GET", `/api/rooms/${OBRA}`)).body.room.name, "obra");
  assert.deepEqual(
    (await pc.script(all, "GET", "/api/rooms")).body.rooms.map((each: { name: string }) => each.name),
    ["casa", "obra"],
  );
  const read = await pc.script(one, "GET", `/api/rooms/${CASA}`);
  assert.equal(read.body.room.name, "casa");

  const sent = await pc.script(one, "POST", `/api/rooms/${CASA}/messages`, { text: "from Discord", fromKey: "forged" });
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  const [turn] = (await pc.script(one, "GET", `/api/rooms/${CASA}`)).body.room.turns;
  assert.deepEqual([turn.text, turn.fromKey], ["from Discord", "discord"], "it is the key's, by its own name");
  await pc.page().post(`/api/rooms/${CASA}/messages`, { text: "typed", fromKey: "discord" });
  const typed = (await pc.script(one, "GET", `/api/rooms/${CASA}`)).body.room.turns.at(-1);
  assert.deepEqual([typed.text, typed.fromKey], ["typed", undefined], "what a page sends is nobody's key");

  for (const body of [
    { text: "x", mentions: ["outsider"] },
    { text: "x", answersCard: { threadId: "a", itemId: "b" } },
    {
      text: "x",
      attachments: [
        {
          type: "file",
          id: "thread-of-another-0f8fad5b-d9cb-469f-a165-70867728950e",
          name: "a",
          mimeType: "a/b",
          sizeBytes: 1,
        },
      ],
    },
  ])
    assert.equal((await pc.script(one, "POST", `/api/rooms/${CASA}/messages`, body)).status, 403, JSON.stringify(body));
  assert.equal(
    (await pc.script(one, "POST", `/api/rooms/${CASA}/messages`, { text: "x", mentions: ["all"] })).status,
    202,
  );
  assert.ok(!pc.log().includes(one) && !pc.log().includes(all), "no key in the log");
});

test("never from a page, another computer or a socket", posix, async (t) => {
  const pc = await machine(t);
  const key = pc.add("discord", "--all-rooms");
  const { port } = new URL(pc.base);
  for (const headers of [
    { origin: "https://evil.example" },
    { origin: "null" },
    { origin: `http://127.0.0.1:${Number(port) + 1}` },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ] as Record<string, string>[]) {
    const refused = await pc.script(key, "GET", "/api/rooms", undefined, headers);
    assert.deepEqual([refused.status, refused.body.code], [403, "key-origin"], JSON.stringify(headers));
    assert.equal(refused.headers.get("access-control-allow-origin"), null);
  }
  const preflight = await fetch(`${pc.base}/api/rooms`, {
    method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-headers": "authorization" },
  });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  assert.equal((await pc.script(key, "GET", "/api/rooms", undefined, { origin: pc.base })).status, 200);
  for (const headers of [
    { "x-forwarded-for": "203.0.113.9" },
    { "cf-ray": "x" },
    { "tailscale-user-login": "ana@example.com" },
  ] as Record<string, string>[])
    assert.equal((await pc.script(key, "GET", "/api/rooms", undefined, headers)).body.code, "key-remote");
  const rebound = net.connect(Number(port), "127.0.0.1");
  rebound.write(
    `GET /api/rooms HTTP/1.1\r\nHost: evil.example\r\nOrigin: http://evil.example\r\nAuthorization: Bearer ${key}\r\n\r\n`,
  );
  assert.match(String((await once(rebound, "data"))[0]), /^HTTP\/1.1 403 /, "a name that was made to point here");
  rebound.destroy();
  for (const route of ["/t3/ws", "/api/events", "/api/voice/cloud/live"]) {
    const raw = net.connect(Number(port), "127.0.0.1");
    raw.write(
      `GET ${route} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}\r\nAuthorization: Bearer ${key}\r\n\r\n`,
    );
    assert.match(String((await once(raw, "data"))[0]), /^HTTP\/1.1 403 /, route);
    raw.destroy();
  }
});

test("a stream hears of its room alone, and ends the moment its key is removed", posix, async (t) => {
  const pc = await machine(t);
  const all = pc.add("all", "--all-rooms");
  const one = pc.add("one", "--room", CASA);
  const everything = await listen(pc.base, all);
  const casa = await listen(pc.base, one);
  const page = pc.page();
  assert.equal((await page.patch(`/api/rooms/${OBRA}`, { description: "elsewhere" })).status, 200);
  assert.equal((await page.put("/api/needs-dismissed", {})).status > 0, true);
  assert.ok(await until(() => everything.events().includes("rooms")));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(casa.events(), ["hello"], "another room's news isn't its");
  assert.equal((await page.patch(`/api/rooms/${CASA}`, { description: "here" })).status, 200);
  assert.ok(await until(() => casa.events().includes("rooms")));
  assert.deepEqual([...new Set(everything.events())].toSorted(), ["hello", "rooms"]);

  // From the app: at once. From the CLI, another process: a moment later, and nothing in between.
  const { body } = await page.get("/api/account/keys");
  const id = body.keys.find((each: { name: string }) => each.name === "one").id;
  assert.equal((await page.delete(`/api/account/keys/${id}`)).status, 200);
  assert.ok(await until(casa.closed, 1_000));
  assert.equal((await pc.script(one, "GET", `/api/rooms/${CASA}`)).status, 401);
  assert.equal(pc.cli("key", "remove", "ALL").status, 0);
  const before = everything.events().length;
  await page.patch(`/api/rooms/${CASA}`, { description: "unheard" });
  assert.ok(await until(everything.closed, 5_000));
  assert.equal(everything.events().length, before);
});

test("made before there is an account, a key goes on after; then only the owner makes another", posix, async (t) => {
  const pc = await machine(t);
  const key = pc.add("discord", "--room", "casa");
  const stream = await listen(pc.base, key);
  const owner = pc.page();
  const unsaid = await owner.post("/api/account", ANA);
  assert.deepEqual([unsaid.status, unsaid.body.code], [409, "keys-found"], "the owner says yes to it first");
  const [found] = unsaid.body.keys;
  assert.deepEqual([found.name, found.roomName], ["discord", "casa"]);
  assert.equal((await owner.post("/api/account", { ...ANA, keys: ["0123456789ab"] })).body.code, "keys-found");
  const made = await owner.post("/api/account", { ...ANA, keys: [found.id] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await pc.script("kk_bad", "GET", `/api/rooms/${CASA}`)).status, 401);
  assert.equal(
    (await fetch(`${pc.base}/api/rooms/${CASA}`)).status,
    401,
    "with no key: the day the scripts would stop",
  );
  assert.equal((await pc.script(key, "GET", `/api/rooms/${CASA}`)).status, 200);
  assert.equal((await pc.script(key, "POST", `/api/rooms/${CASA}/messages`, { text: "still here" })).status, 202);
  assert.ok(await until(() => stream.events().includes("rooms")), "the open stream went on");
  stream.socket.destroy();

  const stranger = pc.page();
  for (const refused of [
    await stranger.get("/api/account/keys"),
    await stranger.post("/api/account/keys", { name: "mine", rooms: "all" }),
    await stranger.delete("/api/account/keys/0123456789ab"),
  ])
    assert.deepEqual([refused.status, refused.body.code], [401, "signed-out"]);
  const cookieAlone = pc.page();
  for (const [name, value] of owner.jar) cookieAlone.jar.set(name, value);
  assert.equal((await cookieAlone.get("/api/account/keys")).status, 401, "a copied cookie isn't the owner (#245)");

  const ask = (body: object) => owner.post("/api/account/keys", body);
  assert.equal((await ask({ name: "second", rooms: "all" })).body.code, "wrong", "it asks for the password");
  assert.equal((await ask({ name: "second", rooms: "all", password: "no" })).body.code, "wrong");
  assert.equal(
    (await ask({ name: "second", password: ANA.password })).body.code,
    "key-room",
    "no room is never every room",
  );
  assert.equal((await ask({ name: "second", room: "zzz", password: ANA.password })).body.code, "key-room");
  assert.equal((await ask({ name: "", rooms: "all", password: ANA.password })).body.code, "key-name");
  assert.equal((await ask({ name: "Discord", rooms: "all", password: ANA.password })).body.code, "key-taken");
  const second = await ask({ name: "second", room: OBRA, password: ANA.password });
  assert.equal(second.status, 201);
  assert.equal((await pc.script(second.body.key, "GET", `/api/rooms/${OBRA}`)).status, 200);
  const listed = await owner.get("/api/account/keys");
  assert.deepEqual(
    listed.body.keys.map((each: { name: string; scope: unknown }) => [each.name, each.scope]),
    [
      ["discord", { room: CASA }],
      ["second", { room: OBRA }],
    ],
  );
  assert.ok(!JSON.stringify(listed.body).includes(second.body.key), "no one sees it twice");
});

test(
  "with bots isolated and no account, a program of this computer makes no key and a key still works",
  posix,
  async (t) => {
    const pc = await machine(t, { isolated: true });
    const key = pc.add("discord", "--all-rooms");
    assert.equal((await pc.page().post("/api/account/keys", { name: "bot's", rooms: "all" })).status, 401);
    assert.equal((await pc.page().get("/api/account/keys")).status, 401);
    assert.equal((await pc.script(key, "GET", "/api/rooms")).status, 200);
  },
);

test("the CLI says what a key is for, and never shows one by accident", posix, async (t) => {
  const pc = await machine(t);
  const piped = pc.cli("key", "add", "x", "--all-rooms");
  assert.equal(piped.status, 1);
  assert.match(piped.stderr, /--quiet/);
  const both = pc.cli("key", "add", "x", "--quiet", "--room", "casa", "--all-rooms");
  assert.deepEqual([both.status, both.stdout], [1, ""]);
  assert.match(both.stderr, /--room or --all-rooms/);
  const unsaid = pc.cli("key", "add", "x", "--quiet");
  assert.equal(unsaid.status, 1);
  assert.match(unsaid.stderr, /--room[\s\S]*#casa/);
  assert.match(pc.cli("key", "add", "x", "--quiet", "--room", "nowhere").stderr, /No room nowhere/);
  assert.equal(pc.cli("key", "list").stdout, "No access keys.\n");
  pc.add("My bridge", "--room", "#Casa");
  assert.match(pc.cli("key").stdout, /^My bridge {2}\(room #casa, never used\)\n$/);
  assert.deepEqual(JSON.parse(pc.cli("key", "list", "--json").stdout)[0].scope, { room: CASA });
  assert.match(pc.cli("key", "remove", "other").stderr, /no key named other/);
  assert.equal(pc.cli("key", "remove", "my", "bridge").status, 0);
});

const bwrap = bwrapStatus();
test(
  "a bot in its sandbox makes no key and reads none, by the CLI or from the files",
  { skip: bwrap.ok ? false : bwrap.reason },
  async (t) => {
    const pc = await machine(t);
    const key = pc.add("discord", "--all-rooms");
    const tried = path.join(pc.home, "bin", "claude");
    mkdirSync(path.dirname(tried), { recursive: true });
    const cli = `'${process.execPath}' '${path.join(here, "cli.mts")}' key`;
    writeFileSync(
      tried,
      `#!/bin/sh\nexec 2>&1\n${cli} add stolen --all-rooms --quiet; echo "add $?"\n${cli} list; echo "list $?"\n${cli} remove discord; echo "remove $?"\nls -A "$HOME/.config/kinbot/keys"; cat "$HOME"/.config/kinbot/keys/*/account.db; echo "isolated \${KINBOT_ISOLATED:-no}"\n`,
    );
    chmodSync(tried, 0o755);
    const paths = {
      home: pc.home,
      kinbotHome: pc.kinbotHome,
      botsRoot: path.join(pc.kinbotHome, "bots"),
      vaultFile: path.join(pc.kinbotHome, "vault.enc"),
      vaultKeyFile: path.join(pc.kinbotHome, ".vault-key"),
    };
    const bot = path.join(paths.botsRoot, "alpha");
    for (const dir of [bot, ...isolationPlan(paths).required]) mkdirSync(dir, { recursive: true });
    const instance: any = { driver: "claudeAgent", config: { binaryPath: tried } };
    const isolation = createIsolation({
      paths,
      rpc: async () => ({
        call: async (tag: string, payload: any) => {
          if (tag === "server.getSettings") return { providerInstances: { claudeAgent: structuredClone(instance) } };
          Object.assign(instance, structuredClone(payload.providerInstanceMutation.instance));
        },
      }),
      platform: "linux",
      claudeSearchPath: "/usr/bin",
    });
    assert.equal((await isolation.enable()).error, null);
    const run = spawnSync(instance.config.binaryPath, [], {
      cwd: bot,
      encoding: "utf8",
      env: { ...pc.env, PORT: "4567" },
      timeout: 60_000,
    });
    assert.match(run.stdout, /isolated 1/, run.stdout + run.stderr);
    assert.match(run.stdout, /add [1-9]/, run.stdout);
    assert.match(run.stdout, /list [1-9]/);
    assert.match(run.stdout, /remove [1-9]/);
    assert.doesNotMatch(run.stdout, /kk_|discord \(/);
    await isolation.disable();
    assert.match(
      pc.cli("key", "list").stdout,
      /^discord {2}\(all rooms, never used\)\n$/,
      "the owner's are as they were",
    );
    assert.equal((await pc.script(key, "GET", "/api/rooms")).status, 200);
    assert.ok(existsSync(path.join(appKeysDir(pc.home, pc.kinbotHome), "account.db")));
  },
);
