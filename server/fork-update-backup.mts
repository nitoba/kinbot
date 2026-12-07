// The database copy an update takes before it switches, and the way back. SQLite's own VACUUM INTO makes a
// consistent single-file snapshot of a database that is in use (WAL included), so the running gateway never
// has to stop for it. A restore needs the gateway stopped first (the caller does that): a live process could
// write a new -wal beside the restored file, and a -wal from another file corrupts it.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, copyFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** How many update backups are kept. Each is a copy of the whole database, so the oldest go. */
export const KEEP_BACKUPS = 3;
export const backupsDir = (home: string) => path.join(home, "backups", "update");

const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, "-");

/** Copies `dbFile` to backups/update/threebot-<from>-<time>.db and returns its path; null when there's no database to copy yet. */
export function backupDatabase({
  home,
  dbFile,
  from,
  now = () => new Date(),
}: {
  home: string;
  dbFile: string;
  from: string;
  now?: () => Date;
}): string | null {
  if (!existsSync(dbFile)) return null;
  const dir = backupsDir(home);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `threebot-${from}-${stamp(now())}.db`);
  rmSync(target, { force: true }); // VACUUM INTO refuses a file that exists
  const db = new DatabaseSync(dbFile);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
  pruneBackups(dir);
  return target;
}

function pruneBackups(dir: string, keep = KEEP_BACKUPS) {
  // The time in the name sorts the same as the order they were made in.
  const files = readdirSync(dir)
    .filter((name) => /^threebot-.+\.db$/.test(name))
    .toSorted();
  for (const name of files.slice(0, Math.max(0, files.length - keep))) rmSync(path.join(dir, name), { force: true });
}

/**
 * Puts `backup` back as `dbFile`. What the failed version wrote is moved aside to `<db>.rolled-back-<time>`, never
 * deleted. Safe to run twice: the backup stays, and a second run replaces the file with the same copy.
 */
export function restoreDatabase({
  backup,
  dbFile,
  now = () => new Date(),
}: {
  backup: string;
  dbFile: string;
  now?: () => Date;
}): string | null {
  if (!existsSync(backup)) throw new Error(`The database backup is gone: ${backup}`);
  mkdirSync(path.dirname(dbFile), { recursive: true });
  const temp = `${dbFile}.restoring`;
  copyFileSync(backup, temp);
  let aside: string | null = null;
  if (existsSync(dbFile)) {
    aside = `${dbFile}.rolled-back-${stamp(now())}`;
    renameSync(dbFile, aside);
  }
  // A -wal or -shm belongs to the file it was made beside; the restored one has none.
  for (const suffix of ["-wal", "-shm"]) rmSync(`${dbFile}${suffix}`, { force: true });
  renameSync(temp, dbFile);
  return aside;
}

/** The newest backup an update took, or null. */
export function latestBackup(home: string): string | null {
  const dir = backupsDir(home);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((name) => /^threebot-.+\.db$/.test(name))
    .toSorted();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}
