// a bot owns its folder and can put links in it. The gateway writes there too (bot.json, its
// memory, its favicon, its harness configs), and none of those writes may land outside the folder.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { mergeJsonFile, readAdopted, registerAdopted } from "./adopted-bots.mts";
import { ensureBotFavicon, renderBotAvatar } from "./bot-avatar.mts";
import {
  createFileOnce,
  removeInside,
  replaceFile,
  replaceFileSync,
  swappableLink,
  unreadableFolder,
  writeInside,
  writeUserFile,
} from "./safe-write.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { revisionOf, saveMemoryFile } from "./memory.mts";

const UNTOUCHED = "not the gateway's file\n";

/** A bots folder with one bot, and a folder outside it holding a file the bot must not get written. */
async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "safe-write-"));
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
  await saveMemoryFile({
    botDir: bot,
    sharedFile,
    scope: "bot",
    text: "planted",
    expectedRevision: revisionOf(UNTOUCHED),
  }).catch(() => {});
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
  await mergeJsonFile(
    path.join(bot, ".mcp.json"),
    { "mcpServers.bot": { url: "http://127.0.0.1/mcp/bot" } },
    { path: ".mcp.json", mode: "created" },
  ).catch(() => {});
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
  assert.equal(existsSync(path.join(bot, ".mcp.json.tmp")), true, "the planted link is left alone");
});

test("an adopted project's merged config is never written into a folder its link points to", async (t) => {
  const { bot, outside } = await setup(t);
  await symlink(outside, path.join(bot, ".claude"));
  const write = mergeJsonFile(
    path.join(bot, ".claude", "settings.local.json"),
    { enableAllProjectMcpServers: true },
    { path: ".claude/settings.local.json", mode: "created" },
    bot,
  );
  await assert.rejects(write, { code: "EUNSAFEPATH" });
  assert.equal(existsSync(path.join(outside, "settings.local.json")), false);
});

test("writeInside makes the missing folders, replaces the file whole and keeps its mode", async (t) => {
  const { bot } = await setup(t);
  const file = path.join(bot, ".codex", "config.toml");
  await writeInside(bot, file, "first\n", 0o600);
  await writeInside(bot, file, "second\n");
  assert.equal(await readFile(file, "utf8"), "second\n");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("writeInside refuses a link at the file, a linked folder and a path outside the root", async (t) => {
  const { bot, outside, target } = await setup(t);
  await symlink(target, path.join(bot, "AGENTS.md"));
  await assert.rejects(writeInside(bot, path.join(bot, "AGENTS.md"), "x"), { code: "EUNSAFEPATH" });
  await symlink(outside, path.join(bot, "memory"));
  await assert.rejects(writeInside(bot, path.join(bot, "memory", "MEMORY.md"), "x"), { code: "EUNSAFEPATH" });
  await assert.rejects(writeInside(bot, path.join(bot, "..", "escape.txt"), "x"), { code: "EUNSAFEPATH" });
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
  assert.equal(existsSync(path.join(outside, "MEMORY.md")), false);
});

test("writeInside refuses a root the bot swapped for a link", async (t) => {
  const { bot, outside } = await setup(t);
  await rm(bot, { recursive: true });
  await mkdir(path.join(outside, ".bot"), { recursive: true });
  await symlink(outside, bot);
  await assert.rejects(writeInside(bot, path.join(bot, ".bot", "bot.json"), "{}"), { code: "EUNSAFEPATH" });
  assert.equal(existsSync(path.join(outside, ".bot", "bot.json")), false);
});

test("(#306) a write into a bot's folder never makes the folder again once the bot is gone", async (t) => {
  const { bot } = await setup(t);
  // Deleted (or taken back by a profile move's Undo) while a writer that read the roster earlier was still on its way.
  await rm(bot, { recursive: true });
  await assert.rejects(writeInside(bot, path.join(bot, ".bot", "avatar.svg"), "<svg/>"), { code: "ENOENT" });
  await assert.rejects(ensureBotFavicon({ shape: "sphere", color: "teal", workspaceRoot: bot }), { code: "ENOENT" });
  assert.equal(existsSync(bot), false, "no ghost folder, which would read as a bot of the first organization");
  // Making a bot is the one write that may make its folder, and says so.
  await writeInside(bot, path.join(bot, ".bot", "bot.json"), "{}", undefined, { makeRoot: true });
  assert.equal(await readFile(path.join(bot, ".bot", "bot.json"), "utf8"), "{}");
});

test("writeInside still writes when the root sits under a linked folder", async (t) => {
  const { botsRoot, bot } = await setup(t);
  // Like macOS's /var -> /private/var, or a symlinked ~/code: a link above the root is the user's, not the bot's.
  const alias = path.join(path.dirname(botsRoot), "bots-alias");
  await symlink(botsRoot, alias);
  await writeInside(path.join(alias, "alpha"), path.join(alias, "alpha", ".bot", "note.md"), "kept\n");
  assert.equal(await readFile(path.join(bot, ".bot", "note.md"), "utf8"), "kept\n");
});

test("removeInside removes a link itself, never what it points to, and refuses a linked folder or root", async (t) => {
  const { botsRoot, bot, outside, target } = await setup(t);
  await symlink(target, path.join(bot, "AGENTS.md"));
  await symlink(outside, path.join(bot, ".claude"));
  await removeInside(bot, path.join(bot, "AGENTS.md"));
  assert.equal(existsSync(path.join(bot, "AGENTS.md")), false);
  await removeInside(bot, path.join(bot, ".claude"), "tree");
  assert.equal(existsSync(path.join(bot, ".claude")), false);
  await symlink(outside, path.join(bot, ".claude"));
  await assert.rejects(removeInside(bot, path.join(bot, ".claude", "target.txt")), { code: "EUNSAFEPATH" });
  const alias = path.join(botsRoot, "alias");
  await symlink(outside, alias);
  await assert.rejects(removeInside(alias, path.join(alias, "target.txt")), { code: "EUNSAFEPATH" });
  await assert.rejects(removeInside(bot, path.join(outside, "target.txt")), { code: "EUNSAFEPATH" });
  assert.equal(await readFile(target, "utf8"), UNTOUCHED);
  await removeInside(bot, path.join(bot, "missing", "file"));
});

test("removeInside removes an empty folder only, and a whole tree", async (t) => {
  const { bot } = await setup(t);
  await mkdir(path.join(bot, ".codex", "deep"), { recursive: true });
  await removeInside(bot, path.join(bot, ".codex"), "empty folder");
  assert.equal(existsSync(path.join(bot, ".codex", "deep")), true);
  await removeInside(bot, path.join(bot, ".codex"), "tree");
  assert.equal(existsSync(path.join(bot, ".codex")), false);
  await removeInside(bot, path.join(bot, ".codex"), "empty folder");
});

// The gateway's own files at fixed names in `.botapp` and KINBOT_HOME, which a bot can write: a link there is replaced.
test("replaceFile and replaceFileSync replace a link at the file, never write through it", async (t) => {
  const { bot: root, target } = await setup(t);
  for (const [name, write] of [
    ["async", (file: string) => replaceFile(file, "gateway's", 0o600)],
    ["sync", async (file: string) => replaceFileSync(file, "gateway's", 0o600)],
  ] as const) {
    const file = path.join(root, `${name}.json`);
    await symlink(target, file);
    await write(file);
    assert.equal(await readFile(target, "utf8"), UNTOUCHED, name);
    assert.equal(await readFile(file, "utf8"), "gateway's", name);
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600, name);
  }
});

test("a user's file (.env, t3-token) linked by a dotfiles tool is written through while bots aren't isolated, replaced while they are", async (t) => {
  const { bot: root, target } = await setup(t);
  const file = path.join(root, ".env");
  await symlink(target, file);
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  await writeUserFile(file, "PORT=1\n", { isolated: false, warn });
  assert.ok((await lstat(file)).isSymbolicLink(), "the link stays");
  assert.equal(await readFile(target, "utf8"), "PORT=1\n");
  assert.deepEqual(warnings, []);
  await writeUserFile(file, "PORT=2\n", { isolated: true, warn });
  assert.ok(!(await lstat(file)).isSymbolicLink(), "a link that may be a bot's is replaced");
  assert.equal(await readFile(target, "utf8"), "PORT=1\n", "and never written through");
  assert.equal(await readFile(file, "utf8"), "PORT=2\n");
  assert.equal(warnings.length, 1);
});

test("swappableLink finds a link (or a file) a bot could swap on the way, in a folder the user can write", async (t) => {
  const { outside } = await setup(t);
  const real = path.join(outside, "real", "deep");
  await mkdir(real, { recursive: true });
  assert.equal(swappableLink(real), null);
  assert.equal(swappableLink(path.join(real, "not-made", "yet")), null);
  const link = path.join(outside, "link");
  await symlink(path.join(outside, "real"), link);
  assert.equal(swappableLink(path.join(link, "deep")), link);
});

test("createFileOnce makes a file only where nothing is, a dangling link included", async (t) => {
  const { bot: root, outside } = await setup(t);
  const file = path.join(root, "shared-memory.md");
  await symlink(path.join(outside, "made-by-the-gateway"), file);
  assert.equal(await createFileOnce(file, "# Shared"), false);
  assert.ok(!existsSync(path.join(outside, "made-by-the-gateway")));
  const fresh = path.join(root, "fresh.md");
  assert.equal(await createFileOnce(fresh, "# Shared"), true);
  assert.equal(await createFileOnce(fresh, "again"), false);
  assert.equal(await readFile(fresh, "utf8"), "# Shared");
});

test("the adopted-projects list replaces a link a bot put at adopted.json", async (t) => {
  const { botsRoot, outside } = await setup(t);
  const decoy = path.join(outside, "decoy.json");
  const empty = '{"version":1,"bots":[]}';
  await writeFile(decoy, empty);
  await mkdir(path.join(botsRoot, ".botapp"), { recursive: true });
  await symlink(decoy, path.join(botsRoot, ".botapp", "adopted.json"));
  const entry = {
    slug: "site",
    path: path.join(outside, "site"),
    environmentId: "local",
    projectId: "p",
    adoptedAt: "2026-01-01T00:00:00Z",
    git: null,
    files: [],
    createdDirs: [],
  };
  await registerAdopted(botsRoot, entry as unknown as Parameters<typeof registerAdopted>[1]);
  assert.equal(await readFile(decoy, "utf8"), empty);
  assert.equal((await readAdopted(botsRoot)).length, 1);
});

// a project folder the gateway can't read is refused on its own; any other error is a bug and must not be taken for that.
test("unreadableFolder names a folder's access error, and throws every other error", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kb-unreadable-"));
  try {
    await mkdir(path.join(root, "open", "project"), { recursive: true });
    await writeFile(path.join(root, "file"), "");
    assert.equal(await unreadableFolder(path.join(root, "open", "project")), null);
    assert.equal(
      await unreadableFolder(path.join(root, "missing", "project")),
      null,
      "a missing folder is judged by the path it would have",
    );
    // Windows says such a path isn't there.
    const behindFile = process.platform === "win32" ? null : "ENOTDIR";
    assert.equal(await unreadableFolder(path.join(root, "file", "project")), behindFile);
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await mkdir(path.join(root, "locked", "project"), { recursive: true });
      chmodSync(path.join(root, "locked"), 0);
      try {
        assert.match((await unreadableFolder(path.join(root, "locked", "project"))) ?? "", /^E(ACCES|PERM)$/);
      } finally {
        chmodSync(path.join(root, "locked"), 0o755);
      }
    }
    await assert.rejects(
      unreadableFolder("bad\0path"),
      (error: NodeJS.ErrnoException) => error.code === "ERR_INVALID_ARG_VALUE" || error instanceof TypeError,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
