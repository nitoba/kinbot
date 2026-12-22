// (#306) An install whose organizations can't be placed keeps working as before them: here the registry opens but another
// process holds its write lock (SQLITE_BUSY), so the first organization can't be made. The gateway starts, the
// organizations' routes say they can't be read, and a room with any of the bots is made (it used to get "This room isn't in
// an organization"). The link's own rules are in organizations-live.test.mts.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { later } from "./test-cleanup.mts";
import { DatabaseSync } from "node:sqlite";
import { ORGANIZATIONS_DB, openOrganizationsStore } from "./organizations-store.mts";

const freePort = async () => {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as net.AddressInfo;
  await new Promise((resolve) => socket.close(resolve));
  return port;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(root: string) {
  const port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mts", import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      USERPROFILE: root, // os.homedir() on Windows
      CODEX_HOME: path.join(root, "codex"),
      HOST: "127.0.0.1",
      PORT: String(port),
      BOTS_ROOT: path.join(root, "bots"),
      STATIC_DIR: path.join(root, "dist"),
      T3_URL: "http://127.0.0.1:1",
      T3_TOKEN: "fixture-only",
      BOT_MCP_TOKEN: "fixture-only",
      BOT_PASSWORD: "",
      KINBOT_ACCOUNT_SETUP: "off",
      VAULT_FILE: path.join(root, "vault.enc"),
      VAULT_KEY_FILE: path.join(root, "vault-key"),
      KINBOT_HOME: path.join(root, "home"),
    },
    stdio: ["ignore", "ignore", "ignore"],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let waited = 0; ; waited += 100) {
    assert.ok(waited < 20_000, "the gateway came up");
    assert.equal(child.exitCode, null, "and is still running");
    try {
      if ((await fetch(`${base}/api/health`)).status === 200) break;
    } catch {
      // not listening yet
    }
    await wait(100);
  }
  return { base, child };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}

const ask = async (base: string, method: string, pathname: string, body?: unknown) => {
  const response = await fetch(base + pathname, {
    method,
    headers: { "content-type": "application/json", origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
};

test("organizations that can't be placed leave rooms as they were", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "organizations-down-"));
  // Last added, first run: the gateway has exited before its folder is removed (#352); the retries only cover a slow disk.
  later(t, () => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const slug of ["alpha", "beta"]) {
    const dir = path.join(root, "bots", slug);
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await writeFile(
      path.join(dir, ".bot/bot.json"),
      JSON.stringify({ name: slug, primary: slug === "alpha", createdAt: "2026-01-01T00:00:00Z" }),
    );
  }
  // A first start makes the keys' folder; then the registry is made again, with no organization in it yet.
  let { child } = await start(root);
  later(t, () => stop(child));
  await stop(child);
  const keysRoot = path.join(root, ".config", "kinbot", "keys");
  const [install] = readdirSync(keysRoot);
  const db = path.join(keysRoot, install!, ORGANIZATIONS_DB);
  for (const file of [db, `${db}-wal`, `${db}-shm`]) await rm(file, { force: true });
  openOrganizationsStore(path.dirname(db)).close();
  // Another process writes: the gateway opens the file but can't place anything (it waits 5 s, then gives up).
  const holder = new DatabaseSync(db);
  holder.exec("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE");
  later(t, () => holder.close());

  let base: string;
  ({ base, child } = await start(root));
  await wait(7_000);
  assert.equal((await ask(base, "GET", "/api/organizations")).status, 503);
  const made = await ask(base, "POST", "/api/rooms", { name: "Sala", members: ["alpha", "beta"] });
  assert.notEqual(made.status, 409, JSON.stringify(made.body));
  const listed = await ask(base, "GET", "/api/rooms");
  assert.deepEqual(
    (listed.body.rooms as Array<{ name: string }>).map((room) => room.name),
    ["Sala"],
  );
});
