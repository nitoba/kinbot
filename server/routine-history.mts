// T3 remains the scheduler. This stores observed dispatches and task-to-run
// references only; prompts, webhook tokens, bodies and errors are never stored.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { KinbotDb } from "./db.mts";
import type { SeenRun } from "./routine-end.mts";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { isSilentRoutinePass } from "../shared/routine-pass.mts";
import { continuedRun } from "../shared/reserve.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";
import {
  classifyRuns,
  dispatchedAtOf,
  duplicateGap,
  findMissed,
  HEALTH_DOTS,
  healthDots,
  markerOf,
  MISSED_WINDOW_MS,
  nextWatch,
  openMissed,
  type HealthDot,
  type RunMeta,
  type TaskWatch,
} from "../shared/routine-run-state.mts"; // The five states

/** A scheduled task from T3's `scheduledTasks.subscribe`, as far as this file reads it. */
export type RoutineTask = {
  id: string;
  projectId?: string | null;
  threadId?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
  runCount?: number;
  /** What says a slot was passed over (T3's own words and timestamps, see shared/routine-run-state.mts) */
  enabled?: boolean;
  blockedByPolicy?: string | null;
  schedule?: { type?: string; everyMs?: unknown; timeOfDay?: unknown; weekdays?: unknown } | null;
  nextRunAt?: string | null;
  title?: string;
  lastRunError?: string | null;
  updatedAt?: string | null;
};
/** A message of T3's thread projection; `scheduledTaskId` is absent on ordinary messages. */
type ProjectionMessage = { id: string; scheduledTaskId?: string | null };
type ProjectionRun = {
  id: string;
  threadId: string;
  userMessageId: string;
  requestedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  status: unknown;
};
/** The parts of T3's `orchestration.getThreadProjection` result that point a run at a routine. */
export type RoutineProjection = {
  messages?: ProjectionMessage[] | null;
  runs?: ProjectionRun[] | null;
  turnItems?: ProjectionTurnItem[] | null;
};
/** The reply text is read to classify a run, never stored. */
type ProjectionTurnItem = { type?: string | null; runId?: string | null; text?: string | null };
/** What a finished routine run said, for the one reader that keeps it (`to-read.mts`). */
export type RoutineResult = { taskId: string; threadId: string; runId: string; at: string; text: string };
/** One observed dispatch or execution. Only references, never content. */
export type RoutineHistoryRow = {
  id: string;
  taskId: string;
  at: string;
  status: string;
  trigger: "webhook" | "manual" | "scheduled" | "unknown";
  threadId: string | null;
  runId: string | null;
  /** `reconcile` is a slot T3 passed over (status `missed`, or `skipped` when the previous run was held in the queue); it has no thread and no run. `check` is a run a routine's check held (#296, routine-gate.mts). */
  source: "dispatch" | "execution" | "reconcile" | "check";
  /** When the scheduler dispatched the run, and for a missed row how many slots and on whose word (shared/routine-run-state.mts). */
  meta?: RunMeta | null;
};
/** `watch` is what is remembered of each task between snapshots (the next run T3 announced, the words it wrote), so a start tells what happened while it was away. */
type RoutineHistoryState = {
  version: 1;
  observingSince: string;
  rows: RoutineHistoryRow[];
  watch?: Record<string, TaskWatch>;
};
/** A thread from T3's shell subscription. */
type ShellThread = { id: string; projectId?: string | null; updatedAt?: string | null };
type TaskEvent = { tasks?: RoutineTask[]; timeZone?: string | null };
/** `thread` is set on `thread.updated`, `snapshot` on `snapshot`. */
type ShellEvent = { kind?: string; snapshot?: { threads?: ShellThread[] | null } | null; thread: ShellThread };
type RpcStream = { done: Promise<unknown>; cancel(): void };
/** The T3 RPC connection this needs (T3Client fits). Stream events are T3's JSON. */
export type RoutineRpcClient = {
  call(tag: string, payload: Record<string, unknown>): Promise<unknown>;
  stream(tag: string, payload: Record<string, unknown>, onItem: (event: any) => void): RpcStream;
};

/** a routine absent from snapshots this long, twice or more in a row, is gone (the rule spend uses for T3's empty list). */
const FORGET_AFTER_MS = 2 * 60_000;
const ID = /^[\w:%.-]{1,600}$/;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const stamp = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
const id = (value: unknown): string | null => (typeof value === "string" && ID.test(value) ? value : null);
const cancel = (stream: RpcStream | null | undefined) => {
  try {
    stream?.cancel();
  } catch {
    /* A closed transport has already ended its reads. */
  }
};
/** The remembered watch of each task, kept only where it has the shape: a damaged value is an empty map. */
const readWatch = (raw: string | null | undefined): Record<string, TaskWatch> => {
  try {
    const parsed = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, TaskWatch> = {};
    for (const [taskId, value] of Object.entries(parsed as Record<string, any>)) {
      if (!ID.test(taskId) || !value || typeof value !== "object") continue;
      const expected =
        value.expected && stamp(value.expected.slot) && typeof value.expected.sig === "string"
          ? { slot: value.expected.slot as string, sig: value.expected.sig as string }
          : undefined;
      const marker = typeof value.marker === "string" && value.marker.length < 700 ? value.marker : undefined;
      if (expected || marker) out[taskId] = { ...(expected ? { expected } : {}), ...(marker ? { marker } : {}) };
    }
    return out;
  } catch {
    return {};
  }
};
const readMeta = (raw: string | null | undefined): RunMeta | null => {
  try {
    const meta = raw ? JSON.parse(raw) : null;
    return meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null;
  } catch {
    return null;
  }
};
const dispatchStatus = (value: string | null | undefined): string =>
  (({ succeeded: "dispatched", failed: "dispatch_failed", running: "dispatching" }) as Partial<Record<string, string>>)[
    value as string
  ] ?? "unknown";
function triggerFromMessage(messageId: string | null | undefined, taskId: string): RoutineHistoryRow["trigger"] {
  const prefix = `scheduled-task-message:${taskId}:`;
  if (!messageId?.startsWith(prefix)) return "unknown";
  const tail = messageId.slice(prefix.length);
  return tail.includes(":webhook:") || tail.startsWith("webhook:")
    ? "webhook"
    : tail.endsWith(":manual")
      ? "manual"
      : tail.endsWith(":scheduled")
        ? "scheduled"
        : "unknown";
}
export function createRoutineHistory({
  file,
  now = () => new Date().toISOString(),
  limit = 200,
  db,
  onMissed,
  onChange,
  onResult,
  onEnded,
  onRun,
  extraRows,
}: {
  /** (section 54) Every look at a run of a routine, under way or over: what counts toward its end. */
  onRun?: (run: SeenRun) => void;
  file: string;
  now?: () => string;
  limit?: number;
  db?: KinbotDb;
  /** (#296) Rows kept elsewhere that belong to a routine's runs: the runs its check held (routine-gate.mts). Read, never stored here. */
  extraRows?: (taskId: string) => RoutineHistoryRow[];
  /** (#292) A run finished with something to read: its words, handed on and never stored here (the "To read" list keeps them). */
  onResult?: (result: RoutineResult) => void;
  /** A run is over, however it ended; told again each time its conversation is read. */
  onEnded?: (run: { taskId: string; runId: string; at: string; endedAt: string | null }) => void;
  /** Called once for each slot found missed, after it is saved (a push, a log) */
  onMissed?: (row: RoutineHistoryRow, task: RoutineTask) => void;
  /** Called after rows were saved, so a page can read them again */
  onChange?: () => void;
}) {
  // Every reader goes through serial(), which loads it first.
  // Tasks missing from the latest non-empty snapshots: since when, and from how many in a row (this life only)
  const absent = new Map<string, { since: number; snapshots: number }>();
  let state!: RoutineHistoryState;
  let queue: Promise<unknown> = Promise.resolve();
  const previous = new Map<
    string,
    { lastRunAt: string | null; status: string | null | undefined; count: number | undefined }
  >();
  const load = async (): Promise<void> => {
    if (state) return;
    if (db) {
      const observingSince = db.getMeta("routine_history:observing_since") ?? now();
      if (!db.getMeta("routine_history:observing_since")) db.setMeta("routine_history:observing_since", observingSince);
      const rows = (
        db.raw
          .prepare(
            "SELECT id, task_id, at, status, trigger_type, thread_id, run_id, source, meta FROM routine_history ORDER BY at DESC",
          )
          .all() as Array<{
          id: string;
          task_id: string;
          at: string;
          status: string;
          trigger_type: RoutineHistoryRow["trigger"];
          thread_id: string | null;
          run_id: string | null;
          source: RoutineHistoryRow["source"];
          meta: string | null;
        }>
      ).map((row) => ({
        id: row.id,
        taskId: row.task_id,
        at: row.at,
        status: row.status,
        trigger: row.trigger_type,
        threadId: row.thread_id,
        runId: row.run_id,
        source: row.source,
        ...(row.meta ? { meta: readMeta(row.meta) } : {}),
      }));
      state = { version: 1, observingSince, rows, watch: readWatch(db.getMeta("routine_history:watch")) };
      return;
    }
    try {
      state = JSON.parse(await fs.readFile(file, "utf8"));
      if (state.version !== 1 || !Array.isArray(state.rows) || !stamp(state.observingSince))
        throw new Error("Invalid routine history file");
      state.watch = readWatch(JSON.stringify(state.watch ?? {}));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      state = { version: 1, observingSince: now(), rows: [] };
    }
  };
  const persist = async () => {
    if (db) {
      db.transaction(() => {
        db.setMeta("routine_history:observing_since", state.observingSince);
        db.setMeta("routine_history:watch", JSON.stringify(state.watch ?? {}));
        db.raw.prepare("DELETE FROM routine_history").run();
        const insert = db.raw.prepare(
          "INSERT INTO routine_history (id, task_id, at, status, trigger_type, thread_id, run_id, source, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const row of state.rows) {
          insert.run(
            row.id,
            row.taskId,
            row.at,
            row.status,
            row.trigger,
            row.threadId,
            row.runId,
            row.source,
            row.meta ? JSON.stringify(row.meta) : null,
          );
        }
      });
      return;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(state) + "\n", 0o600);
  };
  const serial = <T,>(work: () => T | Promise<T>): Promise<T> => {
    const result = queue
      .catch(() => {})
      .then(async () => {
        await load();
        return work();
      });
    queue = result;
    return result;
  };
  const merge = (rows: RoutineHistoryRow[]) => {
    const all = new Map(state.rows.map((row) => [row.id, row]));
    for (const row of rows) {
      const prior = all.get(row.id);
      // A later read without the reply must not erase a pass already observed for the same run.
      all.set(row.id, prior?.status === "passed" && row.status === "completed" ? prior : row);
    }
    const counts = new Map<string, number>();
    state.rows = [...all.values()]
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter((row) => {
        const n = (counts.get(row.taskId) ?? 0) + 1;
        counts.set(row.taskId, n);
        return n <= limit;
      });
  };
  return {
    consumeTasks(tasks: RoutineTask[], zone?: string | null) {
      return serial(async () => {
        const rows: RoutineHistoryRow[] = [];
        const announce: Array<{ row: RoutineHistoryRow; task: RoutineTask }> = [];
        const taken = new Set<string>();
        const watch = (state.watch ??= {});
        let moved = false;
        const clock = Date.parse(now());
        const present = new Set<string>();
        for (const task of tasks) {
          const taskId = id(task.id);
          if (!taskId) continue;
          present.add(taskId);
          const current = { lastRunAt: stamp(task.lastRunAt), status: task.lastRunStatus, count: task.runCount };
          const old = previous.get(taskId);
          // A reconnect's initial summary is not an observed run. Leave it in
          // the task summary, and recover actual executions from projections.
          // Not when T3 wrote its own words on the task (a missed or skipped slot): that is no dispatch, and
          // the status it changed belongs to a run that already has its row.
          if (
            old &&
            current.lastRunAt &&
            markerOf(task) === null &&
            (old.lastRunAt !== current.lastRunAt || old.status !== current.status)
          )
            rows.push({
              id: `dispatch:${taskId}:${current.lastRunAt}`,
              taskId,
              at: current.lastRunAt,
              status: dispatchStatus(current.status),
              trigger: "unknown",
              threadId: id(task.threadId),
              runId: null,
              source: "dispatch",
            });
          previous.set(taskId, current);
          // a slot T3 passed over. Its own words and timestamps are the evidence, never a counter or "no error".
          const finding = findMissed(task, watch[taskId], clock, zone);
          if (finding) {
            const rowId = `${finding.kind}:${taskId}:${finding.slot}`;
            const known = state.rows.find((row) => row.id === rowId);
            const row: RoutineHistoryRow = {
              id: rowId,
              taskId,
              at: finding.slot,
              status: finding.kind,
              trigger: "scheduled",
              threadId: null,
              runId: null,
              source: "reconcile",
              meta: { proof: finding.proof, count: finding.count },
            };
            // T3 saying so later makes an inferred miss certain (and counts it); the person was told once already.
            if (!known) {
              rows.push(row);
              if (finding.kind === "missed") announce.push({ row, task });
            } else if (known.meta?.proof === "inferred" && finding.proof === "t3") rows.push(row);
          }
          // An inferred miss is taken back when a run follows: T3 was only slow.
          for (const row of state.rows)
            if (
              row.taskId === taskId &&
              row.status === "missed" &&
              row.meta?.proof === "inferred" &&
              Date.parse(task.lastRunAt ?? "") >= Date.parse(row.at)
            )
              taken.add(row.id);
          const next = nextWatch(task);
          if (JSON.stringify(next) !== JSON.stringify(watch[taskId] ?? {})) {
            moved = true;
            if (next.expected || next.marker) watch[taskId] = next;
            else delete watch[taskId];
          }
        }
        // a routine is forgotten only when T3 really dropped it. A snapshot that leaves one out is no proof (T3 sends [] or a
        // partial list while it restarts or loads, as spend knows): it must be absent from two snapshots in a row that
        // each list other routines, over at least two minutes (`FORGET_AFTER_MS`). An empty list proves nothing and breaks the
        // run of snapshots; a snapshot that has the routine again starts over. An explicit delete is `remove()`.
        const listed = present.size > 0;
        for (const taskId of [...absent.keys()]) if (!listed || present.has(taskId)) absent.delete(taskId);
        if (listed) {
          for (const taskId of [...previous.keys(), ...Object.keys(watch), ...state.rows.map((row) => row.taskId)]) {
            if (present.has(taskId)) continue;
            const seen = absent.get(taskId);
            if (!seen) {
              absent.set(taskId, { since: clock, snapshots: 1 });
              continue;
            }
            seen.snapshots += 1;
            if (seen.snapshots < 2 || clock - seen.since < FORGET_AFTER_MS) continue;
            absent.delete(taskId);
            previous.delete(taskId);
            delete watch[taskId];
            moved = true;
            state.rows = state.rows.filter((row) => row.taskId !== taskId);
          }
        }
        if (taken.size) state.rows = state.rows.filter((row) => !taken.has(row.id));
        merge(rows);
        await persist();
        if (rows.length || moved || taken.size) onChange?.();
        for (const { row, task } of announce) {
          // More than a week old is history: kept in the runs, but nobody is pushed about it.
          if (clock - Date.parse(row.at) > MISSED_WINDOW_MS) continue;
          try {
            onMissed?.(row, task);
          } catch {
            /* a notice that fails must not stop the history */
          }
        }
      });
    },
    consumeProjection(projection: RoutineProjection, taskIds: ReadonlySet<string>) {
      return serial(async () => {
        const messages = new Map(
          (projection.messages ?? [])
            .filter((m) => id(m.id) && taskIds.has(m.scheduledTaskId as string))
            .map((m) => [m.id, m]),
        );
        // The last assistant reply of each run, only to classify a quiet pass. Nothing is stored from it.
        const replies = new Map<string, string>();
        for (const item of projection.turnItems ?? []) {
          if (item.type === "assistant_message" && typeof item.runId === "string" && typeof item.text === "string")
            replies.set(item.runId, item.text);
        }
        const rows: RoutineHistoryRow[] = [];
        const results: RoutineResult[] = [];
        const runs = projection.runs ?? [];
        for (const run of runs) {
          // T3 leaves older messages out of what it gives; the id of a routine's says whose it is, and an answer that waited hours for its
          // plan (#423) may end long after.
          const there = (projection.messages ?? []).some((one) => one.id === run.userMessageId);
          const named = there ? null : scheduledIn(run.userMessageId);
          const message: ProjectionMessage | undefined =
            messages.get(run.userMessageId) ??
            (named && taskIds.has(named) ? { id: run.userMessageId, scheduledTaskId: named } : undefined);
          // (#423) An answer its AI plan stopped went on in another run: the routine's run is as that one ended.
          if (!message || !id(run.id) || !id(run.threadId) || !stamp(run.requestedAt) || typeof run.status !== "string")
            continue;
          const lastId = continuedRun(runs, run.id);
          const found = runs.find((one) => one.id === lastId);
          const last =
            found && typeof found.status === "string"
              ? { ...found, status: found.status }
              : { ...run, status: run.status };
          // Kept above only when it is one of taskIds.
          const taskId = message.scheduledTaskId as string;
          // No assistant text, title, errors or user-supplied data goes in this file. A reply is read
          // only to tell a quiet (pass) apart; the row keeps the classification, not the words.
          const observed =
            TERMINAL.has(last.status) || ["queued", "preparing", "starting", "running", "waiting"].includes(last.status)
              ? last.status
              : "unknown";
          const status =
            last.status === "completed" && isSilentRoutinePass(replies.get(last.id) ?? "") ? "passed" : observed;
          if (TERMINAL.has(last.status))
            onEnded?.({
              taskId,
              runId: run.id,
              at: stamp(run.startedAt) ?? run.requestedAt,
              endedAt: stamp(last.completedAt),
            });
          const dispatchedAt = dispatchedAtOf(message.id, taskId); // a queued run starts late; when T3 dispatched it is in its message id
          onRun?.({
            taskId,
            runId: run.id,
            at: dispatchedAt ?? stamp(run.startedAt) ?? run.requestedAt,
            trigger: triggerFromMessage(message.id, taskId),
            status,
            over: TERMINAL.has(last.status),
          });
          const reply = replies.get(last.id) ?? "";
          if (status === "completed" && reply.trim())
            results.push({
              taskId,
              threadId: run.threadId,
              runId: run.id,
              at: stamp(run.startedAt) ?? run.requestedAt,
              text: reply,
            });
          rows.push({
            id: `execution:${run.threadId}:${run.id}`,
            taskId,
            at: stamp(run.startedAt) ?? run.requestedAt,
            status,
            trigger: triggerFromMessage(message.id, taskId),
            threadId: run.threadId,
            runId: run.id,
            source: "execution",
            ...(dispatchedAt ? { meta: { dispatchedAt } } : {}),
          });
        }
        merge(rows);
        if (rows.length) {
          await persist();
          onChange?.();
        }
        for (const result of results) {
          try {
            onResult?.(result);
          } catch {
            /* a list that fails must not stop the history */
          }
        }
      });
    },
    get(taskId: string) {
      return serial(() => ({
        observingSince: state.observingSince,
        incomplete: true,
        rows: [...state.rows.filter((row) => row.taskId === taskId), ...(extraRows?.(taskId) ?? [])].toSorted((a, b) =>
          b.at.localeCompare(a.at),
        ),
      }));
    },
    /** Every routine's runs between two moments, and since when anything is kept: before that, a day with none says nothing. */
    between(from: number, to: number) {
      return serial(() => {
        const tasks: Record<string, RoutineHistoryRow[]> = {};
        const inside = (row: RoutineHistoryRow) => Date.parse(row.at) >= from && Date.parse(row.at) < to;
        for (const taskId of new Set(state.rows.map((row) => row.taskId)))
          tasks[taskId] = [...state.rows.filter((row) => row.taskId === taskId), ...(extraRows?.(taskId) ?? [])].filter(
            inside,
          );
        const oldest = state.rows.reduce((least, row) => (row.at < least ? row.at : least), state.observingSince);
        // A routine that filled its share has lost its older runs: before its oldest one, a day without runs says nothing either.
        const trimmed: Record<string, string> = {};
        for (const taskId of new Set(state.rows.map((row) => row.taskId))) {
          const own = state.rows.filter((row) => row.taskId === taskId);
          if (own.length >= limit)
            trimmed[taskId] = own.reduce((least, row) => (row.at < least ? row.at : least), own[0]!.at);
        }
        return { tasks, oldest, trimmed };
      });
    },
    /** (#299) Every missed slot since a time, of every routine: what the Health page's sleep notice counts. */
    missedSince(since: number) {
      return serial(() => state.rows.filter((row) => row.status === "missed" && Date.parse(row.at) >= since));
    },
    /** The newest observed execution per task, from the persisted refs only: no T3 read. */
    latest(taskIds: string[]) {
      return serial(() => {
        const tasks: Record<string, { threadId: string; runId: string; at: string; status: string }> = {};
        for (const taskId of taskIds) {
          const row = state.rows
            .filter((entry) => entry.taskId === taskId && entry.source === "execution" && entry.threadId)
            .sort((left, right) => right.at.localeCompare(left.at))[0];
          if (row?.threadId)
            tasks[taskId] = { threadId: row.threadId, runId: row.runId ?? "", at: row.at, status: row.status };
        }
        return tasks;
      });
    },
    /** Each task's last runs as dots, and its missed run still waiting on a person; from the saved rows only, no T3 read. */
    health(taskIds: string[], count: number, gapOf: (taskId: string) => number) {
      return serial(() => {
        const clock = Date.parse(now());
        const tasks: Record<string, { dots: HealthDot[]; missed: string | null; missedCount: number }> = {};
        for (const taskId of taskIds) {
          const rows = [...state.rows.filter((row) => row.taskId === taskId), ...(extraRows?.(taskId) ?? [])];
          const open = openMissed(rows, clock);
          tasks[taskId] = {
            dots: healthDots(rows, gapOf, count),
            missed: open?.at ?? null,
            missedCount: open?.count ?? 0,
          };
        }
        return tasks;
      });
    },
    remove(taskId: string) {
      return serial(async () => {
        state.rows = state.rows.filter((r) => r.taskId !== taskId);
        previous.delete(taskId);
        delete state.watch?.[taskId];
        await persist();
      });
    },
  };
}

/** Register behind the gateway's existing authentication boundary. One handler
 * owns both read subscriptions; close() is available to tests/shutdown owners. */
export function createRoutineHistoryRoutes({
  rpc,
  file,
  timeoutMs = 15000,
  db,
  now,
  onMissed,
  onChange,
  onTasks,
  onResult,
  onRun,
  onEnded,
  watchMs = 15_000,
  mask = (value) => value,
  extraRows,
  annotate,
  onLink,
}: {
  rpc: () => Promise<RoutineRpcClient>;
  file: string;
  timeoutMs?: number;
  db?: KinbotDb;
  now?: () => string;
  /** a slot T3 never ran was found (once per slot, even across restarts): the gateway pushes it */
  onMissed?: (row: RoutineHistoryRow, task: RoutineTask) => void;
  /** The history changed: the gateway tells the open pages */
  onChange?: () => void;
  /** (#292) A run finished with something to read, and the routine it belongs to. */
  onResult?: (result: RoutineResult, task: RoutineTask) => void;
  /** A run is over (`createRoutineHistory`). */
  onEnded?: (run: { taskId: string; runId: string; at: string; endedAt: string | null }) => void;
  onRun?: (run: SeenRun) => void;
  /** (#71) Every task snapshot, for the model guard (it shares this connection's task stream) */
  onTasks?: (tasks: RoutineTask[], timeZone?: string | null) => void | Promise<unknown>;
  /** How often `start()` checks that the link to T3 is up */
  watchMs?: number;
  /** (#180) A run's result as the page may read it: a secret a bot printed comes out as a mark (`createMasker().maskValue`). */
  mask?: <T>(value: T) => T;
  /** (#296) The runs a routine's check held, beside the ones T3 ran. */
  extraRows?: (taskId: string) => RoutineHistoryRow[];
  /** (#296, #299) What a row says besides its status, when the page reads it: why it was missed or late, what the check said. */
  annotate?: (row: RoutineHistoryRow, task: RoutineTask | undefined) => RoutineHistoryRow;
  /** (#299) The link to T3 went down or came back (the awake journal notes how long T3 didn't answer). */
  onLink?: (up: boolean) => void;
}) {
  const bounded = <T,>(promise: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Routine read timed out")), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  const history = createRoutineHistory({
    file,
    db,
    ...(extraRows ? { extraRows } : {}),
    ...(now ? { now } : {}),
    ...(onMissed ? { onMissed } : {}),
    ...(onChange ? { onChange } : {}),
    ...(onEnded ? { onEnded } : {}),
    ...(onRun ? { onRun } : {}),
    onResult: (result) => {
      const task = tasks.find((entry) => entry.id === result.taskId);
      if (task) onResult?.(result, task);
    },
  });
  let connection: RoutineRpcClient | null | undefined;
  let starting: Promise<void> | null | undefined;
  let taskStream: RpcStream | null | undefined;
  let shellStream: RpcStream | null | undefined;
  let tasks: RoutineTask[] = [];
  let healthy = false;
  let pending: Promise<unknown> = Promise.resolve();
  const stamps = new Map<string, string | null | undefined>();
  const threads = new Map<string, ShellThread>();
  const work = new Map<string, ShellThread>();
  let workers = 0;
  const enqueue = (thread: ShellThread) => {
    if (!tasks.some((task) => task.projectId === thread.projectId) || stamps.get(thread.id) === thread.updatedAt)
      return;
    work.set(thread.id, thread);
    pump();
  };
  const pump = () => {
    while (connection && workers < 2 && work.size) {
      // Reads wait for the next connection, which re-queues every thread.
      const [key, thread] = work.entries().next().value!;
      work.delete(key);
      workers++;
      void bounded(connection.call("orchestration.getThreadProjection", { threadId: key }))
        .then(async (projection) => {
          await history.consumeProjection(projection as RoutineProjection, new Set(tasks.map((task) => task.id)));
          stamps.set(key, thread.updatedAt);
        })
        .catch(() => {
          healthy = false;
        })
        .finally(() => {
          workers--;
          pump();
        });
    }
  };
  // A new-thread routine has no stored thread id. When its page is opened, read only the handful of
  // threads that changed around its last dispatch, newest first, and stop at the first execution it
  // finds. This is a bounded backfill, not a watcher: the streams above record later runs.
  const scanning = new Set<string>();
  const findRunThread = async (task: RoutineTask): Promise<void> => {
    if (!connection || task.threadId || !task.projectId || scanning.has(task.id)) return;
    scanning.add(task.id);
    try {
      const since = task.lastRunAt ? Date.parse(task.lastRunAt) - 5 * 60_000 : 0;
      const candidates = [...threads.values()]
        .filter(
          (thread) =>
            thread.projectId === task.projectId && (!since || (Date.parse(thread.updatedAt ?? "") || 0) >= since),
        )
        .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
        .slice(0, 8);
      for (const thread of candidates) {
        if (stamps.get(thread.id) === thread.updatedAt) continue;
        await bounded(connection.call("orchestration.getThreadProjection", { threadId: thread.id }))
          .then(async (projection) => {
            await history.consumeProjection(projection as RoutineProjection, new Set(tasks.map((entry) => entry.id)));
            stamps.set(thread.id, thread.updatedAt);
          })
          .catch(() => {
            healthy = false;
          });
        if ((await history.get(task.id)).rows.some((row) => row.source === "execution")) break;
      }
    } finally {
      scanning.delete(task.id);
    }
  };
  const ready = async (): Promise<void> => {
    const client = await bounded(rpc());
    if (client === connection && taskStream && shellStream) return;
    if (starting) return starting;
    connection = client;
    starting = (async () => {
      cancel(taskStream);
      cancel(shellStream);
      stamps.clear();
      threads.clear();
      let resolveTasks!: () => void;
      const first = new Promise<void>((resolve) => {
        resolveTasks = resolve;
      });
      taskStream = client.stream("scheduledTasks.subscribe", {}, (event: TaskEvent) => {
        if (!Array.isArray(event.tasks)) return;
        const snapshot = event.tasks;
        tasks = snapshot;
        try {
          void Promise.resolve(onTasks?.(snapshot, event.timeZone)).catch(() => {});
        } catch {
          /* the model guard must not stop the history */
        }
        pending = pending.catch(() => {}).then(() => history.consumeTasks(snapshot, event.timeZone));
        pending.then(
          () => {
            healthy = true;
            resolveTasks();
          },
          () => {
            healthy = false;
            resolveTasks();
          },
        );
        for (const thread of threads.values()) enqueue(thread);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          first,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Routine subscription timed out")), timeoutMs);
          }),
        ]);
      } catch (error) {
        cancel(taskStream);
        taskStream = null;
        throw error;
      } finally {
        clearTimeout(timer);
      }
      shellStream = client.stream("orchestration.subscribeShell", { omitIdleSubagents: true }, (event: ShellEvent) => {
        const updated =
          event.kind === "snapshot"
            ? (event.snapshot?.threads ?? [])
            : event.kind === "thread.updated"
              ? [event.thread]
              : [];
        for (const thread of updated) {
          threads.set(thread.id, thread);
          enqueue(thread);
        }
      });
      const stopped = () => {
        if (connection !== client) return;
        connection = null;
        healthy = false;
        const oldTasks = taskStream;
        const oldShell = shellStream;
        taskStream = null;
        shellStream = null;
        cancel(oldTasks);
        cancel(oldShell);
      };
      taskStream.done.then(stopped, stopped);
      shellStream.done.then(stopped, stopped);
    })().finally(() => {
      starting = null;
    });
    return starting;
  };
  // The gap inside which two scheduler runs are one slot run twice, from the task's own schedule
  const gapOf = (taskId: string) => duplicateGap(tasks.find((task) => task.id === taskId));
  /** One routine's runs, each with its state and what the gateway knows of it; null for a routine T3 doesn't have. */
  async function runsOf(taskId: string) {
    await ready();
    await pending;
    const target = tasks.find((task) => task.id === taskId);
    if (!target) return null;
    // New-thread runs: find the conversation from this task's last dispatch, once per open.
    await findRunThread(target);
    const result = await history.get(taskId);
    // Each row says which of the five states it was; a row that is no result (a cancelled run) says null
    const states = new Map(classifyRuns(result.rows, gapOf).map((row) => [row.id, row.state]));
    return {
      ...mask(result),
      rows: mask(result.rows).map((row) => ({
        ...(annotate ? annotate(row, target) : row),
        state: states.get(row.id) ?? null,
      })),
      observing: healthy,
    };
  }
  let watcher: ReturnType<typeof setInterval> | null = null;
  return {
    history,
    runsOf,
    /** The last runs of these routines, as dots. */
    dotsOf: (ids: string[]) => history.health(ids, HEALTH_DOTS, gapOf),
    /**
     * Connect to T3 now and keep the link up, instead of waiting for a page to ask. Every task snapshot
     * of the connection is then checked for a slot T3 passed over (the first one tells what happened while the gateway
     * was away). Nothing here throws: T3 not being up yet is retried.
     */
    start() {
      if (watcher) return;
      const tick = () => {
        void ready().then(
          () => onLink?.(true),
          () => onLink?.(false),
        );
      };
      watcher = setInterval(tick, watchMs);
      watcher.unref?.();
      tick();
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (
        url.pathname !== "/api/routine-history" &&
        url.pathname !== "/api/routine-history/latest" &&
        url.pathname !== "/api/routine-history/health" &&
        url.pathname !== "/api/routine-history/week" &&
        url.pathname !== "/api/routine-history/month"
      )
        return false;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      if (url.pathname === "/api/routine-history/health") {
        const ids = (url.searchParams.get("tasks") ?? "")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean);
        const asked = Number(url.searchParams.get("n") ?? HEALTH_DOTS);
        const count = Number.isInteger(asked) && asked >= 1 && asked <= 30 ? asked : HEALTH_DOTS;
        if (!ids.length || ids.length > 100 || ids.some((taskId) => !ID.test(taskId))) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid routine IDs" }));
          return true;
        }
        try {
          const found = await history.health(ids, count, gapOf);
          res.writeHead(200);
          res.end(JSON.stringify({ tasks: found, observing: healthy }));
        } catch {
          res.writeHead(503);
          res.end(JSON.stringify({ error: "Routine history is temporarily unavailable" }));
        }
        return true;
      }
      // One week, or one month, of every routine's runs, each with its state and what the gateway knows of it, as the routine's own
      // history says them. Bounded by the time asked for and by what is kept of each routine (`limit`).
      const month = url.pathname === "/api/routine-history/month";
      if (month || url.pathname === "/api/routine-history/week") {
        const from = Date.parse(url.searchParams.get("from") ?? "");
        const to = Date.parse(url.searchParams.get("to") ?? "");
        // A week with a clock change in it is an hour longer.
        if (!(to > from) || to - from > (month ? 32 : 8) * 86_400_000) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: month ? "Invalid month" : "Invalid week" }));
          return true;
        }
        try {
          const found = await history.between(from, to);
          const known = new Map(tasks.map((task) => [task.id, task]));
          const rows = Object.entries(found.tasks)
            .filter(([taskId, own]) => known.has(taskId) && own.length)
            .map(([taskId, own]) => {
              const states = new Map(classifyRuns(own, gapOf).map((row) => [row.id, row.state]));
              return [
                taskId,
                own.map((row) => ({
                  ...(annotate ? annotate(row, known.get(taskId)) : row),
                  state: states.get(row.id) ?? null,
                })),
              ];
            });
          res.writeHead(200);
          res.end(
            JSON.stringify({
              tasks: mask(Object.fromEntries(rows)),
              oldest: found.oldest,
              ...(month ? { trimmed: found.trimmed, kept: 200 } : {}),
              observing: healthy,
            }),
          );
        } catch {
          res.writeHead(503);
          res.end(JSON.stringify({ error: "Routine history is temporarily unavailable" }));
        }
        return true;
      }
      if (url.pathname === "/api/routine-history/latest") {
        const ids = (url.searchParams.get("tasks") ?? "")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean);
        if (!ids.length || ids.length > 50 || ids.some((taskId) => !ID.test(taskId))) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid routine IDs" }));
          return true;
        }
        try {
          const tasks = await history.latest(ids);
          res.writeHead(200);
          res.end(JSON.stringify({ tasks: mask(tasks) }));
        } catch {
          res.writeHead(503);
          res.end(JSON.stringify({ error: "Routine history is temporarily unavailable" }));
        }
        return true;
      }
      const taskId = id(url.searchParams.get("task"));
      if (!taskId) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "Invalid routine ID" }));
        return true;
      }
      try {
        const found = await runsOf(taskId);
        res.writeHead(found ? 200 : 404);
        res.end(JSON.stringify(found ?? { error: "Routine not found" }));
      } catch {
        res.writeHead(503);
        res.end(JSON.stringify({ error: "Routine history is temporarily unavailable" }));
      }
      return true;
    },
    close() {
      if (watcher) clearInterval(watcher);
      watcher = null;
      cancel(taskStream);
      cancel(shellStream);
      taskStream = null;
      shellStream = null;
    },
  };
}
