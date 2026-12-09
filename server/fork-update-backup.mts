// The database copy an update takes before it switches, and the way back. SQLite's own VACUUM INTO makes a
// consistent single-file snapshot of a database that is in use (WAL included), so the running gateway never
// has to stop for it. A restore needs the gateway stopped first (the caller does that): a live process could
// write a new -wal beside the restored file, and a -wal from another file corrupts it.
//
// A copy is written to `<name>.partial` and renamed only once it checks out, so a name that looks like a backup is
// always a whole one: a disk that fills halfway leaves nothing a restore could pick up.
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupsDir, isDirectChild, isVersion } from "./fork-update-paths.mts";

/** How many update backups are kept. Each is a copy of the whole database, so the oldest go. */
export const KEEP_BACKUPS = 3;
/** How many databases a rollback has set aside (`kinbot.db.rolled-back-<time>`) are kept: what the failed versions wrote, newest last. */
export const KEEP_ROLLED_BACK = 3;

const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, "-");
/** The time in a backup's name, as a date again. */
const stampDate = (text: string) => new Date(text.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z"));
const STAMP = String.raw`\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z`;
const BACKUP_NAME = new RegExp(`^kinbot-(.+)-(${STAMP})\\.db$`);

/** `{ from, at }` of a name an update backup would have, or null for any other name (`.partial` included). */
export function parseBackupName(name: string): { from: string; stamp: string } | null {
  const m = BACKUP_NAME.exec(name);
  return m && isVersion(m[1]) ? { from: m[1], stamp: m[2] } : null;
}

/** True when anything is at `file`, a broken link included (`existsSync` follows links, so it misses one). */
const isThere = (file: string) => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/** True when something is at `file` and it is a link: a bot can swap the database (it is in a folder it writes) for one to a file it can't read. */
const isLink = (file: string) => {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false; // not there
  }
};

/**
 * Writes a consistent copy of `dbFile` to `target`, which doesn't exist yet. The updater runs outside the sandbox and follows
 * links there, so the file this connection opened must be the database: a link swapped in after the caller looked is caught
 * here, by the connection that would copy it, not by a check that could be a moment too early.
 */
export function vacuumInto(dbFile: string, target: string) {
  const expected = path.join(realpathSync(path.dirname(dbFile)), path.basename(dbFile));
  const db = new DatabaseSync(dbFile);
  try {
    const opened = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find(
      (row) => row.name === "main",
    )?.file;
    if (!opened || realpathSync(opened) !== expected)
      throw new Error(`The file opened isn't the database (${opened ?? "nothing"} for ${dbFile}), so it wasn't copied`);
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
}

const tables = (file: string, readOnly: boolean) => {
  const db = new DatabaseSync(file, { readOnly });
  try {
    return {
      schema: (db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as { n: number }).n,
      check: String((db.prepare("PRAGMA quick_check").get() as Record<string, unknown>).quick_check),
    };
  } finally {
    db.close();
  }
};

/** What a session in a bot's sandbox is told, in plain words. */
export const SANDBOX_MESSAGE =
  "This is running inside a bot sandbox, which hides Kinbot's database, so it can't be copied or put back from here. Run it from a normal terminal.";

/**
 * Why `dbFile` isn't the database to copy or replace, or null when it can be one. A bot's sandbox (and a session in a project a bot was
 * made from) puts `/dev/null` over `kinbot.db`: it is there, and it reads as an empty database with no tables, which a backup would copy
 * as an "empty but whole" copy and a rollback couldn't restore. A character device, or a database with no tables, is not Kinbot's database.
 */
export function databaseProblem(dbFile: string): string | null {
  let stat;
  try {
    stat = statSync(dbFile);
  } catch {
    return null; // not there: a first start, nothing to copy
  }
  if (stat.isCharacterDevice()) return SANDBOX_MESSAGE;
  if (!stat.isFile()) return null;
  try {
    return tables(dbFile, false).schema === 0 ? SANDBOX_MESSAGE : null;
  } catch {
    return null; // a file SQLite can't read is for the copy's own check to say
  }
}

/**
 * A copy that opens, passes SQLite's own check and has every table the database has: not the empty file a full disk leaves.
 * The database is opened for writing, as `vacuumInto` does, though nothing is written: with no connection open its -shm is gone,
 * and the SQLite Bun uses on macOS (the system's) refuses to open a WAL database read-only without one.
 */
export function assertWhole(copy: string, dbFile: string) {
  const problem = databaseProblem(dbFile);
  if (problem) throw new Error(problem);
  const had = tables(dbFile, false).schema;
  const got = tables(copy, true);
  if (got.check !== "ok" || got.schema !== had)
    throw new Error(`The database copy isn't a complete copy (${got.check}, ${got.schema} of ${had} tables)`);
}

/** Copies `dbFile` to backups/update/kinbot-<from>-<time>.db and returns its path; null when there's no database to copy yet. */
export function backupDatabase({
  home,
  dbFile,
  from,
  now = () => new Date(),
  snapshot = vacuumInto,
}: {
  home: string;
  dbFile: string;
  from: string;
  now?: () => Date;
  /** How the copy is written: a seam for a test that fails halfway. */
  snapshot?: (dbFile: string, target: string) => void;
}): string | null {
  if (!existsSync(dbFile)) return null;
  if (isLink(dbFile)) throw new Error(`The database ${dbFile} is a link, so it wasn't copied`);
  const problem = databaseProblem(dbFile);
  if (problem) throw new Error(problem);
  if (!isVersion(from)) throw new Error(`Not a version: ${from}`);
  const dir = backupsDir(home);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) if (name.endsWith(".partial")) rmSync(path.join(dir, name), { force: true }); // a crash left it; one updater runs at a time
  // A name later than every backup there is: a clock that went backwards (no battery-backed clock) must not make this one the
  // oldest, which a prune would remove and a restore would never pick.
  const last = backupNames(dir).at(-1);
  const taken = now();
  const lastAt = last ? stampDate(parseBackupName(last)!.stamp).getTime() : -Infinity;
  const target = path.join(dir, `kinbot-${from}-${stamp(taken.getTime() > lastAt ? taken : new Date(lastAt + 1))}.db`);
  const partial = `${target}.partial`;
  try {
    rmSync(target, { force: true }); // VACUUM INTO refuses a file that exists
    snapshot(dbFile, partial);
    assertWhole(partial, dbFile);
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  pruneBackups(dir, KEEP_BACKUPS, path.basename(target));
  return target;
}

/** The names an update backup has, oldest first. The time in the name orders them, not the version in front of it. */
function backupNames(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const parsed = parseBackupName(name);
      return parsed && isDirectChild(path.join(dir, name), dir) ? [{ name, stamp: parsed.stamp }] : [];
    })
    .toSorted((a, b) => a.stamp.localeCompare(b.stamp))
    .map((entry) => entry.name);
}

/** Removes the oldest backups beyond `keep`; `fresh`, the one just written, is one of those kept, whatever its name says. */
function pruneBackups(dir: string, keep: number, fresh: string) {
  const others = backupNames(dir).filter((name) => name !== fresh);
  for (const name of others.slice(0, Math.max(0, others.length - (keep - 1))))
    rmSync(path.join(dir, name), { force: true });
}

/**
 * Puts `backup` back as `dbFile`. What the failed version wrote is moved aside to `<db>.rolled-back-<time>`, with its -wal
 * and -shm beside it (a write only the -wal has is not lost), and only the last few such copies are kept. Safe to run twice:
 * the backup stays, and a second run replaces the file with the same copy.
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
  if (isLink(backup)) throw new Error(`The database backup ${backup} is a link, so it wasn't restored`);
  // A character device at the database's name is the sandbox's `/dev/null` over it: nothing can be moved aside or put back there.
  if (isThere(dbFile) && statSync(dbFile, { throwIfNoEntry: false })?.isCharacterDevice())
    throw new Error(SANDBOX_MESSAGE);
  if (tables(backup, true).schema === 0)
    throw new Error(`The database backup ${backup} has no tables, so it isn't one to put back`);
  mkdirSync(path.dirname(dbFile), { recursive: true });
  // The temporary name is in a folder a bot writes: whatever is there is removed (a link goes, not what it points at), and the
  // copy must create the file, never write through one that appeared since.
  const temp = `${dbFile}.restoring`;
  rmSync(temp, { force: true });
  copyFileSync(backup, temp, constants.COPYFILE_EXCL);
  // What is at the database's name (a file, or a link a bot planted, even a broken one) is moved aside by name, never followed:
  // renaming a link moves the link. So a link can't stop the restore, and nothing outside the folder is written.
  let aside: string | null = null;
  if (isThere(dbFile)) {
    const base = `${dbFile}.rolled-back-${stamp(now())}`;
    aside = base;
    for (let n = 1; isThere(aside); n++) aside = `${base}-${n}`; // never over a copy an earlier rollback kept
    renameSync(dbFile, aside);
  }
  // A -wal or -shm belongs to the file it was made beside: it goes with that file, and the restored one has none.
  for (const suffix of ["-wal", "-shm"]) {
    if (!isThere(`${dbFile}${suffix}`)) continue;
    if (aside) renameSync(`${dbFile}${suffix}`, `${aside}${suffix}`);
    else rmSync(`${dbFile}${suffix}`, { force: true });
  }
  renameSync(temp, dbFile);
  pruneRolledBack(dbFile, KEEP_ROLLED_BACK, aside ? path.basename(aside) : null);
  return aside;
}

function pruneRolledBack(dbFile: string, keep: number, fresh: string | null) {
  const dir = path.dirname(dbFile);
  const own = new RegExp(
    `^${path.basename(dbFile).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.rolled-back-(${STAMP})(?:-(\\d+))?$`,
  );
  const copies = readdirSync(dir)
    .flatMap((name) => {
      const m = own.exec(name);
      return m ? [{ name, key: `${m[1]}-${String(m[2] ?? 0).padStart(6, "0")}` }] : [];
    })
    .toSorted((a, b) => a.key.localeCompare(b.key));
  // The one just set aside is kept, whatever the clock said.
  const others = copies.filter(({ name }) => name !== fresh);
  for (const { name } of others.slice(0, Math.max(0, others.length - (keep - (fresh ? 1 : 0)))))
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path.join(dir, `${name}${suffix}`), { force: true });
}

/** The newest backup an update took (the newest `from` took, when it is given: the one a restore to that version wants), or null. */
export function latestBackup(home: string, { from }: { from?: string } = {}): string | null {
  const dir = backupsDir(home);
  if (!existsSync(dir)) return null;
  const files = backupNames(dir).filter((name) => from === undefined || parseBackupName(name)?.from === from);
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}
