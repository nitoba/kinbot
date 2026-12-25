// Keeps non-adopted Bot folders as clean Git repositories with at least one commit.
// T3 Code's native `ThreadHandoff` requires a Git repo with >=1 commit to move a thread (and its
// conversation + edits) to another machine; turning every Bot folder into a Git repo unlocks
// native T3 handoffs and gives Bot memory/persona clean history for free.
import { constants } from "node:fs";
import { open } from "node:fs/promises"; // Read without following a link
import path from "node:path";
import { REPOS_DIR } from "./bot-repos.mts";
import { botGitSandboxed, runInGitSandbox } from "./git-sandbox.mts";
import { commitAll, commitOnly, initRepository, plainRepository, safeGit } from "./safe-git.mts"; // Git can't run what the repository names
import { executorTokenIn } from "./tool-file-tokens.mts";
import { writeInside } from "./safe-write.mts"; // Never write through a link or into a file with another name

/**
 * (#101) The bot's tool config files hold its bearer (and, before #101, Executor's own token): never versioned, so a
 * T3 worktree, a handoff or the history don't carry them. Earlier versions committed them; they are taken out of the index, not
 * out of the history (revoke the old Executor token: docs/internals.md).
 */
export const BOT_TOOL_FILES = [".mcp.json", ".codex/config.toml", ".pi/mcp.json"];

const GIT_IGNORE_ENTRIES = [
  ".bot/tmp/",
  ".bot/tools/", // (#159) the bot's own global installs (isolation.mts, BOT_TOOLS_DIR)
  ".bot/people/", // the installs of its conversations with people (people-lock.mts), and the file the wrapper makes to hold its place
  "/CLAUDE.local.md",
  ".bot/cache/", // (#78) its package caches on a Mac, where the home folder's aren't writable for it (isolation-macos.mts)
  ".bot/*.tmp",
  "*.tmp",
  ".DS_Store",
  ...BOT_TOOL_FILES.map((file) => `/${file}`),
];
const isToolFile = (rel: string) => BOT_TOOL_FILES.includes(rel);

/**
 * (#116) With bots isolated, each function below runs whole inside the bot's git sandbox
 * (`server/git-sandbox.mts`), where nothing of the owner's is; otherwise (and inside the sandbox) in this process.
 */
const sandboxed = <T,>(op: string, dir: string, ...args: unknown[]) => runInGitSandbox<T>({ op, dir, args });

export async function isGitRepo(dir: string): Promise<boolean> {
  if (botGitSandboxed()) return sandboxed<boolean>("isGitRepo", dir).catch(() => false);
  try {
    // Only a plain `.git` folder, never a link or a `gitdir:` file a bot pointed elsewhere
    return (await plainRepository(dir)) && (await safeGit(dir, ["rev-parse", "--git-dir"]).then(() => true));
  } catch {
    return false;
  }
}

export async function hasCommits(dir: string): Promise<boolean> {
  if (botGitSandboxed()) return sandboxed<boolean>("hasCommits", dir).catch(() => false);
  try {
    await safeGit(dir, ["rev-parse", "--verify", "HEAD^{commit}"]);
    return true;
  } catch {
    return false;
  }
}

/** Whether the bot already versions something in a `repos/` of its own: that goes on. */
const reposVersioned = async (dir: string) => (await safeGit(dir, ["ls-files", "-z", "--", `${REPOS_DIR}/`])) !== "";

async function ensureGitIgnore(dir: string, repos: boolean) {
  // Read without following a link, and written whole by a rename (`writeInside`), never appended to: a hard link a bot put
  // at `.gitignore` names one of the owner's files, and an append would write into it.
  const ignoreFile = path.join(dir, ".gitignore");
  const handle = await open(ignoreFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      if (error.code === "ELOOP") return "link" as const; // never written through a link a bot planted
      throw error;
    },
  );
  if (handle === "link") return;
  let existing = "";
  if (handle)
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1 << 20) return;
      existing = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = [...GIT_IGNORE_ENTRIES, ...(repos ? [`/${REPOS_DIR}/`] : [])].filter((entry) => !lines.has(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
  await writeInside(dir, ignoreFile, existing + prefix + missing.join("\n") + "\n");
}

/**
 * Ensures `dir` is a Git repository with at least one commit so T3's `ThreadHandoff` can move
 * threads in it. Safe to call repeatedly; never touches adopted user repos. `repos`: its clones have a folder of their own, left out (#279).
 */
export async function ensureBotGitRepo(
  dir: string,
  repos = false,
): Promise<{ initialized: boolean; committed: boolean }> {
  if (botGitSandboxed()) return sandboxed("ensureBotGitRepo", dir, process.platform === "linux");
  let initialized = false;
  if (!(await isGitRepo(dir))) {
    await initRepository(dir); // Throws for a `.git` that isn't a plain folder
    initialized = true;
  }
  await ensureGitIgnore(dir, repos && !(await reposVersioned(dir)));
  if (!(await hasCommits(dir))) {
    await commitAll(dir, "Initialize Bot workspace", { allowEmpty: true, skip: isToolFile }); // Plumbing, no hooks or filters; no tool config
    return { initialized, committed: true };
  }
  return { initialized, committed: false };
}

/**
 * Commits pending Bot workspace changes (metadata, memory, instructions, library) before a
 * cross-machine handoff so T3 Code's `ThreadHandoff` moves a clean state.
 */
export async function commitBotState(dir: string, message = "Sync Bot state"): Promise<boolean> {
  if (botGitSandboxed()) return sandboxed("commitBotState", dir, message);
  await ensureBotGitRepo(dir);
  return commitAll(dir, message, { skip: isToolFile }); // Plumbing, no hooks or filters; no tool config (#101 review)
}

/**
 * (#116) Commits only `files` (paths inside `dir`), and only when they differ from HEAD. A git worktree of the Bot's repo
 * starts from the last commit, so a setting that must reach it (`.claude/settings.json`) has to be committed. What else is staged
 * stays staged. Runs no hook, filter or anything else the repository's config names (`server/safe-git.mts`). A file the
 * bot's `.gitignore` names is committed anyway, and one that can't be read safely is skipped alone. False when there was nothing
 * to commit, no repository or commit yet (the first commit takes the files with the rest), or git refused (the index is locked).
 */
export async function commitFiles(dir: string, files: string[], message: string): Promise<boolean> {
  if (botGitSandboxed()) return sandboxed<boolean>("commitFiles", dir, files, message).catch(() => false);
  return commitOnly(dir, files, message).catch(() => false);
}

/**
 * (#101) Takes the bot's tool config files (`BOT_TOOL_FILES`) out of the index of a repository that had them, in a
 * commit of their own, and makes sure `.gitignore` names them. The files stay in the folder. True when they were tracked.
 */
export async function untrackToolFiles(dir: string, repos = false): Promise<boolean> {
  if (botGitSandboxed()) return sandboxed("untrackToolFiles", dir, process.platform === "linux");
  if (!(await isGitRepo(dir))) return false;
  await ensureGitIgnore(dir, repos && !(await reposVersioned(dir)));
  if (!(await hasCommits(dir))) return false;
  const tracked = (await safeGit(dir, ["ls-files", "-z", "--", ...BOT_TOOL_FILES])).split("\0").filter(Boolean);
  const inHead = (await safeGit(dir, ["ls-tree", "-z", "--name-only", "HEAD", "--", ...BOT_TOOL_FILES]))
    .split("\0")
    .filter(Boolean);
  if (!tracked.length && !inHead.length) return false;
  return commitOnly(dir, [".gitignore"], "Stop tracking the bot's tool config (it holds the bot's token)", {
    remove: BOT_TOOL_FILES,
  });
}

/** The most versions of the tool files `oldExecutorTokens` reads. */
const MAX_OLD_FILES = 300;

/** (#174) The hashes of Executor's token in the bot's history, where its tool files were versioned before #101. */
export async function oldExecutorTokens(dir: string): Promise<string[]> {
  if (botGitSandboxed()) return sandboxed("oldExecutorTokens", dir);
  if (!(await isGitRepo(dir))) return [];
  const listed = await safeGit(dir, ["rev-list", "--all", "--objects", "--full-history", "--", ...BOT_TOOL_FILES]);
  const versions = listed.split("\n").flatMap((line) => {
    const name = line.slice(line.indexOf(" ") + 1);
    return isToolFile(name) ? [{ id: line.slice(0, line.indexOf(" ")), name }] : [];
  });
  const hashes = new Set<string>();
  for (const { id, name } of versions.slice(0, MAX_OLD_FILES)) {
    const hash = executorTokenIn(name, await safeGit(dir, ["cat-file", "blob", id]).catch(() => ""));
    if (hash) hashes.add(hash);
  }
  return [...hashes];
}
