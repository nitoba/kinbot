// The folder work of `kinbot import-threebot` (import-threebot.mts): what moves when an old Kinbot's data folder,
// `~/.threebot`, becomes `~/.kinbot`. Every function looks at the disk and does only what is missing, and each one
// has its reverse (the same call with the two paths swapped), so a run cut anywhere can be finished and a failed one undone.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import { keysRootOf } from "./app-keys.mts";
import { replaceFileSync } from "./safe-write.mts";

/** The start of the import's backup folders' names, each in the home folder: what the old data folder held, whole (`backupDirFor`). */
export const IMPORT_BACKUP_PREFIX = "kinbot-import-backup-";

/** One file copied to `dst`, what a link points at if `src` is one. (`cpSync` is for folders: on a link to a file it behaves differently in Node and Bun.) */
export const copyFile = (src: string, dst: string) => copyFileSync(realpathSync(src), dst);

export const lstatOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};

export const realOrSelf = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

export const isEmptyDir = (dir: string) => {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
};

/** Whether `file` is `parent` or inside it, by path as written. */
export const isInside = (parent: string, file: string) => {
  const rest = path.relative(path.resolve(parent), path.resolve(file));
  return rest === "" || (!rest.startsWith("..") && !path.isAbsolute(rest));
};

/** `file` with `oldPath` at its start replaced by `newPath`; any other path is returned as it is. */
export const movedPath = (file: string, oldPath: string, newPath: string) =>
  isInside(oldPath, file) ? path.join(newPath, path.relative(path.resolve(oldPath), path.resolve(file))) : file;

export type RenameResult = "renamed" | "done" | "refused";

/**
 * `from` becomes `to`, by one rename: never a copy and delete, and no link left behind. A rename across filesystems
 * (the folder is a mount point, or `to` is on another disk) is refused, with the reason, and nothing is changed.
 */
export function renameFolder(from: string, to: string): { result: RenameResult; reason?: string } {
  const source = lstatOrNull(from);
  const target = lstatOrNull(to);
  if (!source && target) return { result: "done" };
  if (!source) return { result: "refused", reason: `${from} isn't there.` };
  if (!source.isDirectory()) return { result: "refused", reason: `${from} isn't a folder (it is a link, or a file).` };
  if (target) {
    if (!target.isDirectory() || !isEmptyDir(to)) return { result: "refused", reason: `${to} already holds data.` };
    rmdirSync(to);
  }
  try {
    renameSync(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EXDEV")
      return {
        result: "refused",
        reason: `${from} and ${to} are on different filesystems (or ${from} is a mount point), so a rename isn't possible. Nothing was copied or deleted.`,
      };
    throw error;
  }
  return { result: "renamed" };
}

/** Whether `folder` is a mount point: a rename of it inside its parent would cross a filesystem. */
export function isMountPoint(folder: string): boolean {
  try {
    return statSync(folder).dev !== statSync(path.dirname(folder)).dev;
  } catch {
    return false;
  }
}

/** The absolute links `runtime/current` and `runtime/previous` that name `oldPath` are swapped, whole, to name `newPath`. */
export function rewriteInternalLinks(home: string, oldPath: string, newPath: string): string[] {
  const changed: string[] = [];
  for (const name of ["current", "previous"]) {
    const link = path.join(home, "runtime", name);
    if (!lstatOrNull(link)?.isSymbolicLink()) continue;
    const to = readlinkSync(link);
    if (!path.isAbsolute(to) || !isInside(oldPath, to)) continue;
    const temp = `${link}.${process.pid}.tmp`;
    rmSync(temp, { force: true });
    symlinkSync(movedPath(to, oldPath, newPath), temp);
    renameSync(temp, link);
    changed.push(link);
  }
  return changed;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What may stand before a path that starts the old data folder's name: not a name or path character (that would make it the tail of
 * another path, `/srv/home/u/.threebot`), but systemd's own prefixes may: `-` (ignore a missing file), `@`, `+`, `!`, `!!` and `:`, one
 * or two of them, at the start of a value (`EnvironmentFile=-%h/.threebot/.env`, `ExecStart=-/home/u/.threebot/run.sh`), and the
 * default of an expansion (`${VAR:-/home/u/.threebot/x}`).
 */
export const BEFORE_OLD_PATH = String.raw`(?:(?<![\w./-])|(?<=(?:^|[=\s"'])[-@+!:]{1,2})|(?<=\$\{\w+:[-+=?]))`;

/** `text` with `oldPath` (a whole path, never the start of another name) replaced by `newPath`, or null when it names none. */
export function replacePathInText(text: string, oldPath: string, newPath: string): string | null {
  // A whole path: nothing that makes a longer path or name comes before it (`/srv/home/u/.threebot`) or after it (`.threebot-bak`).
  const pattern = new RegExp(`${BEFORE_OLD_PATH}${escapeRegExp(oldPath)}(?![\\w.-])`, "gm");
  return pattern.test(text) ? text.replace(pattern, () => newPath) : null;
}

/** Kinbot's own files under `home` that hold the data folder's path: written again with the new one. Returns what changed. */
export function rewriteStoredPaths(home: string, files: string[], oldPath: string, newPath: string): string[] {
  const changed: string[] = [];
  for (const name of files) {
    const file = path.join(home, name);
    const stats = lstatOrNull(file);
    if (!stats?.isFile()) continue;
    const next = replacePathInText(readFileSync(file, "utf8"), oldPath, newPath);
    if (next === null) continue;
    replaceFileSync(file, next, stats.mode & 0o777);
    changed.push(file);
  }
  return changed;
}

/** The files of the data folder that name its own path. */
export const STORED_PATH_FILES = [".env", "profiles.json", "bin/isolation-state.json"];

export type DatabaseMove = "renamed" | "none" | "both";

/** `<appDir>/<from>` and its `-wal` and `-shm` take the name `<to>`. Both names present is refused: one of them is stale and nobody can tell which. */
export function renameDatabase(appDir: string, from: string, to: string): DatabaseMove {
  const parts = ["", "-wal", "-shm"];
  if (!parts.some((part) => lstatOrNull(path.join(appDir, from + part)))) return "none";
  if (lstatOrNull(path.join(appDir, to))) return "both";
  for (const part of parts) {
    const source = path.join(appDir, from + part);
    if (lstatOrNull(source)) renameSync(source, path.join(appDir, to + part));
  }
  return "renamed";
}

const installId = (realHome: string) => createHash("sha256").update(realHome).digest("hex").slice(0, 16);

/**
 * The keys' folder is named after the real path of the data folder. After the move, the path is `~/.kinbot`: the folder
 * of the old path's name is renamed to the new one. Left alone when the new one exists already.
 */
export function moveKeys({
  osHome,
  oldReal,
  newReal,
}: {
  osHome: string;
  oldReal: string;
  newReal: string;
}): "moved" | "none" | "both" {
  if (oldReal === newReal) return "none";
  const root = keysRootOf(osHome);
  const from = path.join(root, installId(oldReal));
  const to = path.join(root, installId(newReal));
  if (!lstatOrNull(from)?.isDirectory()) return "none";
  if (lstatOrNull(to)) return "both";
  renameSync(from, to);
  return "moved";
}

/** Claude Code's name for a folder it starts in: every character but a letter or a digit is `-`. */
export const claudeFolderName = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

/**
 * The transcript folders (`<claude>/projects/<name of the folder it started in>`) of the data folder and of what is in it take
 * the new path's name, so `--resume` still finds them. A name that is taken is left alone. Only the exact name of the folder, or
 * that name and then a path that really is in it (`children` are its entries): another folder whose name merely starts the same
 * way (`~/.threebot-bak`, `~/.threebot.old`) is not Kinbot's. Where the encoding can't tell two folders apart (a child `bak` of the data
 * folder and a sibling `~/.threebot-bak` both encode to `…-threebot-bak`), nothing is moved: it is reported in `ambiguous`.
 */
export function moveClaudeTranscripts({
  claudeDir,
  oldReal,
  newReal,
  children,
  siblings,
}: {
  claudeDir: string;
  oldReal: string;
  newReal: string;
  /** The names in the data folder (its real entries): a transcript folder is only moved when its path goes through one. */
  children: string[];
  /** The names beside the data folder (the entries of the user's home): one whose encoding starts a name is a possible owner of it. */
  siblings: string[];
}): { moved: string[]; skipped: string[]; ambiguous: string[] } {
  const moved: string[] = [];
  const skipped: string[] = [];
  const ambiguous: string[] = [];
  const projects = path.join(claudeDir, "projects");
  const oldName = claudeFolderName(oldReal);
  const newName = claudeFolderName(newReal);
  if (oldName === newName) return { moved, skipped, ambiguous };
  let names: string[];
  try {
    names = readdirSync(projects);
  } catch {
    return { moved, skipped, ambiguous };
  }
  const parent = path.dirname(oldReal);
  const neighbours = siblings
    .filter((name) => name !== path.basename(oldReal) && name !== path.basename(newReal))
    .map((name) => claudeFolderName(path.join(parent, name)));
  const claimed = (name: string) => neighbours.some((other) => name === other || name.startsWith(`${other}-`));
  const roots = children.map((child) => `${oldName}-${claudeFolderName(child)}`);
  const inside = (name: string) =>
    name === oldName || roots.some((root) => name === root || name.startsWith(`${root}-`));
  for (const name of names) {
    if (!inside(name)) continue;
    if (name !== oldName && claimed(name)) {
      ambiguous.push(name);
      continue;
    }
    const to = newName + name.slice(oldName.length);
    if (lstatOrNull(path.join(projects, to))) {
      skipped.push(name);
      continue;
    }
    renameSync(path.join(projects, name), path.join(projects, to));
    moved.push(name);
  }
  return { moved, skipped, ambiguous };
}

export type OldPathHit = { file: string; line: number; text: string };

/**
 * The text files under `dir` that name `.threebot` literally (a script that joins it onto the home folder, say). They are the owner's
 * and are never edited here: they are listed, for the owner to change. Bounded: at most `maxFiles` files, `maxBytes` each, `maxHits`
 * lines, and no `node_modules` or `.git`. `file` is relative to `dir`.
 */
export function scanForOldPath(
  dir: string,
  {
    maxFiles = 2000,
    maxBytes = 1_000_000,
    maxHits = 50,
  }: { maxFiles?: number; maxBytes?: number; maxHits?: number } = {},
): OldPathHit[] {
  const hits: OldPathHit[] = [];
  let seen = 0;
  const walk = (current: string, depth: number) => {
    if (depth > 8 || seen >= maxFiles || hits.length >= maxHits) return;
    let names: string[];
    try {
      names = readdirSync(current).toSorted();
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "node_modules" || name === ".git") continue;
      const file = path.join(current, name);
      const stats = lstatOrNull(file);
      if (!stats) continue;
      if (stats.isDirectory()) walk(file, depth + 1);
      else if (stats.isFile() && stats.size <= maxBytes && seen++ < maxFiles) {
        let text: string;
        try {
          const buffer = readFileSync(file);
          if (buffer.subarray(0, 4096).includes(0)) continue; // not text
          text = buffer.toString("utf8");
        } catch {
          continue;
        }
        if (!text.includes(".threebot")) continue;
        text.split("\n").forEach((line, index) => {
          if (line.includes(".threebot") && hits.length < maxHits)
            hits.push({ file: path.relative(dir, file), line: index + 1, text: line.trim().slice(0, 160) });
        });
      }
      if (hits.length >= maxHits) return;
    }
  };
  walk(dir, 0);
  return hits;
}
