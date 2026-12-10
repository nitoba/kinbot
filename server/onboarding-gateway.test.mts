// Which gateway begins the first-run guide (docs/design/ROUND-APP.md, R6), through the real gateway process: the default
// profile's first start does, a secondary profile's first start doesn't (its owner already set up T3 and the providers), and a
// start with an existing folder never does. The proof is the file each one saves at its first lines.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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

/** Starts the gateway on an empty (or prepared) bots folder, reads the onboarding file it saves, stops it. */
async function firstState({
  secondary = false,
  prepare,
}: { secondary?: boolean; prepare?: (botsRoot: string) => void } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "onboarding-gateway-"));
  const botsRoot = path.join(root, "bots");
  await mkdir(path.join(root, "dist"), { recursive: true });
  await writeFile(path.join(root, "dist/index.html"), "<!doctype html><title>app</title>");
  if (prepare) {
    mkdirSync(botsRoot, { recursive: true });
    prepare(botsRoot);
  }
  const port = await freePort();
  const env: Record<string, string | undefined> = {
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
  };
  if (secondary) {
    // How the default gateway launches a profile's (profiles.mts): the profile's id, its root and the lifeline pipe on fd 3.
    Object.assign(env, {
      KINBOT_PROFILE_ID: "work",
      KINBOT_PROFILE_ROOT: root,
      KINBOT_PROFILE_ROOT_PORT: String(await freePort()),
      KINBOT_PROFILE_ENVIRONMENT: "environment-work",
      KINBOT_CHANNEL_FD: "3",
    });
  }
  const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mts", import.meta.url))], {
    env,
    stdio: ["ignore", "ignore", "ignore", ...(secondary ? ["pipe" as const] : [])],
  });
  try {
    const file = path.join(botsRoot, ".botapp", "onboarding.json");
    for (let waited = 0; !existsSync(file); waited += 50) {
      assert.ok(waited < 15_000, "the gateway saved its first state");
      assert.equal(child.exitCode, null, "and is still starting");
      await wait(50);
    }
    // The file is written whole (replaceFile): read it once it parses.
    for (let tries = 0; ; tries++) {
      try {
        return JSON.parse(readFileSync(file, "utf8")) as { status: string; at: string };
      } catch (error) {
        if (tries > 40) throw error;
        await wait(25);
      }
    }
  } finally {
    child.kill();
    await once(child, "exit").catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}

test("the default profile's first start begins the guide", async () => {
  const state = await firstState();
  assert.equal(state.status, "active");
  assert.equal(state.at, "t3");
});

test("a secondary profile's first start has the guide done: its owner already set up T3 and the providers", async () => {
  const state = await firstState({ secondary: true });
  assert.equal(state.status, "done");
});

test("an install whose folder is already there has it done", async () => {
  const state = await firstState({ prepare: (botsRoot) => mkdirSync(path.join(botsRoot, ".botapp")) });
  assert.equal(state.status, "done");
});
