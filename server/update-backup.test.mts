import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  backupDatabase,
  databaseProblem,
  KEEP_BACKUPS,
  KEEP_ROLLED_BACK,
  latestBackup,
  restoreDatabase,
  SANDBOX_MESSAGE,
  vacuumInto,
} from "./update-backup.mts";
import { backupsDir } from "./update-paths.mts";
import { needsSandboxHost } from "./test-platform.mts";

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
  const dbFile = path.join(home, "bots", ".botapp", "kinbot.db");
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

test("the backup works with the gateway stopped: a WAL database with no connection open and no -shm or -wal beside it", () => {
  const { home, dbFile, db } = setup();
  db.exec("INSERT INTO t VALUES (3)");
  db.close(); // the last connection checkpoints and removes the -wal and -shm, as a stopped gateway leaves it
  const dir = path.dirname(dbFile);
  const sidecars = () => readdirSync(dir).filter((name) => name !== "kinbot.db");
  assert.deepEqual(sidecars(), [], "the condition: no -shm and no -wal");
  assert.equal(readFileSync(dbFile)[18], 2, "the condition: the file header still says WAL");
  // The SQLite Bun uses on macOS can't open this read-only ("unable to open database file"). A read-only open where it works
  // (Linux, Node) leaves a -shm and a -wal behind; a connection that can write removes them when it closes.
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  assert.deepEqual(rows(backup), [1, 2, 3]);
  assert.deepEqual(sidecars(), [], "nothing was left beside the database");
});

test("no database yet is no backup, not an error", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tb-backup-"));
  assert.equal(backupDatabase({ home, dbFile: path.join(home, "none.db"), from: "1.0.0" }), null);
});

test("only the newest backups are kept", () => {
  const { home, dbFile, db } = setup();
  db.close();
  for (let i = 0; i < KEEP_BACKUPS + 2; i++)
    backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, i)) });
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
const sameMoment = () => new Date(Date.UTC(2026, 11, 2, 10, 0));
const failedWrite = (target: string) => {
  writeFileSync(target, Buffer.alloc(2 * 1024 * 1024)); // what VACUUM INTO leaves when the disk fills: a 2 MB file that is no database
  throw new Error("database or disk is full");
};

test("a write that fails leaves no backup behind: nothing to restore, nothing for latestBackup to find", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const good = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, 0)) })!;
  assert.throws(
    () =>
      backupDatabase({
        home,
        dbFile,
        from: "1.0.0",
        now: () => new Date(Date.UTC(2026, 11, 1, 10, 1)),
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
  const leftover = path.join(dir, "kinbot-1.0.0-2030-01-01T00-00-00-000Z.db.partial");
  writeFileSync(leftover, "half");
  assert.equal(latestBackup(home), null, "newer than every real one, and still not a backup");
  const first = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, 0)) })!;
  assert.equal(existsSync(leftover), false);
  assert.equal(latestBackup(home), first);
});

test("the newest backup is the newest in time, not the one whose version sorts last", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const older = backupDatabase({ home, dbFile, from: "1.9.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, 0)) })!;
  const newer = backupDatabase({ home, dbFile, from: "1.10.0", now: () => new Date(Date.UTC(2026, 11, 1, 11, 0)) })!;
  assert.equal(latestBackup(home), newer);
  for (let i = 0; i < KEEP_BACKUPS; i++)
    backupDatabase({ home, dbFile, from: "1.10.0", now: () => new Date(Date.UTC(2026, 11, 1, 12, i)) });
  assert.equal(existsSync(older), false, "the oldest went when the newer ones came, whatever its version");
});

test("only a file a backup would be named is a backup: a planted name or a link out of the folder is not", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const real = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, 0)) })!;
  const dir = backupsDir(home);
  writeFileSync(path.join(dir, "kinbot-zzz.db"), "not a database");
  const outside = path.join(home, "elsewhere.db");
  writeFileSync(outside, "not a database");
  symlinkSync(outside, path.join(dir, "kinbot-1.0.0-2030-01-01T00-00-00-000Z.db"));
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
    asides.push(restoreDatabase({ backup, dbFile, now: () => new Date(Date.UTC(2026, 11, 3, 10, i)) })!);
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

/** A SQLite file the bot can't read (T3's owner database, a browser's Cookies): what a swapped-in link would point the updater at. */
function victimDatabase(home: string) {
  const victim = path.join(home, "hidden", "owner.sqlite");
  mkdirSync(path.dirname(victim), { recursive: true });
  const db = new DatabaseSync(victim);
  db.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (4242)");
  db.close();
  return victim;
}

test("a database that has been swapped for a link is never copied: the copy would hold what the bot can't read", () => {
  const { home, dbFile, db } = setup();
  db.close();
  rmSync(dbFile);
  symlinkSync(victimDatabase(home), dbFile);
  assert.throws(() => backupDatabase({ home, dbFile, from: "1.0.0" }), /is a link/);
  assert.deepEqual(
    existsSync(backupsDir(home)) ? readdirSync(backupsDir(home)) : [],
    [],
    "nothing of the victim was copied",
  );
});

test("a link swapped in after the check is caught by the connection that copies: the file it opened must be the database", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const real = path.join(path.dirname(dbFile), "other.db");
  symlinkSync(victimDatabase(home), real); // what `kinbot.db` becomes between the check and the open
  const target = path.join(home, "copy.db");
  assert.throws(() => vacuumInto(real, target), /isn't the database/);
  assert.equal(existsSync(target), false, "and nothing was written");
  vacuumInto(dbFile, target); // the database itself, and the same path through a link to its folder, still copy
  assert.deepEqual(rows(target), [1, 2]);
  const viaLink = path.join(home, "folder-link");
  symlinkSync(path.dirname(dbFile), viaLink);
  vacuumInto(path.join(viaLink, "kinbot.db"), path.join(home, "copy2.db"));
  assert.deepEqual(rows(path.join(home, "copy2.db")), [1, 2]);
});

test("a restore never writes through a link a bot left at its temporary name", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  const victim = path.join(home, "authorized_keys");
  writeFileSync(victim, "ssh-ed25519 the-users-key\n");
  symlinkSync(victim, `${dbFile}.restoring`);
  restoreDatabase({ backup, dbFile });
  assert.equal(readFileSync(victim, "utf8"), "ssh-ed25519 the-users-key\n", "what the link pointed at is untouched");
  assert.ok(lstatSync(dbFile).isFile(), "and the database is a file of its own, not a link to the victim");
  assert.deepEqual(rows(dbFile), [1, 2]);
});

test("a restore moves a link at the database aside without following it, and refuses a backup that is a link", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const backup = backupDatabase({ home, dbFile, from: "1.0.0" })!;
  const victim = path.join(home, "authorized_keys");
  writeFileSync(victim, "ssh-ed25519 the-users-key\n");
  rmSync(dbFile);
  symlinkSync(victim, dbFile);
  rmSync(`${dbFile}-wal`, { force: true });
  symlinkSync(path.join(home, "gone"), `${dbFile}-wal`); // a broken link: existsSync would miss it
  const aside = restoreDatabase({ backup, dbFile })!;
  assert.equal(readFileSync(victim, "utf8"), "ssh-ed25519 the-users-key\n");
  assert.equal(lstatSync(dbFile).isSymbolicLink(), false);
  assert.equal(lstatSync(aside).isSymbolicLink(), true, "the planted link went aside, by name");
  assert.equal(existsSync(`${dbFile}-wal`), false);
  assert.equal(lstatSync(`${aside}-wal`).isSymbolicLink(), true);
  assert.deepEqual(rows(dbFile), [1, 2]);
  const linked = path.join(path.dirname(backup), "kinbot-1.0.0-2030-01-01T00-00-00-000Z.db");
  symlinkSync(backup, linked);
  assert.throws(() => restoreDatabase({ backup: linked, dbFile }), /is a link/);
});

test("a clock that went backwards doesn't make the backup just taken the oldest: it is kept, and it is the newest", () => {
  const { home, dbFile, db } = setup();
  db.close();
  for (let i = 0; i < KEEP_BACKUPS; i++)
    backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 12, i)) });
  const fresh = backupDatabase({ home, dbFile, from: "1.1.0", now: () => new Date(Date.UTC(2026, 11, 1, 11, 0)) })!; // a Pi with no clock: back at 11:00
  assert.ok(existsSync(fresh), "the copy just written is never the one that is pruned");
  assert.equal(latestBackup(home), fresh, "and it is the one a restore finds, not an older one with a later name");
  assert.equal(readdirSync(backupsDir(home)).length, KEEP_BACKUPS);
  assert.ok(
    !readdirSync(backupsDir(home)).some((name) => name.includes("12-00-")),
    "the oldest of the others went instead",
  );
});

test("the backup a restore wants is the newest one taken by the version it goes back to", () => {
  const { home, dbFile, db } = setup();
  db.close();
  const one = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 10, 0)) })!;
  const two = backupDatabase({ home, dbFile, from: "1.1.0", now: () => new Date(Date.UTC(2026, 11, 1, 11, 0)) })!;
  const three = backupDatabase({ home, dbFile, from: "1.0.0", now: () => new Date(Date.UTC(2026, 11, 1, 12, 0)) })!;
  assert.equal(latestBackup(home), three);
  assert.equal(latestBackup(home, { from: "1.1.0" }), two);
  assert.equal(latestBackup(home, { from: "1.0.0" }), three);
  assert.equal(
    latestBackup(home, { from: "0.9.0" }),
    null,
    "none taken by that version: no backup, not another version's",
  );
  assert.notEqual(one, three);
});

// A bot's sandbox (and a session in a project a bot was made from) puts /dev/null over kinbot.db: it reads as a database with no tables, which
// an update would copy as an "empty but whole" backup, and a rollback couldn't restore.
test(
  "a database hidden by the sandbox (a character device) is neither backed up nor replaced, with a plain message",
  needsSandboxHost,
  () => {
    const { home, dbFile } = setup();
    assert.equal(databaseProblem(dbFile), null, "a real database is fine");
    assert.equal(databaseProblem(path.join(home, "none.db")), null, "no database yet is fine");
    assert.equal(databaseProblem("/dev/null"), SANDBOX_MESSAGE);
    assert.match(SANDBOX_MESSAGE, /inside a bot sandbox.*Run it from a normal terminal/);
    assert.throws(() => backupDatabase({ home, dbFile: "/dev/null", from: "0.2.1" }), { message: SANDBOX_MESSAGE });
    assert.equal(latestBackup(home), null, "no backup was written");
    const good = backupDatabase({ home, dbFile, from: "0.2.1" })!;
    assert.throws(() => restoreDatabase({ backup: good, dbFile: "/dev/null" }), { message: SANDBOX_MESSAGE });
  },
);

test("a database with no tables is not one to back up, and a backup with no tables is not one to put back", () => {
  const { home, dbFile } = setup();
  const good = backupDatabase({ home, dbFile: dbFile, from: "0.2.1" })!;
  const empty = path.join(home, "empty.db");
  new DatabaseSync(empty).close(); // an empty file SQLite opens happily
  writeFileSync(empty, "");
  assert.equal(databaseProblem(empty), SANDBOX_MESSAGE);
  assert.throws(() => backupDatabase({ home, dbFile: empty, from: "0.2.2" }), { message: SANDBOX_MESSAGE });
  assert.equal(latestBackup(home), good, "the earlier whole backup is still the newest: nothing empty replaced it");
  // A backup that is empty (one an older version made inside a sandbox) is refused before the real database is touched.
  const emptyBackup = path.join(backupsDir(home), "kinbot-0.2.0-2026-12-09T10-00-00-000Z.db");
  writeFileSync(emptyBackup, "");
  assert.throws(() => restoreDatabase({ backup: emptyBackup, dbFile }), /has no tables/);
  assert.deepEqual(rows(dbFile), [1, 2], "the real database is as it was");
  assert.ok(!existsSync(`${dbFile}.restoring`));
});
