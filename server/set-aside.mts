// A file of Kinbot's that can't be read: kept beside its place, under a name that says when, so what needs it goes on with a new one. That
// it happened is known for as long as the copy is there, over restarts too; whoever deletes it ends that.
import { readdirSync, renameSync } from "node:fs";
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

/** When the last one was set aside (ms), or null. */
export function lastSetAside(file: string): number | null {
  const start = path.basename(file) + MARK;
  let names: string[];
  try {
    names = readdirSync(path.dirname(file));
  } catch {
    return null;
  }
  const times = names.filter((name) => name.startsWith(start)).map((name) => Number(name.slice(start.length)));
  const known = times.filter((at) => Number.isSafeInteger(at) && at > 0);
  return known.length ? Math.max(...known) : null;
}
