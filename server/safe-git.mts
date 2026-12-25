// (#116) Every git command the gateway runs in a bot's repository goes through here. The repository is the bot's:
// its `.git/config`, hooks and `.gitattributes` are files a bot can write (the Write tool runs outside Claude's sandbox, and
// without isolation a bot is the user), while the gateway runs git as the owner, outside every sandbox. So nothing in the
// repository may choose a program for git to run:
//   - only the system's git, with no system or global config (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL` = the null device), no
//     inherited `GIT_*` variable, and the repository named outright (`GIT_DIR`, `GIT_WORK_TREE`: a `core.worktree` can't move
//     the work tree to the owner's home);
//   - every setting that runs a program or reaches the network set on the command line, which wins over the repository's own
//     config and anything it includes (`NEUTRAL_CONFIG`): hooks, fsmonitor, signing, ssh, auto gc;
//   - plumbing only, never `add`, `status`, `commit` or `diff`: those run clean filters (`filter.<x>.clean` in the config, turned
//     on by any attributes file, `.git/info/attributes` included), which no command-line setting can switch off by name. Blobs are
//     written with `hash-object --no-filters` from bytes this process read itself, the index with `update-index --index-info`, a
//     commit with `write-tree` and `commit-tree`, and the ref moved by a rename (`moveHead`);
//   - files are read without following a link (a link is committed as a link, as git does), and never through a folder that is
//     a link, so a bot can't have the gateway copy one of the owner's files into the repository, where the bot reads it back.
// A repository whose `.git` is not a plain folder (a link, or a `gitdir:` file pointing anywhere) is refused, and so is one whose
// `.git` reaches out of itself (#116 review, round 2): a `commondir`, `gitdir` or `objects/info/alternates` file, or a link or
// anything but a file or folder anywhere in it. A `commondir` naming the owner's repository had `update-ref` move their branch, and
// a link at `logs/HEAD` had the reflog append to any of their files. Git is also told outright where the shared folder and the
// objects are (`GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`). Checks lose a race to a bot swapping links in a loop, so with bots
// isolated all of this runs in a sandbox where only the bot's folder is (`server/git-sandbox.mts`).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { gitError, limitedGit, outOfMemory } from "./git-limits.mts";

/** Git's own name for the null device: Git for Windows maps it, and refuses Node's `\\.\nul` ("Invalid argument"), so every command failed. */
const devNull = "/dev/null";

/** Set on every command: each one runs a program or reaches the network when the repository's config says so. */
export const NEUTRAL_CONFIG = [
  `core.hooksPath=${devNull}`,
  "core.fsmonitor=false",
  "core.untrackedCache=false",
  "core.splitIndex=false",
  "core.bare=false",
  "core.sshCommand=",
  `core.excludesFile=${devNull}`,
  `core.attributesFile=${devNull}`,
  "protocol.allow=never",
  "credential.helper=",
  "commit.gpgSign=false",
  "tag.gpgSign=false",
  "gc.auto=0",
  "maintenance.auto=false",
  "submodule.recurse=false",
  "core.logAllRefUpdates=false",
];

/**
 * No remote is ever reached, whatever the repository's config says of its remotes and protocols (#279): reading an object that isn't there
 * can make git fetch it, which runs a program. The first is git's own switch, for the versions that have it; the second allows no
 * protocol (a list with no name in it), and wins over every `protocol.*` setting.
 */
export const NO_REMOTES = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: ":" };

/** Files in `.git` that send git to another folder: a repository holding one is refused (`plainRepository`). */
const REDIRECTS = [
  "commondir",
  "gitdir",
  path.join("objects", "info", "alternates"),
  path.join("objects", "info", "http-alternates"),
];

/** The most of one file the gateway reads to commit it (`readInside`): a bigger one is left as the index has it. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

const ZERO = (length: number) => "0".repeat(length);

export class UnsafeRepository extends Error {}

/** This process's environment with no `GIT_*` variable: one of them can name another repository, or a program for git to run. */
export const withoutGitVariables = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));

function gitEnv(dir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const gitDir = path.join(dir, ".git");
  return {
    ...withoutGitVariables(),
    LC_ALL: "C", // `outOfMemory` reads what git says
    GIT_DIR: gitDir,
    GIT_COMMON_DIR: gitDir,
    GIT_OBJECT_DIRECTORY: path.join(gitDir, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "",
    GIT_WORK_TREE: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...NO_REMOTES,
    GIT_PAGER: "cat",
    GIT_AUTHOR_NAME: PRODUCT_NAME,
    GIT_AUTHOR_EMAIL: "kinbot@local",
    GIT_COMMITTER_NAME: PRODUCT_NAME,
    GIT_COMMITTER_EMAIL: "kinbot@local",
    ...extra,
  };
}

type RunOptions = { input?: string | Buffer; env?: Record<string, string>; timeoutMs?: number };

/** Runs `git <args>` in `dir`'s repository with the repository's own config unable to run anything. Rejects on a non-zero exit. */
export function safeGit(dir: string, args: string[], options: RunOptions = {}): Promise<string> {
  const git = limitedGit("git", [...NEUTRAL_CONFIG.flatMap((setting) => ["-c", setting]), ...args]);
  return new Promise((resolve, reject) => {
    const child = execFile(
      git.command,
      git.args,
      {
        cwd: dir,
        env: gitEnv(dir, options.env),
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 64 << 20,
        encoding: "buffer",
      },
      (error, stdout, stderr) => {
        if (error) return reject(Object.assign(gitError(error), { stderr: String(stderr) }));
        resolve(String(stdout));
      },
    );
    child.stdin?.on("error", () => {}); // a command that exits without reading its input: the exit status says what happened
    child.stdin?.end(options.input);
  });
}

/** The most entries `plainRepository` walks in a `.git` (#116 review, round 3): a bigger one is refused, not walked for minutes. */
export const MAX_GIT_ENTRIES = 100_000;

/** The most of `.git/config` read to look for `[include]`: a bigger one is refused. */
const MAX_CONFIG_BYTES = 1 << 20;

/**
 * `dir/.git` is a plain folder that stays inside itself: true. Absent: false. Anything else throws `UnsafeRepository`: a link or a
 * `gitdir:` file, a file that sends git elsewhere (`REDIRECTS`), a link (or anything but a file or folder) anywhere in it, walked
 * without following one, a file with a second name (a hard link can name one of the owner's files), more than `MAX_GIT_ENTRIES`
 * entries, or a config that includes another file (`[include]`, `[includeIf]`: a FIFO there stalled every git call until its
 * timeout, and `/dev/zero` would never end). A bot can still swap something in after this check: with bots isolated the gateway's
 * git runs where nothing of the owner's is (`server/git-sandbox.mts`), and git reads `GIT_COMMON_DIR` and
 * `GIT_OBJECT_DIRECTORY` from the gateway, not from the folder.
 */
export async function plainRepository(dir: string, maxEntries = MAX_GIT_ENTRIES): Promise<boolean> {
  const gitDir = path.join(dir, ".git");
  const stat = await fs.lstat(gitDir).catch(() => null);
  if (!stat) return false;
  if (!stat.isDirectory()) throw new UnsafeRepository(`${gitDir} isn't a plain folder`);
  for (const redirect of REDIRECTS)
    if (await fs.lstat(path.join(gitDir, redirect)).catch(() => null))
      throw new UnsafeRepository(`${gitDir} has ${redirect}, which sends git to another folder`);
  let seen = 0;
  const walk = async (folder: string): Promise<void> => {
    for await (const entry of await fs.opendir(folder)) {
      if (++seen > maxEntries)
        throw new UnsafeRepository(`${gitDir} holds more than ${maxEntries} entries (\`git gc\` packs them)`);
      const at = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (!entry.isFile()) throw new UnsafeRepository(`${at} isn't a plain file or folder`);
      else if ((await fs.lstat(at)).nlink > 1) throw new UnsafeRepository(`${at} has another name (a hard link)`);
    }
  };
  await walk(gitDir);
  // Anywhere, not just at a line's start: git reads `[core][include]` as two headers. A false match only refuses.
  // `config.worktree` is read beside it when the config says so (`extensions.worktreeConfig`).
  for (const name of ["config", "config.worktree"]) {
    const config = await readInside(gitDir, name);
    if (config && (config.kind !== "file" || config.bytes.length > MAX_CONFIG_BYTES))
      throw new UnsafeRepository(`${gitDir}/${name} isn't a small plain file`);
    if (config && /\[[ \t]*include(if)?\b/i.test(config.bytes.toString("utf8")))
      throw new UnsafeRepository(`${gitDir}/${name} includes another file`);
  }
  return true;
}

const split0 = (text: string) => text.split("\0").filter(Boolean);

async function objectFormat(dir: string): Promise<"sha1" | "sha256"> {
  const format = (await safeGit(dir, ["rev-parse", "--show-object-format"]).catch(() => "sha1")).trim();
  return format === "sha256" ? "sha256" : "sha1";
}

/** An index entry the gateway would write for a path: a blob (file or link), gone, or left as it was (a file over the cap). */
type Entry = { path: string; mode: string; oid: string } | { path: string; gone: true } | { path: string; kept: true };

/** A file opened inside `root` with no link on the way (`O_NOFOLLOW` on the last part, the folders checked before and after). */
async function readInside(
  root: string,
  rel: string,
): Promise<
  { kind: "file"; bytes: Buffer; mode: string } | { kind: "link"; target: string } | { kind: "too big" } | null
> {
  const parts = rel.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  const realRoot = await fs.realpath(root);
  const parent = path.join(realRoot, ...parts.slice(0, -1));
  const parentReal = await fs.realpath(parent).catch(() => null);
  if (parentReal !== parent) return null; // a folder on the way is missing or is a link
  const file = path.join(parent, parts.at(-1)!);
  const stat: Stats | null = await fs.lstat(file).catch(() => null);
  if (!stat) return null;
  if (stat.isSymbolicLink()) return { kind: "link", target: await fs.readlink(file) };
  if (!stat.isFile()) return null;
  const handle = await fs
    .open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => null);
  if (!handle) return null;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) return null;
    // The folders could have been swapped for links between the check and the open: the file must still be the one inside.
    // Linux names the open file in /proc; elsewhere (or where /proc can't be read), the folders are checked again.
    const actual =
      process.platform === "linux" ? await fs.readlink(`/proc/self/fd/${handle.fd}`).catch(() => null) : null;
    if (actual !== null ? actual !== file : (await fs.realpath(parent).catch(() => null)) !== parent) return null;
    // Never more than the cap, whatever size the file claims or grows to while it is read (a sparse file costs a bot nothing).
    if (opened.size > MAX_FILE_BYTES) return { kind: "too big" };
    const bytes = Buffer.alloc(opened.size + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
      if (length === bytes.length) return { kind: "too big" };
    }
    return { kind: "file", bytes: bytes.subarray(0, length), mode: opened.mode & 0o100 ? "100755" : "100644" };
  } finally {
    await handle.close();
  }
}

const blobId = (format: "sha1" | "sha256", bytes: Buffer) =>
  createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/** What `rel` is in the work tree now, as an index entry; its blob is written to the repository when it isn't there yet. */
async function entryFor(
  dir: string,
  rel: string,
  format: "sha1" | "sha256",
  known: Map<string, { mode: string; oid: string }>,
): Promise<Entry> {
  const read = await readInside(dir, rel);
  if (!read) return { path: rel, gone: true };
  if (read.kind === "too big") {
    console.warn(`[git] ${path.join(dir, rel)} is over ${MAX_FILE_BYTES >> 20} MB, so it wasn't committed`);
    return { path: rel, kept: true };
  }
  const bytes = read.kind === "link" ? Buffer.from(read.target) : read.bytes;
  const mode = read.kind === "link" ? "120000" : read.mode;
  const oid = blobId(format, bytes);
  const was = known.get(rel);
  if (!was || was.oid !== oid) {
    const written = (
      await safeGit(dir, ["hash-object", "-w", "--no-filters", "--stdin"], { input: bytes, timeoutMs: 120_000 })
    ).trim();
    if (written !== oid) throw new Error("git wrote a different object than the one read");
  }
  return { path: rel, mode, oid };
}

/** The index entries (stage 0) by path: mode and object. */
async function indexEntries(dir: string, env?: Record<string, string>) {
  const entries = new Map<string, { mode: string; oid: string }>();
  for (const line of split0(await safeGit(dir, ["ls-files", "-s", "-z"], { env }))) {
    const match = /^(\d+) ([0-9a-f]+) (\d)\t(.*)$/s.exec(line);
    if (match && match[3] === "0") entries.set(match[4]!, { mode: match[1]!, oid: match[2]! });
  }
  return entries;
}

type Blob = { mode: string; oid: string };

/**
 * An index holding exactly `entries`, built in the gateway's own temp folder from nothing (`read-tree --empty`, then
 * `update-index --index-info`): its entries carry no file times, so git never takes one for "racily clean" and re-reads the file
 * to check it, which is where an index write runs the clean filter of a file the bot named. Git never writes the bot's own index.
 */
async function buildIndex(dir: string, scratch: string, entries: Map<string, Blob>): Promise<Record<string, string>> {
  const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
  await safeGit(dir, ["read-tree", "--empty"], { env });
  const lines = [...entries].map(([rel, blob]) => `${blob.mode} ${blob.oid}\t${rel}\0`).join("");
  if (lines) await safeGit(dir, ["update-index", "-z", "--index-info"], { input: lines, env });
  return env;
}

/** Puts a built index in place of the bot's, with git's own lock (`index.lock`, made exclusively): refused while git holds it. */
async function installIndex(dir: string, env: Record<string, string>) {
  const lock = path.join(dir, ".git", "index.lock");
  const handle = await fs.open(lock, "wx", 0o644);
  try {
    await handle.writeFile(await fs.readFile(env.GIT_INDEX_FILE!));
  } catch (error) {
    await handle.close();
    await fs.rm(lock, { force: true });
    throw error;
  }
  await handle.close();
  await fs.rename(lock, path.join(dir, ".git", "index"));
}

const sameBlobs = (a: Map<string, Blob>, b: Map<string, Blob>) =>
  a.size === b.size && [...a].every(([rel, blob]) => b.get(rel)?.oid === blob.oid && b.get(rel)?.mode === blob.mode);

/** What the index would hold after `git add -A`, read without running anything the repository names. `skip`: paths never staged. */
async function stagedAll(
  dir: string,
  skip: (rel: string) => boolean,
): Promise<{ next: Map<string, Blob>; known: Map<string, Blob> }> {
  if (!(await plainRepository(dir))) throw new UnsafeRepository(`${dir} has no repository`);
  const format = await objectFormat(dir);
  const known = await indexEntries(dir);
  const untracked = split0(await safeGit(dir, ["ls-files", "-z", "--others", "--exclude-standard"])).filter(
    (rel) => !rel.endsWith("/"),
  );
  const next = new Map<string, Blob>();
  for (const rel of new Set([...known.keys(), ...untracked])) {
    const was = known.get(rel);
    if (was?.mode === "160000") {
      next.set(rel, was); // a submodule's commit: left as it is
      continue;
    }
    if (skip(rel)) continue;
    const entry = await entryFor(dir, rel, format, known);
    if ("kept" in entry) {
      if (was) next.set(rel, was);
    } else if (!("gone" in entry)) next.set(rel, { mode: entry.mode, oid: entry.oid });
  }
  return { next, known };
}

/** No such commit; but git out of memory is an error, and never a repository with nothing in it. */
const noAnswer = (error: unknown) => {
  if (outOfMemory(error)) throw error;
  return "";
};
async function headCommit(dir: string): Promise<string | null> {
  return (await safeGit(dir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]).catch(noAnswer)).trim() || null;
}

/** Commits the tree `env`'s index holds, when it differs from HEAD's (or, with `allowEmpty`, when there is no commit yet). */
async function commitIndex(
  dir: string,
  message: string,
  env: Record<string, string>,
  allowEmpty = false,
): Promise<boolean> {
  const tree = (await safeGit(dir, ["write-tree"], { env })).trim();
  const head = await headCommit(dir);
  const headTree = head ? (await safeGit(dir, ["rev-parse", `${head}^{tree}`])).trim() : null;
  if (tree === headTree || (!head && !allowEmpty && tree === (await emptyTree(dir)))) return false;
  const commit = (
    await safeGit(dir, ["commit-tree", "--no-gpg-sign", tree, ...(head ? ["-p", head] : []), "-m", message])
  ).trim();
  await moveHead(dir, commit, head);
  return true;
}

/**
 * Points HEAD's branch (or a detached HEAD) at `commit` when it still is at `head`, the way git does it: `<ref>.lock` made
 * exclusively, the value checked under it, then renamed over the ref. Not `update-ref` (#116 review, round 3): git appends a reflog
 * entry to a `logs/` file that is there, `core.logAllRefUpdates=false` or not, and a hard link a bot put there after
 * `plainRepository` looked is one of the owner's files, in a sandbox too. A rename replaces the bot's name; it writes into no file.
 * A repository whose refs aren't files (`reftable`, written by renames only) still goes through `update-ref`.
 */
async function moveHead(dir: string, commit: string, head: string | null) {
  const refFormat = (await safeGit(dir, ["rev-parse", "--show-ref-format"]).catch(() => "files")).trim();
  if (refFormat !== "files") {
    const zero = ZERO((await objectFormat(dir)) === "sha256" ? 64 : 40);
    await safeGit(dir, ["update-ref", "HEAD", commit, head ?? zero]);
    return;
  }
  const branch = (await safeGit(dir, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim();
  const ref = branch || "HEAD";
  if (
    branch &&
    (!/^refs\/heads\/[^\0]+$/.test(branch) || branch.split("/").some((part) => part === ".." || part === ""))
  )
    throw new UnsafeRepository(`HEAD names ${JSON.stringify(branch)}, which isn't a branch`);
  if (branch) await safeGit(dir, ["check-ref-format", branch]);
  const gitDir = path.join(dir, ".git");
  const file = path.join(gitDir, ...ref.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const handle = await fs.open(
    lock,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(`${commit}\n`);
    await handle.close();
    const now = (await safeGit(dir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]).catch(noAnswer)).trim() || null;
    if (now !== head) throw new Error(`${ref} moved while the commit was made`);
    await fs.rename(lock, file);
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(lock, { force: true });
    throw error;
  }
}

const emptyTree = async (dir: string) =>
  (await safeGit(dir, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim();

async function withScratch<T>(run: (scratch: string) => Promise<T>): Promise<T> {
  const scratch = await fs.mkdtemp(path.join(tmpdir(), "kinbot-git-index-"));
  try {
    return await run(scratch);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/**
 * `git add -A` and a commit when the tree changed, without running anything the repository names. `skip`: paths never staged
 * (and taken out of the index). With `allowEmpty`, a repository with no commit gets one anyway.
 */
export async function commitAll(
  dir: string,
  message: string,
  options: { skip?: (rel: string) => boolean; allowEmpty?: boolean } = {},
): Promise<boolean> {
  const { next, known } = await stagedAll(dir, options.skip ?? (() => false));
  return withScratch(async (scratch) => {
    const env = await buildIndex(dir, scratch, next);
    const committed = await commitIndex(dir, message, env, options.allowEmpty);
    if (!sameBlobs(next, known)) await installIndex(dir, env);
    return committed;
  });
}

/**
 * Commits `files` (paths inside `dir`, `/` or the platform's separator) as they are in the work tree, and nothing else: what else
 * is staged stays staged. A file `.gitignore` names is committed all the same (these are the gateway's own files), and a file
 * that can't be read safely (gone, a link on the way, not a regular file) is skipped alone. True when a commit was made.
 */
export async function commitOnly(
  dir: string,
  files: string[],
  message: string,
  options: { remove?: string[] } = {},
): Promise<boolean> {
  if (!(await plainRepository(dir)) || !(await headCommit(dir))) return false;
  const format = await objectFormat(dir);
  const head = new Map<string, Blob>();
  for (const line of split0(await safeGit(dir, ["ls-tree", "-r", "-z", "--full-tree", "HEAD"]))) {
    const match = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(line);
    if (match) head.set(match[3]!, { mode: match[1]!, oid: match[2]! });
  }
  const index = await indexEntries(dir);
  const picked = new Map<string, Blob>();
  for (const file of files) {
    const rel = file.split(path.sep).join("/");
    const entry = await entryFor(dir, rel, format, head).catch(() => null);
    if (entry && "oid" in entry) picked.set(rel, { mode: entry.mode, oid: entry.oid });
  }
  // `remove`: paths taken out of the commit and the index (the files stay in the folder), as `git rm --cached` would.
  const removed = new Set((options.remove ?? []).map((file) => file.split(path.sep).join("/")));
  const without = (entries: Map<string, Blob>) => new Map([...entries].filter(([rel]) => !removed.has(rel)));
  return withScratch(async (scratch) => {
    if (!(await commitIndex(dir, message, await buildIndex(dir, scratch, without(new Map([...head, ...picked]))))))
      return false;
    // The bot's own index takes the same entries, so they don't read as staged to undo (and a commit of the bot's own doesn't
    // take them back out). Skipped while git holds the index: the next commit of the gateway's sets it right.
    const updated = without(new Map([...index, ...picked]));
    if (!sameBlobs(updated, index))
      await installIndex(dir, await buildIndex(dir, path.join(scratch), updated)).catch(() => {});
    return true;
  });
}

/** `git init` for a folder with no `.git` yet, branch `main`. */
export async function initRepository(dir: string): Promise<void> {
  if (await plainRepository(dir)) return;
  await safeGit(dir, ["init", "-q", "-b", "main"]).catch(() => safeGit(dir, ["init", "-q"]));
}
