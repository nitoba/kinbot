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
import { tr } from "./owner-language.mts";
import { harmless, plainAddress } from "./repo-settings.mts";
import { replaceFile } from "./safe-write.mts";

export const REPO_RUNS_CHECK = "repo-runs:";
const ELSEWHERE_CHECK = "repos-elsewhere";
const PARTIAL_CHECK = "repos-partial";
export const isRepoCheck = (id: string) =>
  id.startsWith(REPO_RUNS_CHECK) || id === ELSEWHERE_CHECK || id === PARTIAL_CHECK;

/** A bot's folder. `own`: Kinbot's (under the bots' folder), and not a project of the owner's. */
export type RepoFolder = { slug: string; name: string; dir: string; own: boolean };

/** What git would run, reach or obey because of one file. `mark` is of all it says; null when the row can't show it whole. */
export type Finding = { file: string; says: string[]; mark: string | null };
/** A repository in a bot's folder: the folder it is of (`at`) and its git folder (`git`), from the bot's. `link`: `at` leads out. */
export type FoundRepo = { at: string; git: string; link?: true };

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
/** Files one config leads to. */
const MAX_CONFIGS = 200;
/** What a row shows: lines of a file, characters of a line, files; and the rows of one bot's folder. */
const MAX_SAYS = 12;
const MAX_LINE = 400;
const MAX_FILES = 8;
const MAX_ROWS = 5;
/** Places named in a row of what wasn't looked at, or is out of its place. */
const MAX_PLACES = 12;

const gone = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Text a bot wrote, on one line and with nothing hidden in it: what turns the reading around, breaks the line or has no shape is spelled out. */
export const visible = (text: string) =>
  text.replace(
    /[\p{C}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu,
    (one) => `‹U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}›`,
  );
const cut = (text: string, most = MAX_LINE) => (text.length > most ? `${text.slice(0, most)}…` : text);

const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? rel || "." : null;
};

/** Where `to` leads from `base` (already real), one name at a time as the system does: `..` after a link is above where the link leads. */
export async function resolveFrom(base: string, to: string): Promise<string> {
  let at = to.startsWith("/") ? "/" : base;
  let missing = false;
  for (const name of to.split("/")) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, name);
    const real: string | null = missing ? null : await fs.realpath(next).catch(() => null);
    missing = real === null;
    at = real ?? next;
  }
  return at;
}
/** A path as git expands it in a setting; null for somebody else's home or git's own folder, which nobody can follow here. */
function expand(value: string): string | null {
  if (value.startsWith("%(")) return null;
  const home = /^~([^/]*)(.*)$/s.exec(value);
  if (!home) return value;
  if (home[1] !== "" && home[1] !== userInfo().username) return null;
  return homedir() + home[2];
}

/** What a search found: the repositories, the places it couldn't look at, and whether there was more than it looks at. */
export type Search = { repos: FoundRepo[]; unread: string[]; partial: boolean };

/** The folder from `dir` up in which git finds a repository, or null. */
async function repositoryAbove(dir: string): Promise<string | null> {
  for (let at = dir; ; at = path.dirname(at)) {
    const has = (name: string) =>
      fs.lstat(path.join(at, name)).then(
        () => true,
        () => false,
      );
    if ((await has(".git")) || ((await has("HEAD")) && ((await has("objects")) || (await has("commondir"))))) return at;
    if (at === path.dirname(at)) return null;
  }
}

/**
 * Every repository in `root`, a level at a time: a `.git` (folder, file or link), a bare one, the ones git keeps inside another's git
 * folder, and those a link in the bot's folder leads out to. Nothing is skipped because of what is beside it. What is in a
 * `node_modules` is looked at last.
 */
export async function findRepos(root: string, max = MAX_ENTRIES): Promise<Search> {
  const repos: FoundRepo[] = [];
  const unread: string[] = [];
  const gitFolders = new Set<string>();
  let level = [""];
  let last: string[] = [];
  let seen = 0;
  while (level.length || last.length) {
    if (!level.length) [level, last] = [last, []];
    const next: string[] = [];
    for (const rel of level) {
      const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch((error) => {
        if (!gone(error)) unread.push(rel || ".");
        return [];
      });
      // Git's own store of objects has a file for each: they count for little.
      for (const entry of entries) seen += entry.isFile() && /^[0-9a-f]{38,62}$/.test(entry.name) ? 0.05 : 1;
      const names = new Set(entries.map(({ name }) => name));
      const isOwnGit = path.basename(rel) === ".git";
      // A worktree's folder in its repository's, which looks at it.
      const isWorktree =
        path.basename(path.dirname(rel)) === "worktrees" && gitFolders.has(path.dirname(path.dirname(rel)));
      if (
        names.has("HEAD") &&
        ((names.has("objects") && names.has("refs")) || names.has("commondir")) &&
        !isOwnGit &&
        !isWorktree
      ) {
        repos.push({ at: rel || ".", git: rel || "." });
        gitFolders.add(rel || ".");
      }
      for (const entry of entries) {
        const at = path.join(rel, entry.name);
        if (entry.name.includes("\uFFFD"))
          unread.push(at); // its name isn't text, so its path can't be followed
        else if (entry.name === ".git") {
          repos.push({ at: rel || ".", git: at });
          gitFolders.add(at);
          if (entry.isDirectory()) next.push(at);
        } else if (entry.isDirectory()) (entry.name === "node_modules" ? last : next).push(at);
        else if (entry.isSymbolicLink()) {
          const target = await fs.realpath(path.join(root, at)).catch((error) => {
            if (!gone(error) && error.code !== "ELOOP") unread.push(at);
            return null;
          });
          if (!target || inside(root, target)) continue;
          const isFolder = await fs.lstat(target).then(
            (stat) => stat.isDirectory(),
            () => false,
          );
          if (isFolder && (await repositoryAbove(target))) repos.push({ at, git: at, link: true });
        }
      }
      if (seen > max) return { repos, unread, partial: true };
    }
    level = next;
  }
  return { repos, unread, partial: false };
}

type Settings = [name: string, value: string][];
/** What a config says, by git's own reading of its text: no repository is opened, and no other file it names is read. */
function settings(text: Buffer): Promise<Settings | null> {
  return new Promise((resolve) => {
    const child = execFile(
      binary("git"),
      ["config", "--file", "-", "--no-includes", "--list", "-z"],
      {
        cwd: "/",
        timeout: 10_000,
        maxBuffer: 2 << 20,
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      },
      (error, stdout) =>
        resolve(
          error
            ? null
            : stdout
                .split("\0")
                .filter(Boolean)
                .map((entry) => {
                  const at = entry.indexOf("\n");
                  return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
                }),
        ),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(text);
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
  };
}

/** What is left, in one look at a bot's folder, to read (bytes) and to keep of what is said (characters). */
export type Budget = { bytes: number; says: number };
const wholeBudget = (): Budget => ({ bytes: MAX_FOLDER_BYTES, says: MAX_FOLDER_SAYS });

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
export async function repoFindings(root: string, repo: FoundRepo, budget: Budget = wholeBudget()): Promise<Finding[]> {
  const found = new Map<string, { says: string[]; marks: string[]; whole: boolean }>();
  const at = (rel: string) => path.join(root, rel);
  let over = false;
  /** `what` is all that the lines stand for; without it (or with `whole` false) the row can't be accepted. */
  const say = (file: string, says: string[], what: (string | Buffer)[] | null, whole = true) => {
    if (budget.says <= 0) return void (over = true);
    budget.says -= file.length + says.join("").length + 100;
    const one = found.get(file) ?? { says: [], marks: [], whole: true };
    one.says.push(...says);
    one.marks.push(what ? mark(...what) : "");
    one.whole &&= whole && what !== null;
    found.set(file, one);
  };
  const all = (): Finding[] => [
    ...[...found].map(([file, one]) => ({ file, says: one.says, mark: one.whole ? mark(...one.marks) : null })),
    ...(over ? [{ file: repo.git, says: [tr("repos.tooMuch")], mark: null }] : []),
  ];
  const leads = (file: string, to: string) =>
    say(
      file,
      [cut(tr(inside(root, to) ? "repos.leadsWithin" : "repos.leads", { to: visible(to) }))],
      ["leads", to],
      to.length < MAX_LINE / 2,
    );
  const relative = (file: string) => inside(root, file) ?? file;
  const real = (rel: string) => resolveFrom("/", path.isAbsolute(rel) ? rel : at(rel));

  /** The file as git reads it, through its links; one that is there and can't be read is said. */
  const read = async (rel: string, most = MAX_CONFIG_BYTES) => {
    const target = await real(rel);
    const text = await readPlain(target, most, budget);
    if (text === "missing") return null;
    if (typeof text !== "string") return { target, bytes: text.bytes };
    say(rel, [tr(text === "too big" ? "repos.tooBig" : "repos.unread")], null);
    return null;
  };
  const list = async (rel: string) =>
    (
      await fs.readdir(path.isAbsolute(rel) ? rel : at(rel)).catch((error) => {
        // One that can be entered and not listed still has what is in it run.
        if (!gone(error)) say(rel, [tr("repos.unread")], null);
        return [];
      })
    ).toSorted();

  let git = repo.git;
  const stat = await fs.lstat(at(git)).catch(() => null);
  if (!stat) return [];
  if (repo.link) return (leads(git, await real(git)), all());
  if (!stat.isDirectory()) {
    // A link, or a file that names another git folder: one in the bot's folder is looked at there.
    let target = await real(git);
    if (!stat.isSymbolicLink() || (await fs.lstat(target).catch(() => null))?.isFile()) {
      const text = await read(git);
      if (!text) return all();
      const names = /^gitdir: ([^]+)$/.exec(pointer(text.bytes))?.[1];
      if (!names) return (say(git, [tr("repos.unread")], ["unread", text.bytes]), all());
      target = await resolveFrom(path.dirname(text.target), names);
    }
    const there = inside(root, target);
    if (!there) return (leads(git, target), all());
    git = there;
  }
  // A worktree's git folder has its settings and hooks in the one it is of; anywhere else that file is somebody's doing.
  const common = async (dir: string, own: string | null) => {
    const said = await read(path.join(dir, "commondir"));
    if (!said) return null;
    const target = await resolveFrom(await real(dir), pointer(said.bytes));
    const there = inside(root, target);
    if (!there || (own === null ? path.dirname(dir) !== path.join(there, "worktrees") : there !== own))
      leads(path.join(dir, "commondir"), target);
    return there;
  };
  const ownGit = git;
  git = (await common(git, null)) ?? git;

  const configs = [path.join(git, "config"), path.join(git, "config.worktree"), path.join(ownGit, "config.worktree")];
  const hookDirs = new Set([path.join(git, "hooks")]);
  for (const name of await list(path.join(git, "worktrees"))) {
    const dir = path.join(git, "worktrees", name);
    await common(dir, git);
    // Git makes neither of the last two there: they count only when its `commondir` is gone.
    configs.push(path.join(dir, "config.worktree"), path.join(dir, "config"));
    hookDirs.add(path.join(dir, "hooks"));
  }
  // What one includes is looked at as itself, and what that one includes.
  const seen = new Set<string>();
  for (let next = configs.shift(); next !== undefined; next = configs.shift()) {
    if (seen.has(next)) continue;
    if (seen.size >= MAX_CONFIGS) {
      say(path.join(git, "config"), [tr("repos.tooMany", { count: MAX_CONFIGS })], null);
      break;
    }
    seen.add(next);
    const text = await read(next);
    if (!text) continue;
    const digest = await digestOf(text.bytes);
    if (!digest) {
      say(next, [tr("repos.unread")], ["unread", text.bytes]);
      continue;
    }
    if (digest.says.length) say(next, digest.says, [digest.mark], digest.whole);
    for (const value of digest.worktrees) {
      const file = expand(value);
      const to = file === null ? null : await resolveFrom(await real(git), file);
      if (to !== null && inside(root, to)) continue;
      const line = `core.worktree = ${visible(value)}`;
      say(next, [cut(line)], to === null ? null : ["worktree", to], line.length <= MAX_LINE);
    }
    for (const value of digest.includes) {
      const file = expand(value);
      if (file === null) say(next, [tr("repos.unfollowed", { to: cut(visible(value)) })], null);
      else configs.push(relative(await resolveFrom(path.dirname(text.target), file)));
    }
    for (const value of digest.hooks) {
      const dir = expand(value);
      if (dir === null) say(next, [tr("repos.unfollowed", { to: cut(visible(value)) })], null);
      else if (dir !== "/dev/null") hookDirs.add(relative(await resolveFrom(await real(repo.at), dir)));
    }
  }
  // Remotes as git kept them long ago, which it still reads.
  for (const kind of ["remotes", "branches"])
    for (const name of await list(path.join(git, kind))) {
      const rel = path.join(git, kind, name);
      const text = await read(rel);
      const lines = (text?.bytes.toString() ?? "").split("\n").filter(Boolean);
      const news = lines.filter((line) => !plainAddress(line.replace(/^URL:\s*/, "")));
      if (text && news.length)
        say(
          rel,
          news.slice(0, MAX_SAYS).map((line) => cut(visible(line))),
          [text.bytes],
          news.length <= MAX_SAYS && news.every((line) => visible(line).length <= MAX_LINE),
        );
    }
  for (const dir of hookDirs)
    for (const name of await list(dir)) {
      if (!/^[a-z0-9-]+$/.test(name)) continue; // git runs a hook by its name: never `x.sample`
      const rel = path.join(dir, name);
      // `lstat` of the resolved path: Node 22 under `--permission` ends the process when a promised `stat` is denied.
      const hook = await fs.lstat(await real(rel)).catch(() => null);
      if (!hook || !hook.isFile() || !(hook.mode & 0o111)) continue;
      const text = await read(rel, MAX_HOOK_BYTES);
      if (text) say(rel, [tr("repos.hook")], ["hook", text.target, text.bytes]);
    }
  return all();
}

const idOf = (root: string, repo: FoundRepo) => `${REPO_RUNS_CHECK}${mark(root, repo.git).slice(0, 16)}`;
const whereOf = (root: string, finding: Finding) => path.resolve(root, finding.file);
type Shown = NonNullable<HealthCheck["files"]>[number];
/** Places, one to a line, up to what a row holds. */
const places = (list: string[], says: string[] = []): Shown[] => [
  ...list.slice(0, MAX_PLACES).map((where) => ({ file: cut(visible(where)), says })),
  ...(list.length > MAX_PLACES ? [{ file: tr("repos.more", { count: list.length - MAX_PLACES }), says }] : []),
];

type Accepted = Record<string, string>;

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
  type Seen = { folder: RepoFolder; root: string; repo: FoundRepo; findings: Finding[] };
  type Pass = {
    seen: Map<string, Seen>;
    /** What isn't looked at yet: a folder, then each repository in it. */
    left: Map<string, string>;
    elsewhere: string[];
    unread: string[];
    partial: string[];
    done: Promise<void>;
  };
  const walks = new Map<string, { at: number; found: Promise<Search> }>();
  let last = new Map<string, Seen>();
  /** The rows of the last answer, by what their button sends. */
  let showed = new Map<string, Row>();
  let running: Pass | null = null;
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

  /** Looks at every bot's folder side by side, so one with a thousand repositories holds back only its own. */
  function pass(): Pass {
    if (running) return running;
    const next: Omit<Pass, "done"> = { seen: new Map(), left: new Map(), elsewhere: [], unread: [], partial: [] };
    const look = async (folder: RepoFolder) => {
      const root = await fs.realpath(folder.dir).catch(() => null);
      if (!root) return void next.left.delete(folder.dir);
      const { repos, unread, partial } = await reposOf(root);
      if (partial) next.partial.push(root);
      next.unread.push(...unread.map((rel) => path.join(root, rel)));
      const budget = wholeBudget();
      const todo = repos.map((repo) => ({ id: idOf(root, repo), repo }));
      for (const { id, repo } of todo) next.left.set(id, path.join(root, repo.at));
      next.left.delete(folder.dir);
      const work = async () => {
        for (let one = todo.shift(); one; one = todo.shift()) {
          const { id, repo } = one;
          if (budget.bytes <= 0 || budget.says <= 0) {
            next.left.delete(id);
            if (!next.partial.includes(root)) next.partial.push(root);
            continue;
          }
          const inPlace =
            repo.at === "." || repo.at.split(path.sep)[0] === REPOS_DIR || repo.git.includes(`.git${path.sep}`);
          if (folder.own && !inPlace && (await fs.lstat(path.join(root, repo.git)).catch(() => null)))
            next.elsewhere.push(path.join(root, repo.at));
          next.seen.set(id, { folder, root, repo, findings: await findingsOf(root, repo, budget) });
          next.left.delete(id);
        }
      };
      await Promise.all([work(), work()]);
    };
    const all = async () => {
      const list = await folders();
      for (const folder of list) next.left.set(folder.dir, folder.dir);
      await Promise.all(list.map(look));
    };
    const current: Pass = {
      ...next,
      done: all()
        .then(() => void (last = next.seen))
        .finally(() => (running = null)),
    };
    current.done.catch(() => {}); // told to who waits for it
    return (running = current);
  }

  type Row = Seen & { id: string; shown: string; more: number };
  /** The rows of what was seen, without what the owner accepted. */
  function rowsOf(seen: Iterable<[string, Seen]>, known: Accepted): Row[] {
    const told = new Set<string>(); // a worktree and its repository share their files: said once
    return [...seen].flatMap(([id, one]) => {
      const news = one.findings.filter((finding) => {
        const where = whereOf(one.root, finding);
        if ((finding.mark && known[where] === finding.mark) || told.has(where)) return false;
        told.add(where);
        return true;
      });
      if (!news.length) return [];
      // Only what the row shows is accepted with it: the rest comes in its place.
      const findings = news.slice(0, MAX_FILES);
      const shown = mark(...findings.flatMap((finding) => [finding.file, finding.mark ?? ""])).slice(0, 32);
      return [{ ...one, id, findings, shown, more: news.length - findings.length }];
    });
  }

  async function checks(): Promise<HealthCheck[]> {
    const current = pass();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([current.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, budgetMs)))]).finally(
      () => clearTimeout(timer),
    );
    // What there wasn't time for keeps what was said of it before.
    const seen = new Map([...last].filter(([id]) => current.left.has(id)));
    for (const [id, one] of current.seen) seen.set(id, one);
    const { elsewhere, unread, partial, left } = current;
    const rows = rowsOf(seen, await accepted());
    const byFolder = new Map<string, Row[]>();
    for (const row of rows) byFolder.set(row.root, [...(byFolder.get(row.root) ?? []), row]);
    const list: HealthCheck[] = [];
    showed = new Map();
    for (const [root, all] of byFolder) {
      const name = cut(visible(all[0]!.folder.name), 80);
      const base = {
        group: "data" as const,
        title: tr("repos.title", { name }),
        state: "warn" as const,
        action: { id: "guide" as const, label: tr("repos.show") },
        needsYou: true,
      };
      for (const row of all.slice(0, MAX_ROWS)) {
        const { id, folder, repo, findings, shown, more } = row;
        const where = path.join(root, repo.at);
        const whole = findings.filter((finding) => finding.mark).length;
        showed.set(`${id}/${shown}`, row);
        list.push({
          ...base,
          id,
          message: tr(folder.own ? "repos.message" : "repos.messageProject", { count: findings.length + more }),
          place: cut(visible(where)),
          files: findings.map((finding) => ({
            file: cut(visible(inside(where, whereOf(root, finding)) ?? whereOf(root, finding))),
            says: finding.says,
          })),
          guide: [
            ...(more ? [tr("repos.moreFiles", { count: more })] : []),
            tr("repos.how", { name }),
            ...(whole ? [tr("repos.acceptWhen")] : []),
            ...(whole < findings.length ? [tr("repos.cantAccept")] : []),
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
      const rest = all.slice(MAX_ROWS);
      if (rest.length)
        list.push({
          ...base,
          id: `${REPO_RUNS_CHECK}more-${mark(root).slice(0, 16)}`,
          message: tr("repos.moreRows", { count: rest.length }),
          place: cut(visible(root)),
          files: places(rest.map(({ repo }) => repo.at)),
          guide: [tr("repos.moreRowsHow"), tr("repos.how", { name })],
        });
    }
    if (elsewhere.length)
      list.push({
        id: ELSEWHERE_CHECK,
        group: "data",
        title: tr("repos.elsewhere"),
        state: "optional",
        message: tr("repos.elsewhereText", { count: elsewhere.length, dir: REPOS_DIR }),
        action: { id: "guide", label: tr("repos.show") },
        files: places(elsewhere),
        guide: [tr("repos.move", { dir: REPOS_DIR })],
      });
    const missed = [
      ...places(unread, [tr("repos.missedUnread")]),
      ...places(partial, [tr("repos.missedBig")]),
      ...places([...new Set(left.values())], [tr("repos.missedTime")]),
    ];
    if (missed.length)
      list.push({
        id: PARTIAL_CHECK,
        group: "data",
        title: tr("repos.partial"),
        state: "warn",
        message: tr("repos.partialText"),
        action: { id: "guide", label: tr("repos.show") },
        files: missed,
        guide: [tr("repos.partialHow")],
        // What there wasn't time for goes on by itself; the rest waits on somebody.
        ...(unread.length || partial.length ? { needsYou: true } : {}),
      });
    return list;
  }

  /** Accepts what the row showed, and only that: false when it says something else by now. */
  function accept(param: unknown): Promise<boolean> {
    const work = pending.then(async () => {
      const row = typeof param === "string" ? showed.get(param) : undefined;
      if (!row) return false;
      const found = new Map((await findingsOf(row.root, row.repo)).map((finding) => [finding.file, finding.mark]));
      if (row.findings.some((finding) => found.get(finding.file) !== finding.mark)) return false;
      const marked = row.findings.filter((finding) => finding.mark);
      if (!marked.length) return false;
      const known = await accepted();
      for (const finding of marked) known[whereOf(row.root, finding)] = finding.mark!;
      beforeWrite();
      await replaceFile(file, `${JSON.stringify(known, null, 2)}\n`, 0o600);
      return true;
    });
    pending = work.catch(() => {});
    return work;
  }
  return { checks, accept };
}
