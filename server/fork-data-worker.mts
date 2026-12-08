// fork: the slow work of the data watch (a VACUUM INTO copy, a cleanup with its VACUUM, a WAL checkpoint) on its own thread,
// with its own connection to Kinbot's database, so the gateway keeps answering while a database of gigabytes is copied. Only
// Kinbot's own database is ever named here: T3's is not ours to open (see fork-data-watch.mts).
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { assertWhole, vacuumInto } from "./fork-update-backup.mts";

export type DataTask =
  | { kind: "backup"; dbFile: string; partial: string }
  | { kind: "trim"; dbFile: string; cutoff: string; vacuum: boolean }
  | { kind: "checkpoint"; dbFile: string; mode: "TRUNCATE" | "PASSIVE" };

export type DataTaskResult = { busy?: boolean; removed?: { audit: number } };

/** Runs one task on this thread. The worker calls it with its `workerData`; a gateway that may not start a worker calls it inline. */
export function runTask(task: DataTask): DataTaskResult {
  if (task.kind === "backup") {
    vacuumInto(task.dbFile, task.partial);
    assertWhole(task.partial, task.dbFile);
    return {};
  }
  const db = new DatabaseSync(task.dbFile);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (task.kind === "checkpoint") {
      const row = db.prepare(`PRAGMA wal_checkpoint(${task.mode})`).get() as { busy?: number } | undefined;
      return { busy: row?.busy === 1 };
    }
    // Only the activity log goes: the routine history is kept in memory by the gateway, which rewrites the whole table.
    db.exec("BEGIN IMMEDIATE");
    let audit = 0;
    try {
      audit = Number(db.prepare("DELETE FROM audit_log WHERE at < ?").run(task.cutoff).changes);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (task.vacuum) db.exec("VACUUM");
    db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    return { removed: { audit } };
  } finally {
    db.close();
  }
}

if (!isMainThread && parentPort) {
  // A worker's port, not a window: there is no origin to name.
  const reply = parentPort.postMessage.bind(parentPort);
  try {
    reply({ ok: true, result: runTask(workerData as DataTask) });
  } catch (error) {
    const { message, status } = error as { message?: string; status?: number };
    reply({ ok: false, error: { message: message ?? String(error), status } });
  }
}
