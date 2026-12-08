// fork (#116 review): every git command the gateway runs in a bot's repository goes through here. The repository is the bot's:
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
//     written with `hash-object --no-filters` from bytes this process read itself, the index with `update-index --index-info`, and
//     a commit with `write-tree`, `commit-tree` and `update-ref`;
//   - files are read without following a link (a link is committed as a link, as git does), and never through a folder that is
//     a link, so a bot can't have the gateway copy one of the owner's files into the repository, where the bot reads it back.
// A repository whose `.git` is not a plain folder (a link, or a `gitdir:` file pointing anywhere) is refused.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { PRODUCT_NAME } from "../shared/brand.mts";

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
];

const ZERO = (length: number) => "0".repeat(length);

export class UnsafeRepository extends Error {}

function gitEnv(dir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
  return {
    ...env,
    GIT_DIR: path.join(dir, ".git"),
    GIT_WORK_TREE: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_AUTHOR_NAME: PRODUCT_NAME,
    GIT_AUTHOR_EMAIL: "threebot@local",
    GIT_COMMITTER_NAME: PRODUCT_NAME,
    GIT_COMMITTER_EMAIL: "threebot@local",
    ...extra,
  };
}

type RunOptions = { input?: string | Buffer; env?: Record<string, string>; timeoutMs?: number };

/** Runs `git <args>` in `dir`'s repository with the repository's own config unable to run anything. Rejects on a non-zero exit. */
export function safeGit(dir: string, args: string[], options: RunOptions = {}): Promise<string> {
  const argv = [...NEUTRAL_CONFIG.flatMap((setting) => ["-c", setting]), ...args];
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      argv,
      {
        cwd: dir,
        env: gitEnv(dir, options.env),
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 64 << 20,
        encoding: "buffer",
      },
      (error, stdout, stderr) => {
        if (error) return reject(Object.assign(error, { stderr: String(stderr) }));
        resolve(String(stdout));
      },
    );
    child.stdin?.on("error", () => {}); // a command that exits without reading its input: the exit status says what happened
    child.stdin?.end(options.input);
  });
}

/** `dir/.git` is a plain folder: true. Absent: false. Anything else (a link, a `gitdir:` file) throws `UnsafeRepository`. */
export async function plainRepository(dir: string): Promise<boolean> {
  const stat = await fs.lstat(path.join(dir, ".git")).catch(() => null);
  if (!stat) return false;
  if (!stat.isDirectory()) throw new UnsafeRepository(`${path.join(dir, ".git")} isn't a plain folder`);
  return true;
}

const split0 = (text: string) => text.split("\0").filter(Boolean);

async function objectFormat(dir: string): Promise<"sha1" | "sha256"> {
  const format = (await safeGit(dir, ["rev-parse", "--show-object-format"]).catch(() => "sha1")).trim();
  return format === "sha256" ? "sha256" : "sha1";
}

/** An index entry the gateway would write for a path: a blob (file or link), or gone. */
type Entry = { path: string; mode: string; oid: string } | { path: string; gone: true };

/** A file opened inside `root` with no link on the way (`O_NOFOLLOW` on the last part, the folders checked before and after). */
async function readInside(
  root: string,
  rel: string,
): Promise<{ kind: "file"; bytes: Buffer; mode: string } | { kind: "link"; target: string } | null> {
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
    return { kind: "file", bytes: await handle.readFile(), mode: opened.mode & 0o100 ? "100755" : "100644" };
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
    if (!("gone" in entry)) next.set(rel, { mode: entry.mode, oid: entry.oid });
  }
  return { next, known };
}

async function headCommit(dir: string): Promise<string | null> {
  return (await safeGit(dir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]).catch(() => "")).trim() || null;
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
  const format = await objectFormat(dir);
  await safeGit(dir, [
    "update-ref",
    "-m",
    `commit: ${message}`,
    "HEAD",
    commit,
    head ?? ZERO(format === "sha256" ? 64 : 40),
  ]);
  return true;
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
    if (entry && !("gone" in entry)) picked.set(rel, { mode: entry.mode, oid: entry.oid });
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

/** The worktrees git lists for `dir`'s repository, its own folder left out. Read from files the bot can write: a hint, never proof. */
export async function worktreesOf(dir: string): Promise<string[]> {
  if (!(await plainRepository(dir).catch(() => false))) return [];
  const own = path.resolve(dir);
  return split0(await safeGit(dir, ["worktree", "list", "--porcelain", "-z"]).catch(() => ""))
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((worktree) => path.isAbsolute(worktree) && path.resolve(worktree) !== own);
}
