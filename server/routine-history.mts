// T3 remains the scheduler. This stores observed dispatches and task-to-run
// references only; prompts, webhook tokens, bodies and errors are never stored.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ThreebotDb } from './db.mts';
import { replaceFile } from "./fork-safe-write.mts"; // fork: never through a link a bot put at a fixed name
import { isSilentRoutinePass } from '../shared/routine-pass.mts';
import { classifyRuns, duplicateGap, expectedSlot, HEALTH_DOTS, healthDots, missedSlot, openMissed, type HealthDot } from '../shared/fork-routine-run-state.mts'; // fork: the five states

/** A scheduled task from T3's `scheduledTasks.subscribe`, as far as this file reads it. */
export type RoutineTask = { id: string; projectId?: string | null; threadId?: string | null; lastRunAt?: string | null; lastRunStatus?: string | null; runCount?: number;
  /** fork: what says a slot passed without a run (T3's own timestamps, see shared/fork-routine-run-state.mts) */
  enabled?: boolean; blockedByPolicy?: string | null; schedule?: { type?: string; everyMs?: unknown } | null; nextRunAt?: string | null; title?: string };
/** A message of T3's thread projection; `scheduledTaskId` is absent on ordinary messages. */
type ProjectionMessage = { id: string; scheduledTaskId?: string | null };
type ProjectionRun = { id: string; threadId: string; userMessageId: string; requestedAt: string; startedAt?: string | null; status: unknown };
/** The parts of T3's `orchestration.getThreadProjection` result that point a run at a routine. */
export type RoutineProjection = { messages?: ProjectionMessage[] | null; runs?: ProjectionRun[] | null; turnItems?: ProjectionTurnItem[] | null };
/** The reply text is read to classify a run, never stored. */
type ProjectionTurnItem = { type?: string | null; runId?: string | null; text?: string | null };
/** One observed dispatch or execution. Only references, never content. */
export type RoutineHistoryRow = {
  id: string;
  taskId: string;
  at: string;
  status: string;
  trigger: 'webhook' | 'manual' | 'scheduled' | 'unknown';
  threadId: string | null;
  runId: string | null;
  /** fork: `reconcile` is a slot the gateway found T3 never ran (status `missed`); it has no thread and no run. */
  source: 'dispatch' | 'execution' | 'reconcile';
};
/** fork: `expected` is each enabled task's next run as T3 last said it, so a start can tell a slot that passed without a run. */
type RoutineHistoryState = { version: 1; observingSince: string; rows: RoutineHistoryRow[]; expected?: Record<string, string> };
/** A thread from T3's shell subscription. */
type ShellThread = { id: string; projectId?: string | null; updatedAt?: string | null };
type TaskEvent = { tasks?: RoutineTask[] };
/** `thread` is set on `thread.updated`, `snapshot` on `snapshot`. */
type ShellEvent = { kind?: string; snapshot?: { threads?: ShellThread[] | null } | null; thread: ShellThread };
type RpcStream = { done: Promise<unknown>; cancel(): void };
/** The T3 RPC connection this needs (T3Client fits). Stream events are T3's JSON. */
export type RoutineRpcClient = {
  call(tag: string, payload: Record<string, unknown>): Promise<unknown>;
  stream(tag: string, payload: Record<string, unknown>, onItem: (event: any) => void): RpcStream;
};

const ID = /^[\w:%.-]{1,600}$/;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);
const stamp = (value: unknown): string | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const id = (value: unknown): string | null => typeof value === 'string' && ID.test(value) ? value : null;
const cancel = (stream: RpcStream | null | undefined) => { try { stream?.cancel(); } catch { /* A closed transport has already ended its reads. */ } };
/** The saved next-run times, kept only where they are a task id and a time: a damaged value is an empty map. */
const readExpected = (raw: string | null | undefined): Record<string, string> => {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => ID.test(entry[0]) && !!stamp(entry[1])))
      : {};
  } catch { return {}; }
};
const dispatchStatus = (value: string | null | undefined): string => ({ succeeded: 'dispatched', failed: 'dispatch_failed', running: 'dispatching' } as Partial<Record<string, string>>)[value as string] ?? 'unknown';
function triggerFromMessage(messageId: string | null | undefined, taskId: string): RoutineHistoryRow['trigger'] {
  const prefix = `scheduled-task-message:${taskId}:`;
  if (!messageId?.startsWith(prefix)) return 'unknown';
  const tail = messageId.slice(prefix.length);
  return tail.includes(':webhook:') || tail.startsWith('webhook:') ? 'webhook' : tail.endsWith(':manual') ? 'manual' : tail.endsWith(':scheduled') ? 'scheduled' : 'unknown';
}
export function createRoutineHistory({ file, now = () => new Date().toISOString(), limit = 200, db, onMissed, onChange }: {
  file: string; now?: () => string; limit?: number; db?: ThreebotDb;
  /** fork: called once for each slot found missed, after it is saved (a push, a log) */
  onMissed?: (row: RoutineHistoryRow, task: RoutineTask) => void;
  /** fork: called after rows were saved, so a page can read them again */
  onChange?: () => void;
}) {
  // Every reader goes through serial(), which loads it first.
  let state!: RoutineHistoryState; let queue: Promise<unknown> = Promise.resolve(); const previous = new Map<string, { lastRunAt: string | null; status: string | null | undefined; count: number | undefined }>();
  const load = async (): Promise<void> => {
    if (state) return;
    if (db) {
      const observingSince = db.getMeta('routine_history:observing_since') ?? now();
      if (!db.getMeta('routine_history:observing_since')) db.setMeta('routine_history:observing_since', observingSince);
      const rows = (db.raw.prepare('SELECT id, task_id, at, status, trigger_type, thread_id, run_id, source FROM routine_history ORDER BY at DESC').all() as Array<{
        id: string; task_id: string; at: string; status: string; trigger_type: RoutineHistoryRow['trigger'];
        thread_id: string | null; run_id: string | null; source: RoutineHistoryRow['source'];
      }>).map((row) => ({
        id: row.id, taskId: row.task_id, at: row.at, status: row.status, trigger: row.trigger_type,
        threadId: row.thread_id, runId: row.run_id, source: row.source,
      }));
      state = { version: 1, observingSince, rows, expected: readExpected(db.getMeta('routine_history:expected')) };
      return;
    }
    try { state = JSON.parse(await fs.readFile(file, 'utf8')); if (state.version !== 1 || !Array.isArray(state.rows) || !stamp(state.observingSince)) throw new Error('Invalid routine history file'); state.expected = readExpected(JSON.stringify(state.expected ?? {})); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = { version: 1, observingSince: now(), rows: [] }; }
  };
  const persist = async () => {
    if (db) {
      db.transaction(() => {
        db.setMeta('routine_history:observing_since', state.observingSince);
        db.setMeta('routine_history:expected', JSON.stringify(state.expected ?? {}));
        db.raw.prepare('DELETE FROM routine_history').run();
        const insert = db.raw.prepare('INSERT INTO routine_history (id, task_id, at, status, trigger_type, thread_id, run_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        for (const row of state.rows) {
          insert.run(row.id, row.taskId, row.at, row.status, row.trigger, row.threadId, row.runId, row.source);
        }
      });
      return;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(state) + '\n', 0o600); // fork
  };
  const serial = <T,>(work: () => T | Promise<T>): Promise<T> => { const result = queue.catch(() => {}).then(async () => { await load(); return work(); }); queue = result; return result; };
  const merge = (rows: RoutineHistoryRow[]) => {
    const all = new Map(state.rows.map((row) => [row.id, row]));
    for (const row of rows) {
      const prior = all.get(row.id);
      // A later read without the reply must not erase a pass already observed for the same run.
      all.set(row.id, prior?.status === 'passed' && row.status === 'completed' ? prior : row);
    }
    const counts = new Map<string, number>();
    state.rows = [...all.values()].sort((a,b) => b.at.localeCompare(a.at)).filter((row) => { const n = (counts.get(row.taskId) ?? 0) + 1; counts.set(row.taskId, n); return n <= limit; });
  };
  return {
    consumeTasks(tasks: RoutineTask[]) { return serial(async () => {
      const rows: RoutineHistoryRow[] = [];
      const missed: Array<{ row: RoutineHistoryRow; task: RoutineTask }> = [];
      const expected = state.expected ??= {};
      let moved = false;
      const clock = Date.parse(now());
      for (const task of tasks) {
        const taskId = id(task.id); if (!taskId) continue;
        const current = { lastRunAt: stamp(task.lastRunAt), status: task.lastRunStatus, count: task.runCount };
        const old = previous.get(taskId);
        // A reconnect's initial summary is not an observed run. Leave it in
        // the task summary, and recover actual executions from projections.
        if (old && current.lastRunAt && (old.lastRunAt !== current.lastRunAt || old.status !== current.status)) rows.push({ id: `dispatch:${taskId}:${current.lastRunAt}`, taskId, at: current.lastRunAt, status: dispatchStatus(current.status), trigger: 'unknown', threadId: id(task.threadId), runId: null, source: 'dispatch' });
        previous.set(taskId, current);
        // fork: a slot T3 said was coming that passed with no run behind it. Its own timestamps are the evidence
        // (the next run it announced, the last run it recorded), never a counter or "no error".
        const slot = missedSlot(task, expected[taskId], clock);
        const missedId = slot ? `missed:${taskId}:${slot}` : null;
        if (slot && missedId && !state.rows.some((row) => row.id === missedId)) {
          const row: RoutineHistoryRow = { id: missedId, taskId, at: slot, status: 'missed', trigger: 'scheduled', threadId: null, runId: null, source: 'reconcile' };
          rows.push(row); missed.push({ row, task });
        }
        const next = expectedSlot(task);
        if (next !== (expected[taskId] ?? null)) { moved = true; if (next) expected[taskId] = next; else delete expected[taskId]; }
      }
      merge(rows); await persist();
      if (rows.length || moved) onChange?.();
      for (const { row, task } of missed) { try { onMissed?.(row, task); } catch { /* a notice that fails must not stop the history */ } }
    }); },
    consumeProjection(projection: RoutineProjection, taskIds: ReadonlySet<string>) { return serial(async () => {
      const messages = new Map((projection.messages ?? []).filter((m) => id(m.id) && taskIds.has(m.scheduledTaskId as string)).map((m) => [m.id, m]));
      // The last assistant reply of each run, only to classify a quiet pass. Nothing is stored from it.
      const replies = new Map<string, string>();
      for (const item of projection.turnItems ?? []) {
        if (item.type === 'assistant_message' && typeof item.runId === 'string' && typeof item.text === 'string') replies.set(item.runId, item.text);
      }
      const rows: RoutineHistoryRow[] = [];
      for (const run of projection.runs ?? []) {
        const message = messages.get(run.userMessageId);
        if (!message || !id(run.id) || !id(run.threadId) || !stamp(run.requestedAt) || typeof run.status !== 'string') continue;
        // Kept above only when it is one of taskIds.
        const taskId = message.scheduledTaskId as string;
        // No assistant text, title, errors or user-supplied data goes in this file. A reply is read
        // only to tell a quiet (pass) apart; the row keeps the classification, not the words.
        const observed = TERMINAL.has(run.status) || ['queued','preparing','starting','running','waiting'].includes(run.status) ? run.status : 'unknown';
        const status = run.status === 'completed' && isSilentRoutinePass(replies.get(run.id) ?? '') ? 'passed' : observed;
        rows.push({ id: `execution:${run.threadId}:${run.id}`, taskId, at: stamp(run.startedAt) ?? run.requestedAt, status, trigger: triggerFromMessage(message.id, taskId), threadId: run.threadId, runId: run.id, source: 'execution' });
      }
      merge(rows); if (rows.length) { await persist(); onChange?.(); }
    }); },
    get(taskId: string) { return serial(() => ({ observingSince: state.observingSince, incomplete: true, rows: state.rows.filter((row) => row.taskId === taskId) })); },
    /** The newest observed execution per task, from the persisted refs only: no T3 read. */
    latest(taskIds: string[]) { return serial(() => {
      const tasks: Record<string, { threadId: string; runId: string; at: string; status: string }> = {};
      for (const taskId of taskIds) {
        const row = state.rows.filter((entry) => entry.taskId === taskId && entry.source === 'execution' && entry.threadId)
          .sort((left, right) => right.at.localeCompare(left.at))[0];
        if (row?.threadId) tasks[taskId] = { threadId: row.threadId, runId: row.runId ?? '', at: row.at, status: row.status };
      }
      return tasks;
    }); },
    /** fork: each task's last runs as dots, and its missed run still waiting on a person; from the saved rows only, no T3 read. */
    health(taskIds: string[], count: number, gapOf: (taskId: string) => number) { return serial(() => {
      const clock = Date.parse(now());
      const tasks: Record<string, { dots: HealthDot[]; missed: string | null }> = {};
      for (const taskId of taskIds) {
        const rows = state.rows.filter((row) => row.taskId === taskId);
        tasks[taskId] = { dots: healthDots(rows, gapOf, count), missed: openMissed(rows, clock) };
      }
      return tasks;
    }); },
    remove(taskId: string) { return serial(async () => { state.rows = state.rows.filter((r) => r.taskId !== taskId); previous.delete(taskId); delete state.expected?.[taskId]; await persist(); }); },
  };
}

/** Register behind the gateway's existing authentication boundary. One handler
 * owns both read subscriptions; close() is available to tests/shutdown owners. */
export function createRoutineHistoryRoutes({ rpc, file, timeoutMs = 15000, db, now, onMissed, onChange, watchMs = 15_000 }: {
  rpc: () => Promise<RoutineRpcClient>; file: string; timeoutMs?: number; db?: ThreebotDb; now?: () => string;
  /** fork: a slot T3 never ran was found (once per slot, even across restarts): the gateway pushes it */
  onMissed?: (row: RoutineHistoryRow, task: RoutineTask) => void;
  /** fork: the history changed: the gateway tells the open pages */
  onChange?: () => void;
  /** fork: how often `start()` checks that the link to T3 is up */
  watchMs?: number;
}) {
  const bounded = <T,>(promise: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Routine read timed out')), timeoutMs); })]).finally(() => clearTimeout(timer));
  };
  const history = createRoutineHistory({ file, db, ...(now ? { now } : {}), ...(onMissed ? { onMissed } : {}), ...(onChange ? { onChange } : {}) });
  let connection: RoutineRpcClient | null | undefined; let starting: Promise<void> | null | undefined; let taskStream: RpcStream | null | undefined; let shellStream: RpcStream | null | undefined; let tasks: RoutineTask[] = [];
  let healthy = false; let pending: Promise<unknown> = Promise.resolve(); const stamps = new Map<string, string | null | undefined>(); const threads = new Map<string, ShellThread>();
  const work = new Map<string, ShellThread>(); let workers = 0;
  const enqueue = (thread: ShellThread) => {
    if (!tasks.some((task) => task.projectId === thread.projectId) || stamps.get(thread.id) === thread.updatedAt) return;
    work.set(thread.id, thread);
    pump();
  };
  const pump = () => {
    while (connection && workers < 2 && work.size) { // Reads wait for the next connection, which re-queues every thread.
      const [key, thread] = work.entries().next().value!; work.delete(key); workers++;
      void bounded(connection.call('orchestration.getThreadProjection', { threadId: key })).then(async (projection) => {
        await history.consumeProjection(projection as RoutineProjection, new Set(tasks.map((task) => task.id))); stamps.set(key, thread.updatedAt);
      }).catch(() => { healthy = false; }).finally(() => { workers--; pump(); });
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
        .filter((thread) => thread.projectId === task.projectId && (!since || (Date.parse(thread.updatedAt ?? "") || 0) >= since))
        .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
        .slice(0, 8);
      for (const thread of candidates) {
        if (stamps.get(thread.id) === thread.updatedAt) continue;
        await bounded(connection.call('orchestration.getThreadProjection', { threadId: thread.id })).then(async (projection) => {
          await history.consumeProjection(projection as RoutineProjection, new Set(tasks.map((entry) => entry.id)));
          stamps.set(thread.id, thread.updatedAt);
        }).catch(() => { healthy = false; });
        if ((await history.get(task.id)).rows.some((row) => row.source === 'execution')) break;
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
      cancel(taskStream); cancel(shellStream); stamps.clear(); threads.clear();
      let resolveTasks!: () => void; const first = new Promise<void>((resolve) => { resolveTasks = resolve; });
      taskStream = client.stream('scheduledTasks.subscribe', {}, (event: TaskEvent) => {
        if (!Array.isArray(event.tasks)) return;
        const snapshot = event.tasks;
        tasks = snapshot;
        pending = pending.catch(() => {}).then(() => history.consumeTasks(snapshot));
        pending.then(() => { healthy = true; resolveTasks(); }, () => { healthy = false; resolveTasks(); });
        for (const thread of threads.values()) enqueue(thread);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([first, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Routine subscription timed out')), timeoutMs); })]); }
      catch (error) { cancel(taskStream); taskStream = null; throw error; }
      finally { clearTimeout(timer); }
      shellStream = client.stream('orchestration.subscribeShell', { omitIdleSubagents: true }, (event: ShellEvent) => {
        const updated = event.kind === 'snapshot' ? event.snapshot?.threads ?? [] : event.kind === 'thread.updated' ? [event.thread] : [];
        for (const thread of updated) { threads.set(thread.id, thread); enqueue(thread); }
      });
      const stopped = () => {
        if (connection !== client) return;
        connection = null; healthy = false;
        const oldTasks = taskStream; const oldShell = shellStream;
        taskStream = null; shellStream = null;
        cancel(oldTasks); cancel(oldShell);
      };
      taskStream.done.then(stopped, stopped); shellStream.done.then(stopped, stopped);
    })().finally(() => { starting = null; });
    return starting;
  };
  // fork: the gap inside which two scheduler runs are one slot run twice, from the task's own schedule
  const gapOf = (taskId: string) => duplicateGap(tasks.find((task) => task.id === taskId));
  let watcher: ReturnType<typeof setInterval> | null = null;
  return {
    history,
    /**
     * fork: connect to T3 now and keep the link up, instead of waiting for a page to ask. The first task snapshot
     * of every connection is checked for slots that passed without a run, so a start after the service was stopped
     * finds out what it missed. Nothing here throws: T3 not being up yet is retried.
     */
    start() {
      if (watcher) return;
      const tick = () => { void ready().catch(() => {}); };
      watcher = setInterval(tick, watchMs); watcher.unref?.(); tick();
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== '/api/routine-history' && url.pathname !== '/api/routine-history/latest' && url.pathname !== '/api/routine-history/health') return false;
      res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store');
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end(JSON.stringify({ error: 'Use GET' })); return true; }
      if (url.pathname === '/api/routine-history/health') {
        const ids = (url.searchParams.get('tasks') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
        const asked = Number(url.searchParams.get('n') ?? HEALTH_DOTS);
        const count = Number.isInteger(asked) && asked >= 1 && asked <= 30 ? asked : HEALTH_DOTS;
        if (!ids.length || ids.length > 100 || ids.some((taskId) => !ID.test(taskId))) {
          res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid routine IDs' })); return true;
        }
        try { const found = await history.health(ids, count, gapOf); res.writeHead(200); res.end(JSON.stringify({ tasks: found, observing: healthy })); }
        catch { res.writeHead(503); res.end(JSON.stringify({ error: 'Routine history is temporarily unavailable' })); }
        return true;
      }
      if (url.pathname === '/api/routine-history/latest') {
        const ids = (url.searchParams.get('tasks') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
        if (!ids.length || ids.length > 50 || ids.some((taskId) => !ID.test(taskId))) {
          res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid routine IDs' })); return true;
        }
        try { const tasks = await history.latest(ids); res.writeHead(200); res.end(JSON.stringify({ tasks })); }
        catch { res.writeHead(503); res.end(JSON.stringify({ error: 'Routine history is temporarily unavailable' })); }
        return true;
      }
      const taskId = id(url.searchParams.get('task'));
      if (!taskId) { res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid routine ID' })); return true; }
      try {
        await ready(); await pending;
        const target = tasks.find((task) => task.id === taskId);
        if (!target) { res.writeHead(404); res.end(JSON.stringify({ error: 'Routine not found' })); return true; }
        // New-thread runs: find the conversation from this task's last dispatch, once per open.
        await findRunThread(target);
        const result = await history.get(taskId);
        // fork: each row says which of the five states it was; a row that is no result (a cancelled run) says null
        const states = new Map(classifyRuns(result.rows, gapOf).map((row) => [row.id, row.state]));
        res.writeHead(200); res.end(JSON.stringify({ ...result, rows: result.rows.map((row) => ({ ...row, state: states.get(row.id) ?? null })), observing: healthy }));
      } catch { res.writeHead(503); res.end(JSON.stringify({ error: 'Routine history is temporarily unavailable' })); }
      return true;
    },
    close() { if (watcher) clearInterval(watcher); watcher = null; cancel(taskStream); cancel(shellStream); taskStream = null; shellStream = null; },
  };
}
