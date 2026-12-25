// What each run of a routine was: one of five explicit states, read from T3's own evidence (run records, the
// words T3 writes on a task, and timestamps), never from the absence of an error. T3 has recorded a failed run as a
// success before (T3 #17889), so a task's `lastRunStatus` is never what says "ok": only the run's own record does.
//
//   ok          the run finished and had something to say
//   quiet       it finished with nothing to report (the reply ended in "(pass)", shared/routine-pass.mts)
//   failed      the run failed, or T3 could not dispatch it
//   missed      its time passed and T3 did not run it
//   duplicated  it ran twice for one slot; the later run is the duplicate
//
// "running" and "skipped" are not outcomes: a dot says "running" while a run goes, and "skipped" when T3 passed over a
// slot because the previous run was still held in the thread's queue.
//
// How T3's scheduler behaves (read in T3's own code, version 0.1.x), which this models and nothing more:
//  - A `fixed_time` task that is due runs late for up to 10 minutes (MISSED_FIXED_TIME_GRACE_MS). Past that,
//    `rescheduleMissedRun` moves `nextRunAt` to the next slot after now, keeps `lastRunAt`, and writes `lastRunStatus`
//    "failed" with `lastRunError` "Missed a scheduled run because the server was not running at that time.". Several
//    slots passed while it was off are one such event.
//  - An `interval` or `once` task is never marked missed: it runs when T3 is back.
//  - A slot whose previous occurrence is still queued in the thread is skipped (`nextRunAt` moves, `lastRunAt` stays);
//    only a held one also writes `lastRunError` (HELD_OCCURRENCE_ERROR).
//  - `setEnabled` and an edit that changes the schedule recompute `nextRunAt` from now and set `updatedAt`. A run's
//    message is `scheduled-task-message:<task>:<dispatch ms>:<scheduled|manual>`.
// Shared by the gateway (which records `missed` and classifies history) and the web app (which draws it).

import type { RunCause } from "./routine-triggers.mts";

export const RUN_STATES = ["ok", "quiet", "failed", "missed", "duplicated"] as const;
export type RunState = (typeof RUN_STATES)[number];
export type DotState = RunState | "running" | "skipped";

/** The words T3 writes on a task when it skips a due fixed-time run it was too late for. */
export const T3_MISSED_ERROR = "Missed a scheduled run because the server was not running at that time.";
/** The words T3 writes when it skips a slot because the previous occurrence is held in the thread's queue. */
export const T3_HELD_ERROR =
  "A previous occurrence is held in the thread queue. Resume or remove it to run this task again.";
/** How late T3 still runs a fixed-time slot. */
export const T3_FIXED_TIME_GRACE_MS = 10 * 60_000;
/** After T3's own grace, how long the gateway waits for T3 to act before it says T3 is not firing at all. */
export const STALL_MARGIN_MS = 2 * 60_000;
/** Two runs the scheduler dispatched this close are one slot run twice. */
export const DUPLICATE_WINDOW_MS = 5 * 60_000;
/** A missed run older than this is history, not something waiting on a person (the same week a failed run waits), and no push. */
export const MISSED_WINDOW_MS = 7 * 86_400_000;
/** How many runs the health dots show. */
export const HEALTH_DOTS = 7;

/** What a row may carry beyond its status. Only references and numbers. */
export type RunMeta = {
  /** When the scheduler dispatched the run (the time in its message id), which a queued run's own start doesn't say. */
  dispatchedAt?: string;
  /** For a missed row: how many slots T3 passed over in that one event. */
  count?: number;
  /** For a missed row: `t3` when T3 said so itself, `inferred` when the gateway saw T3 not firing (taken back if a run follows). */
  proof?: "t3" | "inferred";
  /** (#296) For a run its check held: the check's own one line ("no new email"). */
  summary?: string;
  /** (#296) For a run its check let go: what the check said (something new, or it failed and the run went anyway). */
  check?: { outcome: "new" | "failed"; summary?: string };
  /** (#299) For a missed run: what this computer was doing then (off, asleep, Kinbot or T3 not running, no network). */
  why?: AwakeWhy;
  /** (#299) For a run that started late: when it was due and why it waited. */
  late?: { slot: string; why: AwakeWhy };
  /** What started it, when Kinbot did (routine-triggers.mts): the conversation went quiet, or somebody pressed Run. */
  cause?: RunCause;
};
/** (#299) A span of the awake journal: what kept a run from its time, from when to when. */
export type AwakeWhy = { kind: "off" | "stopped" | "asleep" | "t3" | "offline"; from: string; to: string };
/** What is read of a history row: references and a status, never content. */
export type RunRow = {
  id: string;
  taskId: string;
  at: string;
  status: string;
  trigger: string;
  source: string;
  meta?: RunMeta | null;
};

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
  if (row.status === "skipped") return "skipped";
  if (row.status === "passed") return "quiet";
  // (#296) The routine's check found nothing new, so no model ran: quiet, and it cost nothing.
  if (row.status === "nothing_new") return "quiet";
  if (row.status === "completed") return "ok";
  if (FAILED.has(row.status)) return "failed";
  if (LIVE.has(row.status)) return "running";
  return null;
}

/** The time a run counts from: when the scheduler dispatched it, else when it started. */
export const dispatchTime = (row: Pick<RunRow, "at" | "meta">): number => {
  const dispatched = row.meta?.dispatchedAt ? time(row.meta.dispatchedAt) : NaN;
  return Number.isFinite(dispatched) ? dispatched : time(row.at);
};

/** The dispatch time in one of T3's scheduled messages (`scheduled-task-message:<task>:<ms>:<trigger>`), as an ISO time, or null. */
export function dispatchedAtOf(messageId: string | null | undefined, taskId: string): string | null {
  const prefix = `scheduled-task-message:${taskId}:`;
  if (!messageId?.startsWith(prefix)) return null;
  const ms = Number(messageId.slice(prefix.length).split(":")[0]);
  // A time T3 could have written: after 2000, and not in the far future.
  return Number.isSafeInteger(ms) && ms > 946_684_800_000 && ms < 4_102_444_800_000 ? new Date(ms).toISOString() : null;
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
 * no execution of the same moment says what happened. A run the scheduler dispatched within `gapOf(task)` of an earlier
 * scheduler dispatch of the same task is `duplicated`, by the dispatch times T3 wrote in the messages (a queued run
 * starts late, so its start says nothing); a run someone asked for (Run now, a webhook) never is.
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
      executions.some((run) => run.taskId === row.taskId && Math.abs(dispatchTime(run) - time(row.at)) <= 60_000)
    )
      continue;
    counted.push({ ...row, state });
  }
  const byTask = new Map<string, Array<T & { state: DotState }>>();
  for (const row of counted) {
    // Dispatched by the scheduler: not by "Run now" and not by a webhook.
    if (row.source !== "execution" || row.trigger === "manual" || row.trigger === "webhook") continue;
    byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row]);
  }
  for (const [taskId, runs] of byTask) {
    const gap = gapOf(taskId);
    let anchor = -Infinity;
    for (const run of runs.toSorted((a, b) => dispatchTime(a) - dispatchTime(b) || a.id.localeCompare(b.id))) {
      if (dispatchTime(run) - anchor <= gap) run.state = "duplicated";
      else anchor = dispatchTime(run);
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
 * (a routine that ran again, by itself or with Run now, has answered it, as a later run answers a failure), and how many
 * slots that one event passed over.
 */
export function openMissed(rows: readonly RunRow[], now: number): { at: string; count: number } | null {
  const missed = rows
    .filter((row) => row.status === "missed" && time(row.at) >= now - MISSED_WINDOW_MS)
    .toSorted((a, b) => b.at.localeCompare(a.at))[0];
  if (!missed) return null;
  const ranSince = rows.some(
    (row) => row.source === "execution" && outcomeOf(row) !== null && dispatchTime(row) >= time(missed.at),
  );
  return ranSince ? null : { at: missed.at, count: Math.max(1, missed.meta?.count ?? 1) };
}

// ---- Reading T3's tasks ----

/** The parts of one of T3's scheduled tasks that say whether a slot was missed. */
export type MissedTask = {
  enabled?: boolean;
  blockedByPolicy?: string | null;
  schedule?: { type?: string; timeOfDay?: unknown; weekdays?: unknown } | null;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
  lastRunError?: string | null;
  updatedAt?: string | null;
};
/** What the gateway remembers of one task between snapshots, even across a restart. */
export type TaskWatch = {
  /** The next run T3 announced the last time it was seen, with the schedule it announced it for. */
  expected?: { slot: string; sig: string };
  /** The words T3 had written on the task (`missed|<lastRunAt>`): a finding is only made when they are new. */
  marker?: string;
};
export type Finding = { kind: "missed" | "skipped"; slot: string; proof: "t3" | "inferred"; count: number };

const stamp = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : NaN);

/** The schedule in a form two readings of the same schedule share, so an edit is told from a run. */
export const scheduleSig = (task: MissedTask): string => {
  const schedule = task.schedule ?? {};
  return JSON.stringify([
    schedule.type ?? null,
    schedule.timeOfDay ?? null,
    Array.isArray(schedule.weekdays) ? [...new Set(schedule.weekdays)].toSorted() : null,
  ]);
};

/** The time T3 says this task runs next, when it is a slot that can be waited for. */
export function expectedSlot(task: MissedTask): string | null {
  if (task.enabled !== true || task.blockedByPolicy || task.schedule?.type === "webhook") return null;
  return Number.isFinite(stamp(task.nextRunAt)) ? (task.nextRunAt as string) : null;
}

/** The words T3 wrote on a task when it passed a slot over, or null. */
export function markerOf(task: MissedTask): "missed" | "skipped" | null {
  if (task.lastRunStatus !== "failed") return null;
  return task.lastRunError === T3_MISSED_ERROR ? "missed" : task.lastRunError === T3_HELD_ERROR ? "skipped" : null;
}

/** What to remember of this task for the next snapshot. A paused, blocked or webhook task expects nothing; the words stay noted. */
export function nextWatch(task: MissedTask): TaskWatch {
  const slot = expectedSlot(task);
  const marker = markerOf(task);
  return {
    ...(slot ? { expected: { slot, sig: scheduleSig(task) } } : {}),
    ...(marker ? { marker: `${marker}|${task.lastRunAt ?? ""}` } : {}),
  };
}

/** The wall-clock offset of `zone` at an instant, in ms (what to add to UTC to read the zone's clock). */
export function offsetOf(zone: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return (
    Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second")) -
    Math.floor(at / 1000) * 1000
  );
}

/**
 * The instants of a fixed-time schedule from `from` to `to` (both included), oldest first and at most `most`, read in `zone`, the
 * zone T3 runs the schedule in: a wall time stays the same wall time over a change of daylight saving. Null when the zone or the
 * schedule can't be read.
 */
export function slotTimes(
  schedule: MissedTask["schedule"],
  zone: string | null | undefined,
  from: number,
  to: number,
  most = Infinity,
): number[] | null {
  const match = typeof schedule?.timeOfDay === "string" ? /^(\d{1,2}):(\d{2})$/.exec(schedule.timeOfDay) : null;
  if (!match || !zone || !Number.isFinite(from) || Number.isNaN(to) || to < from) return null;
  const weekdays =
    Array.isArray(schedule?.weekdays) && schedule.weekdays.length
      ? new Set<number>(schedule.weekdays as number[])
      : null;
  try {
    const first = new Date(from + offsetOf(zone, from));
    const found: number[] = [];
    for (let day = 0; found.length < most && (day < 400 || (Number.isFinite(most) && day < 7 * most + 400)); day += 1) {
      const date = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate() + day));
      if (weekdays && !weekdays.has(date.getUTCDay())) continue;
      const wall = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        Number(match[1]),
        Number(match[2]),
      );
      // The instant whose clock in the zone reads that wall time (one correction handles a change of offset).
      let instant = wall - offsetOf(zone, wall);
      instant = wall - offsetOf(zone, instant);
      if (instant < from) continue;
      if (instant > to) break;
      found.push(instant);
    }
    return found;
  } catch {
    return null;
  }
}

/** How many slots `slotTimes` finds. One when the zone or the schedule can't be read: the event itself. */
export const slotsBetween = (
  schedule: MissedTask["schedule"],
  zone: string | null | undefined,
  from: number,
  to: number,
): number => Math.max(1, slotTimes(schedule, zone, from, to)?.length ?? 1);

/**
 * What a task snapshot proves about a slot, or null. Only T3's own evidence counts:
 *  - T3's words on the task (`T3_MISSED_ERROR`, or `T3_HELD_ERROR` for a skip), when they are new since the last
 *    snapshot we saw: a `missed` for a fixed-time task only (T3 never marks another kind), the slot being the one we
 *    remembered (if the schedule is the one it was remembered for), else the time T3 wrote them. An edit, a pause, a
 *    resume or a run T3 made late never writes them, so none of these is a miss.
 *  - A fixed-time task whose announced slot passed more than T3's own grace plus a margin ago, with no run at or after
 *    it and T3 not running it: T3 is not firing at all (`inferred`; the caller takes it back if a run follows).
 * Inside T3's grace (10 minutes) a due run is only late: T3 is about to run it.
 */
export function findMissed(
  task: MissedTask,
  watch: TaskWatch | undefined,
  now: number,
  zone?: string | null,
): Finding | null {
  if (task.enabled !== true || task.blockedByPolicy || task.schedule?.type === "webhook") return null;
  const marker = markerOf(task);
  const sig = scheduleSig(task);
  const remembered = watch?.expected && watch.expected.sig === sig ? watch.expected.slot : null;
  if (marker) {
    if (`${marker}|${task.lastRunAt ?? ""}` === watch?.marker) return null;
    if (marker === "missed" && task.schedule?.type !== "fixed_time") return null;
    if (marker === "skipped" && task.schedule?.type === "once") return null;
    const wrote = stamp(task.updatedAt);
    const slot =
      remembered && (!Number.isFinite(wrote) || stamp(remembered) <= wrote)
        ? remembered
        : Number.isFinite(wrote)
          ? (task.updatedAt as string)
          : null;
    if (!slot) return null;
    const count =
      marker === "missed" && remembered && slot === remembered
        ? slotsBetween(task.schedule, zone, stamp(slot), wrote)
        : 1;
    return { kind: marker, slot, proof: "t3", count };
  }
  if (task.schedule?.type !== "fixed_time" || task.lastRunStatus === "running") return null;
  // The slot T3 announced and has not moved: T3 is not acting on it.
  const slot = expectedSlot(task);
  if (!slot || (remembered && remembered !== slot)) return null;
  if (now - stamp(slot) <= T3_FIXED_TIME_GRACE_MS + STALL_MARGIN_MS) return null;
  const last = stamp(task.lastRunAt);
  return Number.isFinite(last) && last >= stamp(slot) ? null : { kind: "missed", slot, proof: "inferred", count: 1 };
}
