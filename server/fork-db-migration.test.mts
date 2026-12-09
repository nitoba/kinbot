// `.botapp/threebot.db` → `kinbot.db`, with its -wal and -shm, in a temp folder.
import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { databaseFile, migrateDatabase, restoreLegacyDatabase } from "./fork-db-migration.mts";
import { testDir } from "./fork-testdirs.mts";

/** A real database in WAL mode with a row that is only in the log (the connection stays open, so the log isn't folded in). */
function walDatabase(file: string, value: string) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS t (v TEXT); PRAGMA wal_autocheckpoint = 0;");
  db.prepare("INSERT INTO t (v) VALUES (?)").run(value);
  return db;
}
const rows = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("SELECT v FROM t ORDER BY rowid").all() as { v: string }[]).map((r) => r.v);
  } finally {
    db.close();
  }
};

test("the database, its log and its shared memory take the new name, and every row comes along", () => {
  const dir = testDir("kb-db-");
  const db = walDatabase(path.join(dir, "threebot.db"), "kept");
  assert.ok(existsSync(path.join(dir, "threebot.db-wal")), "the row is in the log");
  db.close();
  // Without a clean close the log would hold the row: write one more with a second connection left open while it moves.
  const open = walDatabase(path.join(dir, "threebot.db"), "in the log");
  const result = migrateDatabase(dir);
  open.close();
  assert.equal(result.move, "renamed");
  assert.equal(existsSync(path.join(dir, "threebot.db")), false);
  assert.equal(existsSync(path.join(dir, "threebot.db-wal")), false);
  assert.deepEqual(rows(path.join(dir, "kinbot.db")), ["kept", "in the log"]);
  assert.equal(databaseFile(dir), path.join(dir, "kinbot.db"));
});

test("a second run changes nothing; a fresh install has nothing to move", () => {
  const dir = testDir("kb-db-");
  assert.equal(migrateDatabase(dir).move, "none");
  walDatabase(path.join(dir, "threebot.db"), "x").close();
  assert.equal(migrateDatabase(dir).move, "renamed");
  assert.equal(migrateDatabase(dir).move, "none");
  assert.deepEqual(rows(path.join(dir, "kinbot.db")), ["x"]);
});

test("a move cut after the log moved and before the main file is finished, never opened without its log", () => {
  const dir = testDir("kb-db-");
  walDatabase(path.join(dir, "threebot.db"), "x").close();
  // The first half: the log is under the new name, the main file isn't yet.
  writeFileSync(path.join(dir, "kinbot.db-wal"), "log");
  const result = migrateDatabase(dir);
  assert.equal(result.move, "resumed");
  assert.equal(existsSync(path.join(dir, "threebot.db")), false);
  assert.ok(existsSync(path.join(dir, "kinbot.db")));
});

test("both names: the one written last stays, the other is set aside and kept", () => {
  const dir = testDir("kb-db-");
  walDatabase(path.join(dir, "threebot.db"), "restored by a rollback").close();
  walDatabase(path.join(dir, "kinbot.db"), "stale").close();
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(path.join(dir, "kinbot.db"), old, old);
  const result = migrateDatabase(dir);
  assert.equal(result.move, "kept-legacy");
  assert.deepEqual(rows(path.join(dir, "kinbot.db")), ["restored by a rollback"]);
  assert.ok(result.aside && existsSync(result.aside), "the stale one is kept");
  assert.deepEqual(rows(result.aside!), ["stale"]);

  const other = testDir("kb-db-");
  walDatabase(path.join(other, "threebot.db"), "old").close();
  walDatabase(path.join(other, "kinbot.db"), "newer").close();
  utimesSync(path.join(other, "threebot.db"), old, old);
  assert.equal(migrateDatabase(other).move, "kept-new");
  assert.deepEqual(rows(path.join(other, "kinbot.db")), ["newer"]);
});

test("a database that is a link is left alone", () => {
  const dir = testDir("kb-db-");
  writeFileSync(path.join(dir, "elsewhere.db"), "x");
  symlinkSync(path.join(dir, "elsewhere.db"), path.join(dir, "threebot.db"));
  assert.equal(migrateDatabase(dir).move, "link");
  assert.equal(readFileSync(path.join(dir, "elsewhere.db"), "utf8"), "x");
});

test("a rollback to a release from before the rename gives the database its old name back", () => {
  const dir = testDir("kb-db-");
  const db = walDatabase(path.join(dir, "kinbot.db"), "a");
  db.close();
  assert.equal(restoreLegacyDatabase(dir), "renamed");
  assert.deepEqual(rows(path.join(dir, "threebot.db")), ["a"]);
  assert.equal(existsSync(path.join(dir, "kinbot.db")), false);
  assert.equal(restoreLegacyDatabase(dir), "none");
  // Forward again, the way an update from that release does it.
  assert.equal(migrateDatabase(dir).move, "renamed");
  assert.deepEqual(rows(path.join(dir, "kinbot.db")), ["a"]);
});
