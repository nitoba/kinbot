// (#306 stage 1.4) The Vault per organization through the real gateway process: Settings › Vault lists one organization's
// items, an item from before is in the first, and an organization with items can't be deleted. The rules themselves are in
// vault-organizations.test.mts.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { later } from "./test-cleanup.mts";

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
      if ((await fetch(`${base}/api/organizations`)).status === 200) break;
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
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};

test("the real gateway keeps each organization's Vault items apart, and won't delete one that still has some", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "organizations-vault-gateway-"));
  // Last added, first run: the gateway has exited before its folder is removed (#352); the retries only cover a slow disk.
  later(t, () => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = path.join(root, "bots", "alpha");
  await mkdir(path.join(dir, ".bot"), { recursive: true });
  await writeFile(
    path.join(dir, ".bot/bot.json"),
    JSON.stringify({ name: "alpha", primary: true, createdAt: "2026-01-01T00:00:00Z" }),
  );
  const { base, child } = await start(root);
  later(t, () => stop(child));
  let listed = await ask(base, "GET", "/api/organizations");
  for (let waited = 0; listed.body.organizations[0]?.bots !== 1; waited += 100) {
    assert.ok(waited < 10_000, `the bot was placed: ${JSON.stringify(listed.body)}`);
    await wait(100);
    listed = await ask(base, "GET", "/api/organizations");
  }
  const personal = listed.body.organizations[0].id as string;
  const old = await ask(base, "POST", "/api/vault", {
    type: "login",
    website: "old.com",
    username: "me",
    password: "x1",
  });
  assert.equal(old.status, 200);

  const work = (await ask(base, "POST", "/api/organizations", { name: "Work" })).body.organization.id as string;
  const made = await ask(base, "POST", `/api/vault?org=${work}`, {
    type: "login",
    website: "work.com",
    username: "me",
    password: "x2",
  });
  assert.equal(made.status, 200);
  const ids = async (org: string) =>
    (await ask(base, "GET", `/api/vault?org=${org}`)).body.items.map((item: { id: string }) => item.id);
  assert.deepEqual(await ids(personal), [old.body.id], "an item from before is in the first organization");
  assert.deepEqual(await ids(work), [made.body.id]);

  const refused = await ask(base, "DELETE", `/api/organizations/${work}`);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Vault items/);
  assert.equal((await ask(base, "DELETE", `/api/vault/${made.body.id}`)).status, 200);
  assert.equal((await ask(base, "DELETE", `/api/organizations/${work}`)).status, 200);
  assert.deepEqual(await ids(personal), [old.body.id], "one organization again: every item");
});
