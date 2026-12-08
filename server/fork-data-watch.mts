// fork: how much room T3's and Kinbot's data take, and the safe ways to give it back (issue #70). T3's database has been
// seen at 33 GB (t3code#28903), a WAL file at 2.8 GB (openclaw#143524), a gateway at 15 GB of memory (openclaw#91588), on
// machines that run bots all day. This measures the two databases, their WAL files, the gateway's memory and the free
// disk; says in plain words when one is past its limit (shared/fork-health.mts has the limits); folds Kinbot's WAL back
// into its database on a schedule and writes down that it did; and offers a cleanup that copies first.
//
// RULE: T3 OWNS ITS DATABASE. Kinbot only `stat`s T3's files (their size). It never opens them, read-write or read-only,
// never checkpoints, vacuums or deletes in them, and a test holds that line with a named pipe where the file should be (an
// open would hang). The most it does for T3 is say, in a guide, what the person can do. What it deletes of its own (old
// activity-log rows) it deletes only after a whole backup copy exists, and the slow work (copy, cleanup, checkpoint) runs on
// a worker thread (fork-data-worker.mts) so a database of gigabytes never freezes the gateway.
import { existsSync, mkdirSync, promises as fs, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
  DEFAULT_LIMITS,
  formatBytes,
  stateOfFree,
  stateOfSize,
  worstState,
  type CheckpointEntry,
  type HealthAction,
  type HealthCheck,
  type HealthLimits,
  type HealthState,
} from "../shared/fork-health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { runTask, type DataTask, type DataTaskResult } from "./fork-data-worker.mts";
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

const backupNames = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => BACKUP_NAME.test(name))
        .toSorted()
    : [];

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

/** A database this size or smaller may be worked on without a worker, where the gateway isn't allowed to start one. */
export const INLINE_LIMIT = 256 * 1024 * 1024;

/** Runs a task on a worker thread; a gateway that may not start one (Node's permission model) does small ones inline. */
export function defaultRunTask(task: DataTask): Promise<DataTaskResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./fork-data-worker.mts", import.meta.url), { workerData: task });
    } catch (error) {
      if (sizeOf(task.dbFile) > INLINE_LIMIT)
        return reject(
          Object.assign(
            new Error(
              `${PRODUCT_NAME} can't run this in the background here, and the database is too big to do it while it answers you (${(error as Error).message}).`,
            ),
            { status: 409 },
          ),
        );
      try {
        return resolve(runTask(task));
      } catch (inline) {
        return reject(inline);
      }
    }
    let settled = false;
    worker.once(
      "message",
      (message: { ok: boolean; result?: DataTaskResult; error?: { message: string; status?: number } }) => {
        settled = true;
        if (message.ok) resolve(message.result ?? {});
        else
          reject(
            Object.assign(new Error(message.error?.message ?? "The work failed."), { status: message.error?.status }),
          );
      },
    );
    worker.once("error", (error) => {
      settled = true;
      reject(error);
    });
    worker.once("exit", (code) => {
      if (!settled) reject(new Error(`The background work stopped before it finished (exit ${code}).`));
    });
  });
}

export function createDataWatch({
  t3Dir,
  kinbotDb,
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
  run = defaultRunTask,
}: {
  /** T3's `userdata` folder, or null when T3 runs on another computer (nothing of it is measured here). Only ever `stat`ed. */
  t3Dir: string | null;
  /** The Kinbot database file. */
  kinbotDb: string;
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
  /** Where the slow work runs: a worker thread. A seam for a test. */
  run?: (task: DataTask) => Promise<DataTaskResult>;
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

  const t3File = () => (t3Dir ? findT3Db(t3Dir) : null);

  async function measure(): Promise<Measure> {
    const t3 = t3File();
    const where = t3 && t3Dir ? t3Dir : path.dirname(kinbotDb);
    const disk = await statfs(where).then(
      (space) => ({ ...space, path: where }),
      () => null,
    );
    return { t3: t3 ? sizesOf(t3) : null, kinbot: sizesOf(kinbotDb), rss: rss(), disk };
  }

  /** Folds Kinbot's own WAL back into its database (on a worker). TRUNCATE also shrinks the file; PASSIVE never makes anyone wait. */
  async function checkpoint(by: CheckpointEntry["by"], mode: "TRUNCATE" | "PASSIVE" = "TRUNCATE") {
    await load();
    const before = sizeOf(`${kinbotDb}-wal`);
    let entry: CheckpointEntry;
    try {
      const { busy } = await run({ kind: "checkpoint", dbFile: kinbotDb, mode });
      entry = {
        at: now().toISOString(),
        db: "kinbot",
        by,
        ok: !busy,
        before,
        after: sizeOf(`${kinbotDb}-wal`),
        ...(busy ? { error: "Something was reading the database, so the log wasn't emptied. It will try again." } : {}),
      };
    } catch (error) {
      entry = {
        at: now().toISOString(),
        db: "kinbot",
        by,
        ok: false,
        before,
        after: before,
        error: (error as Error).message,
      };
    }
    log(
      `health: kinbot WAL checkpoint (${by}) ${entry.ok ? "ok" : `failed: ${entry.error}`}, ${formatBytes(entry.before)} -> ${formatBytes(entry.after)}`,
    );
    await remember(entry);
    return entry;
  }

  const backupDir = () => path.join(path.dirname(backupsDir(home)), "health");
  /**
   * A whole copy of the Kinbot database in `runtime/backups/health` (done on a worker), or an error before anything was
   * changed. It refuses when it can't tell how much room there is, and when the copies it keeps (the newest
   * KEEP_HEALTH_BACKUPS, the older ones rotate away) wouldn't fit.
   */
  async function backupKinbot() {
    const size = sizeOf(kinbotDb);
    const dir = backupDir();
    const space = await statfs(path.dirname(kinbotDb)).catch(() => null);
    if (!space)
      throw Object.assign(new Error("This computer didn't say how much disk space is free, so no backup was made."), {
        status: 507,
      });
    const existing = backupNames(dir);
    const existingBytes = existing.reduce((sum, name) => sum + sizeOf(path.join(dir, name)), 0);
    const kept = Math.min(KEEP_HEALTH_BACKUPS, existing.length + 1);
    // The new copy needs room beside the ones there; and once the oldest rotate away, all the kept ones must fit.
    if (space.free < size * 1.2 + 50 * 1024 * 1024 || kept * size > space.free + existingBytes)
      throw Object.assign(
        new Error(
          `There isn't room for a backup: it needs about ${formatBytes(size)} (and ${kept} copies are kept) and ${formatBytes(space.free)} is free.`,
        ),
        { status: 507 },
      );
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) if (name.endsWith(".partial")) rmSync(path.join(dir, name), { force: true });
    const target = path.join(dir, `kinbot-${stamp(now())}.db`);
    const partial = `${target}.partial`;
    try {
      rmSync(partial, { force: true });
      await run({ kind: "backup", dbFile: kinbotDb, partial });
      renameSync(partial, target);
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
    const all = backupNames(dir);
    for (const old of all.slice(0, Math.max(0, all.length - KEEP_HEALTH_BACKUPS)))
      rmSync(path.join(dir, old), { force: true });
    log(`health: backed up the Kinbot database to ${target}`);
    return { file: target, bytes: sizeOf(target) };
  }

  /**
   * Removes Kinbot's own old activity-log rows (a bot's chats, the routine history and T3's data are elsewhere and untouched:
   * the routine history lives in the gateway's memory, which rewrites its table). The backup comes first and must be whole,
   * or nothing is deleted. The delete, the VACUUM and the checkpoint run on a worker.
   */
  async function trimKinbot({ keepDays = KEEP_DAYS }: { keepDays?: number } = {}) {
    const backup = await backupKinbot();
    const cutoff = new Date(now().getTime() - keepDays * 86_400_000).toISOString();
    const before = sizesOf(kinbotDb);
    // A VACUUM writes the database out again, so it needs about its size free; without room the space is reused later.
    const space = await statfs(path.dirname(kinbotDb)).catch(() => null);
    const vacuum = !!space && space.free > before.db * 2;
    const { removed } = await run({ kind: "trim", dbFile: kinbotDb, cutoff, vacuum });
    const audit = removed?.audit ?? 0;
    const after = sizesOf(kinbotDb);
    await load();
    await remember({
      at: now().toISOString(),
      db: "kinbot",
      by: "person",
      ok: true,
      before: before.wal,
      after: after.wal,
    });
    log(`health: removed ${audit} activity entries older than ${keepDays} days; backup ${backup.file}`);
    return { backup, removed: { audit }, before: before.db + before.wal, after: after.db + after.wal };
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
        message: t3Dir
          ? "T3 Code's database isn't on this computer, so there is nothing to measure here."
          : "T3 Code runs on another computer, so its data isn't measured here.",
        detail: t3Dir ? `Looked in ${t3Dir}` : undefined,
      });
    } else {
      const dbState = stateOfSize(m.t3.db, limits.t3Db);
      const logState = stateOfSize(m.t3.wal, limits.wal);
      const state = worstState([{ state: dbState }, { state: logState }]);
      const parts = [
        dbState === "ok"
          ? null
          : dbState === "warn"
            ? `T3 Code's database has grown to ${formatBytes(m.t3.db)}. It keeps every message and event of every chat, and the disk fills up slowly.`
            : `T3 Code's database is huge (${formatBytes(m.t3.db)}). Left like this, it can fill the disk and stop your bots.`,
        logState === "ok" ? null : `Its working log has grown to ${formatBytes(m.t3.wal)}, and it should stay small.`,
      ].filter(Boolean);
      out.push({
        id: "data-t3",
        group: "data",
        title: "T3 Code's data",
        state,
        message: parts.length ? parts.join(" ") : `T3 Code's database takes ${formatBytes(m.t3.db)}.`,
        detail: `${m.t3.file}\nLog file: ${formatBytes(m.t3.wal)}`,
        meter: { value: m.t3.db, warn: limits.t3Db.warn, problem: limits.t3Db.problem, unit: "bytes" },
        needsYou: state !== "ok",
        needsKey: "t3-space",
        ...(state !== "ok"
          ? {
              action: stateAction("guide", "Show me how"),
              guide: [
                `${PRODUCT_NAME} only looks at the size of T3 Code's files. It never opens, cleans or deletes them: T3 Code owns its data.`,
                "Delete the chats you don't need in T3 Code (archived chats still count).",
                "T3 Code keeps the events of a deleted chat (T3 Code issue 17845), so the file may not shrink. If it doesn't, copy the file somewhere safe first, then ask T3 Code's support to compact it.",
                ...(logState !== "ok"
                  ? [
                      "A log this large usually means T3 Code hasn't folded it back. Quit T3 Code completely and start it again: SQLite folds the log back when the last connection closes.",
                    ]
                  : []),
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
          : `${PRODUCT_NAME}'s database has grown to ${formatBytes(m.kinbot.db)}. Cleaning up its old activity log makes it smaller.`,
      detail: `${m.kinbot.file}\nLog file: ${formatBytes(m.kinbot.wal)}`,
      meter: { value: m.kinbot.db, warn: limits.kinbotDb.warn, problem: limits.kinbotDb.problem, unit: "bytes" },
      needsYou: kb !== "ok",
      needsKey: "kinbot-data",
      ...(kb !== "ok"
        ? {
            action: stateAction(
              "trim-kinbot",
              "Clean up",
              `${PRODUCT_NAME} copies its database first (the ${KEEP_HEALTH_BACKUPS} newest copies are kept, older ones are removed), then removes activity-log entries older than ${KEEP_DAYS} days. Your bots, chats, routines and settings are not touched.`,
            ),
          }
        : {}),
    });

    const wal = stateOfSize(m.kinbot.wal, limits.wal);
    out.push({
      id: "data-wal",
      group: "data",
      title: `${PRODUCT_NAME}'s database log`,
      state: wal,
      message:
        wal === "ok"
          ? `${PRODUCT_NAME}'s working log is small (${formatBytes(m.kinbot.wal)}).`
          : `${PRODUCT_NAME}'s database log has grown to ${formatBytes(m.kinbot.wal)}. It should stay small: folding it back into the database gives that space back.`,
      detail: lastText,
      meter: { value: m.kinbot.wal, warn: limits.wal.warn, problem: limits.wal.problem, unit: "bytes" },
      needsYou: wal !== "ok",
      needsKey: "kinbot-data",
      ...(wal !== "ok" ? { action: stateAction("checkpoint-kinbot", "Shrink the log") } : {}),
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
        // T3's data is what usually fills this disk: one card in Needs you for both.
        needsKey: m.t3 ? "t3-space" : undefined,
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

  /** The scheduled pass: Kinbot's own log, and only that. T3's files are never opened. */
  async function scheduled() {
    await checkpoint("schedule").catch((error) =>
      log(`health: scheduled checkpoint failed: ${(error as Error).message}`),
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
