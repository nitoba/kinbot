// Keeps non-adopted Bot folders as clean Git repositories with at least one commit.
// T3 Code's native `ThreadHandoff` requires a Git repo with >=1 commit to move a thread (and its
// conversation + edits) to another machine; turning every Bot folder into a Git repo unlocks
// native T3 handoffs and gives Bot memory/persona clean history for free.
import { existsSync } from "node:fs";
import { appendFile, lstat, readFile, writeFile } from "node:fs/promises"; // fork: lstat
import path from "node:path";
import { commitAll, commitOnly, initRepository, plainRepository, safeGit } from "./fork-safe-git.mts"; // fork: git can't run what the repository names

const GIT_IGNORE_ENTRIES = [
  ".bot/tmp/",
  ".bot/*.tmp",
  "*.tmp",
  ".DS_Store",
];

export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    // fork: only a plain `.git` folder, never a link or a `gitdir:` file a bot pointed elsewhere
    return (await plainRepository(dir)) && (await safeGit(dir, ["rev-parse", "--git-dir"]).then(() => true));
  } catch {
    return false;
  }
}

export async function hasCommits(dir: string): Promise<boolean> {
  try {
    await safeGit(dir, ["rev-parse", "--verify", "HEAD^{commit}"]); // fork
    return true;
  } catch {
    return false;
  }
}

async function ensureGitIgnore(dir: string) {
  const ignoreFile = path.join(dir, ".gitignore");
  if ((await lstat(ignoreFile).catch(() => null))?.isSymbolicLink()) return; // fork: never append through a link a bot planted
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
    await initRepository(dir); // fork: throws for a `.git` that isn't a plain folder
    initialized = true;
  }
  await ensureGitIgnore(dir);
  if (!(await hasCommits(dir))) {
    await commitAll(dir, "Initialize Bot workspace", { allowEmpty: true }); // fork: plumbing, no hooks or filters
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
  return commitAll(dir, message); // fork: plumbing, no hooks or filters
}

/**
 * fork (#116): commits only `files` (paths inside `dir`), and only when they differ from HEAD. A git worktree of the Bot's repo
 * starts from the last commit, so a setting that must reach it (`.claude/settings.json`) has to be committed. What else is staged
 * stays staged. Runs no hook, filter or anything else the repository's config names (`server/fork-safe-git.mts`). A file the
 * bot's `.gitignore` names is committed anyway, and one that can't be read safely is skipped alone. False when there was nothing
 * to commit, no repository or commit yet (the first commit takes the files with the rest), or git refused (the index is locked).
 */
export async function commitFiles(dir: string, files: string[], message: string): Promise<boolean> {
  return commitOnly(dir, files, message).catch(() => false);
}
