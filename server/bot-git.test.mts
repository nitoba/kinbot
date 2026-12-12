import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { commitBotState, ensureBotGitRepo, hasCommits, isGitRepo, untrackToolFiles } from "./bot-git.mts";

test("ensureBotGitRepo initializes a Bot folder with a commit so T3 ThreadHandoff accepts it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bot-git-"));
  try {
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await writeFile(path.join(dir, ".bot", "bot.json"), JSON.stringify({ name: "Scout" }) + "\n");
    await writeFile(path.join(dir, "AGENTS.md"), "# Scout\n");

    const first = await ensureBotGitRepo(dir);
    assert.equal(first.initialized, true);
    assert.equal(first.committed, true);
    assert.equal(await isGitRepo(dir), true);
    assert.equal(await hasCommits(dir), true);

    // Calling again is a clean no-op.
    const second = await ensureBotGitRepo(dir);
    assert.equal(second.initialized, false);
    assert.equal(second.committed, false);

    // Editing memory and calling commitBotState commits only when dirty.
    assert.equal(await commitBotState(dir, "No-op"), false);
    await mkdir(path.join(dir, "memory"), { recursive: true });
    await writeFile(path.join(dir, "memory", "MEMORY.md"), "- Remembered fact\n");
    assert.equal(await commitBotState(dir, "Update memory"), true);
    assert.equal(await commitBotState(dir, "Clean now"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// (#101) The reviewer's probe. Before the fix, the first commit took `.mcp.json` (with Executor's own token, before
// #101) and every handoff committed it again, so a T3 worktree checked it out and its history kept the token.
test("a Bot's tool config never goes into its repository, and a repository that had it stops tracking it", async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = await mkdtemp(path.join(tmpdir(), "bot-git-tools-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  try {
    const tools = {
      ".mcp.json": '{"mcpServers":{"executor":{"headers":{"Authorization":"Bearer TOKEN"}}}}\n',
      ".codex/config.toml": "x = 'TOKEN'\n",
      ".pi/mcp.json": "{}\n",
    };
    for (const [file, text] of Object.entries(tools)) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), text);
    }
    await writeFile(path.join(dir, "AGENTS.md"), "# Scout\n");
    // A repository made by an earlier version: the tool files tracked.
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "earlier");
    assert.equal(await untrackToolFiles(dir), true);
    assert.equal(git("ls-files", ...Object.keys(tools)), "", "out of the index");
    assert.equal(git("ls-tree", "-r", "--name-only", "HEAD").includes(".mcp.json"), false, "out of the last commit");
    assert.equal(
      await readFile(path.join(dir, ".mcp.json"), "utf8"),
      tools[".mcp.json"],
      "the file stays in the folder",
    );
    assert.match(await readFile(path.join(dir, ".gitignore"), "utf8"), /^\/\.mcp\.json$/m);
    // (#78) A Mac bot's package caches live in its folder, never in its history.
    assert.match(await readFile(path.join(dir, ".gitignore"), "utf8"), /^\.bot\/cache\/$/m);
    assert.equal(await untrackToolFiles(dir), false, "once");
    await writeFile(path.join(dir, ".mcp.json"), '{"changed":"TOKEN2"}\n');
    assert.equal(await commitBotState(dir, "handoff"), false, "a handoff commits none of it");
    // A worktree of it (what T3 checks out for a worktree thread) holds none of the tokens.
    const tree = path.join(dir, "..", `${path.basename(dir)}-wt`);
    git("worktree", "add", "-q", tree);
    try {
      for (const file of Object.keys(tools)) assert.equal(existsSync(path.join(tree, file)), false, file);
    } finally {
      await rm(tree, { recursive: true, force: true });
    }
    // A new Bot: its first commit never takes them, even with no .gitignore yet.
    const fresh = await mkdtemp(path.join(tmpdir(), "bot-git-fresh-"));
    try {
      await writeFile(path.join(fresh, ".mcp.json"), tools[".mcp.json"]);
      await ensureBotGitRepo(fresh);
      const tracked = execFileSync("git", ["ls-tree", "-r", "--name-only", "HEAD"], { cwd: fresh, encoding: "utf8" });
      assert.equal(tracked.includes(".mcp.json"), false, tracked);
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
