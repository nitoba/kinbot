// (#306) The organizations through the real gateway process: the first start of an install in use puts its bots in the
// first organization, the registry is in the keys' folder (never in `.botapp`), and what the owner makes and chooses survives
// a restart. The store and the rules are in organizations-store.test.mts and organizations.test.mts.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { later } from "./test-cleanup.mts";
import { ORGANIZATIONS_DB } from "./organizations-store.mts";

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

test("an install in use gets its first organization, and the owner's choices survive a restart", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "organizations-gateway-"));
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

  let { base, child } = await start(root);
  later(t, () => stop(child));
  // The bots are placed just after the start, without holding it up.
  let listed = await ask(base, "GET", "/api/organizations");
  for (let waited = 0; listed.body.organizations[0]?.bots !== 2; waited += 100) {
    assert.ok(waited < 10_000, `the bots were placed: ${JSON.stringify(listed.body)}`);
    await wait(100);
    listed = await ask(base, "GET", "/api/organizations");
  }
  const [personal] = listed.body.organizations;
  assert.equal(listed.body.organizations.length, 1);
  assert.equal(personal.name, "Personal");
  assert.equal(listed.body.current, personal.id);

  // In the keys' folder, never where a bot can write.
  const keysRoot = path.join(root, ".config", "kinbot", "keys");
  const [install] = readdirSync(keysRoot);
  assert.ok(existsSync(path.join(keysRoot, install, ORGANIZATIONS_DB)));
  assert.ok(!existsSync(path.join(root, "bots", ".botapp", ORGANIZATIONS_DB)));

  const made = await ask(base, "POST", "/api/organizations", { name: "Empresa" });
  assert.equal(made.status, 201);
  assert.equal((await ask(base, "PUT", "/api/organizations/current", { id: made.body.organization.id })).status, 200);

  await stop(child);
  ({ base, child } = await start(root));
  const after = await ask(base, "GET", "/api/organizations");
  assert.deepEqual(
    after.body.organizations.map((organization: { name: string; bots: number }) => [
      organization.name,
      organization.bots,
    ]),
    [
      ["Personal", 2],
      ["Empresa", 0],
    ],
  );
  assert.equal(after.body.current, made.body.organization.id);
});
