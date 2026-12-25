// Bots made from an existing T3 project ("adopted" Bots). The Bot works in the project's own folder
// and reuses its T3 project, so nothing it adds may show up in the project's git history:
// - its profile, memory and library live in `<project>/.bot/`;
// - its instructions go in files the providers read but git doesn't track: `CLAUDE.local.md` (Claude)
//   and `AGENTS.override.md` (Codex, which reads it instead of the folder's AGENTS.md, so that file's
//   text is copied in);
// - every file it adds is listed in the repo's `.git/info/exclude`, never in `.gitignore`.
// The tracked CLAUDE.md, AGENTS.md and .gitignore are never written.
//
// `.botapp/adopted.json` lists the adopted folders, so discovery finds Bots outside BOTS_ROOT. Each entry
// remembers what adoption added, so "Turn back into a plain project" can take exactly that away again.
import { execFile } from "node:child_process";
import { binary } from "./binaries.mts";
import { gitError, limitedGit, outOfMemory } from "./git-limits.mts";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { MANAGED_END, MANAGED_START } from "./bot-template.mts";
import { NO_REMOTES, withoutGitVariables } from "./safe-git.mts";
import { folderInside, mkdirInside, removeInside, replaceFile, writeInside } from "./safe-write.mts";

/** Which machine the folder is on. Only this machine for now; the field is there for adopting elsewhere later. */
export const LOCAL_ENVIRONMENT = "local";
export const ADOPTED_REGISTRY = "adopted.json";
export const ADOPTED_ARCHIVE = "adopted-archive";

/** What adoption did to one file, relative to the project folder. */
export type AdoptedFile = {
  path: string;
  /** created: the Bot's own file. merged: the user's file with the Bot's part added. skipped: left alone (tracked by git, or not ours to replace). */
  mode: "created" | "merged" | "skipped";
  /** JSON files: the top-level keys (or `mcpServers.<name>`) adoption added, so undo removes only those. */
  keys?: string[];
  /** JSON files: the user's own values adoption replaced, by the same key names, so undo puts them back. */
  originals?: Record<string, unknown>;
};

export type AdoptedBot = {
  slug: string;
  /** The project folder, as T3 knows it. */
  path: string;
  environmentId: string;
  projectId: string;
  adoptedAt: string;
  /** This folder's path inside its git repo; null when the folder isn't in a git repo. */
  // The exclude file is found again each time. `exclude` is only on records from before that: the gateway
  // wrote it at adoption, before the Bot ran, so release still takes the Bot's block out of it.
  git: { prefix: string; exclude?: string } | null;
  files: AdoptedFile[];
  /** Folders adoption made (like `.codex`), removed again if empty. */
  createdDirs: string[];
  /** Whether adoption added this folder to Codex's trusted projects. */
  codexTrust: boolean;
};

const failure = (message: string, status = 409) => Object.assign(new Error(message), { status });

// ---------- registry ----------

export function adoptedRegistryFile(botsRoot: string) {
  return path.join(botsRoot, ".botapp", ADOPTED_REGISTRY);
}

const ADOPTED_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const refusedBefore = new Set<string>();

/**
 * why an entry of `adopted.json` isn't trusted, or null. The file is the gateway's, but it sits in `.botapp`, which a bot
 * session reaches (read-only now; it wasn't), so what is in it is checked as if a bot had written it: a slug that is a folder in the bots'
 * folder is that folder's bot (an adopted entry used to win, so a bot could take another's name), a path is a normal absolute path
 * and neither inside the bots' folder nor holding it or its parent (the data folder), and no slug or path is listed twice. A project
 * anywhere else on the machine stays valid: T3 projects live on any disk.
 */
export function adoptedRefusal(
  entry: AdoptedBot,
  botsRoot: string,
  taken: { slugs: Set<string>; paths: Set<string> },
  folders: Set<string>,
): string | null {
  if (!ADOPTED_SLUG.test(entry.slug)) return "its name isn't a Bot's name";
  const real = path.resolve(entry.path);
  if (real !== entry.path.replace(/(.)\/+$/, "$1") || real === path.parse(real).root)
    return "its folder isn't a plain absolute path";
  if (within(botsRoot, real) || within(real, botsRoot) || within(real, path.dirname(path.resolve(botsRoot))))
    return "its folder is, or holds, the bots' folder";
  if (folders.has(entry.slug)) return "a folder in the bots' folder has that name";
  if (taken.slugs.has(entry.slug) || taken.paths.has(real)) return "it is listed twice";
  return null;
}

/** The adopted Bots on record. An unreadable file is an error, never an empty list: that would hide Bots. */
export async function readAdopted(botsRoot: string): Promise<AdoptedBot[]> {
  let text: string;
  try {
    text = await fs.readFile(adoptedRegistryFile(botsRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(text);
  const list: unknown[] = Array.isArray(parsed?.bots) ? parsed.bots : [];
  const folders = new Set(
    (await fs.readdir(botsRoot, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
  const taken = { slugs: new Set<string>(), paths: new Set<string>() };
  return list
    .filter((entry): entry is AdoptedBot => {
      const e = entry as Partial<AdoptedBot> | null;
      if (!(e && typeof e.slug === "string" && typeof e.path === "string" && path.isAbsolute(e.path))) return false;
      const reason = adoptedRefusal(e as AdoptedBot, botsRoot, taken, folders);
      if (reason) {
        const key = `${e.slug}\0${e.path}`;
        if (!refusedBefore.has(key)) {
          refusedBefore.add(key);
          console.warn(`[adopted] ignoring the entry "${e.slug}" of .botapp/adopted.json: ${reason}`);
        }
        return false;
      }
      taken.slugs.add(e.slug);
      taken.paths.add(path.resolve(e.path));
      return true;
    })
    .map((entry) => ({
      ...entry,
      environmentId: entry.environmentId || LOCAL_ENVIRONMENT,
      files: entry.files ?? [],
      createdDirs: entry.createdDirs ?? [],
      codexTrust: Boolean(entry.codexTrust),
      git: entry.git ? { prefix: entry.git.prefix, ...(entry.git.exclude && { exclude: entry.git.exclude }) } : null,
    }));
}

async function writeAdopted(botsRoot: string, bots: AdoptedBot[]) {
  const file = adoptedRegistryFile(botsRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await replaceFile(file, JSON.stringify({ version: 1, bots }, null, 2) + "\n");
}

export async function registerAdopted(botsRoot: string, entry: AdoptedBot) {
  const bots = await readAdopted(botsRoot);
  if (bots.some((bot) => bot.slug === entry.slug || samePath(bot.path, entry.path)))
    throw failure("That project is already a Bot.");
  await writeAdopted(botsRoot, [...bots, entry]);
}

export async function unregisterAdopted(botsRoot: string, slug: string) {
  await writeAdopted(
    botsRoot,
    (await readAdopted(botsRoot)).filter((bot) => bot.slug !== slug),
  );
}

export function samePath(a: string, b: string) {
  return path.resolve(a).replace(/\/+$/, "") === path.resolve(b).replace(/\/+$/, "");
}

/** Whether `child` is `parent` or inside it. */
export function within(parent: string, child: string) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

// ---------- git ----------

export type Git = (cwd: string, args: string[]) => Promise<string>;
/**
 * The project is the bot's to write, `.git/config` included, and `~/.gitconfig` too: nothing in them may make git
 * start a program here (`core.fsmonitor` runs on `ls-files`), outside the bot's sandbox.
 */
const SAFE_GIT_CONFIG = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=never",
];
const SAFE_GIT_ENV = {
  LC_ALL: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  ...NO_REMOTES,
};
/** The system's config is root's, and may say whose folders git trusts: read, unless this process was started not to. */
const systemConfig = () =>
  process.env.GIT_CONFIG_NOSYSTEM ? { GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM } : {};
/** Runs the machine's git. Errors carry git's exit code, or ENOENT when git isn't installed. */
export const runGit: Git = (cwd, args) =>
  new Promise((resolve, reject) => {
    const git = limitedGit(binary("git"), [...SAFE_GIT_CONFIG, "-C", cwd, ...args]);
    execFile(
      git.command,
      git.args,
      { timeout: 15_000, maxBuffer: 8 << 20, env: { ...withoutGitVariables(), ...systemConfig(), ...SAFE_GIT_ENV } },
      (error, stdout, stderr) => (error ? reject(Object.assign(gitError(error), { stderr })) : resolve(stdout)),
    ); // SAFE_GIT_*, binary
  });

/** `dir`'s path inside the git repo around it. Null when `dir` isn't in a git repo. */
export async function gitRepo(dir: string, git: Git = runGit): Promise<AdoptedBot["git"]> {
  let out: string;
  try {
    out = await git(dir, ["rev-parse", "--show-toplevel"]);
  } catch (error) {
    const e = error as Error & { code?: unknown };
    // 128: not a repo. Anything else (git missing or out of memory, a broken repo) must not pass for "no repo".
    if (e.code === 128 && !outOfMemory(e)) return null;
    if (!(await hasGitMarker(dir))) return null;
    throw failure(
      e.code === "ENOENT"
        ? "This project is a git repo, but git isn't installed on this machine."
        : `Couldn't read this project's git repo: ${e.message}`,
    );
  }
  const top = out.trim();
  if (!top) throw failure("Couldn't read this project's git repo.");
  const real = await fs.realpath(dir);
  const prefix = path
    .relative(await fs.realpath(top), real)
    .split(path.sep)
    .join("/");
  if (prefix.startsWith("..")) throw failure("Couldn't place this project inside its git repo.");
  return { prefix };
}

async function hasGitMarker(dir: string) {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    if (existsSync(path.join(current, ".git"))) return true;
    if (path.dirname(current) === current) return false;
  }
}

/** The given paths (relative to `dir`) that git tracks; a folder counts when anything inside it is tracked. */
export async function trackedPaths(dir: string, paths: string[], git: Git = runGit): Promise<Set<string>> {
  const out = await git(dir, ["ls-files", "-z", "--", ...paths.map((p) => `:(literal)${p}`)]);
  const tracked = out.split("\0").filter(Boolean);
  return new Set(
    paths.filter((p) => tracked.some((file) => file === p || file.startsWith(p.endsWith("/") ? p : `${p}/`))),
  );
}

const EXCLUDE_START = (slug: string) =>
  `# kinbot:${slug}:start (added when this folder became a Bot; removed when it stops being one)`;
const EXCLUDE_END = (slug: string) => `# kinbot:${slug}:end`;

/** One exclude pattern for a path inside the repo, anchored and with git's special characters escaped. */
export function excludePattern(prefix: string, relative: string) {
  const full = [prefix, relative].filter(Boolean).join("/");
  return "/" + full.replace(/[\\*?[\]!#]/g, (c) => `\\${c}`).replace(/ $/, "\\ ");
}

// git's own answer for where the exclude file is follows a `.git` file, and a Bot can rewrite that file to
// name any git folder, so the gateway finds it itself: the nearest `.git` at or above the project, by lstat, used
// only when it is a real folder. A `.git` file (a worktree, a submodule, a separate git folder) gets no exclude
// block, so `git status` there lists the Bot's files. A `.git` above the project is the user's, like a link above it.
const absent = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};
async function excludeFile(project: string) {
  const parent = await fs.realpath(path.dirname(project)).catch(absent);
  const start = parent && path.join(parent, path.basename(project));
  if (!start || !(await folderInside(start, start))) return null;
  for (let dir = start; ; dir = path.dirname(dir)) {
    const marker = await fs.lstat(path.join(dir, ".git")).catch(absent);
    if (marker) return marker.isDirectory() ? { root: dir, file: path.join(dir, ".git", "info", "exclude") } : null;
    if (path.dirname(dir) === dir) return null;
  }
}

/** Adds (or replaces) this Bot's block in the exclude file of the repo around `project`. `only`: where there is one that says otherwise. */
export async function writeExcludeBlock(
  project: string,
  slug: string,
  patterns: string[],
  { only = false }: { only?: boolean } = {},
) {
  const exclude = await excludeFile(project);
  if (!exclude) return;
  const current = await fs.readFile(exclude.file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const base = removeBlock(current, slug);
  const block = [EXCLUDE_START(slug), ...patterns, EXCLUDE_END(slug)].join("\n") + "\n";
  if (only && (base === current || current.includes(block))) return;
  await writeInside(exclude.root, exclude.file, (base && !base.endsWith("\n") ? base + "\n" : base) + block);
}

export async function removeExcludeBlock(project: string, slug: string, recorded?: string) {
  // a record from before the exclude file was found by lstat names it; its git folder is the write's root.
  const exclude =
    (await excludeFile(project)) ?? (recorded ? { root: path.dirname(path.dirname(recorded)), file: recorded } : null);
  if (!exclude) return;
  const current = await fs.readFile(exclude.file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (current === null) return;
  const next = removeBlock(current, slug);
  if (next !== current) await writeInside(exclude.root, exclude.file, next);
}

function removeBlock(text: string, slug: string) {
  const start = text.indexOf(EXCLUDE_START(slug));
  if (start === -1) return text;
  const endMarker = EXCLUDE_END(slug);
  const end = text.indexOf(endMarker, start);
  if (end === -1) return text;
  let after = end + endMarker.length;
  if (text[after] === "\n") after++;
  return text.slice(0, start) + text.slice(after);
}

// ---------- the files adoption adds ----------

/** Where an adopted Bot's own things live, relative to the project folder. */
export const ADOPTED_DATA = ".bot";
export const CLAUDE_FILE = "CLAUDE.local.md";
export const CODEX_FILE = "AGENTS.override.md";
/** The provider config files the gateway writes for every Bot (its tool server), with the adopted names. */
export const CONFIG_FILES = {
  mcp: ".mcp.json",
  claude: ".claude/settings.local.json",
  codex: ".codex/config.toml",
  pi: ".pi/mcp.json",
} as const;
/**
 * The Bot's own tool servers, for the stdio bridge (Antigravity). Always written, because `.bot/` is never
 * tracked, so the bridge finds them even when the repo tracks `.mcp.json` and adoption skipped it.
 */
export const BRIDGE_CONFIG = `${ADOPTED_DATA}/mcp.json`;

/**
 * Decides, before anything is written, what adoption may do to each file. Instruction files the
 * Bot can't work without must be free; tool-server configs that git tracks, or a Codex config that
 * isn't ours to replace, are skipped (that provider then runs without the Bot's own tools).
 */
export async function planAdoption(dir: string, repo: AdoptedBot["git"], git: Git = runGit) {
  const all = [ADOPTED_DATA, CLAUDE_FILE, CODEX_FILE, ...Object.values(CONFIG_FILES)];
  const tracked = repo ? await trackedPaths(dir, all, git) : new Set<string>();
  for (const required of [ADOPTED_DATA, CLAUDE_FILE, CODEX_FILE]) {
    if (tracked.has(required))
      throw failure(`This project's git repo tracks ${required}, which the Bot needs for itself.`);
  }
  if (existsSync(path.join(dir, ADOPTED_DATA))) throw failure(`This project already has a ${ADOPTED_DATA} folder.`);
  const files: AdoptedFile[] = [];
  for (const file of [CLAUDE_FILE, CODEX_FILE, ...Object.values(CONFIG_FILES)]) {
    const exists = existsSync(path.join(dir, file));
    const mode: AdoptedFile["mode"] = tracked.has(file)
      ? "skipped"
      : !exists
        ? "created"
        : file === CONFIG_FILES.codex
          ? "skipped"
          : "merged";
    files.push({ path: file, mode });
  }
  const createdDirs = [".claude", ".codex", ".pi"].filter(
    (folder) =>
      !existsSync(path.join(dir, folder)) && files.some((f) => f.mode !== "skipped" && f.path.startsWith(`${folder}/`)),
  );
  return { files, createdDirs };
}

// Moved here from the gateway's adoptProject. The project is the Bot's folder, so a link planted in it is refused.
/** The adopted Bot's own folders and first memory files, in `<project>/.bot`. */
export async function createAdoptedData(dir: string, name: string) {
  const data = path.join(dir, ADOPTED_DATA);
  await writeInside(dir, path.join(data, "memory", "MEMORY.md"), `# ${name} memory\n\n`);
  await writeInside(dir, path.join(data, "memory", "log.md"), `# Work log\n\n`);
  await mkdirInside(dir, path.join(data, "library"));
}

/** The exclude patterns for what adoption adds: the Bot's folder and every file it writes or merges into. */
export function excludePatterns(entry: Pick<AdoptedBot, "files" | "git">) {
  if (!entry.git) return [];
  const files = entry.files.filter((f) => f.mode !== "skipped").map((f) => excludePattern(entry.git!.prefix, f.path));
  // Each is written beside its place and then moved there (safe-write.mts): `git status` may look in between.
  const beside = files.map((file) => file.replace(/[^/]+$/u, ".$&.*.tmp"));
  return [excludePattern(entry.git.prefix, `${ADOPTED_DATA}/`), ...files, ...beside];
}

/** The repo's own AGENTS.md, for Codex, which reads AGENTS.override.md instead of it. */
export async function projectAgentsMd(dir: string) {
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, "AGENTS.md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    text = "";
  }
  return text.replaceAll(MANAGED_START, "").replaceAll(MANAGED_END, "").trim();
}

/** The managed block with the project's AGENTS.md copied in, so Codex still follows the repo's own rules. */
export function withProjectAgents(block: string, agents: string) {
  if (!agents) return block;
  const copy = `\n## This project's own instructions\nCopied from the project's AGENTS.md, which Codex doesn't read while this file exists. Follow them for work in this project.\n\n${agents}\n`;
  return block.replace(MANAGED_END, `${copy}${MANAGED_END}`);
}

/** Takes the managed block back out of a file it was merged into, leaving the user's text as it was. */
export function stripManaged(text: string) {
  const s = text.indexOf(MANAGED_START);
  const e = text.indexOf(MANAGED_END);
  if (s === -1 || e === -1) return text;
  let after = e + MANAGED_END.length;
  // mergeManaged put the block, its newline and a blank line in front of the user's text.
  while (text[after] === "\n" && after - (e + MANAGED_END.length) < 2) after++;
  return text.slice(0, s) + text.slice(after);
}

/**
 * Writes a JSON config, recording which keys were the Bot's, for a file adoption may have merged into.
 * `set` lists dotted keys (only `a` or `a.b`) and their values.
 */
export async function mergeJsonFile(
  file: string,
  set: Record<string, unknown>,
  entry: AdoptedFile,
  /** The project's folder: it must be there (#306). Without it the file's own folder is the root, and is made if missing. */
  root?: string,
) {
  const current = await fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
  const keys = new Set(entry.keys ?? []);
  const originals = { ...entry.originals };
  for (const [key, value] of Object.entries(set)) {
    const [top, sub] = key.split(".");
    const holder = sub
      ? current[top] && typeof current[top] === "object"
        ? current[top]
        : (current[top] = {})
      : current;
    const name = sub ?? top;
    // `undefined` takes the key out: the user's own value comes back if the key was theirs, else it is deleted.
    if (value === undefined) {
      if (entry.mode !== "merged" || keys.has(key)) {
        delete holder[name];
        keys.delete(key);
      } else if (key in originals) {
        holder[name] = originals[key];
        delete originals[key];
      }
      continue;
    }
    // The first time adoption writes a key, remember whether it was the user's, and what it held.
    if (entry.mode === "merged" && !keys.has(key) && !(key in originals)) {
      if (name in holder) originals[key] = holder[name];
      else keys.add(key);
    }
    holder[name] = value;
  }
  if (entry.mode === "merged") {
    entry.keys = [...keys];
    entry.originals = Object.keys(originals).length ? originals : undefined; // a restored original is no longer one
  }
  // The project is the Bot's folder
  await writeInside(root ?? path.dirname(file), file, JSON.stringify(current, null, 2) + "\n", 0o600, {
    makeRoot: root === undefined,
  });
}

/** Removes the keys adoption added to a user's JSON file, and puts back the values it replaced. */
async function unmergeJsonFile(root: string, file: string, keys: string[], originals: Record<string, unknown> = {}) {
  const current = await fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  if (!current || typeof current !== "object") return;
  for (const key of keys) {
    const [top, sub] = key.split(".");
    if (sub) {
      if (current[top] && typeof current[top] === "object") {
        delete current[top][sub];
        if (Object.keys(current[top]).length === 0) delete current[top];
      }
    } else delete current[top];
  }
  for (const [key, value] of Object.entries(originals)) {
    const [top, sub] = key.split(".");
    if (sub) (current[top] && typeof current[top] === "object" ? current[top] : (current[top] = {}))[sub] = value;
    else current[top] = value;
  }
  await writeInside(root, file, JSON.stringify(current, null, 2) + "\n");
}

/**
 * Takes away everything adoption added to the project folder, except `.bot/` (the caller archives it):
 * the Bot's files, its part of merged files, its folders if they are empty, and its exclude lines.
 */
export async function undoAdoptionFiles(entry: AdoptedBot) {
  for (const file of entry.files) {
    const full = path.join(entry.path, file.path);
    if (file.mode === "created")
      await removeInside(entry.path, full); // The project is the Bot's folder
    else if (file.mode === "merged") {
      if (file.path.endsWith(".md")) {
        const text = await fs.readFile(full, "utf8").catch(() => null);
        if (text !== null) {
          const rest = stripManaged(text);
          if (rest !== text) await writeInside(entry.path, full, rest);
        }
      } else if (file.keys?.length || file.originals)
        await unmergeJsonFile(entry.path, full, file.keys ?? [], file.originals);
    }
  }
  // It holds the Bot's bearer, which must not end up in the archive.
  for (const file of [BRIDGE_CONFIG, `${BRIDGE_CONFIG}.tmp`])
    await removeInside(entry.path, path.join(entry.path, file)); // Never through a link
  for (const folder of entry.createdDirs) await removeInside(entry.path, path.join(entry.path, folder), "empty folder");
  if (entry.git) await removeExcludeBlock(entry.path, entry.slug, entry.git.exclude);
}

/** Moves the Bot's own folder (profile, memory, library) to `.botapp/adopted-archive/`, never deleting it. */
export async function archiveAdoptedData(botsRoot: string, entry: AdoptedBot, now = Date.now()) {
  const from = path.join(entry.path, ADOPTED_DATA);
  // The project and its .bot are the Bot's. A linked project is refused; a .bot link is removed, never followed.
  if (!(await folderInside(entry.path, entry.path))) return null;
  const data = await fs.lstat(from).catch(absent);
  if (!data) return null;
  if (!data.isDirectory()) return removeInside(entry.path, from).then(() => null);
  const to = path.join(botsRoot, ".botapp", ADOPTED_ARCHIVE, `${entry.slug}-${now}`);
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await fs.cp(from, to, { recursive: true, errorOnExist: true });
    await removeInside(entry.path, from, "tree");
  }
  await replaceFile(
    path.join(to, "adopted-from.json"),
    JSON.stringify(
      {
        path: entry.path,
        environmentId: entry.environmentId,
        projectId: entry.projectId,
        adoptedAt: entry.adoptedAt,
        releasedAt: new Date(now).toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  return to;
}

export async function updateAdopted(botsRoot: string, entry: AdoptedBot) {
  const bots = await readAdopted(botsRoot);
  await writeAdopted(
    botsRoot,
    bots.map((bot) => (bot.slug === entry.slug ? entry : bot)),
  );
}
