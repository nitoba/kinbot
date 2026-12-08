// fork: what each run of a routine was: one of five explicit states, read from T3's own evidence (run records and
// timestamps), never from the absence of an error. T3 has recorded a failed run as a success before (T3 #17889), so a
// task's `lastRunStatus` is never what says "ok": only the run's own record does.
//
//   ok          the run finished and had something to say
//   quiet       it finished with nothing to report (the reply ended in "(pass)", shared/routine-pass.mts)
//   failed      the run failed, or T3 could not dispatch it
//   missed      its time passed without a run (the service was stopped, or T3 never fired it)
//   duplicated  it ran twice for one slot; the later run is the duplicate
//
// "running" is not a state a finished run has: it is only what a dot says while a run is still going.
// Shared by the gateway (which records `missed` and classifies history) and the web app (which draws it).

export const RUN_STATES = ["ok", "quiet", "failed", "missed", "duplicated"] as const;
export type RunState = (typeof RUN_STATES)[number];
export type DotState = RunState | "running";

/** What is read of a history row: references and a status, never content. */
export type RunRow = { id: string; taskId: string; at: string; status: string; trigger: string; source: string };

/** A slot that passed this long ago with no run behind it is missed; a minute or two is T3 catching up after a start. */
export const MISSED_GRACE_MS = 2 * 60_000;
/** Two runs the scheduler started this close are one slot run twice. */
export const DUPLICATE_WINDOW_MS = 5 * 60_000;
/** A missed run older than this is history, not something waiting on a person (the same week a failed run waits). */
export const MISSED_WINDOW_MS = 7 * 86_400_000;
/** How many runs the health dots show. */
export const HEALTH_DOTS = 7;

const FAILED = new Set(["failed", "dispatch_failed", "interrupted", "rolled_back"]);
const LIVE = new Set(["queued", "preparing", "starting", "running", "waiting"]);

const time = (value: string) => Date.parse(value);

/**
 * What one row says about its own run, before duplicates are looked at, or null when it is not a result (a run the
 * person cancelled on purpose, a status nobody knows, a dispatch T3 reported as fine: "dispatched" says the task
 * was handed over, not that the run went well).
 */
export function outcomeOf(row: Pick<RunRow, "status" | "source">): DotState | null {
  if (row.source === "dispatch") return row.status === "dispatch_failed" ? "failed" : null;
  if (row.status === "missed") return "missed";
  if (row.status === "passed") return "quiet";
  if (row.status === "completed") return "ok";
  if (FAILED.has(row.status)) return "failed";
  if (LIVE.has(row.status)) return "running";
  return null;
}

/** How close two scheduler runs of one task must be to be one slot: five minutes, or half an interval when that is shorter. */
export function duplicateGap(
  task: { schedule?: { type?: string; everyMs?: unknown } | null } | null | undefined,
): number {
  const every = task?.schedule?.type === "interval" ? Number(task.schedule.everyMs) : NaN;
  return Number.isFinite(every) && every > 0
    ? Math.min(DUPLICATE_WINDOW_MS, Math.max(1, every / 2))
    : DUPLICATE_WINDOW_MS;
}

/**
 * Every row that is a result, newest first, with its state. A dispatch T3 reports as failed counts once, and only when
 * no execution of the same moment says what happened. A run the scheduler started within `gapOf(task)` of an earlier
 * scheduler run of the same task is `duplicated`; a run someone asked for (Run now, a webhook) never is.
 */
export function classifyRuns<T extends RunRow>(
  rows: readonly T[],
  gapOf: (taskId: string) => number = () => DUPLICATE_WINDOW_MS,
): Array<T & { state: DotState }> {
  const executions = rows.filter((row) => row.source === "execution");
  const counted: Array<T & { state: DotState }> = [];
  for (const row of rows) {
    const state = outcomeOf(row);
    if (!state) continue;
    // The dispatch of a run whose execution was read says nothing more; a failed one with no execution is the only trace.
    if (
      row.source === "dispatch" &&
      executions.some((run) => run.taskId === row.taskId && Math.abs(time(run.at) - time(row.at)) <= 60_000)
    )
      continue;
    counted.push({ ...row, state });
  }
  const byTask = new Map<string, Array<T & { state: DotState }>>();
  for (const row of counted) {
    // Started by the scheduler: not by "Run now" and not by a webhook.
    if (row.source !== "execution" || row.trigger === "manual" || row.trigger === "webhook") continue;
    byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row]);
  }
  for (const [taskId, runs] of byTask) {
    const gap = gapOf(taskId);
    let anchor = -Infinity;
    for (const run of runs.toSorted((a, b) => time(a.at) - time(b.at) || a.id.localeCompare(b.id))) {
      if (time(run.at) - anchor <= gap) run.state = "duplicated";
      else anchor = time(run.at);
    }
  }
  return counted.toSorted((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

/** One dot of a routine's health. */
export type HealthDot = { id: string; at: string; state: DotState };

/** The last `count` runs of one task, oldest first (a dot strip reads left to right, newest last). */
export function healthDots(
  rows: readonly RunRow[],
  gapOf?: (taskId: string) => number,
  count = HEALTH_DOTS,
): HealthDot[] {
  return classifyRuns(rows, gapOf)
    .slice(0, count)
    .toReversed()
    .map(({ id, at, state }) => ({ id, at, state }));
}

/**
 * The missed run still waiting on a person: the newest missed slot, when it is recent and no run has been seen after it
 * (a routine that ran again, by itself or with Run now, has answered it, as a later run answers a failure).
 */
export function openMissed(rows: readonly RunRow[], now: number): string | null {
  const missed = rows
    .filter((row) => row.status === "missed" && time(row.at) >= now - MISSED_WINDOW_MS)
    .toSorted((a, b) => b.at.localeCompare(a.at))[0];
  if (!missed) return null;
  const ranSince = rows.some(
    (row) => row.source === "execution" && outcomeOf(row) !== null && time(row.at) >= time(missed.at),
  );
  return ranSince ? null : missed.at;
}

/** The parts of one of T3's scheduled tasks that say whether a slot was missed. */
export type MissedTask = {
  enabled?: boolean;
  blockedByPolicy?: string | null;
  schedule?: { type?: string } | null;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
};

const stamp = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : NaN);

/** The time T3 says this task runs next, when it is a time that can be waited for. */
export function expectedSlot(task: MissedTask): string | null {
  if (task.enabled !== true || task.blockedByPolicy || task.schedule?.type === "webhook") return null;
  return Number.isFinite(stamp(task.nextRunAt)) ? (task.nextRunAt as string) : null;
}

/**
 * The slot that passed without a run, or null. `expected` is what the same task said its next run would be the last
 * time it was seen, even by an earlier gateway; without it the task's own next run is what is checked, which
 * catches a scheduler that is not firing. The slot is missed when it passed longer ago than `MISSED_GRACE_MS` and the
 * task's `lastRunAt` is not at or after it. Timestamps only: a run counter, or a status that says "succeeded", is not evidence.
 */
export function missedSlot(task: MissedTask, expected: string | null | undefined, now: number): string | null {
  if (task.enabled !== true || task.blockedByPolicy || task.schedule?.type === "webhook") return null;
  const slot = Number.isFinite(stamp(expected)) ? (expected as string) : expectedSlot(task);
  if (!slot || now - stamp(slot) <= MISSED_GRACE_MS) return null;
  const last = stamp(task.lastRunAt);
  return Number.isFinite(last) && last >= stamp(slot) ? null : slot;
}
