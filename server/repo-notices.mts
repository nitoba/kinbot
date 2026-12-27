// (#279) Linux, with bots isolated. Git run outside a bot's session (the owner's terminal, their editor, T3 Code) obeys the settings and
// hooks of the repository it is in, and a repository in a bot's folder is the bot's to write. Nothing here stops that: Health says which
// repositories have a hook, or a setting not known to be harmless (`repo-settings.mts`), until the owner accepts what is there. An
// acceptance is for one file as it is now, shown whole; a change asks again. What isn't looked at (a folder that can't be read, a name that
// isn't text, too many files, no time) is said too, so silence means all of it was. It also lists the clones outside the bot's folder for
// them (`bot-repos.mts`), which stay where they are.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import type { HealthCheck } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { binary } from "./binaries.mts";
import { REPOS_DIR } from "./bot-repos.mts";
import { limitedGit } from "./git-limits.mts";
import { tr } from "./owner-language.mts";
import { harmless, localFolder } from "./repo-settings.mts";
import { NO_REMOTES, withoutGitVariables } from "./safe-git.mts";
import { replaceFile } from "./safe-write.mts";

export const REPO_RUNS_CHECK = "repo-runs:";
const ELSEWHERE_CHECK = "repos-elsewhere";
const PARTIAL_CHECK = "repos-partial";
export const isRepoCheck = (id: string) =>
  [REPO_RUNS_CHECK, ELSEWHERE_CHECK, PARTIAL_CHECK].some((start) => id.startsWith(start));

/** A bot's folder. `own`: Kinbot's (under the bots' folder), and not a project of the owner's. */
export type RepoFolder = { slug: string; name: string; dir: string; own: boolean };

/**
 * What git would run, reach or obey because of one file (or one folder of hooks). `mark` is of all it stands for; null when the row can't
 * show it whole. `blind`: nothing of it could be looked at.
 */
export type Finding = { file: string; says: string[]; mark: string | null; blind?: true };
/** A repository in a bot's folder: the folder it is of (`at`) and its git folder (`git`), from the bot's. */
export type FoundRepo = { at: string; git: string };

const mark = (...parts: (string | Buffer)[]) => {
  const hash = createHash("sha256");
  for (const part of parts)
    hash
      .update(String(Buffer.byteLength(part)))
      .update("\0")
      .update(part);
  return hash.digest("hex");
};

/** Folders and files looked at in one bot's folder. */
export const MAX_ENTRIES = 500_000;
/** Characters of the paths one search keeps: those it found, and those it has still to look into. */
const MAX_FOUND = 4 << 20;
const MAX_WAITING = 64 << 20;
/** How long a list of a folder's repositories counts: what each one says is read every time. */
const WALK_TTL_MS = 5 * 60_000;
/** The biggest config and hook read, and all that one bot's folder has read in one look. */
const MAX_CONFIG_BYTES = 256 << 10;
const MAX_HOOK_BYTES = 1 << 20;
export const MAX_FOLDER_BYTES = 32 << 20;
/** Characters of what is said that are kept for one bot's folder. */
const MAX_FOLDER_SAYS = 2 << 20;
/** Bytes of what was understood of configs that are kept for the next look. */
const MAX_KEPT_BYTES = 8 << 20;
/** Names read in one folder of git's own (hooks, worktrees). */
const MAX_NAMES = 2_000;
/** Files one config leads to. */
const MAX_CONFIGS = 200;
/** What a row shows: lines of a file, characters of a line, files; and the rows of one bot's folder. */
const MAX_SAYS = 12;
const MAX_LINE = 400;
const MAX_FILES = 8;
const MAX_ROWS = 5;
/** Characters of the places one row lists (it scrolls), and how many. */
const MAX_PLACES = 1_000;
const MAX_PLACES_TEXT = 60_000;

const gone = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * Text a bot wrote, on one line and with nothing hidden in it: what turns the reading around, breaks the line, or has no shape to see
 * is spelled out.
 */
export const visible = (text: string) =>
  text.replace(
    /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu,
    (one) => `‹U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}›`,
  );
const cut = (text: string, most = MAX_LINE) => (text.length > most ? `${text.slice(0, most)}…` : text);

const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? rel || "." : null;
};

/** Links followed in one path, as the system has it: with one more it opens nothing there. */
const MAX_LINKS = 40;
/** Names one search remembers. */
const MAX_KNOWN = 50_000;
/**
 * Where `to` leads from `base` (already real), one name at a time as the system does: `..` after a link is above where the link leads, and
 * a link is followed also when what it leads to isn't there, since a write through it makes that. Null for one with no end that can be known (too
 * many links, or a name too long to look at). `known`: what each name was, for a search that meets the same ones again and again.
 */
async function follow(base: string, to: string, known?: Map<string, string | null>): Promise<string | null> {
  let at = to.startsWith("/") ? "/" : base;
  let links = 0;
  const left = to.split("/").toReversed();
  for (let name = left.pop(); name !== undefined; name = left.pop()) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, name);
    let link = known?.get(next);
    if (link === undefined) {
      try {
        link = await fs.readlink(next);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG") return null;
        link = null; // not a link, or not there, or nobody can say
      }
      if (known && known.size >= MAX_KNOWN) known.clear();
      known?.set(next, link);
    }
    if (link === null) at = next;
    else {
      if (++links > MAX_LINKS) return null;
      if (link.startsWith("/")) at = "/";
      for (const part of link.split("/").toReversed()) left.push(part);
    }
  }
  return at;
}
export const resolveFrom = async (base: string, to: string) => (await follow(base, to)) ?? path.resolve(base, to);
/** Where a link leads, also to a name that isn't there. */
const targetOf = (link: string) => follow("/", link);
/** A path as git expands it in an include; null for somebody else's home or git's own folder, which nobody can follow here. */
function expand(value: string): string | null {
  if (value.startsWith("%(")) return null;
  const home = /^~([^/]*)(.*)$/s.exec(value);
  if (!home) return value;
  if (home[1] !== "" && home[1] !== userInfo().username) return null;
  return homedir() + home[2];
}

/**
 * What a search found: the repositories, the links to folders that lead out, the other links that do (to a file, or to a name that isn't
 * there: git writes through one of its own) or whose end can't be known, those to a folder in here (what one of git's leads to is git's too), the places it couldn't
 * look at, and whether there was more.
 */
export type Search = {
  repos: FoundRepo[];
  links: string[];
  fileLinks: string[];
  folderLinks: { at: string; to: string }[];
  unread: string[];
  partial: boolean;
};

/**
 * Every repository in `root`, a level at a time: a `.git` (folder, file or link), a bare one, and the ones git keeps inside another's git
 * folder. Nothing is skipped because of what is beside it. A link that leads out is said, never followed. What is in a `node_modules` is
 * looked at last. Entries are read as they come, and what is kept of them has a limit.
 */
export async function findRepos(root: string, max = MAX_ENTRIES): Promise<Search> {
  const found: Search = { repos: [], links: [], fileLinks: [], folderLinks: [], unread: [], partial: false };
  const gitFolders = new Set<string>();
  const known = new Map<string, string | null>();
  let kept = 0;
  let waiting = 0;
  let seen = 0;
  const keep = <T,>(list: T[], one: T, size: number) => {
    kept += size + 100;
    if (kept > MAX_FOUND) found.partial = true;
    else list.push(one);
  };
  let level = [""];
  let last: string[] = [];
  while (level.length || last.length) {
    if (!level.length) [level, last] = [last, []];
    const next: string[] = [];
    for (const rel of level) {
      waiting -= rel.length;
      const has = new Set<string>();
      try {
        for await (const entry of await fs.opendir(path.join(root, rel))) {
          if (++seen > max || waiting > MAX_WAITING || found.partial) return { ...found, partial: true };
          const at = path.join(rel, entry.name);
          if (["HEAD", "objects", "refs", "commondir"].includes(entry.name)) has.add(entry.name);
          if (entry.name.includes("\uFFFD")) {
            keep(found.unread, at, at.length); // its name isn't text, so its path can't be followed
            continue;
          }
          if (entry.name === ".git") {
            keep(found.repos, { at: rel || ".", git: at }, 2 * at.length);
            gitFolders.add(at);
          }
          if (entry.isDirectory()) {
            waiting += at.length;
            (entry.name === "node_modules" ? last : next).push(at);
          } else if (entry.isSymbolicLink() && entry.name !== ".git") {
            const to = await follow(path.join(root, rel), entry.name, known);
            if (to === null) {
              keep(found.fileLinks, at, at.length); // git reads some links by itself, further than the system does
              continue;
            }
            const isFolder = await fs.lstat(to).then(
              (stat) => stat.isDirectory(),
              (error) => !gone(error),
            );
            const within = inside(root, to);
            if (within !== null) {
              if (!isFolder) continue;
              waiting += at.length + within.length; // a package manager makes many of these: they count with what is only on its way
              found.folderLinks.push({ at, to: within });
            } else keep(isFolder ? found.links : found.fileLinks, at, at.length);
          }
        }
      } catch (error) {
        if (!gone(error)) keep(found.unread, rel || ".", rel.length);
        continue;
      }
      // A worktree's folder in its repository's, which looks at it.
      const isWorktree =
        path.basename(path.dirname(rel)) === "worktrees" &&
        gitFolders.has(path.dirname(path.dirname(rel))) &&
        !(has.has("objects") && has.has("refs"));
      const isRepo = has.has("HEAD") && ((has.has("objects") && has.has("refs")) || has.has("commondir"));
      if (isRepo && path.basename(rel) !== ".git" && !isWorktree) {
        keep(found.repos, { at: rel || ".", git: rel || "." }, 2 * rel.length);
        gitFolders.add(rel || ".");
      }
    }
    level = next;
  }
  return found;
}

/** Git, asked to read and nothing else: no config but the repository's own, no remote, no pager, nothing of this process's own. */
function ask(cwd: string, args: string[], input?: Buffer): Promise<{ out: string; error: string | null }> {
  return new Promise((resolve) => {
    const git = limitedGit(binary("git"), ["--no-pager", ...args]);
    const child = execFile(
      git.command,
      git.args,
      {
        cwd,
        timeout: 5_000,
        maxBuffer: 2 << 20,
        env: {
          ...withoutGitVariables(),
          ...NO_REMOTES,
          LC_ALL: "C",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
      (error, stdout, stderr) => resolve({ out: stdout, error: error ? String(stderr) || error.message : null }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** What git itself makes of a repository, to compare with what was worked out here. */
type GitView =
  | { kind: "none" } // no repository of its own there: git goes on to a folder above, or finds none
  | { kind: "failed" }
  | {
      kind: "ok";
      gitDir: string;
      common: string;
      /** Its work tree; null for a bare one. */
      top: string | null;
      /** `core.hooksPath` as git expands it. */
      hooks: string | null;
      /** The files it reads settings from, as it names them. */
      origins: string[];
    };
const views = new Map<string, { at: number; view: Promise<GitView> }>();
const MAX_VIEWS = 2_000;

async function askAll(cwd: string): Promise<GitView> {
  const which = ["--absolute-git-dir", "--git-common-dir", "--show-toplevel"];
  const where = await ask(cwd, ["rev-parse", ...which]);
  // The last one fails, after the others are said, where there is no work tree.
  let lines = where.out.split("\n").slice(0, -1);
  if (lines.length > which.length)
    // A line break in a name: one at a time.
    lines = (await Promise.all(which.map((one) => ask(cwd, ["rev-parse", one])))).flatMap(({ out, error }) =>
      error === null ? [out.replace(/\n$/, "")] : [],
    );
  const [gitDir, common, top = null] = lines;
  if (!gitDir || !common) return { kind: /not a git repository/i.test(where.error ?? "") ? "none" : "failed" };
  const list = await ask(cwd, ["config", "--list", "--show-origin", "-z"]);
  if (list.error !== null) return { kind: "failed" };
  // `file:<path>` and then `<name>\n<value>`, each ended by a NUL.
  const origins = [...new Set(list.out.split("\0").filter((_, index) => index % 2 === 0))].filter(Boolean);
  const hooks = await ask(cwd, ["config", "--type=path", "--get", "core.hooksPath"]);
  return {
    kind: "ok",
    gitDir,
    common,
    top,
    hooks: hooks.error === null ? hooks.out.replace(/\n$/, "") : null,
    origins: origins.map((origin) => origin.replace(/^file:/, "")),
  };
}
/** `key`: all that was read for this repository, so git is asked again when any of it is new, and every few minutes. */
function viewOf(cwd: string, key: string): Promise<GitView> {
  const known = views.get(key);
  if (known && Date.now() - known.at < WALK_TTL_MS) return known.view;
  if (views.size >= MAX_VIEWS) views.delete(views.keys().next().value!);
  const view = askAll(cwd);
  views.set(key, { at: Date.now(), view });
  view.then(
    (said) => said.kind !== "failed" || views.delete(key),
    () => views.delete(key),
  );
  return view;
}

type Settings = [name: string, value: string][];
/** What a config says, by git's own reading of its text: no repository is opened, and no other file it names is read. */
async function settings(text: Buffer): Promise<Settings | null> {
  const { out, error } = await ask("/", ["config", "--file", "-", "--no-includes", "--list", "-z"], text);
  if (error !== null) return null;
  return out
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf("\n");
      return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
    });
}

/** What matters of one config, whatever repository it is in: the lines to say, whether they are all of it, and where it leads. */
type Digest = {
  says: string[];
  whole: boolean;
  mark: string;
  hooks: string[];
  includes: string[];
  worktrees: string[];
  /** Folders of this computer it fetches from or pushes to. */
  folders: string[];
};
/** By the hash of the text, the last used last: git is asked again only about a text that is new. */
const digests = new Map<string, { digest: Promise<Digest | null>; bytes: number }>();
let kept = 0;

const SECRET = /pass|token|secret|auth/i;
function digestOf(text: Buffer): Promise<Digest | null> {
  const key = mark(text);
  const known = digests.get(key);
  if (known) {
    digests.delete(key);
    digests.set(key, known);
    return known.digest;
  }
  const entry = { digest: understand(text), bytes: 500 };
  digests.set(key, entry);
  kept += entry.bytes;
  const forget = (which: string) => {
    const old = digests.get(which);
    if (old && digests.delete(which)) kept -= old.bytes;
  };
  entry.digest.then(
    (digest) => {
      // One that failed for another reason than its text (a busy machine) is asked again.
      if (!digest || digests.get(key) !== entry) return forget(key);
      const more = 2 * JSON.stringify(digest).length;
      entry.bytes += more;
      kept += more;
      for (const oldest of digests.keys()) {
        if (kept <= MAX_KEPT_BYTES) break;
        forget(oldest);
      }
    },
    () => forget(key),
  );
  return entry.digest;
}
async function understand(text: Buffer): Promise<Digest | null> {
  const list = await settings(text);
  if (!list) return null;
  // `core.worktree` is said only when it leads out (`repoFindings`).
  const news = list.filter(([name, value]) => !harmless(name, value) && name.toLowerCase() !== "core.worktree");
  let whole = news.length <= MAX_SAYS;
  const says = news.slice(0, MAX_SAYS).map(([name, value]) => {
    const isSecret = SECRET.test(name);
    const line = `${visible(name)} = ${isSecret ? tr("repos.hidden") : visible(value)}`;
    if (isSecret || line.length > MAX_LINE) whole = false;
    return cut(line);
  });
  if (news.length > MAX_SAYS) says.push(tr("repos.more", { count: news.length - MAX_SAYS }));
  const values = (setting: RegExp) => [
    ...new Set(list.filter(([name, value]) => value && setting.test(name.toLowerCase())).map(([, value]) => value)),
  ];
  return {
    says,
    whole,
    mark: news.length ? mark(...news.flat()) : "",
    hooks: values(/^core\.hookspath$/),
    includes: values(/^include(?:if\.[^]+)?\.path$/),
    worktrees: values(/^core\.worktree$/),
    folders: [...new Set(list.map(([name, value]) => localFolder(name, value)).filter((folder) => folder !== null))],
  };
}

/**
 * What is left, in one look at a bot's folder, to read (bytes) and to keep of what is said (characters); and the git folders it met, in
 * which a link of any kind that leads out is said.
 */
export type Budget = { bytes: number; says: number; gitFolders: Set<string> };
const wholeBudget = (): Budget => ({ bytes: MAX_FOLDER_BYTES, says: MAX_FOLDER_SAYS, gitFolders: new Set() });

type Read = { bytes: Buffer } | "missing" | "unread" | "too big";
/** A plain file by its real path, never a pipe or a device. */
async function readPlain(file: string, most: number, budget: Budget): Promise<Read> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return "unread";
    if (stat.size > most || budget.bytes <= 0) return "too big";
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    budget.bytes -= length;
    return length > stat.size ? "unread" : { bytes: bytes.subarray(0, length) }; // it grew meanwhile
  } catch (error) {
    return gone(error) ? "missing" : "unread";
  } finally {
    await handle?.close();
  }
}
/** Git takes only the line break from the end of a `gitdir:` or `commondir` file. */
const pointer = (bytes: Buffer) => bytes.toString().replace(/[\r\n]+$/, "");

/** What git would run, reach or obey in one repository, by file. `root` is the bot's folder as it really is. */
export async function repoFindings(
  root: string,
  repo: FoundRepo,
  budget: Budget = wholeBudget(),
  /** Replaced by a test that needs git to have no answer. */
  askGit: typeof viewOf = viewOf,
): Promise<Finding[]> {
  const found = new Map<string, { says: string[]; marks: string[]; whole: boolean; blind: boolean }>();
  const at = (rel: string) => (path.isAbsolute(rel) ? rel : path.join(root, rel));
  const relative = (file: string) => inside(root, file) ?? file;
  const real = (rel: string) => resolveFrom("/", at(rel));
  let over = false;
  /** `what` is all that the lines stand for; without it (or with `whole` false) the row can't be accepted. */
  const say = (file: string, says: string[], what: (string | Buffer)[] | null, whole = true) => {
    if (budget.says <= 0) return void (over = true);
    budget.says -= file.length + says.join("").length + 100;
    const one = found.get(file) ?? { says: [], marks: [], whole: true, blind: true };
    one.says.push(...says);
    one.marks.push(what ? mark(...what) : "");
    one.whole &&= whole && what !== null;
    one.blind &&= what === null;
    found.set(file, one);
  };
  const all = (): Finding[] => [
    ...[...found].map(([file, one]) => ({
      file,
      says: one.says,
      mark: one.whole ? mark(...one.marks) : null,
      ...(one.blind ? { blind: true as const } : {}),
    })),
    ...(over ? [{ file: repo.git, says: [tr("repos.tooMuch")], mark: null, blind: true as const }] : []),
  ];
  /** A line that shows somebody's text; cut, it can't be accepted. */
  const line = (file: string, text: string, ...what: string[]) => say(file, [cut(text)], what, text.length <= MAX_LINE);
  const leads = (file: string, to: string) =>
    line(file, tr(inside(root, to) ? "repos.leadsWithin" : "repos.leads", { to: visible(to) }), "leads", to);

  /** Something git reads to answer at all couldn't be read here, or is too big: it isn't asked. */
  let unasked = false;
  /** The file as git reads it, through its links; one that is there and can't be read is said. `isBase`: git reads it to answer. */
  const read = async (rel: string, { most = MAX_CONFIG_BYTES, isBase = false } = {}) => {
    const target = await real(rel);
    const text = await readPlain(target, most, budget);
    if (text === "missing") return null;
    if (typeof text !== "string") return { target, bytes: text.bytes };
    say(rel, [tr(text === "too big" ? "repos.tooBig" : "repos.unread")], null);
    unasked ||= isBase;
    return null;
  };
  const list = async (rel: string): Promise<string[]> => {
    const names: string[] = [];
    try {
      for await (const { name } of await fs.opendir(at(rel))) {
        if (names.length >= MAX_NAMES) {
          say(rel, [tr("repos.tooMany", { count: MAX_NAMES })], null);
          break;
        }
        names.push(name);
      }
    } catch (error) {
      // One that can be entered and not listed still has what is in it run.
      if (!gone(error)) say(rel, [tr("repos.unread")], null);
    }
    return names.toSorted();
  };

  let git = repo.git;
  const stat = await fs.lstat(at(git)).catch(() => null);
  if (!stat) return [];
  /** Everything read that decides what git does here: git is asked again when any of it is new. */
  const basis: (string | Buffer)[] = [];
  if (!stat.isDirectory()) {
    // A link, or a file that names another git folder: one in the bot's folder is looked at there.
    let target = await real(git);
    if (!stat.isSymbolicLink() || (await fs.lstat(target).catch(() => null))?.isFile()) {
      const text = await read(git);
      if (!text) return all();
      const names = /^gitdir: ([^]+)$/.exec(pointer(text.bytes))?.[1];
      if (!names) return (say(git, [tr("repos.unread")], null), all());
      target = await resolveFrom(path.dirname(text.target), names);
    }
    const there = inside(root, target);
    if (!there) return (leads(git, target), all());
    git = there;
  }
  // A worktree's git folder has its settings and hooks in the one it is of; anywhere else that file is somebody's doing.
  const common = async (dir: string, own: string | null) => {
    const said = await read(path.join(dir, "commondir"), { isBase: own === null });
    if (!said) return null;
    basis.push(dir, said.bytes);
    const target = await resolveFrom(await real(dir), pointer(said.bytes));
    const there = inside(root, target);
    if (!there || (own === null ? path.dirname(dir) !== path.join(there, "worktrees") : there !== own))
      leads(path.join(dir, "commondir"), target);
    return there;
  };
  const ownGit = git;
  git = (await common(git, null)) ?? git;

  /** A config: its path, the folder an include in it starts from, and the git folder it is of. */
  type Config = { file: string; from: string; of: string; isBase: boolean };
  const configs: Config[] = [];
  const config = async (dir: string, name: string, isBase: boolean) =>
    void configs.push({ file: path.join(dir, name), from: await real(dir), of: dir, isBase });
  await config(git, "config", true);
  for (const dir of new Set([git, ownGit])) await config(dir, "config.worktree", true);
  const hookDirs = new Set([path.join(git, "hooks")]);
  /** Where git keeps an operation it was left in the middle of. */
  const halfway = [ownGit];
  for (const dir of [git, ownGit]) budget.gitFolders.add(dir);
  for (const dir of new Set([git, ownGit]))
    for (const name of await list(path.join(dir, "worktrees"))) {
      const worktree = path.join(dir, "worktrees", name);
      halfway.push(worktree);
      await common(worktree, dir);
      // Git makes neither of the last two there: they count only when its `commondir` is gone.
      await config(worktree, "config.worktree", false);
      await config(worktree, "config", false);
      hookDirs.add(path.join(worktree, "hooks"));
    }
  // What one includes is looked at as itself, and what that one includes.
  const seen = new Set<string>();
  const targets = new Set<string>();
  const folders: { file: string; value: string }[] = [];
  /** Where hooks may be, by what is written: git's own answer adds to these, and never takes their place. */
  const hooksPaths: string[] = [];
  const tops = new Set([await real(repo.at)]);
  for (let next = configs.shift(); next !== undefined; next = configs.shift()) {
    const { file, from, of, isBase } = next;
    const key = [file, from, of].join("\0");
    if (seen.has(key)) continue;
    if (seen.size >= MAX_CONFIGS) {
      say(path.join(git, "config"), [tr("repos.tooMany", { count: MAX_CONFIGS })], null);
      break;
    }
    seen.add(key);
    const text = await read(file, { isBase });
    basis.push(key, text ? text.target : "", text ? text.bytes : "");
    if (!text) continue;
    targets.add(text.target);
    const digest = await digestOf(text.bytes);
    if (!digest) {
      say(file, [tr("repos.unread")], null);
      continue;
    }
    if (digest.says.length) say(file, digest.says, [digest.mark], digest.whole);
    // Git goes there from its own folder, and takes a `~` for a name like any other.
    for (const value of digest.worktrees) {
      const to = await resolveFrom(await real(of), value);
      tops.add(to);
      if (!inside(root, to)) line(file, `core.worktree = ${visible(value)}`, "worktree", to);
    }
    for (const value of digest.includes) {
      const to = expand(value);
      if (to === null) say(file, [tr("repos.unfollowed", { to: cut(visible(value)) })], null);
      else
        configs.push({
          file: relative(await resolveFrom(from, to)),
          from: await resolveFrom(from, to.slice(0, to.lastIndexOf("/") + 1)),
          of,
          isBase,
        });
    }
    hooksPaths.push(...digest.hooks);
    for (const value of digest.folders) folders.push({ file, value });
  }

  for (const value of hooksPaths) {
    const to = expand(value.replace(/^:\(optional\)/, ""));
    if (to !== null && to !== "/dev/null") for (const top of tops) hookDirs.add(relative(await resolveFrom(top, to)));
  }

  // And what git itself makes of it: more to look at, and never less. Where it goes somewhere this didn't, that is said, whatever is there.
  const cwd = await real(repo.at);
  const head = await read(path.join(ownGit, "HEAD"), { isBase: true });
  basis.push(cwd, head ? head.bytes : ""); // an include may be for one branch
  const view: GitView = unasked ? { kind: "failed" } : await askGit(cwd, mark(...basis));
  let top = cwd;
  if (view.kind === "failed") say(repo.git, [tr("repos.unasked")], null);
  else if (view.kind === "ok") {
    const gitDir = await resolveFrom(cwd, view.gitDir);
    // Or it isn't one after all, and git goes on to a folder above, looked at there or not the bot's.
    const isAbove = cwd !== path.dirname(gitDir) && inside(path.dirname(gitDir), cwd) !== null;
    if (gitDir === (await real(ownGit)) || !isAbove) {
      if (gitDir !== (await real(ownGit))) leads(repo.git, gitDir);
      const shared = await resolveFrom(cwd, view.common);
      if (shared !== (await real(git)) && !found.has(path.join(ownGit, "commondir")))
        leads(path.join(ownGit, "commondir"), shared);
      top = view.top === null ? gitDir : await resolveFrom(cwd, view.top);
      const isSaid = [...found.values()].some(({ says }) => says.some((said) => said.startsWith("core.worktree")));
      if (!inside(root, top) && !isSaid) leads(path.join(git, "config"), top);
      for (const origin of view.origins) {
        const target = await resolveFrom(cwd, origin);
        if (!targets.has(target)) say(relative(target), [tr("repos.unfollowed", { to: cut(visible(origin)) })], null);
      }
      if (view.hooks) hookDirs.add(relative(await resolveFrom(top, view.hooks)));
    }
  }
  // Git goes on with what it was in the middle of, commands and all.
  for (const dir of halfway)
    for (const name of ["rebase-merge", "rebase-apply", "sequencer"]) {
      const rel = path.join(dir, name);
      const names = await list(rel);
      if (!names.length) continue;
      const what: (string | Buffer)[] = ["halfway"];
      let whole = true;
      for (const one of names) {
        const text = await readPlain(await real(path.join(rel, one)), MAX_HOOK_BYTES, budget);
        if (typeof text === "string")
          whole = false; // it could change without a word
        else what.push(one, text.bytes);
      }
      say(rel, [tr("repos.halfway")], what, whole);
    }
  for (const { file, value } of folders) {
    const to = await resolveFrom(top, value);
    if (value.startsWith("~") || !inside(root, to))
      line(file, tr("repos.remote", { to: visible(value) }), "remote", value, to);
  }
  // Remotes as git kept them long ago, which it still reads.
  for (const kind of ["remotes", "branches"])
    for (const name of await list(path.join(git, kind))) {
      const rel = path.join(git, kind, name);
      const text = await read(rel);
      if (text?.bytes.length) line(rel, visible(text.bytes.toString().trim()), text.bytes.toString("latin1"));
    }
  for (const dir of hookDirs) {
    const names: string[] = [];
    const what: (string | Buffer)[] = ["hooks"];
    for (const name of await list(dir)) {
      if (!/^[a-z0-9-]+$/.test(name)) continue; // git runs a hook by its name: never `x.sample`
      const rel = path.join(dir, name);
      // `lstat` of the resolved path: Node 22 under `--permission` ends the process when a promised `stat` is denied.
      const hook = await fs.lstat(await real(rel)).catch(() => null);
      if (!hook || !hook.isFile() || !(hook.mode & 0o111)) continue;
      const text = await read(rel, { most: MAX_HOOK_BYTES });
      if (!text) continue;
      names.push(name);
      what.push(name, text.target, createHash("sha256").update(text.bytes).digest());
    }
    if (!names.length) continue;
    const text = tr("repos.hooks", { count: names.length, names: names.join(", ") });
    say(dir, [cut(text)], what, text.length <= MAX_LINE);
  }
  return all();
}

/**
 * The links that lead out (`out`) from the folders git writes in, and from those a link in one of them leads to (`within`), and so on. Each
 * link is looked at once, however the folders are in each other.
 */
export function gitLinks(gitFolders: Iterable<string>, out: string[], within: Search["folderLinks"]): string[] {
  const links: { at: string; to: string | null }[] = [...out.map((at) => ({ at, to: null })), ...within];
  links.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  /** For each link, the first from it on that wasn't looked at. */
  const next = links.map((_, index) => index);
  next.push(links.length);
  const from = (index: number) => {
    let first = index;
    while (next[first] !== first) first = next[first]!;
    while (next[index] !== first) {
      const after = next[index]!;
      next[index] = first;
      index = after;
    }
    return first;
  };
  const found: string[] = [];
  const seen = new Set<string>();
  const todo = [...gitFolders];
  for (let folder = todo.pop(); folder !== undefined; folder = todo.pop()) {
    if (seen.has(folder)) continue;
    seen.add(folder);
    const start = folder === "." ? "" : folder + path.sep;
    let [low, high] = [0, links.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (links[middle]!.at < start) low = middle + 1;
      else high = middle;
    }
    for (let index = from(low); index < links.length; index = from(index)) {
      const { at, to } = links[index]!;
      if (!at.startsWith(start)) break;
      if (to === null) found.push(at);
      else todo.push(to);
      next[index] = index + 1;
    }
  }
  return found.toSorted();
}
const idOf = (root: string, repo: FoundRepo) => `${REPO_RUNS_CHECK}${mark(root, repo.git).slice(0, 16)}`;
const whereOf = (root: string, finding: Finding) => path.resolve(root, finding.file);
type Shown = NonNullable<HealthCheck["files"]>[number];
/** Places, one to a line, up to what a row holds. */
function places(list: string[], says: string[] = []): Shown[] {
  const shown: Shown[] = [];
  let text = 0;
  for (const where of list) {
    const file = cut(visible(where));
    text += file.length + says.join("").length;
    if (shown.length >= MAX_PLACES || text > MAX_PLACES_TEXT) break;
    shown.push({ file, says });
  }
  const rest = list.length - shown.length;
  return rest ? [...shown, { file: tr("repos.more", { count: rest }), says: [] }] : shown;
}

const linkFindings = (root: string, links: string[]): Promise<Finding[]> =>
  Promise.all(
    links.map(async (at) => {
      const to = await targetOf(path.join(root, at));
      if (to === null) return { file: at, says: [tr("repos.endless")], mark: null, blind: true as const };
      const said = tr("repos.leads", { to: visible(to) });
      return { file: at, says: [cut(said)], mark: said.length <= MAX_LINE ? mark("link", to) : null };
    }),
  );

/** What can be accepted goes first, then what is shown in part, then what couldn't be looked at: none of it holds back the others. */
const rank = (finding: Finding) => (finding.mark ? 0 : finding.blind ? 2 : 1);

/** Each file, and the marks the owner accepted of it: more than one when two repositories make something else of the same file. */
type Accepted = Record<string, string>;
const MAX_MARKS = 8;
const isAccepted = (known: Accepted, where: string, one: string | null) =>
  one !== null && typeof known[where] === "string" && known[where].split(" ").includes(one);
const withMark = (known: Accepted, where: string, one: string) =>
  [one, ...(typeof known[where] === "string" ? known[where].split(" ") : []).filter((old) => old !== one)]
    .slice(0, MAX_MARKS)
    .join(" ");

export function createRepoNotices({
  file,
  beforeWrite = () => {},
  folders,
  now = () => Date.now(),
  budgetMs = 3_500,
  findings: findingsOf = repoFindings,
}: {
  /** What the owner accepted: each file and its mark. In the keys' folder, which no bot reads or writes. */
  file: string;
  beforeWrite?: () => void;
  /** The bots' folders on this computer; none while there is nothing to look at (isolation off, another system). */
  folders: () => Promise<RepoFolder[]>;
  now?: () => number;
  /** How long one answer waits, under Health's own limit: what isn't looked at by then is named, and goes on for the next one. */
  budgetMs?: number;
  /** Replaced by a test that needs a slow one. */
  findings?: typeof repoFindings;
}) {
  /** `links`: the row of the links in the folder that lead out of it. */
  type Seen = { folder: RepoFolder; root: string; repo: FoundRepo; findings: Finding[]; order: number; links?: true };
  /** What of one bot's folder is out of its place, or wasn't looked at. */
  type Rest = { folder: RepoFolder; elsewhere: string[]; unread: string[]; big: boolean; left: Map<string, string> };
  /** One look at one bot's folder. */
  type Look = { seen: Map<string, Seen>; rest: Rest; done: Promise<void> };
  const walks = new Map<string, { at: number; found: Promise<Search> }>();
  /** What each folder's last whole look saw, and the look that is on its way: each by itself, so a slow one delays nobody else's. */
  const last = new Map<string, Look["seen"]>();
  const running = new Map<string, Look>();
  /** The rows of the last answer, by what their button sends. */
  let showed = new Map<string, Row>();
  let pending: Promise<unknown> = Promise.resolve();

  const accepted = async (): Promise<Accepted> => {
    const parsed: unknown = await fs
      .readFile(file, "utf8")
      .then((text) => JSON.parse(text))
      .catch(() => null); // missing or unreadable: nothing is accepted
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Accepted) : {};
  };
  function reposOf(root: string) {
    const known = walks.get(root);
    if (known && now() - known.at < WALK_TTL_MS) return known.found;
    const found = findRepos(root);
    walks.set(root, { at: now(), found });
    return found;
  }

  function lookAt(folder: RepoFolder): Look {
    const already = running.get(folder.dir);
    if (already) return already;
    const seen: Look["seen"] = new Map();
    const rest: Rest = { folder, elsewhere: [], unread: [], big: false, left: new Map([[folder.dir, folder.dir]]) };
    const all = async () => {
      const root = await fs.realpath(folder.dir).catch(() => null);
      if (!root) return void rest.left.clear();
      const { repos, links, fileLinks, folderLinks, unread, partial } = await reposOf(root);
      rest.big = partial;
      rest.unread = unread.map((rel) => path.join(root, rel));
      const budget = wholeBudget();
      for (const { git } of repos) budget.gitFolders.add(git);
      const sayLinks = async () => {
        const ofGit = gitLinks(budget.gitFolders, fileLinks, folderLinks);
        if (!links.length && !ofGit.length) return;
        const findings = await linkFindings(root, [...ofGit, ...links]);
        const id = `${REPO_RUNS_CHECK}links-${mark(root).slice(0, 16)}`;
        seen.set(id, { folder, root, repo: { at: ".", git: "." }, findings, order: -1, links: true });
      };
      await sayLinks();
      const todo = repos.map((repo, order) => ({ id: idOf(root, repo), repo, order }));
      for (const { id, repo } of todo) rest.left.set(id, path.join(root, repo.at));
      rest.left.delete(folder.dir);
      const work = async () => {
        for (let one = todo.shift(); one; one = todo.shift()) {
          const { id, repo, order } = one;
          if (budget.bytes <= 0 || budget.says <= 0) {
            rest.left.delete(id);
            rest.big = true;
            continue;
          }
          const inPlace =
            repo.at === "." || repo.at.split(path.sep)[0] === REPOS_DIR || repo.git.includes(`.git${path.sep}`);
          if (folder.own && !inPlace && (await fs.lstat(path.join(root, repo.git)).catch(() => null)))
            rest.elsewhere.push(path.join(root, repo.at));
          seen.set(id, { folder, root, repo, order, findings: await findingsOf(root, repo, budget) });
          rest.left.delete(id);
        }
      };
      await Promise.all([work(), work()]);
      await sayLinks(); // and in the git folders those led to
    };
    const look: Look = {
      seen,
      rest,
      done: all()
        .then(() => void last.set(folder.dir, seen))
        .finally(() => running.delete(folder.dir)),
    };
    look.done.catch(() => {}); // told to who waits for it
    running.set(folder.dir, look);
    return look;
  }

  /** One repository with something the owner didn't accept. `hidden`: the files of it nobody could look at, when others are shown. */
  type Row = Seen & { id: string; shown: string; more: number; hidden: Finding[] };
  function rowsOf(seen: Iterable<[string, Seen]>, known: Accepted): Row[] {
    const told = new Set<string>(); // a worktree and its repository share their files: said once
    return [...seen]
      .toSorted(([, a], [, b]) => a.order - b.order) // as they were found, never as they were looked at: a row stays the same
      .flatMap(([id, one]): Row[] => {
        const news = one.findings
          .filter((finding) => {
            const where = whereOf(one.root, finding);
            const what = `${where}\0${finding.mark}`;
            if (isAccepted(known, where, finding.mark) || told.has(what)) return false;
            told.add(what);
            return true;
          })
          .toSorted((a, b) => rank(a) - rank(b));
        if (!news.length) return [];
        const clear = news.filter((finding) => !finding.blind);
        const from = clear.length ? clear : news;
        const hidden = clear.length ? news.slice(clear.length) : [];
        // Only what the row shows is accepted with it: the rest comes in its place.
        const findings = from.slice(0, MAX_FILES);
        const shown = mark(...findings.flatMap((finding) => [finding.file, finding.mark ?? ""])).slice(0, 32);
        return [{ ...one, id, findings, shown, more: from.length - findings.length, hidden }];
      })
      .toSorted((a, b) => (a.links ? 0 : rank(a.findings[0]!)) - (b.links ? 0 : rank(b.findings[0]!)));
  }

  /** The rows of one bot's folder. */
  function folderRows(root: string, rows: Row[]): HealthCheck[] {
    const { folder } = rows[0]!;
    const name = cut(visible(folder.name), 80);
    const list: HealthCheck[] = [];
    const base = {
      group: "data" as const,
      title: tr("repos.title", { name }),
      state: "warn" as const,
      action: { id: "guide" as const, label: tr("repos.show") },
      needsYou: true,
    };
    const blind = rows.filter((row) => row.findings[0]!.blind && !row.links);
    const clear = rows.filter((row) => !blind.includes(row));
    for (const row of clear.slice(0, MAX_ROWS)) {
      const { id, repo, findings, shown, more, hidden, links } = row;
      const where = path.join(root, repo.at);
      const nameOf = (finding: Finding) =>
        cut(visible(inside(where, whereOf(root, finding)) ?? whereOf(root, finding)));
      const whole = findings.filter((finding) => finding.mark).length;
      showed.set(`${id}/${shown}`, row);
      list.push({
        ...base,
        id,
        ...(links ? { title: tr("repos.linksTitle", { name }) } : {}),
        message: links
          ? tr("repos.links", { count: findings.length + more })
          : tr(folder.own ? "repos.message" : "repos.messageProject"),
        place: cut(visible(where)),
        files: [
          ...findings.map((finding) => ({ file: nameOf(finding), says: finding.says })),
          ...(hidden.length
            ? [
                {
                  file: tr("repos.hiddenFiles", { count: hidden.length }),
                  says: hidden
                    .slice(0, MAX_FILES)
                    .map((finding) => cut(`${nameOf(finding)}: ${finding.says.join("; ")}`)),
                },
              ]
            : []),
        ],
        guide: [
          ...(more ? [tr(whole ? "repos.moreFiles" : "repos.moreCut", { count: more })] : []),
          tr("repos.how", { name }),
          ...(whole ? [tr("repos.acceptWhen")] : []),
          ...(whole < findings.length || hidden.length ? [tr("repos.cantAccept")] : []),
        ],
        ...(whole
          ? {
              also: {
                id: "accept-repo" as const,
                label: tr("repos.accept"),
                param: `${id}/${shown}`,
                confirm: tr("repos.confirm", { product: PRODUCT_NAME }),
              },
            }
          : {}),
      });
    }
    const placeOf = ({ repo }: Row) => repo.at; // from the folder the row names
    const rest = clear.slice(MAX_ROWS);
    if (rest.length)
      list.push({
        ...base,
        id: `${REPO_RUNS_CHECK}more-${mark(root).slice(0, 16)}`,
        message: tr("repos.moreRows", { count: rest.length }),
        place: cut(visible(root)),
        files: places(rest.map(placeOf)),
        guide: [tr("repos.moreRowsHow"), tr("repos.how", { name })],
      });
    if (blind.length)
      list.push({
        ...base,
        id: `${REPO_RUNS_CHECK}blind-${mark(root).slice(0, 16)}`,
        title: tr("repos.blindTitle", { name }),
        message: tr("repos.blind", { count: blind.length }),
        place: cut(visible(root)),
        files:
          blind.length <= MAX_FILES
            ? blind.map((row) => ({
                file: cut(visible(placeOf(row))),
                says: row.findings.map((one) => cut(`${visible(one.file)}: ${one.says.join("; ")}`)),
              }))
            : places(blind.map(placeOf)),
        guide: [tr("repos.how", { name }), tr("repos.cantAccept")],
      });
    return list;
  }

  async function checks(): Promise<HealthCheck[]> {
    const looks = (await folders()).map(lookAt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(looks.map(({ done }) => done)),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, budgetMs))),
    ]).finally(() => clearTimeout(timer));
    const seen = new Map<string, Seen>();
    for (const look of looks) {
      const { folder, left } = look.rest;
      // What there wasn't time for keeps what was said of it before.
      for (const [id, one] of last.get(folder.dir) ?? [])
        if (left.has(folder.dir) || left.has(id) || (left.size && one.links)) seen.set(id, one);
      for (const [id, one] of look.seen) seen.set(id, one);
    }
    const rests = looks.map(({ rest }) => rest);
    const byFolder = new Map<string, Row[]>();
    for (const row of rowsOf(seen, await accepted())) byFolder.set(row.root, [...(byFolder.get(row.root) ?? []), row]);
    showed = new Map();
    const list = [...byFolder].flatMap(([root, rows]) => folderRows(root, rows));
    for (const { folder, elsewhere, unread, big, left } of rests) {
      const name = cut(visible(folder.name), 80);
      const id = mark(folder.dir).slice(0, 16);
      const action = { id: "guide" as const, label: tr("repos.show") };
      if (elsewhere.length)
        list.push({
          id: `${ELSEWHERE_CHECK}-${id}`,
          group: "data",
          title: tr("repos.elsewhere", { name }),
          state: "optional",
          message: tr("repos.elsewhereText", { count: elsewhere.length, dir: REPOS_DIR }),
          action,
          files: places(elsewhere),
          guide: [tr("repos.move", { dir: REPOS_DIR })],
        });
      const missed = [
        ...(big ? [{ file: cut(visible(folder.dir)), says: [tr("repos.missedBig")] }] : []),
        ...places(unread, [tr("repos.missedUnread")]),
        ...places([...new Set(left.values())], [tr("repos.missedTime")]),
      ];
      if (missed.length)
        list.push({
          id: `${PARTIAL_CHECK}-${id}`,
          group: "data",
          title: tr("repos.partial", { name }),
          state: "warn",
          message: tr("repos.partialText"),
          action,
          files: missed,
          guide: [tr("repos.partialHow")],
          // What there wasn't time for goes on by itself; the rest waits on somebody.
          ...(unread.length || big ? { needsYou: true } : {}),
        });
    }
    return list;
  }

  /** Accepts what the row showed, and only that: false when it says something else by now. */
  function accept(param: unknown): Promise<boolean> {
    const work = pending.then(async () => {
      const row = typeof param === "string" ? showed.get(param) : undefined;
      if (!row) return false;
      const again = row.links
        ? await linkFindings(
            row.root,
            row.findings.map((finding) => finding.file),
          )
        : await findingsOf(row.root, row.repo);
      const found = new Map(again.map((finding) => [finding.file, finding.mark]));
      if (row.findings.some((finding) => found.get(finding.file) !== finding.mark)) return false;
      const marked = row.findings.filter((finding) => finding.mark);
      if (!marked.length) return false;
      const known = await accepted();
      for (const finding of marked) {
        const where = whereOf(row.root, finding);
        known[where] = withMark(known, where, finding.mark!);
      }
      beforeWrite();
      await replaceFile(file, `${JSON.stringify(known, null, 2)}\n`, 0o600);
      return true;
    });
    pending = work.catch(() => {});
    return work;
  }
  return { checks, accept };
}
