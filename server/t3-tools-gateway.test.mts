// T3's tools for an isolated bot on the real gateway: the relay finds it in the keys' folder, and its route asks for that key.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "./testdirs.mts"; // The real path: macOS's /var is a link
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { appKeysDir } from "./app-keys.mts";
import { later } from "./test-cleanup.mts";

const post = (at: string, bearer: string, body: unknown) =>
  fetch(at, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("the gateway serves a bot's session T3's tools, for the relay's key only, and without a login", async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "t3-tools-gateway-"))); // whole: Windows' TEMP has a short name
  const botsRoot = path.join(root, "bots");
  const bot = path.join(botsRoot, "alpha");
  mkdirSync(path.join(bot, ".bot"), { recursive: true });
  // A bot can write this file: what it says it owns isn't what T3 says.
  writeFileSync(path.join(bot, ".bot", "bot.json"), JSON.stringify({ name: "Alpha", projectId: "proj-owner" }));
  const tools = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const { id, method } = JSON.parse(text);
    const result = method === "tools/list" ? { tools: [{ name: "preview_open" }, { name: "t3_new" }] } : { ok: 1 };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>((resolve) => tools.listen(0, "127.0.0.1", resolve));
  later(t, () => (tools.closeAllConnections(), tools.close()));
  const fakeT3 = await startFakeT3(root);
  const home = path.join(root, "home");
  const dataRoot = path.join(root, "data");
  mkdirSync(dataRoot);
  const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mts", import.meta.url))], {
    env: {
      PATH: path.dirname(process.execPath),
      HOME: home,
      USERPROFILE: home, // os.homedir() on Windows
      KINBOT_HOME: dataRoot,
      CODEX_HOME: path.join(root, "codex"),
      HOST: "127.0.0.1",
      PORT: "0",
      BOTS_ROOT: botsRoot,
      T3_URL: `http://127.0.0.1:${fakeT3.port}`,
      T3_TOKEN: "fixture-t3-token",
      BOT_PASSWORD: "a-password",
      VAULT_FILE: path.join(dataRoot, "vault.enc"),
      VAULT_KEY_FILE: path.join(dataRoot, ".vault-key"),
      T3_SECRETS_DIR: path.join(root, "secrets"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  later(t, async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    await fakeT3.close();
    // Last: hooks run in order, and a gateway still writing here makes this fail and skips what would stop it.
    rmSync(root, { recursive: true, force: true });
  });
  let said = "";
  await new Promise<void>((resolve, reject) => {
    child.on("close", () => reject(new Error(said)));
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        said += chunk;
        if (/bot gateway on http/.test(said)) resolve();
      });
  });
  const info = path.join(appKeysDir(home, dataRoot), "t3-tools.json");
  assert.ok(existsSync(info), said);
  if (process.platform !== "win32") assert.equal(statSync(info).mode & 0o077, 0, "nobody else reads the key");
  const { url, secret } = JSON.parse(readFileSync(info, "utf8"));
  const token = "c".repeat(64);
  const session = {
    token,
    cwd: bot,
    threadId: "t",
    endpoint: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
    authorization: "Bearer T3",
    up: [],
  };
  assert.equal((await post(`${url}/session`, "guess", session)).status, 401);
  assert.equal((await post(`${url}/session`, secret, { ...session, cwd: root })).status, 403);
  assert.equal((await post(`${url}/session`, secret, session)).status, 200);
  const ask = async (method: string, params = {}) =>
    (await post(url, token, { jsonrpc: "2.0", id: 1, method, params })).json();
  assert.deepEqual((await ask("tools/list")).result.tools, [{ name: "preview_open" }]);
  assert.deepEqual((await ask("tools/call", { name: "preview_open", arguments: {} })).result, { ok: 1 });
  const other = await ask("tools/call", { name: "t3_project_read", arguments: { projectId: "proj-owner" } });
  assert.equal(other.result.isError, true);
  assert.doesNotMatch(said, /proj-owner/);
});
