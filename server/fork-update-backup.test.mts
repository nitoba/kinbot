import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { backupDatabase, backupsDir, KEEP_BACKUPS, restoreDatabase } from "./fork-update-backup.mts";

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
