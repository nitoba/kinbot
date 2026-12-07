// fork: how much room T3's and Kinbot's data take, and the safe ways to give it back (issue #70). T3's database has been
// seen at 33 GB (t3code#28903), a WAL file at 2.8 GB (openclaw#143524), a gateway at 15 GB of memory (openclaw#91588), on
// machines that run bots all day. This measures the two databases, their WAL files, the gateway's memory and the free
// disk; says in plain words when one is past its limit (shared/fork-health.mts has the limits); folds the WAL back into
// its database on a schedule and writes down that it did; and offers a cleanup that copies first.
//
// What it never does: delete anything of T3's. T3 owns its database and its chats, so the cleanup it can offer for T3 is a
// guide. What it deletes of Kinbot's own (old activity and routine history) it deletes only after a whole backup copy exists.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  promises as fs,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_LIMITS,
  formatBytes,
  stateOfFree,
  stateOfSize,
  type CheckpointEntry,
  type HealthAction,
  type HealthCheck,
  type HealthLimits,
  type HealthState,
} from "../shared/fork-health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { assertWhole, vacuumInto } from "./fork-update-backup.mts";
import { replaceFile } from "./fork-safe-write.mts";
import { backupsDir } from "./fork-update-paths.mts";

/** T3's database file names, newest layout first. */
const T3_DB_NAMES = ["statev2.sqlite", "state.sqlite"];
export const SCHEDULE_MS = 6 * 60 * 60 * 1000;
export const FIRST_RUN_MS = 2 * 60 * 1000;
const KEEP_LOG = 50;
/** Old health backups kept: each is a whole copy of the Kinbot database. */
export const KEEP_HEALTH_BACKUPS = 3;
/** Activity and routine history older than this is what the cleanup removes. */
export const KEEP_DAYS = 90;

/** SQLite's own first 16 bytes. A file without them is not opened as a database: T3's folder is not ours to open at random. */
export function isSqliteFile(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const head = Buffer.alloc(16);
    return readSync(fd, head, 0, 16, 0) === 16 && head.toString("latin1") === "SQLite format 3\0";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export type Sizes = { file: string; db: number; wal: number; shm: number };

const sizeOf = (file: string) => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

export function sizesOf(file: string): Sizes {
  return { file, db: sizeOf(file), wal: sizeOf(`${file}-wal`), shm: sizeOf(`${file}-shm`) };
}

/** T3's database in its folder: the largest of the names it has used, or null when there is none (T3 lives elsewhere). */
export function findT3Db(dir: string): string | null {
  const found = T3_DB_NAMES.map((name) => path.join(dir, name)).filter((file) => existsSync(file));
  return found.toSorted((a, b) => sizeOf(b) - sizeOf(a))[0] ?? null;
}

export type Measure = {
  t3: Sizes | null;
  kinbot: Sizes;
  rss: number;
  /** Free and total bytes of the disk the data is on; null when the system won't say. */
  disk: { free: number; total: number; path: string } | null;
};

const stateAction = (id: HealthAction["id"], label: string, confirm?: string): HealthAction => ({
  id,
  label,
  ...(confirm ? { confirm } : {}),
});

const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, "-");
const BACKUP_NAME = /^kinbot-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

export type Checkpointed = { busy: boolean; before: number; after: number };

export function createDataWatch({
  t3Dir,
  kinbotDb,
  kinbot,
  home,
  logFile,
  limits = DEFAULT_LIMITS,
  rss = () => process.memoryUsage().rss,
  statfs = (target) =>
    fs
      .statfs(target)
      .then((s) => ({ free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) })),
  now = () => new Date(),
  canRestart = () => false,
  log = (line) => console.log(line),
}: {
  /** T3's `userdata` folder (the gateway's own `T3_STATE_DIR` rule). Never written to by a test. */
  t3Dir: string;
  /** The Kinbot database file and the gateway's open connection to it. */
  kinbotDb: string;
  kinbot: { raw: DatabaseSync };
  /** `THREEBOT_HOME`: the backups go under its `runtime` folder, which a bot can't write. */
  home: string;
  logFile: string;
  limits?: HealthLimits;
  rss?: () => number;
  statfs?: (target: string) => Promise<{ free: number; total: number }>;
  now?: () => Date;
  /** Whether "Restart Kinbot" can be offered (the gateway runs as a service that can restart it). */
  canRestart?: () => boolean;
  log?: (line: string) => void;
}) {
  let entries: CheckpointEntry[] = [];
  let loaded = false;
  let writes: Promise<unknown> = Promise.resolve();

  async function load() {
    if (loaded) return;
    loaded = true;
    try {
      const parsed = JSON.parse(await fs.readFile(logFile, "utf8"));
      if (Array.isArray(parsed?.checkpoints)) entries = parsed.checkpoints.slice(-KEEP_LOG);
    } catch {
      /* no log yet, or one that can't be read: start a new one */
    }
  }

  function remember(entry: CheckpointEntry) {
    entries = [...entries, entry].slice(-KEEP_LOG);
    const snapshot = JSON.stringify({ checkpoints: entries }, null, 2) + "\n";
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(logFile), { recursive: true });
        await replaceFile(logFile, snapshot);
      })
      .catch((error) => log(`health: couldn't write ${logFile}: ${(error as Error).message}`));
    return writes;
  }

  const t3File = () => findT3Db(t3Dir);

  async function measure(): Promise<Measure> {
    const t3 = t3File();
    const where = t3 ? t3Dir : path.dirname(kinbotDb);
    const disk = await statfs(where).then(
      (space) => ({ ...space, path: where }),
      () => null,
    );
    return { t3: t3 ? sizesOf(t3) : null, kinbot: sizesOf(kinbotDb), rss: rss(), disk };
  }

  /** Folds the WAL of `which` back into its database. TRUNCATE also shrinks the file; PASSIVE never makes anyone wait. */
  async function checkpoint(
    which: "kinbot" | "t3",
    by: CheckpointEntry["by"],
    mode: "TRUNCATE" | "PASSIVE" = "TRUNCATE",
  ) {
    await load();
    const file = which === "kinbot" ? kinbotDb : t3File();
    const before = file ? sizeOf(`${file}-wal`) : 0;
    let entry: CheckpointEntry;
    try {
      if (!file) throw new Error("There is no T3 Code database here.");
      if (which === "t3" && !isSqliteFile(file))
        throw new Error("T3 Code's database file isn't a SQLite database, so it was left alone.");
      const run = (db: DatabaseSync) => {
        const row = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as { busy?: number } | undefined;
        return row?.busy === 1;
      };
      let busy: boolean;
      if (which === "kinbot") busy = run(kinbot.raw);
      else {
        // T3's file is opened for this one statement and closed; a short wait, so T3 is never held up.
        const db = new DatabaseSync(file);
        try {
          db.exec("PRAGMA busy_timeout = 1500");
          busy = run(db);
        } finally {
          db.close();
        }
      }
      const after = sizeOf(`${file}-wal`);
      entry = {
        at: now().toISOString(),
        db: which,
        by,
        ok: !busy,
        before,
        after,
        ...(busy ? { error: "Something was reading the database, so the log wasn't emptied. It will try again." } : {}),
      };
    } catch (error) {
      entry = {
        at: now().toISOString(),
        db: which,
        by,
        ok: false,
        before,
        after: before,
        error: (error as Error).message,
      };
    }
    log(
      `health: ${which} WAL checkpoint (${by}) ${entry.ok ? "ok" : `failed: ${entry.error}`}, ${formatBytes(entry.before)} -> ${formatBytes(entry.after)}`,
    );
    await remember(entry);
    return entry;
  }

  /** A whole copy of the Kinbot database in `runtime/backups/health`, or an error before anything was changed. */
  async function backupKinbot() {
    const size = sizeOf(kinbotDb);
    const space = await statfs(path.dirname(kinbotDb)).catch(() => null);
    if (space && space.free < size * 1.2 + 50 * 1024 * 1024)
      throw Object.assign(
        new Error(
          `There isn't room for a backup: it needs about ${formatBytes(size)} and ${formatBytes(space.free)} is free.`,
        ),
        { status: 507 },
      );
    const dir = path.join(path.dirname(backupsDir(home)), "health");
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) if (name.endsWith(".partial")) rmSync(path.join(dir, name), { force: true });
    const target = path.join(dir, `kinbot-${stamp(now())}.db`);
    const partial = `${target}.partial`;
    try {
      rmSync(partial, { force: true });
      vacuumInto(kinbotDb, partial);
      assertWhole(partial, kinbotDb);
      renameSync(partial, target);
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
    const all = readdirSync(dir)
      .filter((name) => BACKUP_NAME.test(name))
      .toSorted();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP_HEALTH_BACKUPS)))
      rmSync(path.join(dir, old), { force: true });
    log(`health: backed up the Kinbot database to ${target}`);
    return { file: target, bytes: sizeOf(target) };
  }

  /**
   * Removes Kinbot's own old activity and routine history (a bot's chats and T3's data are elsewhere and untouched). The
   * backup comes first and must be whole, or nothing is deleted.
   */
  async function trimKinbot({ keepDays = KEEP_DAYS }: { keepDays?: number } = {}) {
    const backup = await backupKinbot();
    const cutoff = new Date(now().getTime() - keepDays * 86_400_000).toISOString();
    const before = sizesOf(kinbotDb);
    const db = kinbot.raw;
    db.exec("BEGIN IMMEDIATE");
    let audit = 0;
    let routines = 0;
    try {
      audit = Number(db.prepare("DELETE FROM audit_log WHERE at < ?").run(cutoff).changes);
      routines = Number(db.prepare("DELETE FROM routine_history WHERE at < ?").run(cutoff).changes);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    // A VACUUM writes the database out again, so it needs about its size free; without room the space is reused later.
    const space = await statfs(path.dirname(kinbotDb)).catch(() => null);
    if (!space || space.free > before.db * 2) {
      try {
        db.exec("VACUUM");
      } catch (error) {
        log(`health: VACUUM skipped: ${(error as Error).message}`);
      }
    }
    await checkpoint("kinbot", "person");
    const after = sizesOf(kinbotDb);
    log(
      `health: removed ${audit} activity and ${routines} routine rows older than ${keepDays} days; backup ${backup.file}`,
    );
    return { backup, removed: { audit, routines }, before: before.db + before.wal, after: after.db + after.wal };
  }

  /** The five rows of "Space and memory". */
  async function checks(): Promise<HealthCheck[]> {
    await load();
    const m = await measure();
    const out: HealthCheck[] = [];
    const last = entries.at(-1);
    const lastText = last
      ? `Last log check: ${last.at} (${last.by === "schedule" ? "scheduled" : "you asked"}), ${last.ok ? `${formatBytes(last.before)} to ${formatBytes(last.after)}` : `failed: ${last.error}`}.`
      : "The log hasn't been checked yet.";

    if (!m.t3) {
      out.push({
        id: "data-t3",
        group: "data",
        title: "T3 Code's data",
        state: "ok",
        message: "T3 Code's database isn't on this computer, so there is nothing to measure here.",
        detail: `Looked in ${t3Dir}`,
      });
    } else {
      const state = stateOfSize(m.t3.db, limits.t3Db);
      out.push({
        id: "data-t3",
        group: "data",
        title: "T3 Code's data",
        state,
        message:
          state === "ok"
            ? `T3 Code's database takes ${formatBytes(m.t3.db)}.`
            : state === "warn"
              ? `T3 Code's database has grown to ${formatBytes(m.t3.db)}. It keeps every message and event of every chat, and the disk fills up slowly.`
              : `T3 Code's database is huge (${formatBytes(m.t3.db)}). Left like this, it can fill the disk and stop your bots.`,
        detail: `${m.t3.file}\nLog file: ${formatBytes(m.t3.wal)}`,
        meter: { value: m.t3.db, warn: limits.t3Db.warn, problem: limits.t3Db.problem, unit: "bytes" },
        needsYou: state !== "ok",
        ...(state !== "ok"
          ? {
              action: stateAction("guide", "Show me how"),
              guide: [
                `${PRODUCT_NAME} never deletes T3 Code's data: it is yours, and T3 owns it.`,
                "Delete the chats you don't need in T3 Code (archived chats still count).",
                "T3 Code keeps the events of a deleted chat (T3 Code issue 17845), so the file may not shrink. If it doesn't, copy the file somewhere safe first, then ask T3 Code's support to compact it.",
                `Check again here when you're done. The file is ${m.t3.file}.`,
              ],
            }
          : {}),
      });
    }

    const kb = stateOfSize(m.kinbot.db, limits.kinbotDb);
    out.push({
      id: "data-kinbot",
      group: "data",
      title: `${PRODUCT_NAME}'s data`,
      state: kb,
      message:
        kb === "ok"
          ? `${PRODUCT_NAME}'s own database takes ${formatBytes(m.kinbot.db)}.`
          : `${PRODUCT_NAME}'s database has grown to ${formatBytes(m.kinbot.db)}. Cleaning up old activity and routine history makes it smaller.`,
      detail: `${m.kinbot.file}\nLog file: ${formatBytes(m.kinbot.wal)}`,
      meter: { value: m.kinbot.db, warn: limits.kinbotDb.warn, problem: limits.kinbotDb.problem, unit: "bytes" },
      needsYou: kb !== "ok",
      ...(kb !== "ok"
        ? {
            action: stateAction(
              "trim-kinbot",
              "Clean up",
              `${PRODUCT_NAME} copies its database first, then removes activity and routine history older than ${KEEP_DAYS} days. Your bots, chats and settings are not touched.`,
            ),
          }
        : {}),
    });

    const worst = Math.max(m.kinbot.wal, m.t3?.wal ?? 0);
    const wal = stateOfSize(worst, limits.wal);
    const t3Big = (m.t3?.wal ?? 0) >= (m.kinbot.wal || 1) && wal !== "ok";
    out.push({
      id: "data-wal",
      group: "data",
      title: "Database logs",
      state: wal,
      message:
        wal === "ok"
          ? `The databases' working logs are small (${formatBytes(worst)} at most).`
          : `${t3Big ? "T3 Code's" : `${PRODUCT_NAME}'s`} database log has grown to ${formatBytes(worst)}. It should stay small: folding it back into the database gives that space back.`,
      detail: `${PRODUCT_NAME}: ${formatBytes(m.kinbot.wal)} · T3 Code: ${m.t3 ? formatBytes(m.t3.wal) : "not here"}\n${lastText}`,
      meter: { value: worst, warn: limits.wal.warn, problem: limits.wal.problem, unit: "bytes" },
      needsYou: wal !== "ok",
      ...(wal !== "ok"
        ? {
            action: t3Big
              ? stateAction(
                  "checkpoint-t3",
                  "Shrink the log",
                  "T3 Code keeps working while its log is folded back into its database. Nothing is deleted.",
                )
              : stateAction("checkpoint-kinbot", "Shrink the log"),
          }
        : {}),
    });

    const mem = stateOfSize(m.rss, limits.memory);
    out.push({
      id: "memory",
      group: "data",
      title: `${PRODUCT_NAME}'s memory`,
      state: mem,
      message:
        mem === "ok"
          ? `${PRODUCT_NAME} is using ${formatBytes(m.rss)} of memory.`
          : `${PRODUCT_NAME} is using ${formatBytes(m.rss)} of memory, more than it should. Restarting it gives the memory back.`,
      meter: { value: m.rss, warn: limits.memory.warn, problem: limits.memory.problem, unit: "bytes" },
      needsYou: mem !== "ok",
      ...(mem !== "ok"
        ? canRestart()
          ? {
              action: stateAction(
                "restart-service",
                "Restart",
                `${PRODUCT_NAME} restarts for a few seconds. Your bots keep their work, and what is running in T3 Code goes on.`,
              ),
            }
          : {
              action: stateAction("guide", "Show me how"),
              guide: [
                `Close ${PRODUCT_NAME} and open it again.`,
                "To have it start by itself and restart cleanly, run: kinbot service install",
              ],
            }
        : {}),
    });

    if (!m.disk) {
      out.push({
        id: "disk",
        group: "data",
        title: "Free space",
        state: "ok",
        message: "This system doesn't say how much disk space is left.",
      });
    } else {
      const state: HealthState = stateOfFree(m.disk.free, limits.diskFree);
      out.push({
        id: "disk",
        group: "data",
        title: "Free space",
        state,
        message:
          state === "ok"
            ? `${formatBytes(m.disk.free)} are free on the disk with your bots' data.`
            : state === "warn"
              ? `Only ${formatBytes(m.disk.free)} are free on the disk with your bots' data.`
              : `The disk with your bots' data is almost full (${formatBytes(m.disk.free)} free). Bots stop working when it fills.`,
        detail: `${m.disk.path}\n${formatBytes(m.disk.total)} in total`,
        meter: {
          value: m.disk.total - m.disk.free,
          warn: m.disk.total - limits.diskFree.warn,
          problem: m.disk.total - limits.diskFree.problem,
          unit: "bytes",
          text: `${formatBytes(m.disk.free)} free`,
        },
        needsYou: state !== "ok",
        ...(state !== "ok"
          ? {
              action: stateAction("guide", "Show me how"),
              guide: [
                "Delete files you no longer need, or move large folders to another disk.",
                "T3 Code's database is usually the biggest thing here: see \"T3 Code's data\" above.",
                "Then check again.",
              ],
            }
          : {}),
      });
    }
    return out;
  }

  let timers: ReturnType<typeof setTimeout>[] = [];

  /** The scheduled pass: Kinbot's own log always; T3's only when it is past its warning size, and only without waiting (PASSIVE). */
  async function scheduled() {
    await checkpoint("kinbot", "schedule").catch((error) =>
      log(`health: scheduled checkpoint failed: ${(error as Error).message}`),
    );
    const t3 = t3File();
    if (t3 && isSqliteFile(t3) && sizeOf(`${t3}-wal`) >= limits.wal.warn)
      await checkpoint("t3", "schedule", "PASSIVE").catch((error) =>
        log(`health: scheduled T3 checkpoint failed: ${(error as Error).message}`),
      );
  }

  const tick = () => void load().then(scheduled);

  function stop() {
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    timers = [];
  }

  /** Starts the schedule: a first pass shortly after the gateway starts, then every six hours. The timers never keep the process alive. */
  function start({ first = FIRST_RUN_MS, every = SCHEDULE_MS }: { first?: number; every?: number } = {}) {
    stop();
    const once = setTimeout(tick, first);
    const repeat = setInterval(tick, every);
    once.unref?.();
    repeat.unref?.();
    timers = [once, repeat as unknown as ReturnType<typeof setTimeout>];
  }

  return {
    measure,
    checks,
    checkpoint,
    backupKinbot,
    trimKinbot,
    scheduled,
    checkpoints: () => entries,
    start,
    stop,
    load,
  };
}

export type DataWatch = ReturnType<typeof createDataWatch>;
