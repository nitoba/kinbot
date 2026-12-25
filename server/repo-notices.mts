// (#279) Linux, with bots isolated. Git run outside a bot's session (the owner's terminal, their editor, T3 Code) obeys the settings and
// hooks of the repository it is in, and a repository in a bot's folder is the bot's to write. Nothing here stops that: Health says which
// repositories would run something, in which file, until the owner accepts what is there. An acceptance is for one file and what it says
// now: a change asks again. It also lists the clones outside the bot's folder for them (`bot-repos.mts`), which stay where they are.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { HealthCheck } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { binary } from "./binaries.mts";
import { REPOS_DIR } from "./bot-repos.mts";
import { tr } from "./owner-language.mts";
import { readInside } from "./safe-git.mts";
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
/** How long a list of a folder's repositories counts: what each one says is read every time. */
const WALK_TTL_MS = 5 * 60_000;

/**
 * Every repository in `root`, a level at a time and never through a link: a `.git` (folder, file or link), a bare one, and the ones git
 * keeps inside another's git folder for its submodules. What is in a `node_modules` is looked at last. `partial`: there was more.
 */
export async function findRepos(root: string, max = MAX_ENTRIES): Promise<{ repos: FoundRepo[]; partial: boolean }> {
  const repos: FoundRepo[] = [];
  let level = [""];
  let last: string[] = [];
  let seen = 0;
  while (level.length || last.length) {
    if (!level.length) [level, last] = [last, []];
    const next: string[] = [];
    for (const rel of level) {
      const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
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
      if (seen > max) return { repos, partial: true };
    }
    level = next;
  }
  return { repos, partial: false };
}

/** The settings that name a program git runs, or a file it reads more of them from. */
const RUNS =
  /^(?:core\.(?:fsmonitor|hookspath|sshcommand|editor|pager|askpass|gitproxy|alternaterefscommand)|sequence\.editor|pager\..+|credential\.(?:.+\.)?helper|diff\.external|diff\..+\.(?:command|textconv)|merge\..+\.driver|filter\..+\.(?:clean|smudge|process)|gpg\.(?:.+\.)?program|gpg\.ssh\.defaultkeycommand|hook\..+\.command|include\.path|includeif\..+\.path|interactive\.difffilter|remote\..+\.(?:vcs|uploadpack|receivepack)|(?:browser|man|difftool|mergetool|guitool)\..+\.(?:cmd|path)|trailer\..+\.(?:cmd|command)|tar\..+\.command|uploadpack\.packobjectshook|sendemail\..*(?:cmd|command|smtpserver)|init\.templatedir)$/s;
const NOTHING = /^(?:|true|false|yes|no|on|off|\d+|cat|\/dev\/null)$/i;

/** Whether git would run something because of this setting (`name` as git prints it: the first and last parts in lower case). */
export function settingRuns(name: string, value: string): boolean {
  const plain = name.toLowerCase();
  if (plain.startsWith("alias.")) return value.trimStart().startsWith("!");
  if (/^submodule\..+\.update$/s.test(plain)) return value.trimStart().startsWith("!");
  if (/^(?:remote|url|submodule)\..+\.(?:url|pushurl|insteadof|pushinsteadof)$/s.test(plain))
    return /^[a-z0-9.+-]+::/i.test(value) || /^url\.[a-z0-9.+-]+::/.test(plain);
  return RUNS.test(plain) && !NOTHING.test(value.trim());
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
const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : null;
};

/** What git would run in one repository, by file. `root` is the bot's folder as it really is. */
export async function repoFindings(root: string, repo: FoundRepo): Promise<Finding[]> {
  const found: Finding[] = [];
  const at = (rel: string) => path.join(root, rel);
  let git = repo.git;
  const stat = await fs.lstat(at(git)).catch(() => null);
  if (!stat) return [];
  if (!stat.isDirectory()) {
    // A link, or a file that names another git folder: one in the bot's folder is looked at there.
    const text = stat.isSymbolicLink()
      ? await fs.readlink(at(git)).catch(() => "")
      : await readInside(root, git).then((read) => (read?.kind === "file" ? read.bytes.toString() : ""));
    const names = path.resolve(path.dirname(at(git)), text.replace(/^gitdir:/, "").trim());
    const target = await fs.realpath(names).catch(() => names);
    const there = inside(root, target);
    if (!there) return [{ file: git, says: [tr("repos.leads", { to: target })], mark: mark("leads", target) }];
    git = there;
  }
  // A worktree's git folder has its settings and hooks in the one it is of; anywhere else that file is somebody's doing.
  const common = await readInside(root, path.join(git, "commondir"));
  if (common) {
    const text = common.kind === "file" ? common.bytes.toString().trim() : "";
    const target = await fs.realpath(path.resolve(at(git), text)).catch(() => null);
    const there = target && inside(root, target);
    if (!there || path.dirname(git) !== path.join(there, "worktrees"))
      found.push({
        file: path.join(git, "commondir"),
        says: [tr("repos.leads", { to: target ?? text })],
        mark: mark("leads", target ?? text),
      });
    if (there) git = there;
  }

  const hookDirs = new Set([path.join(git, "hooks")]);
  const worktrees = await fs.readdir(at(path.join(git, "worktrees"))).catch(() => []);
  for (const file of [
    "config",
    "config.worktree",
    ...worktrees.map((name) => path.join("worktrees", name, "config.worktree")),
  ]) {
    const rel = path.join(git, file);
    const read = await readInside(root, rel);
    if (!read) continue;
    const list = read.kind === "file" ? await settings(read.bytes) : null;
    if (!list) {
      // A link, one too big, or one git can't read: nobody can say what it runs.
      const what = read.kind === "link" ? read.target : read.kind === "file" ? read.bytes : "";
      found.push({ file: rel, says: [tr("repos.unread")], mark: mark("unread", what) });
      continue;
    }
    const runs = list.filter(([name, value]) => settingRuns(name, value));
    if (runs.length)
      found.push({
        file: rel,
        says: runs.map(([name, value]) => `${name} = ${short(value)}`),
        mark: mark(...runs.flat()),
      });
    for (const [name, value] of list) {
      if (name.toLowerCase() !== "core.hookspath" || !value) continue;
      const dir = inside(root, path.resolve(at(repo.at), value));
      if (dir) hookDirs.add(dir);
    }
  }
  for (const dir of hookDirs) {
    const names = await fs.readdir(at(dir)).catch(() => []);
    for (const name of names.toSorted()) {
      if (!/^[a-z0-9-]+$/.test(name)) continue; // git runs a hook by its name: never `x.sample`
      const rel = path.join(dir, name);
      // `lstat` of the resolved path: Node 22 under `--permission` ends the process when a promised `stat` is denied.
      const target = await fs.realpath(at(rel)).catch(() => null);
      const hook = target && (await fs.lstat(target).catch(() => null));
      if (!hook || !hook.isFile() || !(hook.mode & 0o111)) continue;
      const read = await readInside(root, rel);
      const text = read?.kind === "file" ? read.bytes : `${target}:${hook.size}:${hook.mtimeMs}`;
      found.push({ file: rel, says: [tr("repos.hook")], mark: mark("hook", text) });
    }
  }
  return found;
}

type Accepted = Record<string, string>;

export function createRepoNotices({
  file,
  beforeWrite = () => {},
  folders,
  now = () => Date.now(),
}: {
  /** What the owner accepted: each file and its mark. In the keys' folder, which no bot reads or writes. */
  file: string;
  beforeWrite?: () => void;
  /** The bots' folders on this computer; none while there is nothing to look at (isolation off, another system). */
  folders: () => Promise<RepoFolder[]>;
  now?: () => number;
}) {
  const walks = new Map<string, { at: number; found: ReturnType<typeof findRepos> }>();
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

  type Row = { id: string; folder: RepoFolder; root: string; repo: FoundRepo; findings: Finding[]; shown: string };
  async function look() {
    const known = await accepted();
    const rows: Row[] = [];
    const elsewhere: string[] = [];
    const partial: string[] = [];
    for (const folder of await folders()) {
      const root = await fs.realpath(folder.dir).catch(() => null);
      if (!root) continue;
      const { repos, partial: more } = await reposOf(root);
      if (more) partial.push(folder.name);
      const told = new Set<string>(); // a worktree and its repository share their files: said once
      for (const repo of repos) {
        const inPlace =
          repo.at === "." || repo.at.split(path.sep)[0] === REPOS_DIR || repo.git.includes(`.git${path.sep}`);
        if (folder.own && !inPlace && (await fs.lstat(path.join(root, repo.git)).catch(() => null)))
          elsewhere.push(path.join(root, repo.at));
        const findings = (await repoFindings(root, repo)).filter(
          (finding) => known[path.join(root, finding.file)] !== finding.mark && !told.has(finding.file),
        );
        if (!findings.length) continue;
        for (const finding of findings) told.add(finding.file);
        rows.push({
          id: `${REPO_RUNS_CHECK}${mark(root, repo.git).slice(0, 16)}`,
          folder,
          root,
          repo,
          findings,
          shown: mark(...findings.flatMap((finding) => [finding.file, finding.mark])).slice(0, 32),
        });
      }
    }
    return { rows, elsewhere, partial };
  }

  async function checks(): Promise<HealthCheck[]> {
    const { rows, elsewhere, partial } = await look();
    const list: HealthCheck[] = rows.map(({ id, folder, root, repo, findings, shown }) => ({
      id,
      group: "data",
      title: tr("repos.title", { name: folder.name }),
      state: "warn",
      message: tr(folder.own ? "repos.message" : "repos.messageProject", {
        folder: path.join(root, repo.at),
        count: findings.length,
      }),
      action: { id: "guide", label: tr("repos.show") },
      guide: [
        ...findings.flatMap(({ file: from, says }) => says.map((said) => `${path.join(root, from)}: ${said}`)),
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
        guide: [...elsewhere, tr("repos.move", { dir: REPOS_DIR })],
      });
    if (partial.length)
      list.push({
        id: PARTIAL_CHECK,
        group: "data",
        title: tr("repos.partial"),
        state: "optional",
        message: tr("repos.partialText", { names: partial.join(", ") }),
      });
    return list;
  }

  /** Accepts what the row showed, and only that: false when it says something else by now. */
  function accept(param: unknown): Promise<boolean> {
    const work = pending.then(async () => {
      const [id, shown] = typeof param === "string" ? param.split("/") : [];
      const row = (await look()).rows.find((candidate) => candidate.id === id);
      if (!row || row.shown !== shown) return false;
      const next = await accepted();
      for (const finding of row.findings) next[path.join(row.root, finding.file)] = finding.mark;
      beforeWrite();
      await replaceFile(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
      return true;
    });
    pending = work.catch(() => {});
    return work;
  }
  return { checks, accept };
}
