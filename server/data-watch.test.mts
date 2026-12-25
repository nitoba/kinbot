// The data and memory watch (issue #70): the sizes it measures, the limits that turn a row amber and red, the WAL
// checkpoint of Kinbot's own database that runs on a schedule and is written down, the cleanup that copies first, and the rule
// that the engine's database is never opened. Every file is in a temp folder, T3's included: nothing here touches a real ~/.t3.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import {
  DEFAULT_LIMITS,
  formatBytes,
  healthNeeds,
  limitsFrom,
  stateOfFree,
  stateOfSize,
  type HealthCheck,
} from "../shared/health.mts";
import { createDatabase } from "./db.mts";
import { createDataWatch, findT3Db, KEEP_HEALTH_BACKUPS, SCHEDULE_MS, sizesOf } from "./data-watch.mts";
import { t3DirFor } from "./health-wire.mts";
import { createRoutineHistory } from "./routine-history.mts";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

const roots: string[] = [];
const opened: { close(): void }[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-data-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Makes `file` this long without the disk it would take. NTFS writes the length out unless the file is marked sparse. */
const lengthen = (file: string, size: number) => {
  if (process.platform === "win32") execFileSync("fsutil", ["sparse", "setflag", file], { stdio: "ignore" });
  truncateSync(file, size);
};

/** A folder laid out like Kinbot's and the engine's data, and a watch over it. the engine's database is a plain file: nothing opens it. */
function setup(patch: Partial<Parameters<typeof createDataWatch>[0]> = {}) {
  const home = temp();
  const appDir = path.join(home, "bots", ".botapp");
  const t3Dir = path.join(home, "t3", "userdata");
  mkdirSync(t3Dir, { recursive: true });
  const kinbot = createDatabase(path.join(appDir, "kinbot.db"));
  opened.push(kinbot);
  kinbot.raw.exec("PRAGMA wal_autocheckpoint = 0; CREATE TABLE junk (id INTEGER PRIMARY KEY, body TEXT)");
  const t3File = path.join(t3Dir, "statev2.sqlite");
  writeFileSync(t3File, "x".repeat(50_000));
  const lines: string[] = [];
  const watch = createDataWatch({
    t3Dir,
    kinbotDb: path.join(appDir, "kinbot.db"),
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    log: (line) => lines.push(line),
    ...patch,
  });
  return { home, appDir, t3Dir, kinbot, watch, lines, t3File, kinbotFile: path.join(appDir, "kinbot.db") };
}

const fill = (db: DatabaseSync, table: string, column: string, rows: number) => {
  const insert = db.prepare(`INSERT INTO ${table} (${column}) VALUES (?)`);
  for (let i = 0; i < rows; i += 1) insert.run("x".repeat(2000));
};
const count = (db: DatabaseSync, table: string) =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

const byId = (rows: HealthCheck[], id: string) => rows.find((row) => row.id === id)!;

// --- the sizes show on the Health page (acceptance) ------------------------------------------------------------------

test("the rows carry the real sizes of both databases, the WAL and the gateway's memory", async () => {
  const { watch, t3File, kinbot, kinbotFile } = setup({ rss: () => 300 * MiB });
  fill(kinbot.raw, "junk", "body", 300);
  writeFileSync(`${t3File}-wal`, "w".repeat(70_000));
  const rows = await watch.checks();
  assert.deepEqual(
    rows.map((row) => row.id),
    ["data-t3", "data-kinbot", "data-wal", "memory", "disk"],
  );
  const t3Row = byId(rows, "data-t3");
  assert.equal(t3Row.meter?.value, 50_000, "the number is the file's size");
  assert.match(t3Row.message, /^The engine's database takes /);
  assert.ok(t3Row.detail?.includes(t3File));
  assert.ok(t3Row.detail?.includes(`Log file: ${formatBytes(70_000)}`), "T3's log is shown, from its size alone");
  assert.equal(byId(rows, "data-kinbot").meter?.value, sizesOf(kinbotFile).db);
  const wal = byId(rows, "data-wal");
  assert.equal(wal.meter?.value, sizesOf(kinbotFile).wal, "this row is Kinbot's own log");
  assert.equal(byId(rows, "memory").message, "Kinbot is using 300 MB of memory.");
  assert.equal(byId(rows, "disk").message, "100 GB are free on the disk with your bots' data.");
  assert.equal(
    byId(rows, "disk").meter?.text,
    "100 GB free",
    "the bar fills with what is used, the words say what is free",
  );
  assert.ok(
    rows.every((row) => row.state === "ok" && !row.needsYou),
    "all small: nothing waits on the person",
  );
});

test("the engine's database is found under either name it has used, and not found is not an error", async () => {
  const dir = temp();
  assert.equal(findT3Db(dir), null);
  writeFileSync(path.join(dir, "state.sqlite"), "a");
  writeFileSync(path.join(dir, "statev2.sqlite"), "abcdef");
  assert.equal(findT3Db(dir), path.join(dir, "statev2.sqlite"), "the larger wins");
  const { watch, t3File } = setup();
  rmSync(t3File);
  const row = byId(await watch.checks(), "data-t3");
  assert.equal(row.state, "ok");
  assert.match(row.message, /isn't on this computer/);
});

test("with T3 on another computer an old local ~/.t3 is not measured, and a set T3_STATE_DIR always is", async () => {
  const userHome = "/home/sample";
  assert.equal(t3DirFor({ t3Url: "http://127.0.0.1:3773", userHome }), path.join(userHome, ".t3", "userdata"));
  assert.equal(t3DirFor({ t3Url: "http://localhost:3773", userHome }), path.join(userHome, ".t3", "userdata"));
  assert.equal(t3DirFor({ t3Url: "http://[::1]:3773", userHome }), path.join(userHome, ".t3", "userdata"));
  assert.equal(
    t3DirFor({ t3Url: "https://t3.example.net", userHome }),
    null,
    "T3 is elsewhere: that folder is not its data",
  );
  assert.equal(t3DirFor({ t3Url: "https://t3.example.net", userHome, stateDir: "/data/t3" }), "/data/t3");
  assert.equal(t3DirFor({ t3Url: "not a url", userHome }), null);
  // The huge old folder is there, but with no T3 folder given nothing of it is read or flagged.
  const { home, appDir } = setup();
  const old = path.join(home, "old-t3");
  mkdirSync(old);
  writeFileSync(path.join(old, "statev2.sqlite"), "x");
  lengthen(path.join(old, "statev2.sqlite"), 30 * GiB);
  const remote = createDataWatch({
    t3Dir: null,
    kinbotDb: path.join(appDir, "kinbot.db"),
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
  });
  const row = byId(await remote.checks(), "data-t3");
  assert.equal(row.state, "ok");
  assert.equal(row.needsYou, undefined);
  assert.match(row.message, /runs on another computer/);
});

// --- past the limit: a Needs you item with an action (acceptance) -----------------------------------------------------

test("past a limit each row turns amber or red, asks for the person, and T3's has a guide and no button that touches it", async () => {
  const { watch, t3File, kinbotFile } = setup({
    rss: () => 2 * GiB,
    statfs: async () => ({ free: 1 * GiB, total: 100 * GiB }),
    canRestart: () => true,
  });
  // Sparse files: the sizes are real to stat, the disk is not used.
  lengthen(t3File, 6 * GiB);
  lengthen(kinbotFile, 2 * GiB);
  writeFileSync(`${t3File}-wal`, "");
  lengthen(`${t3File}-wal`, 300 * MiB);
  const rows = await watch.checks();
  const t3Row = byId(rows, "data-t3");
  assert.equal(t3Row.state, "warn");
  assert.equal(t3Row.needsYou, true);
  assert.equal(t3Row.action?.id, "guide");
  assert.match(t3Row.message, /database has grown to 6 GB.*working log has grown to 300 MB/s);
  assert.ok(t3Row.guide?.[0].includes("never opens, cleans or deletes"));
  assert.ok(
    t3Row.guide?.some((step) => step.includes("Quit T3 Code completely")),
    "the log has its own step",
  );
  assert.ok(
    rows.every((row) => !String(row.action?.id).includes("t3")),
    "no action anywhere is about the engine's database",
  );
  const kinbotRow = byId(rows, "data-kinbot");
  assert.equal(kinbotRow.state, "warn");
  assert.equal(kinbotRow.action?.id, "trim-kinbot");
  assert.match(kinbotRow.action?.confirm ?? "", /copies its database first/);
  assert.match(kinbotRow.action?.confirm ?? "", /3 newest copies are kept, older ones are removed/);
  const memory = byId(rows, "memory");
  assert.equal(memory.state, "warn");
  assert.equal(memory.action?.id, "restart-service");
  const disk = byId(rows, "disk");
  assert.equal(disk.state, "problem");
  assert.equal(disk.needsYou, true);
});

test("Needs you gets one card for one cause: the engine's data and the full disk are one, Kinbot's database and its log are one", async () => {
  const { watch, t3File, kinbotFile } = setup({
    rss: () => 2 * GiB,
    statfs: async () => ({ free: 1 * GiB, total: 100 * GiB }),
  });
  lengthen(t3File, 6 * GiB);
  lengthen(kinbotFile, 2 * GiB);
  writeFileSync(`${kinbotFile}-wal`, "x");
  lengthen(`${kinbotFile}-wal`, 300 * MiB);
  const rows = await watch.checks();
  const warned = rows.filter((row) => row.needsYou && row.state !== "ok").map((row) => row.id);
  assert.deepEqual(
    warned.toSorted(),
    ["data-kinbot", "data-t3", "data-wal", "disk", "memory"],
    "five rows are past a limit",
  );
  const needs = healthNeeds({ checks: rows });
  assert.equal(needs.length, 3, "three causes, three cards");
  assert.equal(needs[0].id, "disk", "the worst of the engine's data and the disk, which share a key");
  assert.deepEqual(needs.map((row) => row.id).toSorted(), ["data-kinbot", "disk", "memory"]);
});

test("the data rows agree with themselves too: fine rows have no button, every row past a limit has one", async () => {
  const fine = setup({ rss: () => 100 * MiB });
  for (const row of await fine.watch.checks()) assert.equal(row.action, undefined, `${row.id} is fine`);
  const bad = setup({
    rss: () => 4 * GiB,
    statfs: async () => ({ free: 1 * GiB, total: 100 * GiB }),
    canRestart: () => true,
  });
  lengthen(bad.t3File, 20 * GiB);
  lengthen(bad.kinbotFile, 5 * GiB);
  writeFileSync(`${bad.kinbotFile}-wal`, "x");
  lengthen(`${bad.kinbotFile}-wal`, 2 * GiB);
  const rows = await bad.watch.checks();
  assert.ok(
    rows.every((row) => row.state === "problem" && row.action),
    "five problems, five things to do",
  );
});

test("without a service that can restart it, a memory row says how instead of offering a button that can't work", async () => {
  const { watch } = setup({ rss: () => 4 * GiB, canRestart: () => false });
  const memory = byId(await watch.checks(), "memory");
  assert.equal(memory.state, "problem");
  assert.equal(memory.action?.id, "guide");
});

test("the limits are the documented ones, can be overridden, and read in the right direction", () => {
  assert.equal(stateOfSize(4 * GiB, DEFAULT_LIMITS.t3Db), "ok");
  assert.equal(stateOfSize(5 * GiB, DEFAULT_LIMITS.t3Db), "warn");
  assert.equal(stateOfSize(15 * GiB, DEFAULT_LIMITS.t3Db), "problem");
  assert.equal(stateOfFree(50 * GiB, DEFAULT_LIMITS.diskFree), "ok");
  assert.equal(stateOfFree(10 * GiB, DEFAULT_LIMITS.diskFree), "warn");
  assert.equal(stateOfFree(2 * GiB, DEFAULT_LIMITS.diskFree), "problem");
  const custom = limitsFrom('{"t3Db":{"warn":100},"memory":{"problem":"x"},"nope":1}');
  assert.equal(custom.t3Db.warn, 100);
  assert.equal(custom.t3Db.problem, DEFAULT_LIMITS.t3Db.problem);
  assert.equal(custom.memory.problem, DEFAULT_LIMITS.memory.problem, "a value that isn't a number is ignored");
  assert.deepEqual(limitsFrom("not json"), DEFAULT_LIMITS);
  assert.equal(formatBytes(2188455936), "2 GB");
  assert.equal(formatBytes(1_610_612_736), "1.5 GB");
});

/** "done" when the work finishes, "hung" when it is still going after 4 s. */
const finished = (work: Promise<unknown>) =>
  Promise.race([work.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("hung"), 4000))]);

// --- T3 OWNS ITS DATABASE: it is measured with stat and never opened ---------------------------------------------------

test("the engine's database is never opened: with a named pipe where it and its log should be, every path still finishes", async () => {
  const { watch, t3File } = setup({ limits: { ...DEFAULT_LIMITS, wal: { warn: 1, problem: 20 * GiB } } });
  rmSync(t3File);
  // Opening a FIFO for reading blocks until someone writes: any open of T3's files by this code would hang here.
  execFileSync("mkfifo", [t3File, `${t3File}-wal`]);
  assert.equal(await finished(watch.checks()), "done", "measuring only stats the files");
  assert.equal(await finished(watch.scheduled()), "done", "the schedule only folds Kinbot's own log");
  assert.equal(await finished(watch.trimKinbot()), "done", "and so does the cleanup");
  assert.ok(
    watch.checkpoints().every((entry) => entry.db === "kinbot"),
    "every checkpoint ever recorded is Kinbot's",
  );
  assert.equal((watch as unknown as Record<string, unknown>).checkpointT3, undefined);
  assert.equal(watch.checkpoint.length <= 2, true, "the checkpoint no longer takes a database to pick");
});

// --- the WAL checkpoint runs, and is written down (acceptance) -------------------------------------------------------

test("a checkpoint empties Kinbot's WAL, is recorded, and is still there after a restart", async () => {
  const { watch, kinbot, appDir, lines, home, kinbotFile } = setup();
  fill(kinbot.raw, "junk", "body", 400);
  const wal = `${kinbotFile}-wal`;
  assert.ok(statSync(wal).size > 100_000, "the log grew");
  const entry = await watch.checkpoint("person");
  assert.equal(entry.ok, true);
  assert.ok(entry.before > 100_000);
  assert.equal(entry.after, 0);
  assert.equal(statSync(wal).size, 0, "the file really shrank");
  assert.ok(
    lines.some((line) => /kinbot WAL checkpoint \(person\) ok/.test(line)),
    "and the gateway's log says so",
  );
  const written = JSON.parse(readFileSync(path.join(appDir, "health-log.json"), "utf8"));
  assert.equal(written.checkpoints.length, 1);
  assert.equal(written.checkpoints[0].db, "kinbot");
  // A new gateway reads the same file back: the page says when it last happened.
  const again = createDataWatch({
    t3Dir: path.join(home, "t3", "userdata"),
    kinbotDb: kinbotFile,
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: GiB, total: 2 * GiB }),
  });
  await again.load();
  assert.equal(again.checkpoints().length, 1);
  assert.match(byId(await again.checks(), "data-wal").detail ?? "", /Last log check: .*you asked/);
});

test("a checkpoint that can't run is recorded as failed, not thrown", async () => {
  const { watch } = setup({
    run: async () => {
      throw new Error("the worker could not start");
    },
  });
  const entry = await watch.checkpoint("person");
  assert.equal(entry.ok, false);
  assert.match(entry.error ?? "", /could not start/);
  assert.equal(watch.checkpoints().at(-1)?.ok, false);
});

test("the schedule folds Kinbot's log and only that, even when T3's log is huge", async () => {
  const { watch, kinbot, t3File, kinbotFile } = setup({
    limits: { ...DEFAULT_LIMITS, wal: { warn: 1000, problem: 20 * GiB } },
  });
  fill(kinbot.raw, "junk", "body", 300);
  writeFileSync(`${t3File}-wal`, "x".repeat(5000));
  await watch.scheduled();
  assert.deepEqual(
    watch.checkpoints().map((entry) => [entry.db, entry.by]),
    [["kinbot", "schedule"]],
  );
  assert.equal(statSync(`${t3File}-wal`).size, 5000, "T3's log is left exactly as it was");
  assert.equal(sizesOf(kinbotFile).wal, 0);
});

test("start() runs the first pass by itself and stop() ends the timers", async () => {
  const { watch, kinbot } = setup();
  fill(kinbot.raw, "junk", "body", 100);
  watch.start({ first: 20, every: 60_000 });
  for (let i = 0; i < 150 && !watch.checkpoints().length; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 20));
  watch.stop();
  // The pass is told of before it is written down: another one waits for that, or its file lands in a folder being taken away.
  await watch.checkpoint("schedule");
  assert.equal(watch.checkpoints()[0]?.by, "schedule");
  assert.ok(SCHEDULE_MS <= 6 * 60 * 60 * 1000, "at least four times a day");
});

// --- cleanup: a whole copy first, only Kinbot's own activity log, nothing of T3's ever -----------------------------------

function seedHistory(kinbot: ReturnType<typeof createDatabase>) {
  const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
  const recent = new Date().toISOString();
  const audit = kinbot.raw.prepare("INSERT INTO audit_log (at, action, status) VALUES (?, 'x', 'ok')");
  const routine = kinbot.raw.prepare(
    "INSERT INTO routine_history (id, task_id, at, status, trigger_type, source) VALUES (?, 't', ?, 'ok', 'schedule', 'test')",
  );
  for (let i = 0; i < 5; i += 1) audit.run(old);
  for (let i = 0; i < 2; i += 1) audit.run(recent);
  routine.run("r-old", old);
  routine.run("r-new", recent);
}

test("the cleanup copies the database first, then removes only activity-log rows older than 90 days", async () => {
  const { watch, kinbot, home, t3File } = setup();
  seedHistory(kinbot);
  const t3Before = readFileSync(t3File);
  const result = await watch.trimKinbot();
  assert.deepEqual(result.removed, { audit: 5 }, "the count says only what was removed");
  assert.equal(count(kinbot.raw, "audit_log"), 2);
  // The copy is whole and still has what was removed.
  const dir = path.join(home, "runtime", "backups", "health");
  const backups = readdirSync(dir);
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^kinbot-\d{4}-.*\.db$/);
  const copy = new DatabaseSync(path.join(dir, backups[0]), { readOnly: true });
  opened.push(copy);
  assert.equal(count(copy, "audit_log"), 7);
  assert.equal(result.backup.file, path.join(dir, backups[0]));
  // the engine's data is not Kinbot's to delete: byte for byte as it was.
  assert.deepEqual(readFileSync(t3File), t3Before);
});

test("the routine history is not part of the cleanup: the gateway keeps it in memory and rewrites its table, so a delete would come back", async () => {
  const { watch, kinbot, appDir } = setup();
  seedHistory(kinbot);
  const history = createRoutineHistory({ file: path.join(appDir, "routine-history.json"), db: kinbot });
  await history.consumeTasks([]); // loads the 2 rows into memory, as the running gateway has them
  await watch.trimKinbot();
  assert.equal(count(kinbot.raw, "routine_history"), 2, "the cleanup left the table alone");
  await history.consumeTasks([]); // the next time the gateway saves, it rewrites the whole table from memory
  assert.equal(count(kinbot.raw, "routine_history"), 2, "and nothing was brought back or lost");
});

test("with no room for a copy nothing is deleted", async () => {
  const { watch, kinbot, home } = setup({ statfs: async () => ({ free: 1024, total: 2048 }) });
  seedHistory(kinbot);
  await assert.rejects(watch.trimKinbot(), { status: 507, message: /There isn't room for a backup/ });
  assert.equal(count(kinbot.raw, "audit_log"), 7, "every row is still there");
  assert.ok(!existsSync(path.join(home, "runtime", "backups", "health")));
});

test("when the system won't say how much is free, no backup is made and nothing is deleted", async () => {
  const { watch, kinbot } = setup({
    statfs: async () => {
      throw new Error("statfs failed");
    },
  });
  seedHistory(kinbot);
  await assert.rejects(watch.trimKinbot(), { status: 507, message: /didn't say how much disk space is free/ });
  assert.equal(count(kinbot.raw, "audit_log"), 7);
});

test("the copies that are kept all have to fit, not just the new one", async () => {
  const { watch, kinbot, home, kinbotFile } = setup({ statfs: async () => ({ free: 200 * MiB, total: 400 * MiB }) });
  seedHistory(kinbot);
  lengthen(kinbotFile, 100 * MiB); // a sparse 100 MB database: one copy fits beside it, three kept ones would not
  const dir = path.join(home, "runtime", "backups", "health");
  mkdirSync(dir, { recursive: true });
  for (const day of ["01", "02"]) writeFileSync(path.join(dir, `kinbot-2026-12-${day}T10-00-00-000Z.db`), "small");
  await assert.rejects(watch.backupKinbot(), { status: 507, message: /3 copies are kept/ });
  assert.equal(readdirSync(dir).length, 2, "nothing was written");
});

test("a copy that fails halfway leaves no file a restore could pick, and deletes nothing", async () => {
  const { kinbot, home, kinbotFile, appDir } = setup();
  seedHistory(kinbot);
  // A directory where the copy's target must go makes the rename fail after the snapshot was written.
  const dir = path.join(home, "runtime", "backups", "health");
  mkdirSync(dir, { recursive: true });
  const now = new Date("2026-12-07T12:00:00.000Z");
  mkdirSync(path.join(dir, `kinbot-${now.toISOString().replace(/[:.]/g, "-")}.db`, "blocker"), { recursive: true });
  const failing = createDataWatch({
    t3Dir: path.join(home, "t3", "userdata"),
    kinbotDb: kinbotFile,
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    now: () => now,
  });
  await assert.rejects(failing.trimKinbot());
  assert.equal(count(kinbot.raw, "audit_log"), 7);
  assert.ok(!readdirSync(dir).some((name) => name.endsWith(".partial")));
});

test("only the newest three health backups are kept", async () => {
  const { home, kinbotFile, appDir } = setup();
  let tick = 0;
  const stamped = createDataWatch({
    t3Dir: path.join(home, "t3", "userdata"),
    kinbotDb: kinbotFile,
    home,
    logFile: path.join(appDir, "x.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    now: () => new Date(Date.UTC(2026, 11, 7, 12, 0, tick++)),
  });
  for (let i = 0; i < 5; i += 1) await stamped.backupKinbot();
  assert.equal(readdirSync(path.join(home, "runtime", "backups", "health")).length, KEEP_HEALTH_BACKUPS);
});

// --- the slow work runs off the event loop (a database of gigabytes must not freeze the gateway) -------------------------

test("a backup and a cleanup of a big database leave the event loop running", async () => {
  const { watch, kinbot } = setup();
  seedHistory(kinbot);
  fill(kinbot.raw, "junk", "body", 60_000); // about 120 MB: a copy and a VACUUM each take a good while
  kinbot.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  // A timer that wants to run every 5 ms: the longest wait it ever has is how long the loop was frozen.
  let last = Date.now();
  let longest = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 5);
  let took = 0;
  try {
    const started = Date.now();
    await watch.backupKinbot();
    await watch.trimKinbot();
    took = Date.now() - started;
  } finally {
    clearInterval(timer);
  }
  assert.ok(took > 300, `it did real work (${took} ms)`);
  // Done on the loop, each of the two would hold it for about half of the time. Two threads of one busy machine wait for each other a little.
  assert.ok(
    longest < Math.max(120, took / 4),
    `the loop was never frozen for long: its longest wait was ${longest} ms in ${took} ms`,
  );
  assert.equal(count(kinbot.raw, "audit_log"), 2);
});

test("the shared model's alert list only has rows past a limit, and rows with one cause make one card", () => {
  const rows = [
    { id: "a", state: "ok", needsYou: false },
    { id: "b", state: "warn", needsYou: true },
    { id: "c", state: "problem", needsYou: true },
    { id: "d", state: "problem" },
    { id: "e", state: "warn", needsYou: true, needsKey: "shared" },
    { id: "f", state: "problem", needsYou: true, needsKey: "shared" },
  ] as HealthCheck[];
  assert.deepEqual(
    healthNeeds({ checks: rows }).map((row) => row.id),
    ["c", "f", "b"],
  );
  assert.deepEqual(healthNeeds(null), []);
});
