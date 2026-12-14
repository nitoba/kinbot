// (#174) Executor's token leaves `.env` for `executor.json`, and the old copies are found.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { renderCodexToml } from "./codex-mcp.mts";
import { createExecutorCopies, moveExecutorToken } from "./executor-copies.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createSavedExecutorStore, executorConfigurationWith } from "./executor-saved.mts";
import { useBotGitSandbox } from "./git-sandbox.mts";
import { bwrapStatus, findBwrap } from "./isolation.mts";
import { parseEnv } from "./env.mts";

const OLD = "fake-old-executor-token-000000001";
const NOW = "fake-executor-token-in-use-000002";

function folder(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "executor-copies-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const keysDir = path.join(root, "keys");
  mkdirSync(keysDir, { mode: 0o700 });
  return { root, keysDir, envFile: path.join(root, ".env") };
}

/** One start of the gateway: `.env` read into the environment, and the move. */
async function start(l: ReturnType<typeof folder>, real: Record<string, string> = {}, write?: () => Promise<void>) {
  const env: Record<string, string | undefined> = { ...parseEnv(readFileSync(l.envFile, "utf8")), ...real };
  const said: string[] = [];
  const store = createSavedExecutorStore(path.join(l.keysDir, "executor.json"));
  await moveExecutorToken({
    envFile: l.envFile,
    env,
    keysDir: l.keysDir,
    store,
    beforeWrite: () => {},
    write: write ?? (async (file, text) => writeFileSync(file, text)),
    warn: (line) => said.push(line),
  });
  return { env, said, store, config: executorConfigurationWith(store.read(), env) };
}

const CUSTOM = `# mine
PORT=3780
EXECUTOR_URL=http://127.0.0.1:4400
EXECUTOR_PUBLIC_URL=https://apps.example
EXECUTOR_MCP_URL=http://127.0.0.1:4400/custom/mcp
EXECUTOR_TOKEN=${NOW}
`;

test("the token moves from .env to executor.json, and the same Executor answers at the same addresses", async (t) => {
  const l = folder(t);
  writeFileSync(l.envFile, CUSTOM);
  const before = executorConfiguration(parseEnv(CUSTOM)).profile;
  const first = await start(l);
  assert.equal(readFileSync(l.envFile, "utf8"), CUSTOM.replace(/EXECUTOR_TOKEN=.*\n/, ""));
  assert.deepEqual(first.config.profile, before);
  assert.equal(first.env.EXECUTOR_TOKEN, undefined, "Disconnect in this run finds no token left behind");
  if (process.platform !== "win32") assert.ok(existsSync(path.join(l.keysDir, "executor.json")));
  // The next start reads it from there alone, and nothing moves again.
  const second = await start(l);
  assert.deepEqual(second.config.profile, before);
  assert.deepEqual(second.said, []);
  assert.equal(existsSync(path.join(l.keysDir, "aside")), false);
  // Disconnect is one.
  await second.store.clear();
  assert.equal((await start(l)).config.profile?.credential, null);
});

test("a new token or address in .env takes the place of the one that moved out of it", async (t) => {
  const l = folder(t);
  writeFileSync(l.envFile, CUSTOM);
  await start(l);
  // The token alone.
  writeFileSync(l.envFile, CUSTOM.replace(NOW, OLD));
  const held = executorConfigurationWith(
    createSavedExecutorStore(path.join(l.keysDir, "executor.json")).read(),
    parseEnv(readFileSync(l.envFile, "utf8")),
  ).profile;
  assert.deepEqual(held?.credential, { source: "environment", value: OLD }, "also while nothing moves");
  const token = await start(l);
  assert.deepEqual(token.config.profile, held);
  assert.equal(token.store.read()?.token, OLD);
  assert.equal(token.store.read()?.fromEnv, true);
  assert.doesNotMatch(readFileSync(l.envFile, "utf8"), /EXECUTOR_TOKEN/);
  // The address alone, and then both.
  const moved = CUSTOM.replaceAll("4400", "4500").replace(/EXECUTOR_TOKEN=.*\n/, "");
  writeFileSync(l.envFile, moved);
  const address = await start(l);
  assert.equal(address.config.profile?.apiUrl, "http://127.0.0.1:4500");
  assert.equal(address.config.profile?.mcpUrl, "http://127.0.0.1:4500/custom/mcp");
  assert.deepEqual(address.config.profile?.credential, { source: "environment", value: OLD });
  writeFileSync(l.envFile, `EXECUTOR_URL=http://127.0.0.1:4600\nEXECUTOR_TOKEN=${NOW}\n`);
  const both = await start(l);
  assert.equal(both.config.profile?.apiUrl, "http://127.0.0.1:4600");
  assert.deepEqual(both.config.profile?.credential, { source: "environment", value: NOW });
  assert.equal(both.store.read()?.url, "http://127.0.0.1:4600");
  // Another backend.
  writeFileSync(
    l.envFile,
    `EXECUTOR_BACKEND=cloud\nEXECUTOR_CLOUD_ORG=acme\nEXECUTOR_CLOUD_TOKEN=${OLD}\nEXECUTOR_URL=http://127.0.0.1:4600\n`,
  );
  const cloud = await start(l);
  assert.equal(cloud.config.profile?.kind, "cloud");
  assert.deepEqual(cloud.config.profile?.credential, { source: "environment", value: OLD });
  // Lines that can't be used: the setup that moved keeps working.
  writeFileSync(l.envFile, "EXECUTOR_CLOUD_ORG=acme\nEXECUTOR_CLOUD_MCP_URL=https://mcp.executor.sh/org/other/mcp\n");
  assert.deepEqual((await start(l)).config.profile, cloud.config.profile);
  assert.equal(existsSync(path.join(l.keysDir, "aside")), false);
});

test("a Cloud token moves too, and .env naming another organization later is followed", async (t) => {
  const l = folder(t);
  const mcp = "https://mcp.executor.sh/org/acme/mcp?elicitation_mode=native";
  const text = `EXECUTOR_BACKEND=cloud\nEXECUTOR_CLOUD_ORG=acme\nEXECUTOR_CLOUD_MCP_URL=${mcp}\nEXECUTOR_CLOUD_TOKEN=${NOW}\n`;
  writeFileSync(l.envFile, text);
  const moved = await start(l);
  assert.equal(moved.config.profile?.mcpUrl, mcp);
  assert.doesNotMatch(readFileSync(l.envFile, "utf8"), /TOKEN/);
  writeFileSync(l.envFile, "EXECUTOR_BACKEND=cloud\nEXECUTOR_CLOUD_ORG=other\n");
  assert.equal((await start(l)).config.profile?.mcpUrl, "https://mcp.executor.sh/org/other/mcp");
  // One with no lines at all still has the setup that moved.
  writeFileSync(l.envFile, "PORT=3780\n");
  assert.equal((await start(l)).config.profile?.mcpUrl, "https://mcp.executor.sh/org/acme/mcp");
});

test("the token saved in the app wins, and the one in .env is kept aside before it goes", async (t) => {
  const l = folder(t);
  writeFileSync(l.envFile, `EXECUTOR_URL=http://127.0.0.1:4400\nEXECUTOR_TOKEN=${OLD}\n`);
  await createSavedExecutorStore(path.join(l.keysDir, "executor.json")).save({
    backend: "cloud",
    organization: "acme",
    url: null,
    token: NOW,
  });
  const { config, said } = await start(l);
  assert.match(said.join("\n"), /isn't the token Executor is used with.*Settings › Connectors.*aside/);
  assert.equal(config.profile?.kind, "cloud");
  assert.doesNotMatch(readFileSync(l.envFile, "utf8"), /TOKEN/);
  const aside = readdirSync(path.join(l.keysDir, "aside"));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(path.join(l.keysDir, "aside", aside[0]!), "utf8").trim(), OLD);
});

test("a token that can't be moved stays in .env and keeps working", async (t) => {
  const l = folder(t);
  writeFileSync(l.envFile, CUSTOM);
  // Cut after executor.json was written, before .env was: the next start ends it.
  const cut = await start(l, {}, () => Promise.reject(new Error("no space left")));
  assert.equal(readFileSync(l.envFile, "utf8"), CUSTOM);
  assert.ok(cut.config.profile?.credential);
  await start(l);
  assert.doesNotMatch(readFileSync(l.envFile, "utf8"), /EXECUTOR_TOKEN/);
  // executor.json is there and isn't a private file.
  if (process.platform === "win32") return;
  chmodSync(path.join(l.keysDir, "executor.json"), 0o644);
  writeFileSync(l.envFile, CUSTOM);
  const { config } = await start(l);
  assert.equal(readFileSync(l.envFile, "utf8"), CUSTOM);
  assert.ok(config.profile?.credential);
});

test("a token in the real environment is left to it", async (t) => {
  const l = folder(t);
  writeFileSync(l.envFile, "PORT=3780\n");
  const { config, said } = await start(l, { EXECUTOR_URL: "http://127.0.0.1:4400", EXECUTOR_TOKEN: NOW });
  assert.ok(config.profile?.credential);
  assert.deepEqual(said, []);
  assert.deepEqual(readdirSync(l.keysDir), []);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "gc.auto=0", ...args], {
    cwd,
    stdio: "pipe",
  });
const headers = (token: string) => ({ Authorization: `Bearer ${token}` });
const jsonFile = (url: string, token: string) =>
  JSON.stringify({ mcpServers: { executor: { type: "http", url, headers: headers(token) } } });
const EXECUTOR_URL = "https://mcp.executor.sh/org/acme/mcp";
const GATEWAY_URL = "http://127.0.0.1:3780/mcp/executor";

function copies(
  l: ReturnType<typeof folder>,
  options: { slugs: string[]; worktrees?: string[]; inUse?: () => string | string[] },
) {
  return createExecutorCopies({
    file: path.join(l.keysDir, "executor-copies.json"),
    beforeWrite: () => {},
    envFile: l.envFile,
    bots: async () => options.slugs.map((slug) => ({ slug, dir: path.join(l.root, slug) })),
    worktrees: () => options.worktrees ?? [],
    inUse: options.inUse ?? (() => NOW),
  });
}
function bot(l: ReturnType<typeof folder>, slug: string, versions: Record<string, string>[]) {
  const dir = path.join(l.root, slug);
  mkdirSync(path.join(dir, ".codex"), { recursive: true });
  git(l.root, "init", "-q", dir);
  for (const files of versions) {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "x");
  }
  return dir;
}

test("a bot's history, an old worktree and .env are found, and the bot's own token isn't taken for Executor's", async (t) => {
  const l = folder(t);
  bot(l, "atlas", [
    { ".mcp.json": jsonFile(EXECUTOR_URL, OLD), "notes.md": "hi" },
    { ".mcp.json": jsonFile(GATEWAY_URL, "fake-bot-token") },
  ]);
  bot(l, "codex", [
    { ".codex/config.toml": renderCodexToml({ executor: { url: EXECUTOR_URL, headers: headers(OLD) } }, []) },
    { ".codex/config.toml": "" },
  ]);
  bot(l, "fresh", [{ ".mcp.json": jsonFile(GATEWAY_URL, "fake-bot-token") }]);
  mkdirSync(path.join(l.root, "nogit"));
  const worktree = path.join(l.root, "wt");
  mkdirSync(path.join(worktree, ".pi"), { recursive: true });
  writeFileSync(path.join(worktree, ".pi", "mcp.json"), jsonFile(EXECUTOR_URL, OLD));
  writeFileSync(l.envFile, `EXECUTOR_TOKEN=${OLD}\n`);
  const slugs = ["atlas", "codex", "fresh", "nogit"];
  const found = copies(l, { slugs, worktrees: [worktree] });
  const all = { found: true, inUse: false, bots: ["atlas", "codex"], worktrees: 1, env: true };
  assert.deepEqual(await found.view(), all);
  // Once the owner says they revoked it, it is said no more, after a restart too. Never the token on disk.
  await found.revoked();
  assert.equal((await copies(l, { slugs, worktrees: [worktree] }).view()).found, false);
  assert.doesNotMatch(readFileSync(path.join(l.keysDir, "executor-copies.json"), "utf8"), /fake/);
});

test("a copy of the token in use is said to be, and can't be marked revoked until it is replaced", async (t) => {
  const l = folder(t);
  bot(l, "atlas", [{ ".mcp.json": jsonFile(EXECUTOR_URL, NOW) }]);
  writeFileSync(l.envFile, `EXECUTOR_TOKEN=${NOW}\n`);
  let token = NOW;
  const found = copies(l, { slugs: ["atlas"], inUse: () => token });
  assert.deepEqual(await found.view(), { found: true, inUse: true, bots: ["atlas"], worktrees: 0, env: false });
  await found.revoked();
  assert.equal((await found.view()).inUse, true);
  token = "another-fake-token-0000000000003";
  assert.deepEqual(await found.view(), { found: true, inUse: false, bots: ["atlas"], worktrees: 0, env: true });
  await found.revoked();
  assert.equal((await found.view()).found, false);
});

const bwrap = bwrapStatus();
test("with bots isolated the history is read in the bot's sandbox", { skip: !bwrap.ok }, async (t) => {
  const l = folder(t);
  bot(l, "atlas", [{ ".mcp.json": jsonFile(EXECUTOR_URL, OLD) }, { ".mcp.json": "{}" }]);
  useBotGitSandbox({ isolated: () => true, bwrap: () => findBwrap() });
  t.after(() => useBotGitSandbox(null));
  assert.deepEqual((await copies(l, { slugs: ["atlas"] }).view()).bots, ["atlas"]);
});

test("(#306) each organization's Executor token in use counts as in use", async (t) => {
  const l = folder(t);
  bot(l, "atlas", [{ ".mcp.json": jsonFile(EXECUTOR_URL, NOW) }]);
  const found = copies(l, { slugs: ["atlas"], inUse: () => ["company-fake-token-00000000000001", NOW] });
  assert.equal((await found.view()).inUse, true);
  await found.revoked();
  assert.equal((await found.view()).inUse, true, "a token an organization uses isn't marked revoked");
});
