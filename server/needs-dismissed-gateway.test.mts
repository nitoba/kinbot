// The dismissed failures through the real gateway process: the route is wired, the list is kept in the app folder and
// survives a restart, and a second client that asks sees what the first dismissed. The store and the model are in
// needs-dismissed.test.mts.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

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
  const botsRoot = path.join(root, "bots");
  const port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mts", import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      CODEX_HOME: path.join(root, "codex"),
      HOST: "127.0.0.1",
      PORT: String(port),
      BOTS_ROOT: botsRoot,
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
      if ((await fetch(`${base}/api/needs/dismissed`)).status === 200) break;
    } catch {
      // not listening yet
    }
    await wait(100);
  }
  return { base, child };
}
async function stop(child: ChildProcess) {
  child.kill();
  await once(child, "exit").catch(() => {});
}

test("the gateway keeps dismissed failures in its app folder, and another client and a restart both see them", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "needs-dismissed-gateway-"));
  await mkdir(path.join(root, "dist"), { recursive: true });
  await writeFile(path.join(root, "dist/index.html"), "<!doctype html><title>app</title>");
  const failedAt = new Date(Date.now() - 3_600_000).toISOString();
  let running = await start(root);
  try {
    assert.deepEqual(await (await fetch(`${running.base}/api/needs/dismissed`)).json(), { dismissed: {} });
    const post = await fetch(`${running.base}/api/needs/dismissed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "thread-1", at: failedAt }),
    });
    assert.equal(post.status, 200);
    // the desktop asks after the phone dismissed
    assert.deepEqual(await (await fetch(`${running.base}/api/needs/dismissed`)).json(), {
      dismissed: { "thread-1": failedAt },
    });
    assert.ok(existsSync(path.join(root, "bots", ".botapp", "needs-dismissed.json")), "kept in the app folder");
    assert.equal(
      (
        await fetch(`${running.base}/api/needs/dismissed`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
      ).status,
      400,
    );
    await stop(running.child);
    running = await start(root);
    assert.deepEqual(await (await fetch(`${running.base}/api/needs/dismissed`)).json(), {
      dismissed: { "thread-1": failedAt },
    });
  } finally {
    await stop(running.child);
    await rm(root, { recursive: true, force: true });
  }
});
