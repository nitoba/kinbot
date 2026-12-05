// fork: a bot owns its folder and can put links in it. The gateway writes there too (bot.json, its
// memory, its favicon, its harness configs), and none of those writes may land outside the folder.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { mergeJsonFile } from "./adopted-bots.mts";
import { ensureBotFavicon, renderBotAvatar } from "./bot-avatar.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { revisionOf, saveMemoryFile } from "./memory.mts";

const UNTOUCHED = "not the gateway's file\n";

/** A bots folder with one bot, and a folder outside it holding a file the bot must not get written. */
async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "fork-safe-write-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const botsRoot = path.join(root, "bots");
  const bot = path.join(botsRoot, "alpha");
  const outside = path.join(root, "outside");
  await mkdir(path.join(bot, ".bot"), { recursive: true });
  await mkdir(outside, { recursive: true });
  const meta = { name: "Alpha", shape: "sphere", color: "teal", createdAt: "2026-01-01T00:00:00Z" };
  await writeFile(path.join(bot, ".bot", "bot.json"), JSON.stringify(meta));
  const target = path.join(outside, "target.txt");
  await writeFile(target, UNTOUCHED);
  return { botsRoot, bot, outside, target, meta };
}

test("saving a bot never writes through the temp-file link it planted", async (t) => {
  const { botsRoot, bot, target } = await setup(t);
  await symlink(target, path.join(bot, ".bot", "bot.json.tmp"));
  const registry = createMainBotRegistry({ botsRoot });
  await registry.save("alpha", { label: "Renamed" }).catch(() => {});
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
});

test("saving a bot never writes into a folder its .bot link points to", async (t) => {
  const { botsRoot, bot, outside, meta } = await setup(t);
  await rm(path.join(bot, ".bot"), { recursive: true });
  await writeFile(path.join(outside, "bot.json"), JSON.stringify(meta));
  await symlink(outside, path.join(bot, ".bot"));
  const registry = createMainBotRegistry({ botsRoot });
  await registry.save("alpha", { label: "Renamed" }).catch(() => {});
  assert.equal(JSON.parse(await readFile(path.join(outside, "bot.json"), "utf8")).label, undefined);
});

test("saving the Memory tab never writes into a folder its memory link points to", async (t) => {
  const { botsRoot, bot, outside } = await setup(t);
  const outsideMemory = path.join(outside, "MEMORY.md");
  await writeFile(outsideMemory, UNTOUCHED);
  await symlink(outside, path.join(bot, "memory"));
  const sharedFile = path.join(botsRoot, ".botapp", "shared-memory.md");
  await saveMemoryFile({ botDir: bot, sharedFile, scope: "bot", text: "planted", expectedRevision: revisionOf(UNTOUCHED) }).catch(() => {});
  assert.equal(await readFile(outsideMemory, "utf8"), UNTOUCHED);
});

test("the favicon is never written through a link at its path", async (t) => {
  const { bot, target } = await setup(t);
  const look = { shape: "sphere", color: "teal" };
  const revision = createHash("sha256").update(renderBotAvatar(look)).digest("hex").slice(0, 12);
  await symlink(target, path.join(bot, ".bot", `avatar-${revision}.svg`));
  await ensureBotFavicon({ ...look, workspaceRoot: bot }).catch(() => {});
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
});

test("an adopted project's merged config is never written through a planted temp-file link", async (t) => {
  const { bot, target } = await setup(t);
  await symlink(target, path.join(bot, ".mcp.json.tmp"));
  await mergeJsonFile(path.join(bot, ".mcp.json"), { "mcpServers.bot": { url: "http://127.0.0.1/mcp/bot" } }, { path: ".mcp.json", mode: "created" }).catch(() => {});
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
  assert.equal(existsSync(path.join(bot, ".mcp.json.tmp")), true, "the planted link is left alone");
});
