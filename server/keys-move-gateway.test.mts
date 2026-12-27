// (#170) The old copies of the keys and `kinbot rollback`, with real gateways of an installed runtime in a temp HOME: a
// rollback that reaches the links while the version it leaves is still starting, going forward and back, and a secrets
// file that is gone. An update's own steps are in update-guard.test.mts.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import net from "node:net";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { appKeysDir } from "./app-keys.mts";
import { markerIn } from "./import-model.mts";
import { testDir } from "./testdirs.mts";
import { decrypt, encrypt } from "./vault.mts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const posix = { skip: process.platform === "win32" && "a runtime's links are made with rename here" };
const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = "a-password-from-before";

/** A HOME with this version installed over an older one: the older layout's files, and `previous` naming the older version. */
async function install(t: TestContext) {
  const home = testDir("keys-gateway-");
  const kinbotHome = path.join(home, ".kinbot");
  const runtime = path.join(kinbotHome, "runtime");
  const dir = (version: string) => path.join(runtime, "versions", version);
  const fresh = dir("0.9.0");
  for (const part of ["server", "shared"])
    cpSync(path.join(repo, part), path.join(fresh, part), {
      recursive: true,
      filter: (file) => !/node_modules|\.test\.mts$/.test(path.relative(repo, file)),
    });
  cpSync(path.join(repo, "package.json"), path.join(fresh, "package.json"));
  symlinkSync(path.join(repo, "server", "node_modules"), path.join(fresh, "server", "node_modules"));
  mkdirSync(dir("0.2.1"), { recursive: true });
  const point = (name: string, version: string) => {
    rmSync(path.join(runtime, name), { force: true });
    symlinkSync(dir(version), path.join(runtime, name));
  };
  point("current", "0.9.0");
  point("previous", "0.2.1");
  const dist = path.join(home, "dist");
  mkdirSync(dist);
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  mkdirSync(path.join(home, "t3"));
  const t3 = await startFakeT3(path.join(home, "t3"));
  const key = randomBytes(32);
  const at = (name: string) => path.join(kinbotHome, name);
  writeFileSync(at(".vault-key"), key, { mode: 0o600 });
  writeFileSync(at("vault.enc"), JSON.stringify(encrypt(key, { items: [], updatedAt: "2026-12-01T00:00:00.000Z" })));
  writeFileSync(at(".bot-mcp-token"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  writeFileSync(at("t3-token"), "fixture-only\n", { mode: 0o600 });
  const envFile = `T3_URL=http://127.0.0.1:${t3.port}\nBOT_PASSWORD=${PASSWORD}\n`;
  writeFileSync(at(".env"), envFile, { mode: 0o600 });
  // An install that already ran, with no account.
  const keysDir = appKeysDir(home, kinbotHome);
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(kinbotHome, "bots", ".botapp"), { recursive: true });
  for (const name of ["session-secret", "device-secret"])
    writeFileSync(path.join(keysDir, name), randomBytes(32).toString("hex"), { mode: 0o600 });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    KINBOT_HOME: kinbotHome,
    CODEX_HOME: path.join(home, "codex"),
    HOST: "127.0.0.1",
    STATIC_DIR: dist,
    T3_SECRETS_DIR: path.join(home, "secrets"),
    KINBOT_MEMORY: "off",
    KINBOT_ACCOUNT_SETUP: "off",
  };
  const running = new Set<() => Promise<void>>();
  t.after(async () => {
    for (const stop of running) await stop();
    await t3.close();
  });
  const cli = path.join(fresh, "server", "cli.mts");
  const moved = path.join(keysDir, "moved-keys.json");
  /** Starts the installed version the way its service does. `soon` runs while it is still starting. */
  const start = async (
    soon?: () => Promise<void> | void,
    { port = 0, ready = /bot gateway on http:\/\/[^:]+:(\d+)/ } = {},
  ) => {
    let log = "";
    const child = spawn(process.execPath, [cli, "serve"], {
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
    const stop = async () => {
      running.delete(stop);
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL"); // as hard as a crash
      await once(child, "exit");
    };
    running.add(stop);
    await soon?.();
    for (let waited = 0; !ready.test(log); waited += 50) {
      assert.ok(waited < 30_000 && child.exitCode === null, `the gateway starts\n${log}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return { base: `http://127.0.0.1:${ready.exec(log)![1]}`, stop, log: () => log };
  };
  return {
    start,
    at,
    keysDir,
    point,
    unlink: (name: string) => unlinkSync(path.join(runtime, name)),
    cli: (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...env, PORT: "1" }, timeout: 60_000 }),
    /** As if none of the versions before could come back for these days. */
    age(days: number) {
      const record = JSON.parse(readFileSync(moved, "utf8"));
      record.since = Date.now() - days * DAY;
      record.days = Array.from({ length: days }, (_, i) =>
        new Date(Date.now() - (i + 1) * DAY).toISOString().slice(0, 10),
      );
      writeFileSync(moved, JSON.stringify(record));
    },
    /** What the older version needs to start with its vault open and its password asked. */
    oldVersionWorks() {
      decrypt(readFileSync(at(".vault-key")), JSON.parse(readFileSync(at("vault.enc"), "utf8")));
      assert.match(readFileSync(at(".env"), "utf8"), new RegExp(`^BOT_PASSWORD=${PASSWORD}$`, "m"));
      assert.ok(existsSync(at(".bot-mcp-token")));
      assert.equal(readFileSync(at("t3-token"), "utf8"), "fixture-only\n");
    },
    newVersionWorks() {
      decrypt(readFileSync(path.join(keysDir, "vault-key")), JSON.parse(readFileSync(at("vault.enc"), "utf8")));
    },
  };
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}
/** Asks again while the port isn't listening yet. */
async function fetchUp(url: string, init?: RequestInit): Promise<Response> {
  for (let tries = 0; ; tries++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (tries > 40) throw error;
      await wait(50);
    }
  }
}
const asked = async (base: string) => (await fetch(`${base}/api/vault`)).status;

test(
  "a rollback that lands while the version it leaves is starting finds the old keys and the password",
  posix,
  async (t) => {
    const pc = await install(t);
    await (await pc.start()).stop(); // the first start copies
    for (const delay of [0, 50, 100, 200, 300, 450, 600, 1000]) {
      pc.point("current", "0.9.0");
      pc.point("previous", "0.2.1");
      pc.age(8);
      // What the guard does: `current` goes to the older version, then `previous` goes; the gateway is stopped only after.
      const gateway = await pc.start(async () => {
        await wait(delay);
        pc.point("current", "0.2.1");
        pc.unlink("previous");
      });
      await gateway.stop();
      pc.oldVersionWorks();
    }
    // The same when the links were already moved by the time it starts.
    pc.age(8);
    await (await pc.start()).stop();
    pc.oldVersionWorks();
  },
);

test("an update, or an import, that is running or stopped part way keeps the old copies", posix, async (t) => {
  const pc = await install(t);
  await (await pc.start()).stop();
  pc.unlink("previous");
  pc.age(8);
  writeFileSync(pc.at("runtime/update.lock"), "{}");
  await (await pc.start()).stop();
  pc.oldVersionWorks();
  rmSync(pc.at("runtime/update.lock"));
  const backup = path.join(path.dirname(pc.at("")), "kinbot-import-backup-1");
  mkdirSync(backup, { mode: 0o700 });
  writeFileSync(markerIn(backup), JSON.stringify({ schema: 1, status: "running", startedAt: "2026" }));
  await (await pc.start()).stop();
  pc.oldVersionWorks();
  rmSync(backup, { recursive: true });
  // The control: with nothing in the way, this start takes them.
  await (await pc.start()).stop();
  assert.equal(existsSync(pc.at(".vault-key")), false);
});

test("forward, back, forward: every version finds its keys, and the week starts again", posix, async (t) => {
  const pc = await install(t);
  let gateway = await pc.start();
  assert.equal(await asked(gateway.base), 401);
  await gateway.stop();
  // `kinbot rollback`: the older version runs, and saves a secret with the key it has.
  pc.point("current", "0.2.1");
  pc.unlink("previous");
  pc.oldVersionWorks();
  const old = readFileSync(pc.at(".vault-key"));
  writeFileSync(pc.at("vault.enc"), JSON.stringify(encrypt(old, { items: [], updatedAt: "2026-12-02T00:00:00.000Z" })));
  // Forward again.
  pc.point("previous", "0.2.1");
  pc.point("current", "0.9.0");
  await (await pc.start()).stop();
  pc.newVersionWorks();
  pc.oldVersionWorks();
  // The next update leaves no older version to go back to: the week starts, and nothing goes before it ends.
  pc.unlink("previous");
  for (const days of [0, 6]) {
    if (days) pc.age(days);
    await (await pc.start()).stop();
    pc.oldVersionWorks();
  }
  // A new copy that doesn't open the vault: the old ones stay, whatever the clock says.
  pc.age(8);
  const good = readFileSync(pc.at("vault.enc"));
  writeFileSync(pc.at("vault.enc"), JSON.stringify(encrypt(randomBytes(32), { items: [] })));
  await (await pc.start()).stop();
  assert.ok(existsSync(pc.at(".vault-key")));
  assert.match(readFileSync(pc.at(".env"), "utf8"), /^BOT_PASSWORD=/m);
  writeFileSync(pc.at("vault.enc"), good);
  // The week is over and the vault opens: they go, and the password is still asked.
  pc.age(8);
  gateway = await pc.start();
  pc.newVersionWorks();
  for (const name of [".vault-key", ".bot-mcp-token", "t3-token"]) assert.equal(existsSync(pc.at(name)), false, name);
  assert.doesNotMatch(readFileSync(pc.at(".env"), "utf8"), /BOT_PASSWORD=/);
  assert.equal(await asked(gateway.base), 401);
  await gateway.stop();
  gateway = await pc.start();
  assert.equal(await asked(gateway.base), 401, "and at the start after");
  await gateway.stop();
});

test("with the secrets file gone or unreadable, Kinbot stays closed and says how to fix it", posix, async (t) => {
  const pc = await install(t);
  await (await pc.start()).stop();
  pc.unlink("previous");
  pc.age(8);
  await (await pc.start()).stop();
  const file = path.join(pc.keysDir, "secrets.env");
  const text = readFileSync(file, "utf8");
  assert.match(text, new RegExp(`^BOT_PASSWORD=${PASSWORD}$`, "m"));
  const root = process.getuid?.() === 0;
  const breaks: [string, () => void][] = [
    ["gone", () => rmSync(file)],
    ["without the line", () => writeFileSync(file, "# nothing here\n")],
    ...(root ? [] : ([["unreadable", () => chmodSync(file, 0)]] as [string, () => void][])),
  ];
  for (const [how, spoil] of breaks) {
    spoil();
    const port = await freePort();
    const closed = await pc.start(undefined, { port, ready: /stays closed/ });
    assert.match(closed.log(), /secrets\.env/, how);
    assert.match(closed.log(), /BOT_PASSWORD=<a new password>/, how);
    const base = `http://127.0.0.1:${port}`;
    for (const route of ["/api/vault", "/api/bots", "/t3/x", "/api/account"])
      assert.equal((await fetchUp(base + route)).status, 503, `${how} ${route}`);
    assert.equal((await (await fetchUp(`${base}/api/account`)).json()).reason, "secrets");
    for (const [language, words] of [
      ["en-US", /Kinbot is closed/],
      ["pt-BR,pt;q=0.9", /O Kinbot está fechado/],
    ] as const) {
      const page = await fetchUp(base, { headers: { accept: "text/html", "accept-language": language } });
      assert.equal(page.status, 503);
      assert.match(await page.text(), words);
    }
    // A WebSocket asked for and cut, at either local address: closed too, and it goes on answering.
    for (const host of ["127.0.0.1", "::1"])
      for (let times = 0; times < 5; times += 1)
        await new Promise<void>((resolve) => {
          const socket = net.connect(port, host, () => {
            const ask = `GET /t3/ws HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`;
            socket.write(ask, () => setTimeout(() => socket.resetAndDestroy(), times));
          });
          socket.on("error", () => {});
          socket.on("close", () => resolve());
        });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await fetchUp(`${base}/api/account`)).status, 503, `${how}, after sockets were cut`);
    const doctor = pc.cli("doctor");
    assert.equal(doctor.status, 1, how);
    assert.match(doctor.stdout, /Kinbot stays closed: .*secrets\.env/, how);
    await closed.stop();
    rmSync(file, { force: true });
    writeFileSync(file, text, { mode: 0o600 });
  }
  // The way out without a backup: the line in .env, which wins.
  rmSync(file);
  writeFileSync(pc.at(".env"), `${readFileSync(pc.at(".env"), "utf8")}BOT_PASSWORD=a-new-password\n`);
  const gateway = await pc.start();
  assert.equal(await asked(gateway.base), 401);
});
