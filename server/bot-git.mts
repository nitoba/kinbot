// Keeps non-adopted Bot folders as clean Git repositories with at least one commit.
// T3 Code's native `ThreadHandoff` requires a Git repo with >=1 commit to move a thread (and its
// conversation + edits) to another machine; turning every Bot folder into a Git repo unlocks
// native T3 handoffs and gives Bot memory/persona clean history for free.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { PRODUCT_NAME } from "../shared/brand.mts"; // fork

const execFileAsync = promisify(execFile);

const GIT_IGNORE_ENTRIES = [
  ".bot/tmp/",
  ".bot/*.tmp",
  "*.tmp",
  ".DS_Store",
];

async function git(dir: string, args: string[], timeoutMs = 15_000): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: dir,
    timeout: timeoutMs,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: PRODUCT_NAME, // fork
      GIT_AUTHOR_EMAIL: "threebot@local",
      GIT_COMMITTER_NAME: PRODUCT_NAME, // fork
      GIT_COMMITTER_EMAIL: "threebot@local",
    },
  });
  return stdout.trim();
}

export async function isGitRepo(dir: string): Promise<boolean> {
  if (!existsSync(path.join(dir, ".git"))) return false;
  try {
    return (await git(dir, ["rev-parse", "--is-inside-work-tree"])) === "true";
  } catch {
    return false;
  }
}

export async function hasCommits(dir: string): Promise<boolean> {
  try {
    await git(dir, ["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

async function ensureGitIgnore(dir: string) {
  const ignoreFile = path.join(dir, ".gitignore");
  const existing = existsSync(ignoreFile) ? await readFile(ignoreFile, "utf8").catch(() => "") : "";
  const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = GIT_IGNORE_ENTRIES.filter((entry) => !lines.has(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
  if (existing) await appendFile(ignoreFile, prefix + missing.join("\n") + "\n");
  else await writeFile(ignoreFile, missing.join("\n") + "\n");
}

/**
 * Ensures `dir` is a Git repository with at least one commit so T3's `ThreadHandoff` can move
 * threads in it. Safe to call repeatedly; never touches adopted user repos.
 */
export async function ensureBotGitRepo(dir: string): Promise<{ initialized: boolean; committed: boolean }> {
  let initialized = false;
  if (!(await isGitRepo(dir))) {
    await git(dir, ["init", "-b", "main"]).catch(() => git(dir, ["init"]));
    initialized = true;
  }
  await ensureGitIgnore(dir);
  if (!(await hasCommits(dir))) {
    await git(dir, ["add", "-A"]);
    const status = await git(dir, ["status", "--porcelain"]);
    if (status) {
      await git(dir, ["commit", "-m", "Initialize Bot workspace"]);
      return { initialized, committed: true };
    }
    await git(dir, ["commit", "--allow-empty", "-m", "Initialize Bot workspace"]);
    return { initialized, committed: true };
  }
  return { initialized, committed: false };
}

/**
 * Commits pending Bot workspace changes (metadata, memory, instructions, library) before a
 * cross-machine handoff so T3 Code's `ThreadHandoff` moves a clean state.
 */
export async function commitBotState(dir: string, message = "Sync Bot state"): Promise<boolean> {
  await ensureBotGitRepo(dir);
  await git(dir, ["add", "-A"]);
  const status = await git(dir, ["status", "--porcelain"]);
  if (!status) return false;
  await git(dir, ["commit", "-m", message]);
  return true;
}

/**
 * fork (#116): commits only `files` (paths inside `dir`), and only when they differ from HEAD. A git worktree of the Bot's repo
 * starts from the last commit, so a setting that must reach it (`.claude/settings.json`) has to be committed. Never touches what
 * else is staged or changed, and skips the repo's own hooks. False when there was nothing to commit, no repository or commit
 * yet (the first commit takes the file with the rest), or git refused (the file is ignored, the index is locked).
 */
export async function commitFiles(dir: string, files: string[], message: string): Promise<boolean> {
  if (!(await isGitRepo(dir)) || !(await hasCommits(dir))) return false;
  try {
    await git(dir, ["add", "--", ...files]);
    const changed = await git(dir, ["diff", "--cached", "--quiet", "--", ...files]).then(
      () => false,
      () => true,
    );
    if (!changed) return false;
    await git(dir, ["commit", "--no-verify", "-m", message, "--", ...files]);
    return true;
  } catch {
    return false;
  }
}
