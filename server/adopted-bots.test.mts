import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  archiveAdoptedData,
  createAdoptedData,
  excludePattern,
  excludePatterns,
  gitRepo,
  mergeJsonFile,
  planAdoption,
  readAdopted,
  registerAdopted,
  projectAgentsMd,
  stripManaged,
  undoAdoptionFiles,
  unregisterAdopted,
  withProjectAgents,
  writeExcludeBlock,
  type AdoptedBot,
} from "./adopted-bots.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { mergeManaged, renderAgentsMd, MANAGED_END } from "./bot-template.mts";

async function tempDir(t: TestContext, prefix: string) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      XDG_CONFIG_HOME: path.join(tmpdir(), "adopt-no-xdg"),
    },
  });
/** A repo with its own tracked CLAUDE.md, AGENTS.md and .gitignore, committed and clean. */
async function repo(t: TestContext) {
  const dir = await tempDir(t, "adopt-repo-");
  git(dir, "init", "-q");
  await writeFile(path.join(dir, "CLAUDE.md"), "# Repo rules for Claude\n");
  await writeFile(path.join(dir, "AGENTS.md"), "# Repo rules\nRun the tests before you push.\n");
  await writeFile(path.join(dir, ".gitignore"), "node_modules/\n");
  await writeFile(path.join(dir, "index.js"), "console.log(1)\n");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  return dir;
}
const status = (dir: string) => git(dir, "status", "--porcelain", "--untracked-files=all", "--ignored=no");

function entryFor(dir: string, slug: string, extra: Partial<AdoptedBot> = {}): AdoptedBot {
  return {
    slug,
    path: dir,
    environmentId: "local",
    projectId: `project-${slug}`,
    adoptedAt: "2026-01-01T00:00:00Z",
    git: null,
    files: [],
    createdDirs: [],
    codexTrust: false,
    ...extra,
  };
}

test("discovery finds Bots registered outside BOTS_ROOT, with their data in .bot/", async (t) => {
  const botsRoot = await tempDir(t, "adopt-bots-");
  const project = await tempDir(t, "adopt-project-");
  await mkdir(path.join(botsRoot, "plain", ".bot"), { recursive: true });
  await writeFile(
    path.join(botsRoot, "plain", ".bot", "bot.json"),
    JSON.stringify({ name: "Plain", createdAt: "2026-01-01T00:00:00Z" }),
  );
  // a folder in BOTS_ROOT that collides with an adopted slug keeps the name, and the entry is ignored (main-bot.test.mts).
  await mkdir(path.join(project, ".bot"), { recursive: true });
  await writeFile(
    path.join(project, ".bot", "bot.json"),
    JSON.stringify({ name: "Repo Bot", createdAt: "2026-01-02T00:00:00Z" }),
  );
  await registerAdopted(botsRoot, entryFor(project, "repo", { environmentId: "local" }));
  const registry = createMainBotRegistry({ botsRoot });
  const bots = await registry.list();
  assert.deepEqual(
    bots.map((bot) => [bot.slug, bot.name, bot.adopted]),
    [
      ["plain", "Plain", false],
      ["repo", "Repo Bot", true],
    ],
  );
  const adopted = bots.find((bot) => bot.slug === "repo")!;
  assert.equal(adopted.workspaceRoot, project);
  assert.equal(adopted.dataDir, path.join(project, ".bot"));
  assert.equal(adopted.environmentId, "local");
  assert.equal(bots.find((bot) => bot.slug === "plain")!.dataDir, path.join(botsRoot, "plain"));

  // Saving writes the adopted Bot's own bot.json, without the fields discovery works out.
  await registry.save("repo", {
    label: "Keeps the repo tidy",
    adopted: false,
    workspaceRoot: "/elsewhere",
    dataDir: "/x",
  });
  const saved = JSON.parse(await readFile(path.join(project, ".bot", "bot.json"), "utf8"));
  assert.equal(saved.label, "Keeps the repo tidy");
  for (const key of ["adopted", "workspaceRoot", "dataDir", "environmentId", "slug"])
    assert.equal(key in saved, false, key);
  assert.equal(existsSync(path.join(botsRoot, "repo")), false, "saving an adopted Bot makes no folder in BOTS_ROOT");

  // Deleting never moves the user's project to the trash; release is the way out.
  await assert.rejects(registry.remove("repo"), /Turn it back into a plain project/);
  assert.equal(existsSync(project), true);
  await assert.rejects(
    registry.release("plain", async () => {}),
    /Only a Bot made from a project/,
  );
  const after = await registry.release("repo", async () => {
    await unregisterAdopted(botsRoot, "repo");
  });
  assert.deepEqual(
    after.map((bot) => bot.slug),
    ["plain"],
  );
  assert.deepEqual(await readAdopted(botsRoot), []);
});

test("the main Bot must hand over before it turns back into a plain project", async (t) => {
  const botsRoot = await tempDir(t, "adopt-bots-");
  const project = await tempDir(t, "adopt-project-");
  await mkdir(path.join(botsRoot, "plain", ".bot"), { recursive: true });
  await writeFile(
    path.join(botsRoot, "plain", ".bot", "bot.json"),
    JSON.stringify({ name: "Plain", createdAt: "2026-01-02T00:00:00Z" }),
  );
  await mkdir(path.join(project, ".bot"), { recursive: true });
  await writeFile(
    path.join(project, ".bot", "bot.json"),
    JSON.stringify({ name: "Repo", createdAt: "2026-01-01T00:00:00Z" }),
  );
  await registerAdopted(botsRoot, entryFor(project, "repo"));
  const registry = createMainBotRegistry({ botsRoot });
  assert.equal((await registry.list()).find((bot) => bot.primary)!.slug, "repo");
  await assert.rejects(
    registry.release("repo", async () => {}),
    /Choose another main Bot first/,
  );
  await assert.rejects(registerAdopted(botsRoot, entryFor(project, "other")), /already a Bot/);
});

test("adoption keeps a git repo clean, never touches tracked files, and undo restores it byte for byte", async (t) => {
  const dir = await repo(t);
  const botsRoot = await tempDir(t, "adopt-bots-");
  // The user's own untracked Claude settings stay theirs: adoption only adds its keys.
  await mkdir(path.join(dir, ".claude"));
  // ...including a value adoption has to replace, which comes back on release.
  await writeFile(
    path.join(dir, ".claude", "settings.local.json"),
    JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, enableAllProjectMcpServers: false }),
  );
  const before = {
    status: status(dir),
    exclude: await readFile(path.join(dir, ".git", "info", "exclude"), "utf8"),
    tracked: git(dir, "ls-files", "-s"),
    head: git(dir, "rev-parse", "HEAD"),
  };
  assert.match(before.status, /\.claude\/settings\.local\.json/);

  const repoInfo = (await gitRepo(dir))!;
  assert.equal(repoInfo.prefix, "");
  const { files, createdDirs } = await planAdoption(dir, repoInfo);
  assert.deepEqual(Object.fromEntries(files.map((f) => [f.path, f.mode])), {
    "CLAUDE.local.md": "created",
    "AGENTS.override.md": "created",
    ".mcp.json": "created",
    ".claude/settings.local.json": "merged",
    ".codex/config.toml": "created",
    ".pi/mcp.json": "created",
  });
  assert.deepEqual(createdDirs, [".codex", ".pi"]);
  const entry = entryFor(dir, "repo-bot", { git: repoInfo, files, createdDirs });
  await writeExcludeBlock(dir, entry.slug, excludePatterns(entry));

  // What the gateway writes for an adopted Bot.
  await mkdir(path.join(dir, ".bot", "memory"), { recursive: true });
  await mkdir(path.join(dir, ".bot", "library"), { recursive: true });
  await writeFile(path.join(dir, ".bot", "bot.json"), '{"name":"Repo Bot"}\n');
  await writeFile(path.join(dir, ".bot", "memory", "MEMORY.md"), "# memory\n- remember me\n");
  await writeFile(path.join(dir, ".bot", "library", "report.html"), "<p>report</p>\n");
  await writeFile(path.join(dir, "CLAUDE.local.md"), "bot\n");
  await writeFile(path.join(dir, "AGENTS.override.md"), "bot\n");
  await mergeJsonFile(
    path.join(dir, ".mcp.json"),
    { "mcpServers.bot": { url: "http://127.0.0.1/mcp/bot" } },
    files.find((f) => f.path === ".mcp.json")!,
  );
  const claude = files.find((f) => f.path === ".claude/settings.local.json")!;
  await mergeJsonFile(path.join(dir, ".claude", "settings.local.json"), { enableAllProjectMcpServers: true }, claude);
  assert.deepEqual(claude.keys, []);
  assert.deepEqual(claude.originals, { enableAllProjectMcpServers: false });
  await mergeJsonFile(path.join(dir, ".claude", "settings.local.json"), { enableAllProjectMcpServers: true }, claude);
  assert.deepEqual(
    claude.originals,
    { enableAllProjectMcpServers: false },
    "a rewrite keeps the original, not its own value",
  );
  assert.equal(
    JSON.parse(await readFile(path.join(dir, ".claude", "settings.local.json"), "utf8")).enableAllProjectMcpServers,
    true,
  );
  await mkdir(path.join(dir, ".codex"));
  await writeFile(path.join(dir, ".codex", "config.toml"), "[mcp_servers.bot]\n");
  await mergeJsonFile(
    path.join(dir, ".pi", "mcp.json"),
    { "mcpServers.bot": { url: "x" } },
    files.find((f) => f.path === ".pi/mcp.json")!,
  );

  assert.equal(status(dir), "", "git status stays clean while the folder is a Bot");
  assert.equal(git(dir, "ls-files", "-s"), before.tracked);
  assert.equal(await readFile(path.join(dir, "CLAUDE.md"), "utf8"), "# Repo rules for Claude\n");
  assert.equal(await readFile(path.join(dir, "AGENTS.md"), "utf8"), "# Repo rules\nRun the tests before you push.\n");
  assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), "node_modules/\n");

  await undoAdoptionFiles(entry);
  const archive = await archiveAdoptedData(botsRoot, entry, 1);
  assert.equal(archive, path.join(botsRoot, ".botapp", "adopted-archive", "repo-bot-1"));
  assert.equal(await readFile(path.join(archive!, "memory", "MEMORY.md"), "utf8"), "# memory\n- remember me\n");
  assert.equal(await readFile(path.join(archive!, "library", "report.html"), "utf8"), "<p>report</p>\n");
  assert.equal(JSON.parse(await readFile(path.join(archive!, "adopted-from.json"), "utf8")).path, dir);
  for (const gone of [".bot", "CLAUDE.local.md", "AGENTS.override.md", ".mcp.json", ".codex", ".pi"])
    assert.equal(existsSync(path.join(dir, gone)), false, gone);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, ".claude", "settings.local.json"), "utf8")), {
    permissions: { allow: ["Bash(ls)"] },
    enableAllProjectMcpServers: false,
  });
  assert.equal(await readFile(path.join(dir, ".git", "info", "exclude"), "utf8"), before.exclude);
  assert.equal(status(dir), before.status);
  assert.equal(git(dir, "rev-parse", "HEAD"), before.head);
});

test("a project inside a repo excludes its own paths; tracked files are refused or skipped, never written", async (t) => {
  const dir = await repo(t);
  const sub = path.join(dir, "packages", "app");
  await mkdir(sub, { recursive: true });
  await writeFile(path.join(sub, ".mcp.json"), '{"mcpServers":{}}\n');
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "mcp");
  const info = (await gitRepo(sub))!;
  assert.equal(info.prefix, "packages/app");
  const { files } = await planAdoption(sub, info);
  assert.equal(files.find((f) => f.path === ".mcp.json")!.mode, "skipped");
  const patterns = excludePatterns(entryFor(sub, "app", { git: info, files }));
  assert.ok(patterns.includes("/packages/app/.bot/"));
  assert.ok(patterns.includes("/packages/app/CLAUDE.local.md"));
  assert.ok(patterns.includes("/packages/app/.claude/.settings.local.json.*.tmp"), "nor what is written beside one");
  assert.ok(!patterns.some((p) => p.endsWith(".mcp.json")), "a tracked file is not hidden from git");

  await writeFile(path.join(dir, "CLAUDE.local.md"), "tracked by this repo\n");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "local");
  await assert.rejects(planAdoption(dir, (await gitRepo(dir))!), /tracks CLAUDE\.local\.md/);
  await mkdir(path.join(sub, ".bot"));
  await assert.rejects(planAdoption(sub, info), /already has a \.bot folder/);
});

test("a folder outside git needs no exclude lines", async (t) => {
  const dir = await tempDir(t, "adopt-plain-");
  assert.equal(await gitRepo(dir), null);
  const { files } = await planAdoption(dir, null);
  assert.deepEqual(excludePatterns(entryFor(dir, "plain", { files })), []);
});

test("exclude patterns are anchored and escape what git would read as a pattern", () => {
  assert.equal(excludePattern("", ".bot/"), "/.bot/");
  assert.equal(excludePattern("my [app]", "CLAUDE.local.md"), "/my \\[app\\]/CLAUDE.local.md");
  assert.equal(excludePattern("#x*?!", "a"), "/\\#x\\*\\?\\!/a");
});

test("the exclude block is replaced in place and removed without touching other lines", async (t) => {
  const dir = await repo(t);
  const file = path.join(dir, ".git", "info", "exclude");
  await writeFile(file, "# git ls-files --others --exclude-from=.git/info/exclude\n*.swp");
  await writeExcludeBlock(dir, "a", ["/.bot/"]);
  await writeExcludeBlock(dir, "a", ["/.bot/", "/CLAUDE.local.md"]);
  const text = await readFile(file, "utf8");
  assert.equal(text.match(/kinbot:a:start/g)!.length, 1);
  assert.match(text, /\*\.swp\n# kinbot:a:start[^\n]*\n\/\.bot\/\n\/CLAUDE\.local\.md\n# kinbot:a:end\n$/);
  const { removeExcludeBlock } = await import("./adopted-bots.mts");
  await removeExcludeBlock(dir, "a");
  assert.equal(await readFile(file, "utf8"), "# git ls-files --others --exclude-from=.git/info/exclude\n*.swp\n");
});

test("git status never sees a file being written, in a project from before that line too", async (t) => {
  const dir = await repo(t);
  const info = (await gitRepo(dir))!;
  const { files } = await planAdoption(dir, info);
  const entry = entryFor(dir, "a", { git: info, files });
  const patterns = excludePatterns(entry);
  const file = path.join(dir, ".git", "info", "exclude");
  const refresh = () => writeExcludeBlock(dir, "a", patterns, { only: true });
  await refresh();
  assert.doesNotMatch(await readFile(file, "utf8").catch(() => ""), /kinbot:a/, "one the person took out stays out");
  await writeExcludeBlock(
    dir,
    "a",
    patterns.filter((one) => !one.endsWith(".tmp")),
  );
  await refresh();
  const text = await readFile(file, "utf8");
  await refresh();
  assert.equal(await readFile(file, "utf8"), text);
  await mkdir(path.join(dir, ".claude"), { recursive: true });
  for (const name of [".claude/.settings.local.json", ".CLAUDE.local.md", "..mcp.json"])
    await writeFile(path.join(dir, `${name}.5f0c.tmp`), "x");
  assert.equal(git(dir, "status", "--porcelain").toString().trim(), "");
});

// planAdoption refuses a .bot already there, but one planted before the first files are written (or a
// .bot/memory link) must not carry those writes out of the project.
test("an adopted bot's first files are never written through a planted .bot or .bot/memory link", async (t) => {
  const dir = await tempDir(t, "adopt-data-");
  const outside = await tempDir(t, "adopt-outside-");
  for (const at of [path.join(dir, ".bot"), path.join(dir, ".bot", "memory")]) {
    await mkdir(path.dirname(at), { recursive: true });
    await symlink(outside, at);
    await assert.rejects(createAdoptedData(dir, "App Keeper"), { code: "EUNSAFEPATH" });
    for (const file of ["MEMORY.md", "log.md", "memory", "library"])
      assert.equal(existsSync(path.join(outside, file)), false, `${at}: ${file}`);
    await rm(path.join(dir, ".bot"), { recursive: true });
  }
});

// The exclude file is inside the project's git folder, which a Bot can write; a link there must not steer the write.
test("the exclude block is never written through a link at the exclude file or its folder", async (t) => {
  const dir = await repo(t);
  const outside = await tempDir(t, "adopt-outside-");
  const target = path.join(outside, "target.txt");
  await writeFile(target, "not git's file\n");
  const exclude = path.join(dir, ".git", "info", "exclude");
  await rm(exclude, { force: true });
  await symlink(target, exclude);
  await assert.rejects(writeExcludeBlock(dir, "a", ["/.bot/"]), { code: "EUNSAFEPATH" });
  assert.equal(await readFile(target, "utf8"), "not git's file\n");
  await rm(path.join(dir, ".git", "info"), { recursive: true });
  await symlink(outside, path.join(dir, ".git", "info"));
  await assert.rejects(writeExcludeBlock(dir, "a", ["/.bot/"]), { code: "EUNSAFEPATH" });
  assert.equal(await readFile(target, "utf8"), "not git's file\n");
  assert.equal(existsSync(path.join(outside, "exclude")), false);
});

// a Bot can rewrite the project's `.git` file to point at any git folder, so that pointer is never where the
// exclude block is written or removed.
test("the exclude block never goes into a git folder a .git file points to", async (t) => {
  const outside = await tempDir(t, "adopt-outside-");
  const dir = path.join(await tempDir(t, "adopt-separate-"), "project");
  git(outside, "init", "-q", "--separate-git-dir", path.join(outside, "gitdir"), dir);
  const exclude = path.join(outside, "gitdir", "info", "exclude");
  const before = await readFile(exclude, "utf8");
  const info = (await gitRepo(dir))!;
  assert.ok(info, "still a git repo");
  const entry = entryFor(dir, "a", { git: info, files: [] });
  await writeExcludeBlock(dir, "a", ["/.bot/"]);
  assert.equal(await readFile(exclude, "utf8"), before, "adoption wrote into the pointed-to git folder");
  // A .git file rewritten after adoption to name another git folder: release doesn't follow it there.
  await writeFile(exclude, `${before}# kinbot:a:start (x)\n/.bot/\n# kinbot:a:end\n`);
  const planted = await readFile(exclude, "utf8");
  await undoAdoptionFiles(entry);
  assert.equal(await readFile(exclude, "utf8"), planted, "release wrote into the pointed-to git folder");
});

// a worktree adopted before the fix has its exclude file in its registry record, written by the gateway at
// adoption, before the Bot existed. Release takes the Bot's own block out of it and leaves the rest.
test("releasing a worktree adopted before the fix removes its block from the recorded exclude file", async (t) => {
  const outside = await tempDir(t, "adopt-legacy-");
  const dir = path.join(await tempDir(t, "adopt-legacy-wt-"), "project");
  git(outside, "init", "-q", "--separate-git-dir", path.join(outside, "gitdir"), dir);
  const exclude = path.join(outside, "gitdir", "info", "exclude");
  const before = await readFile(exclude, "utf8");
  await writeFile(
    exclude,
    `${before}# kinbot:a:start (added when this folder became a Bot; removed when it stops being one)\n/.bot/\n# kinbot:a:end\n`,
  );
  const botsRoot = await tempDir(t, "adopt-legacy-root-");
  await mkdir(path.join(botsRoot, ".botapp"), { recursive: true });
  await writeFile(
    path.join(botsRoot, ".botapp", "adopted.json"),
    JSON.stringify({ bots: [{ ...entryFor(dir, "a", { files: [] }), git: { exclude, prefix: "" } }] }),
  );
  const [legacy] = await readAdopted(botsRoot);
  await undoAdoptionFiles(legacy);
  assert.equal(
    await readFile(exclude, "utf8"),
    before,
    "the old block stays and keeps the files hidden from git status",
  );
});

// a project in a repo's subfolder has no .git of its own; the repo's .git folder above it is the user's.
test("a project in a repo's subfolder still gets its exclude block, unless it holds a .git file", async (t) => {
  const dir = await repo(t);
  const sub = path.join(dir, "packages", "app");
  await mkdir(sub, { recursive: true });
  const exclude = path.join(dir, ".git", "info", "exclude");
  const before = await readFile(exclude, "utf8");
  await writeExcludeBlock(sub, "app", ["/packages/app/.bot/"]);
  assert.match(await readFile(exclude, "utf8"), /kinbot:app:start[^\n]*\n\/packages\/app\/\.bot\/\n/);
  await undoAdoptionFiles(entryFor(sub, "app", { git: { prefix: "packages/app" } }));
  assert.equal(await readFile(exclude, "utf8"), before);
  await writeFile(path.join(sub, ".git"), "gitdir: /elsewhere\n");
  await writeExcludeBlock(sub, "app", ["/.bot/"]);
  assert.equal(await readFile(exclude, "utf8"), before, "a .git file is a repo of its own");
});

// Release deletes the files adoption created; a link the Bot planted on the way must not carry that delete out.
test("release never deletes through a linked folder or a project swapped for a link", async (t) => {
  const dir = await tempDir(t, "adopt-release-");
  const outside = await tempDir(t, "adopt-outside-");
  await mkdir(path.join(outside, ".codex"));
  await writeFile(path.join(outside, "settings.local.json"), "not the Bot's\n");
  await writeFile(path.join(outside, "CLAUDE.local.md"), "not the Bot's\n");
  await symlink(outside, path.join(dir, ".claude"));
  const files = [{ path: ".claude/settings.local.json", mode: "created" as const }];
  const linked = await undoAdoptionFiles(entryFor(dir, "a", { files })).then(
    () => "done",
    (error) => error.code,
  );
  assert.equal(existsSync(path.join(outside, "settings.local.json")), true, "deleted through .claude");
  assert.equal(linked, "EUNSAFEPATH");

  const project = path.join(dir, "swapped");
  await symlink(outside, project);
  const swapped = entryFor(project, "b", {
    files: [{ path: "CLAUDE.local.md", mode: "created" }],
    createdDirs: [".codex"],
  });
  const result = await undoAdoptionFiles(swapped).then(
    () => "done",
    (error) => error.code,
  );
  assert.equal(existsSync(path.join(outside, "CLAUDE.local.md")), true, "deleted through the swapped project");
  assert.equal(existsSync(path.join(outside, ".codex")), true, "removed a folder through the swapped project");
  assert.equal(result, "EUNSAFEPATH");
});

test("release archives a .bot link as nothing and never writes or moves through it", async (t) => {
  const botsRoot = await tempDir(t, "adopt-bots-");
  const dir = await tempDir(t, "adopt-release-");
  const outside = await tempDir(t, "adopt-outside-");
  await writeFile(path.join(outside, "MEMORY.md"), "someone else's\n");
  await symlink(outside, path.join(dir, ".bot"));
  await archiveAdoptedData(botsRoot, entryFor(dir, "a"), 1).catch(() => null);
  assert.equal(existsSync(path.join(outside, "adopted-from.json")), false, "wrote through the .bot link");
  assert.equal(await readFile(path.join(outside, "MEMORY.md"), "utf8"), "someone else's\n");
  assert.equal(existsSync(path.join(dir, ".bot")), false, "the planted link is gone");

  // A project swapped for a link: its .bot is another folder's, and is never moved out.
  await mkdir(path.join(outside, ".bot"));
  const project = path.join(dir, "swapped");
  await symlink(outside, project);
  const archived = await archiveAdoptedData(botsRoot, entryFor(project, "b"), 2).then(
    () => "done",
    (error) => error.code,
  );
  assert.equal(existsSync(path.join(outside, ".bot")), true, "moved another folder's .bot");
  assert.equal(archived, "EUNSAFEPATH");
});

test("merged instruction files give back the user's text exactly, and Codex's override carries the repo's AGENTS.md", () => {
  const block = renderAgentsMd({
    bot: { name: "Repo Bot", slug: "repo-bot", adopted: true, workspaceRoot: "/work/repo" },
    settings: {},
    botsRoot: "/bots",
  });
  for (const own of ["", "my notes\n", "# Mine\n\nline\n"])
    assert.equal(stripManaged(mergeManaged(own, block)), own || "");
  assert.equal(stripManaged(mergeManaged("", block)), "");
  const override = withProjectAgents(block, "# Repo rules\nRun the tests before you push.");
  assert.match(
    override,
    /## This project's own instructions[\s\S]*Run the tests before you push\.\n<!-- bot:managed:end -->/,
  );
  assert.ok(override.endsWith(`${MANAGED_END}\n`));
  assert.equal(withProjectAgents(block, ""), block);
});

test("project instructions may be missing, but other read failures propagate", async (t) => {
  const dir = await tempDir(t, "adopt-project-instructions-");
  assert.equal(await projectAgentsMd(dir), "");
  await mkdir(path.join(dir, "AGENTS.md"));
  await assert.rejects(() => projectAgentsMd(dir), { code: "EISDIR" });
});

test("an adopted Bot is told where its folder, memory, library and the other Bots are", () => {
  const text = renderAgentsMd({
    bot: { name: "Repo Bot", slug: "repo-bot", adopted: true, workspaceRoot: "/work/repo" },
    settings: { userName: "Sam" },
    botsRoot: "/bots",
  });
  assert.match(text, /Your folder is Sam's project at \/work\/repo/);
  assert.match(text, /`\.bot\/memory\/MEMORY\.md`/);
  assert.match(text, /`\.bot\/memory\/log\.md`/);
  assert.match(text, /under `\.bot\/library\/`/);
  assert.match(text, /never add them to `\.gitignore`/);
  assert.match(text, /`\/bots\/\.botapp\/adopted\.json`/);
  assert.doesNotMatch(text, /\/bots\/repo-bot/);
  const plain = renderAgentsMd({ bot: { name: "Plain", slug: "plain" }, settings: {}, botsRoot: "/bots" });
  assert.match(plain, /Your folder is this project \(\/bots\/plain\)/);
  assert.match(plain, /Your memory is `memory\/MEMORY\.md`/);
  assert.match(plain, /The other Bots live next to you: each folder in `\/bots`/);
});

// Executor taken away (Disconnect) must not stay in an adopted bot's files with its token.
test("an undefined value takes a key an adoption wrote out of a merged or created file, and gives back the user's own", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "adopted-unset-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, ".mcp.json");
  // Merged: the user's file had its own `executor` server, and adoption replaced it.
  await writeFile(
    file,
    JSON.stringify({
      mcpServers: { executor: { url: "https://mine.test/mcp" }, other: { url: "https://other.test/mcp" } },
    }),
  );
  const merged = { path: ".mcp.json", mode: "merged" as const, keys: [] as string[] };
  await mergeJsonFile(
    file,
    {
      "mcpServers.executor": { url: "https://cloud.test/mcp", headers: { Authorization: "Bearer TOKEN" } },
      "mcpServers.bot": { url: "http://x/mcp/bot" },
    },
    merged,
  );
  assert.match(await readFile(file, "utf8"), /TOKEN/);
  await mergeJsonFile(
    file,
    { "mcpServers.executor": undefined, "mcpServers.bot": { url: "http://x/mcp/bot" } },
    merged,
  );
  const after = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(after.mcpServers.executor, { url: "https://mine.test/mcp" }, "the user's own server is back");
  assert.doesNotMatch(await readFile(file, "utf8"), /TOKEN/);
  assert.ok(after.mcpServers.other && after.mcpServers.bot);
  assert.equal(
    (merged as { originals?: unknown }).originals?.["mcpServers.executor" as never],
    undefined,
    "it is no longer an original",
  );
  // Merged, and adoption added the key itself: it is deleted and forgotten.
  const added = { path: ".mcp.json", mode: "merged" as const, keys: [] as string[] };
  const second = path.join(dir, "two.json");
  await writeFile(second, "{}");
  await mergeJsonFile(second, { "mcpServers.executor": { headers: { Authorization: "Bearer TOKEN" } } }, added);
  assert.deepEqual(added.keys, ["mcpServers.executor"]);
  await mergeJsonFile(second, { "mcpServers.executor": undefined }, added);
  assert.equal(JSON.parse(await readFile(second, "utf8")).mcpServers.executor, undefined);
  assert.deepEqual(added.keys, []);
  // Created: the file is Kinbot's, so the key just goes.
  const created = { path: ".pi/mcp.json", mode: "created" as const };
  const third = path.join(dir, "three.json");
  await mergeJsonFile(third, { "mcpServers.executor": { headers: { Authorization: "Bearer TOKEN" } } }, created);
  await mergeJsonFile(third, { "mcpServers.executor": undefined }, created);
  assert.doesNotMatch(await readFile(third, "utf8"), /TOKEN/);
  // A server the user had and adoption never touched stays as it is.
  const untouched = { path: ".mcp.json", mode: "merged" as const, keys: [] as string[] };
  await writeFile(second, JSON.stringify({ mcpServers: { executor: { url: "https://mine.test/mcp" } } }));
  await mergeJsonFile(second, { "mcpServers.executor": undefined }, untouched);
  assert.deepEqual(JSON.parse(await readFile(second, "utf8")).mcpServers.executor, { url: "https://mine.test/mcp" });
});
