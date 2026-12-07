import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  backupDatabase,
  KEEP_BACKUPS,
  KEEP_ROLLED_BACK,
  latestBackup,
  restoreDatabase,
} from "./fork-update-backup.mts";
import { backupsDir } from "./fork-update-paths.mts";

const rows = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("SELECT n FROM t ORDER BY n").all() as { n: number }[]).map((r) => r.n);
  } finally {
    db.close();
  }
};
function setup() {
  const home = mkdtempSync(path.join(tmpdir(), "tb-backup-"));
  const dbFile = path.join(home, "bots", ".botapp", "threebot.db");
  mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1), (2);");
  return { home, dbFile, db };
}

test("the backup is a whole copy of a database that is open and in WAL mode", () => {
  const { home, dbFile, db } = setup();
  db.exec("INSERT INTO t VALUES (3)"); // still in the -wal, not in the main file
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  assert.deepEqual(rows(backup), [1, 2, 3]);
  db.close();
});

test("no database yet is no backup, not an error", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tb-backup-"));
  assert.equal(backupDatabase({ home, dbFile: path.join(home, "none.db"), from: "1.0.0" }), null);
});

test("only the newest backups are kept", () => {
  const { home, dbFile, db } = setup();
  db.close();
  for (let i = 0; i < KEEP_BACKUPS + 2; i++)
    backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(2026, 11, 1, 10, i) });
  const kept = readdirSync(backupsDir(home));
  assert.equal(kept.length, KEEP_BACKUPS);
  assert.ok(
    kept.every((name) => !name.includes("10-00-") && !name.includes("10-01-")),
    "the oldest went",
  );
});

test("a restore brings back the copy, sets the failed file aside, drops its -wal, and can run twice", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  const bad = new DatabaseSync(dbFile);
  bad.exec("INSERT INTO t VALUES (99)");
  bad.close();
  writeFileSync(`${dbFile}-wal`, "stale wal from the failed version");
  const aside = restoreDatabase({ backup, dbFile })!;
  assert.deepEqual(rows(dbFile), [1, 2]);
  assert.deepEqual(rows(aside), [1, 2, 99], "what the failed version wrote is kept");
  assert.equal(existsSync(`${dbFile}-wal`), false);
  restoreDatabase({ backup, dbFile, now: () => new Date(Date.now() + 1000) });
  assert.deepEqual(rows(dbFile), [1, 2]);
  assert.throws(() => restoreDatabase({ backup: path.join(home, "gone.db"), dbFile }), /backup is gone/);
});

/** A database file with page_count 0, written without an error. */
const emptyCopy = (_dbFile: string, target: string) => new DatabaseSync(target).close();
const sameMoment = () => new Date(2026, 11, 2, 10, 0);
const failedWrite = (target: string) => {
  writeFileSync(target, Buffer.alloc(2 * 1024 * 1024)); // what VACUUM INTO leaves when the disk fills: a 2 MB file that is no database
  throw new Error("database or disk is full");
};

test("a write that fails leaves no backup behind: nothing to restore, nothing for latestBackup to find", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const good = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(2026, 11, 1, 10, 0) })!;
  assert.throws(
    () =>
      backupDatabase({
        home,
        dbFile,
        from: "1.0.0",
        now: () => new Date(2026, 11, 1, 10, 1),
        snapshot: (_db, target) => failedWrite(target),
      }),
    /disk is full/,
  );
  assert.deepEqual(
    readdirSync(backupsDir(home)),
    [path.basename(good)],
    "the half-written file is gone, and so is its name",
  );
  assert.equal(latestBackup(home), good);
});

test("a copy that is no database is refused even when the write says nothing", () => {
  const { home, dbFile, db } = setup();
  db.close();
  assert.throws(() => backupDatabase({ home, dbFile, from: "1.0.0", snapshot: emptyCopy }), /isn't a complete copy/);
  assert.deepEqual(readdirSync(backupsDir(home)), []);
  assert.equal(latestBackup(home), null);
});

test("a .partial file left by a crash is never a backup, is never pruned as one, and goes at the next backup", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const dir = backupsDir(home);
  mkdirSync(dir, { recursive: true });
  const leftover = path.join(dir, "threebot-1.0.0-2030-01-01T00-00-00-000Z.db.partial");
  writeFileSync(leftover, "half");
  assert.equal(latestBackup(home), null, "newer than every real one, and still not a backup");
  const first = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(2026, 11, 1, 10, 0) })!;
  assert.equal(existsSync(leftover), false);
  assert.equal(latestBackup(home), first);
});

test("the newest backup is the newest in time, not the one whose version sorts last", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const older = backupDatabase({ home, dbFile, from: "1.9.0", now: () => new Date(2026, 11, 1, 10, 0) })!;
  const newer = backupDatabase({ home, dbFile, from: "1.10.0", now: () => new Date(2026, 11, 1, 11, 0) })!;
  assert.equal(latestBackup(home), newer);
  for (let i = 0; i < KEEP_BACKUPS; i++)
    backupDatabase({ home, dbFile, from: "1.10.0", now: () => new Date(2026, 11, 1, 12, i) });
  assert.equal(existsSync(older), false, "the oldest went when the newer ones came, whatever its version");
});

test("only a file a backup would be named is a backup: a planted name or a link out of the folder is not", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const real = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(2026, 11, 1, 10, 0) })!;
  const dir = backupsDir(home);
  writeFileSync(path.join(dir, "threebot-zzz.db"), "not a database");
  const outside = path.join(home, "elsewhere.db");
  writeFileSync(outside, "not a database");
  symlinkSync(outside, path.join(dir, "threebot-1.0.0-2030-01-01T00-00-00-000Z.db"));
  assert.equal(latestBackup(home), real);
});

test("a restore keeps the failed version's -wal and -shm beside the database it set aside", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  writeFileSync(`${dbFile}-wal`, "writes only the wal has");
  writeFileSync(`${dbFile}-shm`, "index of the wal");
  const aside = restoreDatabase({ backup, dbFile })!;
  assert.equal(readFileSync(`${aside}-wal`, "utf8"), "writes only the wal has");
  assert.equal(readFileSync(`${aside}-shm`, "utf8"), "index of the wal");
  assert.equal(existsSync(`${dbFile}-wal`), false, "and the restored database has none of them");
  assert.equal(existsSync(`${dbFile}-shm`), false);
});

test("two restores in the same millisecond don't overwrite what the first one kept", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  writeFileSync(`${dbFile}-wal`, "first");
  const first = restoreDatabase({ backup, dbFile, now: sameMoment })!;
  const second = restoreDatabase({ backup, dbFile, now: sameMoment })!;
  assert.notEqual(first, second);
  assert.equal(readFileSync(`${first}-wal`, "utf8"), "first");
  assert.ok(existsSync(first) && existsSync(second));
});

test("only the last few rolled-back copies are kept, with their -wal and -shm, and the oldest go", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  const asides: string[] = [];
  for (let i = 0; i < KEEP_ROLLED_BACK + 2; i++) {
    writeFileSync(`${dbFile}-wal`, `wal ${i}`);
    asides.push(restoreDatabase({ backup, dbFile, now: () => new Date(2026, 11, 3, 10, i) })!);
  }
  const names = readdirSync(path.dirname(dbFile));
  const copies = names.filter((name) => /\.rolled-back-[^-]+.*Z(?:-\d+)?$/.test(name));
  assert.equal(copies.length, KEEP_ROLLED_BACK);
  for (const gone of asides.slice(0, 2)) {
    assert.equal(existsSync(gone), false);
    assert.equal(existsSync(`${gone}-wal`), false, "its -wal goes with it");
  }
  for (const kept of asides.slice(2)) assert.ok(existsSync(kept) && existsSync(`${kept}-wal`));
});
