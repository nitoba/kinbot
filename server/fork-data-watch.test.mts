// fork: the data and memory watch (issue #70): the sizes it measures, the limits that turn a row amber and red, the WAL
// checkpoint that runs on a schedule and is written down, and the cleanup that copies first. Every database is a file in a
// temp folder, T3's included: nothing here opens a real ~/.t3.
import assert from "node:assert/strict";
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
import { homedir, tmpdir } from "node:os";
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
} from "../shared/fork-health.mts";
import { createDatabase } from "./db.mts";
import { createDataWatch, findT3Db, SCHEDULE_MS, sizesOf } from "./fork-data-watch.mts";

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

/** A folder laid out like Kinbot's and T3's data, and a watch over it. `t3` is the fake T3 database's connection. */
function setup(patch: Partial<Parameters<typeof createDataWatch>[0]> = {}) {
  const home = temp();
  const appDir = path.join(home, "bots", ".botapp");
  const t3Dir = path.join(home, "t3", "userdata");
  mkdirSync(t3Dir, { recursive: true });
  const kinbot = createDatabase(path.join(appDir, "threebot.db"));
  opened.push(kinbot);
  kinbot.raw.exec("PRAGMA wal_autocheckpoint = 0; CREATE TABLE junk (id INTEGER PRIMARY KEY, body TEXT)");
  const t3 = new DatabaseSync(path.join(t3Dir, "statev2.sqlite"));
  opened.push(t3);
  t3.exec(
    "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE events (id INTEGER PRIMARY KEY, body TEXT)",
  );
  const lines: string[] = [];
  const watch = createDataWatch({
    t3Dir,
    kinbotDb: path.join(appDir, "threebot.db"),
    kinbot,
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    log: (line) => lines.push(line),
    ...patch,
  });
  return { home, appDir, t3Dir, kinbot, t3, watch, lines, t3File: path.join(t3Dir, "statev2.sqlite") };
}

const fill = (db: DatabaseSync, table: string, column: string, rows: number) => {
  const insert = db.prepare(`INSERT INTO ${table} (${column}) VALUES (?)`);
  for (let i = 0; i < rows; i += 1) insert.run("x".repeat(2000));
};

const byId = (rows: HealthCheck[], id: string) => rows.find((row) => row.id === id)!;

// --- the sizes show on the Health page (acceptance) ------------------------------------------------------------------

test("the rows carry the real sizes of both databases, the WAL and the gateway's memory", async () => {
  const { watch, t3, t3File, kinbot, appDir } = setup({ rss: () => 300 * MiB });
  fill(t3, "events", "body", 300);
  const rows = await watch.checks();
  assert.deepEqual(
    rows.map((row) => row.id),
    ["data-t3", "data-kinbot", "data-wal", "memory", "disk"],
  );
  const t3Row = byId(rows, "data-t3");
  assert.equal(t3Row.meter?.value, sizesOf(t3File).db, "the number is the file's size");
  assert.match(t3Row.message, /^T3 Code's database takes /);
  assert.ok(t3Row.detail?.includes(t3File));
  assert.ok(t3Row.detail?.includes(`Log file: ${formatBytes(sizesOf(t3File).wal)}`), "T3's WAL is shown");
  const kinbotRow = byId(rows, "data-kinbot");
  assert.equal(kinbotRow.meter?.value, sizesOf(path.join(appDir, "threebot.db")).db);
  const wal = byId(rows, "data-wal");
  assert.equal(wal.meter?.value, Math.max(sizesOf(t3File).wal, sizesOf(path.join(appDir, "threebot.db")).wal));
  assert.match(wal.detail ?? "", /T3 Code: \d/);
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
  void kinbot;
});

test("T3's database is found under either name it has used, and not found is not an error", async () => {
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

// --- past the limit: a Needs you item with an action (acceptance) -----------------------------------------------------

test("past a limit each row turns amber or red, asks for the person, and has an action", async () => {
  const { watch, t3File, kinbot, appDir, t3 } = setup({
    rss: () => 2 * GiB,
    statfs: async () => ({ free: 1 * GiB, total: 100 * GiB }),
    canRestart: () => true,
  });
  // Sparse files: the sizes are real to stat, the disk is not used.
  truncateSync(t3File, 6 * GiB);
  truncateSync(path.join(appDir, "threebot.db"), 2 * GiB);
  writeFileSync(`${t3File}-wal`, "");
  truncateSync(`${t3File}-wal`, 300 * MiB);
  const rows = await watch.checks();
  const t3Row = byId(rows, "data-t3");
  assert.equal(t3Row.state, "warn");
  assert.equal(t3Row.needsYou, true);
  assert.equal(t3Row.action?.id, "guide");
  assert.ok(t3Row.guide?.[0].includes("never deletes T3 Code's data"));
  assert.ok(!rows.some((row) => row.action?.id === "trim-kinbot" && row.id === "data-t3"));
  const kinbotRow = byId(rows, "data-kinbot");
  assert.equal(kinbotRow.state, "warn");
  assert.equal(kinbotRow.action?.id, "trim-kinbot");
  assert.match(kinbotRow.action?.confirm ?? "", /copies its database first/);
  const wal = byId(rows, "data-wal");
  assert.equal(wal.state, "warn");
  assert.equal(wal.action?.id, "checkpoint-t3", "the larger log is T3's");
  assert.match(wal.action?.confirm ?? "", /Nothing is deleted/);
  const memory = byId(rows, "memory");
  assert.equal(memory.state, "warn");
  assert.equal(memory.action?.id, "restart-service");
  const disk = byId(rows, "disk");
  assert.equal(disk.state, "problem");
  assert.equal(disk.needsYou, true);
  // Needs you lists exactly these, the red one first.
  const needs = healthNeeds({ checks: rows });
  assert.equal(needs.length, 5);
  assert.equal(needs[0].id, "disk");
  assert.ok(needs.every((row) => row.action));
  void kinbot;
  void t3;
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

// --- the WAL checkpoint runs, and is written down (acceptance) -------------------------------------------------------

test("a checkpoint empties the WAL, is recorded, and is still there after a restart", async () => {
  const { watch, kinbot, appDir, lines, home } = setup();
  fill(kinbot.raw, "junk", "body", 400);
  const wal = path.join(appDir, "threebot.db-wal");
  assert.ok(statSync(wal).size > 100_000, "the log grew");
  const entry = await watch.checkpoint("kinbot", "person");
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
    kinbotDb: path.join(appDir, "threebot.db"),
    kinbot,
    home,
    logFile: path.join(appDir, "health-log.json"),
    statfs: async () => ({ free: GiB, total: 2 * GiB }),
  });
  await again.load();
  assert.equal(again.checkpoints().length, 1);
  const wall = byId(await again.checks(), "data-wal");
  assert.match(wall.detail ?? "", /Last log check: .*you asked/);
});

test("T3's log is folded back through its own file, in a temp folder only, without deleting a row", async () => {
  const { watch, t3, t3File } = setup();
  fill(t3, "events", "body", 400);
  const before = (t3.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n;
  assert.ok(statSync(`${t3File}-wal`).size > 100_000);
  const entry = await watch.checkpoint("t3", "person");
  assert.equal(entry.ok, true);
  assert.equal(statSync(`${t3File}-wal`).size, 0);
  assert.equal((t3.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n, before);
  assert.ok(!t3File.startsWith(path.join(homedir(), ".t3")), "the test never points at the real T3");
});

test("a checkpoint that can't run is recorded as failed, not thrown", async () => {
  const { watch, t3File } = setup();
  rmSync(t3File);
  const entry = await watch.checkpoint("t3", "person");
  assert.equal(entry.ok, false);
  assert.match(entry.error ?? "", /no T3 Code database/);
  assert.equal(watch.checkpoints().at(-1)?.ok, false);
});

test("a file that isn't a SQLite database is never opened: no checkpoint, the schedule skips it quietly, its log stays", async () => {
  const { watch, t3File, t3 } = setup({ limits: { ...DEFAULT_LIMITS, wal: { warn: 1000, problem: 20 * GiB } } });
  t3.close();
  writeFileSync(t3File, "not a database");
  writeFileSync(`${t3File}-wal`, "x".repeat(5000));
  await watch.scheduled();
  assert.deepEqual(
    watch.checkpoints().map((entry) => entry.db),
    ["kinbot"],
    "only Kinbot's own was folded",
  );
  const entry = await watch.checkpoint("t3", "person");
  assert.equal(entry.ok, false);
  assert.match(entry.error ?? "", /isn't a SQLite database, so it was left alone/);
  assert.equal(readFileSync(t3File, "utf8"), "not a database");
  assert.equal(statSync(`${t3File}-wal`).size, 5000, "its log file was not touched");
});

test("the schedule folds Kinbot's log first, and T3's only when it is past its warning size, without waiting", async () => {
  const quiet = setup({ limits: { ...DEFAULT_LIMITS, wal: { warn: 10 * GiB, problem: 20 * GiB } } });
  fill(quiet.kinbot.raw, "junk", "body", 300);
  fill(quiet.t3, "events", "body", 300);
  await quiet.watch.scheduled();
  assert.deepEqual(
    quiet.watch.checkpoints().map((entry) => [entry.db, entry.by]),
    [["kinbot", "schedule"]],
  );
  assert.ok(sizesOf(quiet.t3File).wal > 100_000, "T3's log is under the limit and is left alone");

  const busy = setup({ limits: { ...DEFAULT_LIMITS, wal: { warn: 1000, problem: 20 * GiB } } });
  fill(busy.t3, "events", "body", 300);
  await busy.watch.scheduled();
  assert.deepEqual(
    busy.watch.checkpoints().map((entry) => [entry.db, entry.by]),
    [
      ["kinbot", "schedule"],
      ["t3", "schedule"],
    ],
  );
});

test("start() runs the first pass by itself and stop() ends the timers", async () => {
  const { watch, kinbot } = setup();
  fill(kinbot.raw, "junk", "body", 100);
  watch.start({ first: 20, every: 60_000 });
  for (let i = 0; i < 100 && !watch.checkpoints().length; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 20));
  watch.stop();
  assert.equal(watch.checkpoints()[0]?.by, "schedule");
  assert.ok(SCHEDULE_MS <= 6 * 60 * 60 * 1000, "at least four times a day");
});

// --- cleanup: a whole copy first, nothing of T3's ever ----------------------------------------------------------------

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

test("the cleanup copies the database first, then removes only history older than 90 days", async () => {
  const { watch, kinbot, home, t3File, t3 } = setup();
  seedHistory(kinbot);
  fill(t3, "events", "body", 10);
  const t3Before = (t3.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n;
  const result = await watch.trimKinbot();
  assert.deepEqual(result.removed, { audit: 5, routines: 1 });
  assert.equal((kinbot.raw.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n, 2);
  assert.equal((kinbot.raw.prepare("SELECT count(*) AS n FROM routine_history").get() as { n: number }).n, 1);
  // The copy is whole and still has what was removed.
  const backups = readdirSync(path.join(home, "runtime", "backups", "health"));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^kinbot-\d{4}-.*\.db$/);
  const copy = new DatabaseSync(path.join(home, "runtime", "backups", "health", backups[0]), { readOnly: true });
  opened.push(copy);
  assert.equal((copy.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n, 7);
  assert.equal(result.backup.file, path.join(home, "runtime", "backups", "health", backups[0]));
  // T3's data is not Kinbot's to delete: untouched.
  assert.equal((t3.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n, t3Before);
  assert.ok(existsSync(t3File));
});

test("with no room for a copy nothing is deleted", async () => {
  const { watch, kinbot, home } = setup({ statfs: async () => ({ free: 1024, total: 2048 }) });
  seedHistory(kinbot);
  await assert.rejects(watch.trimKinbot(), { status: 507, message: /There isn't room for a backup/ });
  assert.equal(
    (kinbot.raw.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n,
    7,
    "every row is still there",
  );
  assert.ok(
    !existsSync(path.join(home, "runtime", "backups", "health")) ||
      readdirSync(path.join(home, "runtime", "backups", "health")).length === 0,
  );
});

test("a copy that fails halfway leaves no file a restore could pick, and deletes nothing", async () => {
  const { watch, kinbot, home } = setup();
  seedHistory(kinbot);
  // A directory where the copy's target must go makes the rename fail after the snapshot was written.
  const dir = path.join(home, "runtime", "backups", "health");
  mkdirSync(dir, { recursive: true });
  const now = new Date("2026-12-07T12:00:00.000Z");
  const stampName = `kinbot-${now.toISOString().replace(/[:.]/g, "-")}.db`;
  mkdirSync(path.join(dir, stampName, "blocker"), { recursive: true });
  const failing = createDataWatch({
    t3Dir: path.join(home, "t3", "userdata"),
    kinbotDb: path.join(home, "bots", ".botapp", "threebot.db"),
    kinbot,
    home,
    logFile: path.join(home, "bots", ".botapp", "health-log.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    now: () => now,
  });
  await assert.rejects(failing.trimKinbot());
  assert.equal((kinbot.raw.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n, 7);
  assert.ok(!readdirSync(dir).some((name) => name.endsWith(".partial")));
  void watch;
});

test("only the newest three health backups are kept", async () => {
  const { watch, home } = setup();
  let tick = 0;
  const stamped = createDataWatch({
    t3Dir: path.join(home, "t3", "userdata"),
    kinbotDb: path.join(home, "bots", ".botapp", "threebot.db"),
    kinbot: { raw: new DatabaseSync(path.join(home, "bots", ".botapp", "threebot.db")) },
    home,
    logFile: path.join(home, "x.json"),
    statfs: async () => ({ free: 100 * GiB, total: 200 * GiB }),
    now: () => new Date(Date.UTC(2026, 11, 7, 12, 0, tick++)),
  });
  for (let i = 0; i < 5; i += 1) await stamped.backupKinbot();
  assert.equal(readdirSync(path.join(home, "runtime", "backups", "health")).length, 3);
  void watch;
});

test("the shared model's alert list only has rows past a limit", () => {
  const rows = [
    { id: "a", state: "ok", needsYou: false },
    { id: "b", state: "warn", needsYou: true },
    { id: "c", state: "problem", needsYou: true },
    { id: "d", state: "problem" },
  ] as HealthCheck[];
  assert.deepEqual(
    healthNeeds({ checks: rows }).map((row) => row.id),
    ["c", "b"],
  );
  assert.deepEqual(healthNeeds(null), []);
});
