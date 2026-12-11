// (#162) A keys' folder that has to start again keeps what it can find, and what it can't is written down for Health.
// Two ways it happens: a link (or a file) where the folder goes is replaced by a real folder (app-keys.mts), and the data
// folder moved, so the install's folder, named after its real path, is a new one. In the first, the link's folder is copied
// in while bots aren't isolated (it is the person's then). In the second, the old install's folder is the one whose vault
// key opens this data's vault: nobody without that key can make one. The old place is never changed: it stays the way back.
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** Written in an install's keys' folder when it started without some of what it had. Health shows it (`lostKeysCheck`). */
export const STARTED_EMPTY = "started-empty.json";

export type StartedEmpty = {
  at: string;
  /** "repaired": a link or a file stood where the folder goes. "moved": the data folder's real path changed. */
  why: "repaired" | "moved";
  /** The files that were there and weren't kept, by name, or ["*"] when what was there can't be known. */
  lost: string[];
  /** Where they were: the link's folder, or nothing. */
  from?: string;
};

/**
 * Copies the files and folders of `from` into `to` (made here, the user's, closed to others), never through a link: a link
 * inside, or anything that can't be read, is left out and returned in `skipped`. The modes of the files are kept.
 */
export async function copyKeys(from: string, to: string): Promise<{ copied: string[]; skipped: string[] }> {
  const copied: string[] = [];
  const skipped: string[] = [];
  async function walk(dir: string, into: string, prefix: string) {
    await fs.mkdir(into, { recursive: true, mode: 0o700 });
    await fs.chmod(into, 0o700);
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      // What the other folder lost is its own story: copied, Health would tell it as this one's.
      if (name === STARTED_EMPTY) continue;
      const source = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) await walk(source, path.join(into, entry.name), `${name}/`);
        else if (entry.isFile()) {
          // COPYFILE_EXCL: a file already there (taken in before) is never overwritten.
          await fs.copyFile(source, path.join(into, entry.name), fs.constants.COPYFILE_EXCL).catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          });
          copied.push(name);
        } else skipped.push(name);
      } catch {
        skipped.push(name);
      }
    }
  }
  await walk(from, to, "");
  return { copied, skipped };
}

export async function recordStartedEmpty(dir: string, record: Omit<StartedEmpty, "at">, now = new Date()) {
  await fs.writeFile(path.join(dir, STARTED_EMPTY), JSON.stringify({ at: now.toISOString(), ...record }, null, 2), {
    mode: 0o600,
  });
}

export function readStartedEmpty(dir: string): StartedEmpty | null {
  try {
    const record = JSON.parse(readFileSync(path.join(dir, STARTED_EMPTY), "utf8")) as StartedEmpty;
    return Array.isArray(record?.lost) && typeof record.at === "string" ? record : null;
  } catch {
    return null;
  }
}

/**
 * The other install's keys' folder (beside `dir`) that belongs to this same data: `proves` says whether a folder's vault
 * key opens this data's vault. Null when none does, or when more than one does (a copy of the data folder: both are
 * the person's, and Health says which to take).
 */
export async function findOwnKeys(dir: string, proves: (other: string) => boolean): Promise<string | null> {
  const root = path.dirname(dir);
  const found: string[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    const other = path.join(root, entry.name);
    if (!entry.isDirectory() || other === dir || !existsSync(path.join(other, "vault-key"))) continue;
    if (proves(other)) found.push(other);
  }
  return found.length === 1 ? found[0]! : null;
}
