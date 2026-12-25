// (#279) Linux, with bots isolated. Git run outside a bot's session (the owner's terminal, their editor, T3 Code) obeys the settings and
// hooks of the repository it is in, and a repository in a bot's folder is the bot's to write. Nothing here stops that: Health says which
// repositories would run something, in which file, until the owner accepts what is there. An acceptance is for one file and what it says
// now: a change asks again. It also lists the clones outside the bot's folder for them (`bot-repos.mts`), which stay where they are.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { HealthCheck } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { binary } from "./binaries.mts";
import { REPOS_DIR } from "./bot-repos.mts";
import { tr } from "./owner-language.mts";
import { replaceFile } from "./safe-write.mts";

export const REPO_RUNS_CHECK = "repo-runs:";
const ELSEWHERE_CHECK = "repos-elsewhere";
const PARTIAL_CHECK = "repos-partial";
export const isRepoCheck = (id: string) =>
  id.startsWith(REPO_RUNS_CHECK) || id === ELSEWHERE_CHECK || id === PARTIAL_CHECK;

/** A bot's folder. `own`: Kinbot's (under the bots' folder), and not a project of the owner's. */
export type RepoFolder = { slug: string; name: string; dir: string; own: boolean };

/** Something git would run (or obey) in a repository: the file that says it, what it says, and a mark of all of it. */
export type Finding = { file: string; says: string[]; mark: string };
/** A repository in a bot's folder: the folder it is of (`at`) and its git folder (`git`), both relative to the bot's. */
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
export const MAX_ENTRIES = 200_000;
/** The biggest file whose content is read: a bigger one is said, and can't be accepted. */
const MAX_BYTES = 4 << 20;
/** How long a list of a folder's repositories counts: what each one says is read every time. */
const WALK_TTL_MS = 5 * 60_000;
/** Lines of one file, and files of one repository, that a row shows. */
const MAX_SAYS = 8;
const MAX_FILES = 12;

const gone = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** What a search found: the repositories, the folders that can't be listed, and whether there was more than it looks at. */
export type Search = { repos: FoundRepo[]; unread: string[]; partial: boolean };

/**
 * Every repository in `root`, a level at a time and never through a link: a `.git` (folder, file or link), a bare one, and the ones git
 * keeps inside another's git folder for its submodules. What is in a `node_modules` is looked at last.
 */
export async function findRepos(root: string, max = MAX_ENTRIES): Promise<Search> {
  const repos: FoundRepo[] = [];
  const unread: string[] = [];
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
      seen += entries.length;
      const names = new Set(entries.map(({ name }) => name));
      const bare = names.has("HEAD") && names.has("objects") && names.has("refs");
      if (bare) repos.push({ at: rel || ".", git: rel || "." });
      for (const entry of entries) {
        const at = path.join(rel, entry.name);
        if (entry.name === ".git") {
          repos.push({ at: rel || ".", git: at });
          if (entry.isDirectory()) next.push(path.join(at, "modules"));
        } else if (entry.isDirectory() && !(bare && entry.name !== "modules"))
          (entry.name === "node_modules" ? last : next).push(at);
      }
      if (seen > max) return { repos, unread, partial: true };
    }
    level = next;
  }
  return { repos, unread, partial: false };
}

/** The settings that name a program git runs, or a file it reads more of them from. */
const RUNS =
  /^(?:core\.(?:fsmonitor|hookspath|sshcommand|editor|pager|askpass|gitproxy|alternaterefscommand)|sequence\.editor|pager\..+|credential\.(?:.+\.)?helper|diff\.external|diff\..+\.(?:command|textconv)|merge\..+\.driver|filter\..+\.(?:clean|smudge|process)|gpg\.(?:.+\.)?program|gpg\.ssh\.defaultkeycommand|hook\..+\.command|include\.path|includeif\..+\.path|interactive\.difffilter|remote\..+\.(?:vcs|uploadpack|receivepack)|(?:browser|man|difftool|mergetool|guitool)\..+\.(?:cmd|path)|trailer\..+\.(?:cmd|command)|tar\..+\.command|uploadpack\.packobjectshook|gc\.recentobjectshook|sendemail\..*(?:cmd|command|smtpserver)|init\.templatedir|lfs\.(?:customtransfer|extension)\..+\.(?:path|clean|smudge))$/s;
/** Values that turn a setting off, or name what git has built in. Any other setting's `1` or `no` is the name of a file. */
const NOTHING: [setting: RegExp, value: RegExp][] = [
  [/^core\.fsmonitor$/, /^(?:true|false|yes|no|on|off|\d+)$/i],
  [/^pager\./, /^(?:true|false|yes|no|on|off|\d+|cat)$/i],
  [/^core\.pager$/, /^cat$/],
  [/^core\.hookspath$/, /^\/dev\/null$/],
];
const ORDINARY_PROTOCOLS = /^protocol\.(?:https?|git|ssh|file)\.allow$/;
/** An address that names a program (`<name>::<address>`). */
const HELPER = /(?:^|\s)[a-z0-9.+-]+::/i;

/** Whether git would run something because of this setting (`name` as git prints it: the first and last parts in lower case). */
export function settingRuns(name: string, value: string): boolean {
  const plain = name.toLowerCase();
  if (plain.startsWith("alias.")) return value.trimStart().startsWith("!");
  if (/^submodule\..+\.update$/s.test(plain)) return value.trimStart().startsWith("!");
  if (/^(?:remote|url|submodule)\..+\.(?:url|pushurl|insteadof|pushinsteadof)$/s.test(plain))
    return HELPER.test(value) || /^url\.[a-z0-9.+-]+::/.test(plain);
  if (/^protocol\.(?:.+\.)?allow$/s.test(plain))
    return !ORDINARY_PROTOCOLS.test(plain) && !/^never$/i.test(value.trim());
  if (!RUNS.test(plain) || !value.trim()) return false;
  return !NOTHING.some(([setting, nothing]) => setting.test(plain) && nothing.test(value.trim()));
}

/** What a config says, by git's own reading of its text: no repository is opened, and no other file it names is read. */
function settings(text: Buffer): Promise<[string, string][] | null> {
  return new Promise((resolve) => {
    const child = execFile(
      binary("git"),
      ["config", "--file", "-", "--no-includes", "--list", "-z"],
      {
        cwd: "/",
        timeout: 10_000,
        maxBuffer: 16 << 20,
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

const short = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};
const capped = (lines: string[]) =>
  lines.length > MAX_SAYS ? [...lines.slice(0, MAX_SAYS), tr("repos.more", { count: lines.length - MAX_SAYS })] : lines;

/** What matters of one config, whatever repository it is in. `null`: git can't read it. */
type Digest = { says: string[]; mark: string; hooks: string[]; includes: string[]; worktrees: string[] } | null;
/** By the hash of the text: git is asked again only about a text that is new. */
const digests = new Map<string, Promise<Digest>>();
const MAX_DIGESTS = 5_000;

function digestOf(text: Buffer): Promise<Digest> {
  const key = mark(text);
  const known = digests.get(key);
  if (known) return known;
  if (digests.size >= MAX_DIGESTS) digests.clear();
  const digest = settings(text).then((list): Digest => {
    if (!list) return null;
    const runs = list.filter(([name, value]) => settingRuns(name, value));
    const values = (setting: RegExp) => [
      ...new Set(list.filter(([name, value]) => value && setting.test(name.toLowerCase())).map(([, value]) => value)),
    ];
    return {
      says: runs.map(([name, value]) => `${name} = ${short(value)}`).slice(0, MAX_SAYS * 100),
      mark: runs.length ? mark(...runs.flat()) : "",
      hooks: values(/^core\.hookspath$/),
      includes: values(/^include(?:if\..+)?\.path$/s),
      worktrees: values(/^core\.worktree$/),
    };
  });
  digests.set(key, digest);
  // One that failed for another reason than its text (no git, a busy machine) is asked again.
  digest.then(
    (said) => said || digests.delete(key),
    () => digests.delete(key),
  );
  return digest;
}

const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? rel || "." : null;
};
const expand = (file: string) => (file === "~" || file.startsWith("~/") ? path.join(homedir(), file.slice(1)) : file);

type Read = { bytes: Buffer } | "missing" | "unread" | "too big";
/** A plain file by its real path, never a pipe or a device. */
async function readPlain(file: string): Promise<Read> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return "unread";
    const bytes = Buffer.alloc(Math.min(stat.size, MAX_BYTES) + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) return { bytes: bytes.subarray(0, length) };
      length += bytesRead;
    }
    return "too big";
  } catch (error) {
    return gone(error) ? "missing" : "unread";
  } finally {
    await handle?.close();
  }
}

/** What git would run in one repository, by file. `root` is the bot's folder as it really is. */
export async function repoFindings(root: string, repo: FoundRepo): Promise<Finding[]> {
  const found: Finding[] = [];
  const at = (rel: string) => path.join(root, rel);
  const say = (file: string, says: string[], ...what: (string | Buffer)[]) =>
    found.push({ file, says: capped(says), mark: what.length ? mark(...what) : "" });
  const leads = (file: string, to: string) =>
    say(file, [tr(inside(root, to) ? "repos.leadsWithin" : "repos.leads", { to })], "leads", to);
  /** The file as git reads it, through its links; one that is there and can't be read is said. */
  const read = async (rel: string) => {
    const target = await fs.realpath(at(rel)).catch((error) => (gone(error) ? null : at(rel)));
    if (!target) return null;
    const text = await readPlain(target);
    if (text === "missing") return null;
    if (typeof text !== "string") return { target, bytes: text.bytes };
    // Nobody can say what it runs. One too big has no mark, so it is said each time.
    if (text === "too big") say(rel, [tr("repos.tooBig")]);
    else say(rel, [tr("repos.unread")], "unread", target);
    return null;
  };

  let git = repo.git;
  const stat = await fs.lstat(at(git)).catch(() => null);
  if (!stat) return [];
  if (!stat.isDirectory()) {
    // A link, or a file that names another git folder: one in the bot's folder is looked at there.
    const text = stat.isSymbolicLink()
      ? await fs.readlink(at(git)).catch(() => "")
      : await readPlain(at(git)).then((said) => (typeof said === "string" ? "" : said.bytes.toString()));
    const names = path.resolve(path.dirname(at(git)), text.replace(/^gitdir:/, "").trim());
    const target = await fs.realpath(names).catch(() => names);
    const there = inside(root, target);
    if (!there) return (leads(git, target), found);
    git = there;
  }
  // A worktree's git folder has its settings and hooks in the one it is of; anywhere else that file is somebody's doing.
  const common = async (dir: string, own: string | null) => {
    const said = await read(path.join(dir, "commondir"));
    if (!said) return null;
    const names = path.resolve(at(dir), said.bytes.toString().trim());
    const target = await fs.realpath(names).catch(() => names);
    const there = inside(root, target);
    if (!there || (own === null ? path.dirname(dir) !== path.join(there, "worktrees") : there !== own))
      leads(path.join(dir, "commondir"), target);
    return there;
  };
  git = (await common(git, null)) ?? git;

  const list = async (dir: string) =>
    (
      await fs.readdir(at(dir)).catch((error) => {
        // One that can be entered and not listed still has what is in it run.
        if (!gone(error)) say(dir, [tr("repos.unread")], "unread", dir);
        return [];
      })
    ).toSorted();
  const configs = ["config", "config.worktree"].map((name) => path.join(git, name));
  const hookDirs = new Set([path.join(git, "hooks")]);
  for (const name of await list(path.join(git, "worktrees"))) {
    const dir = path.join(git, "worktrees", name);
    await common(dir, git);
    // Git makes neither of the last two there: they count only when its `commondir` is gone.
    configs.push(path.join(dir, "config.worktree"), path.join(dir, "config"));
    hookDirs.add(path.join(dir, "hooks"));
  }
  // What one includes from the bot's folder is looked at as itself, and what that one includes.
  const seen = new Set<string>();
  for (let next = configs.shift(); next !== undefined && seen.size < 200; next = configs.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const text = await read(next);
    if (!text) continue;
    const digest = await digestOf(text.bytes);
    if (!digest) {
      say(next, [tr("repos.unread")], "unread", text.bytes);
      continue;
    }
    const says = [...digest.says];
    const away: string[] = [];
    for (const value of digest.worktrees) {
      const to = path.resolve(at(git), expand(value));
      if (inside(root, await fs.realpath(to).catch(() => to))) continue;
      away.push(value);
      says.push(`core.worktree = ${short(value)}`);
    }
    if (says.length) say(next, says, digest.mark, ...away);
    for (const value of digest.includes) {
      const file = path.resolve(path.dirname(text.target), expand(value));
      const there = inside(root, await fs.realpath(file).catch(() => file));
      if (there) configs.push(there);
    }
    for (const value of digest.hooks) {
      const dir = path.resolve(at(repo.at), expand(value));
      const there = inside(root, await fs.realpath(dir).catch(() => dir));
      if (there) hookDirs.add(there);
    }
  }
  if (configs.length) say(path.join(git, "config"), [tr("repos.tooBig")]);
  // Remotes as git kept them long ago, which it still reads.
  for (const dir of ["remotes", "branches"].map((name) => path.join(git, name)))
    for (const name of await list(dir)) {
      const rel = path.join(dir, name);
      const text = (await read(rel))?.bytes.toString() ?? "";
      const lines = text.split("\n").filter((line) => HELPER.test(line));
      if (lines.length) say(rel, lines.map(short), "remote", ...lines);
    }
  for (const dir of hookDirs)
    for (const name of await list(dir)) {
      if (!/^[a-z0-9-]+$/.test(name)) continue; // git runs a hook by its name: never `x.sample`
      const rel = path.join(dir, name);
      // `lstat` of the resolved path: Node 22 under `--permission` ends the process when a promised `stat` is denied.
      const target = await fs.realpath(at(rel)).catch(() => null);
      const hook = target && (await fs.lstat(target).catch(() => null));
      if (!hook || !hook.isFile() || !(hook.mode & 0o111)) continue;
      const text = await read(rel);
      if (text) say(rel, [tr("repos.hook")], "hook", text.target, text.bytes);
    }
  return found;
}

const idOf = (root: string, repo: FoundRepo) => `${REPO_RUNS_CHECK}${mark(root, repo.git).slice(0, 16)}`;
const listed = (lines: string[]) =>
  lines.length > MAX_FILES
    ? [...lines.slice(0, MAX_FILES), tr("repos.more", { count: lines.length - MAX_FILES })]
    : lines;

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
      const todo = repos.map((repo) => ({ id: idOf(root, repo), repo }));
      for (const { id, repo } of todo) next.left.set(id, path.join(root, repo.at));
      next.left.delete(folder.dir);
      const work = async () => {
        for (let one = todo.shift(); one; one = todo.shift()) {
          const { id, repo } = one;
          const inPlace =
            repo.at === "." || repo.at.split(path.sep)[0] === REPOS_DIR || repo.git.includes(`.git${path.sep}`);
          if (folder.own && !inPlace && (await fs.lstat(path.join(root, repo.git)).catch(() => null)))
            next.elsewhere.push(path.join(root, repo.at));
          next.seen.set(id, { folder, root, repo, findings: await findingsOf(root, repo) });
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
        const where = path.join(one.root, finding.file);
        if ((finding.mark && known[where] === finding.mark) || told.has(where)) return false;
        told.add(where);
        return true;
      });
      if (!news.length) return [];
      // Only what the row shows is accepted with it: the rest comes in its place.
      const findings = news.slice(0, MAX_FILES);
      const shown = mark(...findings.flatMap((finding) => [finding.file, finding.mark])).slice(0, 32);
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
    showed = new Map(rows.map((row) => [`${row.id}/${row.shown}`, row]));
    const list: HealthCheck[] = rows.map(({ id, folder, root, repo, findings, shown, more }) => ({
      id,
      group: "data",
      title: tr("repos.title", { name: folder.name }),
      state: "warn",
      message: tr(folder.own ? "repos.message" : "repos.messageProject", {
        folder: path.join(root, repo.at),
        count: findings.length + more,
      }),
      action: { id: "guide", label: tr("repos.show") },
      guide: [
        ...findings.flatMap(({ file: from, says }) => says.map((said) => `${path.join(root, from)}: ${said}`)),
        ...(more ? [tr("repos.moreFiles", { count: more })] : []),
        tr("repos.how", { name: folder.name }),
        tr("repos.acceptWhen"),
      ],
      also: {
        id: "accept-repo",
        label: tr("repos.accept"),
        param: `${id}/${shown}`,
        confirm: tr("repos.confirm", { product: PRODUCT_NAME }),
      },
      needsYou: true,
    }));
    if (elsewhere.length)
      list.push({
        id: ELSEWHERE_CHECK,
        group: "data",
        title: tr("repos.elsewhere"),
        state: "optional",
        message: tr("repos.elsewhereText", { count: elsewhere.length, dir: REPOS_DIR }),
        action: { id: "guide", label: tr("repos.show") },
        guide: [...listed(elsewhere), tr("repos.move", { dir: REPOS_DIR })],
      });
    const missed = [
      ...listed(unread).map((where) => tr("repos.missedUnread", { where })),
      ...partial.map((where) => tr("repos.missedBig", { where })),
      ...listed([...new Set(left.values())]).map((where) => tr("repos.missedTime", { where })),
    ];
    if (missed.length)
      list.push({
        id: PARTIAL_CHECK,
        group: "data",
        title: tr("repos.partial"),
        // Too big happens to anybody's project; a folder nobody can read, or too many repositories, is somebody's doing.
        state: unread.length || left.size ? "warn" : "optional",
        message: tr("repos.partialText"),
        action: { id: "guide", label: tr("repos.show") },
        guide: [...missed, tr("repos.partialHow")],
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
      for (const finding of marked) known[path.join(row.root, finding.file)] = finding.mark;
      beforeWrite();
      await replaceFile(file, `${JSON.stringify(known, null, 2)}\n`, 0o600);
      return true;
    });
    pending = work.catch(() => {});
    return work;
  }
  return { checks, accept };
}
