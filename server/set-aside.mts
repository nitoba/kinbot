// A file of Kinbot's that can't be read: kept beside its place, under a name that says when, so what needs it goes on with a new one. That
// it happened is known for as long as the copy is there, over restarts too; whoever deletes it ends that.
import { chmodSync, constants, copyFileSync, promises as fs, readdirSync, renameSync } from "node:fs";
import path from "node:path";

const MARK = ".broken-";

/** Moves the file (and what goes with it: `extra`, the ends of their names) out of the way. The file's new name. */
export function setAside(file: string, { now = Date.now(), extra = [] as readonly string[] } = {}): string {
  const kept = `${file}${MARK}${now}`;
  // What goes with it first: a new file must never find the old one's.
  for (const end of extra)
    try {
      renameSync(file + end, kept + end);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  renameSync(file, kept);
  return path.basename(kept);
}

/** The same with a copy, for a file whose place must never be empty: the caller writes over it. The copy's name. */
export function copyAside(file: string, { now = Date.now() } = {}): string {
  const kept = `${file}${MARK}${now}`;
  copyFileSync(file, kept, constants.COPYFILE_EXCL);
  chmodSync(kept, 0o600);
  return path.basename(kept);
}

/** Deletes the ones set aside more than `keepMs` ago: what was private in them goes when it would have. */
export async function dropSetAside(file: string, keepMs: number, now = Date.now()): Promise<void> {
  for (const at of setAsideTimes(file)) if (now - at >= keepMs) await fs.rm(`${file}${MARK}${at}`, { force: true });
}

/** When the last one was set aside (ms), or null. */
export function lastSetAside(file: string): number | null {
  const known = setAsideTimes(file);
  return known.length ? Math.max(...known) : null;
}

function setAsideTimes(file: string): number[] {
  const start = path.basename(file) + MARK;
  let names: string[];
  try {
    names = readdirSync(path.dirname(file));
  } catch {
    return [];
  }
  const times = names.filter((name) => name.startsWith(start)).map((name) => Number(name.slice(start.length)));
  return times.filter((at) => Number.isSafeInteger(at) && at > 0);
}
