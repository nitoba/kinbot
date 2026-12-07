// Where the guarded update keeps its files, and the checks that a path read back from them is really there.
//
// All of it lives in THREEBOT_HOME/runtime: the one folder (with bin/) that an isolated bot cannot write
// (`isolationPlan().readOnlyDirs`, docs/design/ISOLATION.md). The update's run file, its lock and the database copies are
// acted on by the updater OUTSIDE the sandbox (it runs a CLI, points `current` at a folder, replaces the database), so
// a bot that could write them could make Kinbot run its code or restore its file. Anything read back from them is still
// checked here, because a copy with isolation off has no such folder.
import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export const runtimeDir = (home: string) => path.join(home, "runtime");
/** The same folder as `runtimePaths(home).versions` in release.mts (a test holds them together). */
export const versionsDir = (home: string) => path.join(runtimeDir(home), "versions");
export const runFile = (home: string) => path.join(runtimeDir(home), "update-run.json");
export const lockFile = (home: string) => path.join(runtimeDir(home), "update.lock");
export const backupsDir = (home: string) => path.join(runtimeDir(home), "backups", "update");

/** A release version as it names a folder and a file: `1.2.3` or `1.2.3-preview.4`, never a path. */
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?$/;
export const isVersion = (value: unknown): value is string =>
  typeof value === "string" && VERSION.test(value) && !value.includes("..");

/** `p` with every link on the way resolved, as far as it exists; what doesn't exist yet is kept as written. */
function resolveReal(p: string): string {
  const missing: string[] = [];
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpathSync(at), ...missing.toReversed());
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      missing.push(path.basename(at));
      at = up;
    }
  }
}

/**
 * True when `file` is a direct child of `dir` once every link is resolved: not `..` out of it, not a link to somewhere
 * else, not a path through a link. A child that doesn't exist yet counts when its place would be inside `dir`,
 * unless something there is a link.
 */
export function isDirectChild(file: string, dir: string): boolean {
  try {
    if (lstatSync(file).isSymbolicLink()) return false;
  } catch {} // not there: judged by where it would be
  return path.dirname(resolveReal(file)) === resolveReal(dir);
}

/** `dir` is the folder `versions/<version>` of this install, and really is: it exists, and no link is on the way to it. */
export function isVersionDir(dir: string, version: string, home: string): boolean {
  try {
    if (!statSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }
  return isDirectChild(dir, versionsDir(home)) && path.basename(resolveReal(dir)) === version;
}
