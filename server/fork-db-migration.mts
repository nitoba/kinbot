// `.botapp/threebot.db` becomes `.botapp/kinbot.db`. SQLite in WAL mode keeps committed changes in `<db>-wal` until a
// checkpoint, so the three files move together, the log first, and the main file last: a start cut anywhere in between
// finds the log under the new name and finishes the move; it never opens a main file without its log.
//
// Both names present means one of them is stale: a rollback to Threebot restored an older `threebot.db` over a gateway
// that had already renamed it, or the other way round. The one written last stays, the other is set aside, never deleted.
import { existsSync, lstatSync, renameSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { DB_FILE, LEGACY_DB_FILE } from "./fork-legacy.mts";

const SIDECARS = ["-wal", "-shm"] as const;

const there = (file: string) => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

const mtime = (file: string) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/** When the database was last written: its file or its log, whichever is newer. */
const lastWritten = (file: string) => Math.max(mtime(file), mtime(`${file}-wal`));

export type DbMove = "none" | "renamed" | "resumed" | "kept-new" | "kept-legacy" | "link";

/** Folds the log into the main file, when nothing else has the database open. Failing is fine: the log moves with it. */
function checkpoint(file: string) {
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 1000; PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  } catch {
    /* a locked or odd file: the log is moved along with it */
  }
}

/** `from` and its log files to `to`: log files first, the main file last. */
function moveDatabase(from: string, to: string) {
  for (const suffix of SIDECARS) if (there(from + suffix)) renameSync(from + suffix, to + suffix);
  if (there(from)) renameSync(from, to);
}

/**
 * Gives the gateway the database under its new name. Run before anything opens the database, with no gateway running
 * on it (at `serve`, before the gateway is imported; in `rollback`, after the service is stopped).
 */
export function migrateDatabase(
  appDir: string,
  { now = () => new Date() }: { now?: () => Date } = {},
): { move: DbMove; aside?: string } {
  const legacy = path.join(appDir, LEGACY_DB_FILE);
  const next = path.join(appDir, DB_FILE);
  for (const file of [legacy, next]) if (there(file) && lstatSync(file).isSymbolicLink()) return { move: "link" };
  const hasLegacy = there(legacy);
  const hasNext = there(next);
  if (!hasLegacy && !hasNext) {
    // A log left under the new name by a cut move, with the main file still under the old one, is the case below.
    return { move: "none" };
  }
  if (hasLegacy && !hasNext) {
    const resuming = SIDECARS.some((suffix) => there(next + suffix));
    if (!resuming) checkpoint(legacy);
    moveDatabase(legacy, next);
    return { move: resuming ? "resumed" : "renamed" };
  }
  if (!hasLegacy) return { move: "none" };
  // Both: the newer one is the database.
  const keepNext = lastWritten(next) >= lastWritten(legacy);
  const loser = keepNext ? legacy : next;
  const aside = `${loser}.superseded-${now().toISOString().replace(/[:.]/g, "-")}`;
  moveDatabase(loser, aside);
  if (!keepNext) moveDatabase(legacy, next);
  return { move: keepNext ? "kept-new" : "kept-legacy", aside };
}

/** The reverse, for a rollback to a Threebot release, which only knows `threebot.db`. */
export function restoreLegacyDatabase(appDir: string): "renamed" | "none" | "both" {
  const legacy = path.join(appDir, LEGACY_DB_FILE);
  const next = path.join(appDir, DB_FILE);
  if (!there(next)) return "none";
  if (there(legacy)) return "both";
  checkpoint(next);
  moveDatabase(next, legacy);
  return "renamed";
}

/** The database file to open or copy: the new name once it is there, the old one while only that is. */
export function databaseFile(appDir: string): string {
  const next = path.join(appDir, DB_FILE);
  return existsSync(next) || !existsSync(path.join(appDir, LEGACY_DB_FILE)) ? next : path.join(appDir, LEGACY_DB_FILE);
}
