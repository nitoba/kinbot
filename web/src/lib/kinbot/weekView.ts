// The week, full screen (board `IeTvk`): the days in columns and the parts of the day in rows, since a grid of 24 hours would be almost
// empty. What happened is the gateway's own rows (`GET /api/routine-history/week`), never guessed; what is to come is each routine's
// schedule, and the end of a silence going on. A routine that runs through the day is one card a day, with how many of its runs it had.
// Pure: the page hands in the routines, the rows, the time and the zone.
import type { BotPauseView } from "../../../../shared/bot-pause.mts";
import { lastRun, type RoutineEndView } from "../../../../shared/routine-end.mts";
import { slotTimes } from "../../../../shared/routine-run-state.mts";
import { causeKind, type RunCause } from "../../../../shared/routine-triggers.mts";
import { clockText, daysOf, everyShort, instantIn, inText, wall, type RoutineView } from "./routines.ts";
import { parseRunMeta, runKind, type RoutineHistoryRow, type RunKind } from "./runLines.ts";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const pad = (n: number) => String(n).padStart(2, "0");

export const PARTS = ["all", "night", "morning", "afternoon", "evening"] as const;
export type Part = (typeof PARTS)[number];
const partOf = (hour: number): Part =>
  hour < 6 ? "night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";

/** `soon`: a silence going on, that ends then. `nothing`: its check found nothing new, and it didn't spend the plan. */
export type CardState = "ok" | "failed" | "missed" | "nothing" | "running" | "waiting" | "soon" | "planned" | "other";
export type WeekCard = {
  key: string;
  view: RoutineView;
  /** Which day of the week, Monday 0. */
  day: number;
  part: Part;
  at: number;
  /** "7:30", "in 12 min", "5 of 8" (`done` and `of`), "every 3 h". */
  time: string;
  state: CardState;
  /** Through the day: how many runs it had, of how many. */
  done?: number;
  of?: number;
  /** What started it, when it wasn't the clock. */
  cause: RunCause["kind"] | "call" | null;
  /** What happened, newest last; none for one to come. */
  rows: RoutineHistoryRow[];
};
export type WeekDayHead = { day: number; month: number; year: number; weekday: number; today: boolean; past: boolean };
export type WeekSpan = { days: WeekDayHead[]; from: number; to: number };

/** The days of a week, 0 for this one, on the zone's clock. */
export function weekSpan(now: number, zone: string, offset: number): WeekSpan {
  const today = wall(now, zone);
  const monday = today.day - ((today.weekday + 6) % 7) + offset * 7;
  const dates = Array.from({ length: 8 }, (_, index) => new Date(Date.UTC(today.year, today.month, monday + index)));
  const midnight = (date: Date) => instantIn(`${date.toISOString().slice(0, 10)}T00:00`, zone);
  const here = Date.UTC(today.year, today.month, today.day);
  return {
    days: dates.slice(0, 7).map((date) => ({
      day: date.getUTCDate(),
      month: date.getUTCMonth(),
      year: date.getUTCFullYear(),
      weekday: date.getUTCDay(),
      today: date.getTime() === here,
      past: date.getTime() < here,
    })),
    from: midnight(dates[0]!),
    to: midnight(dates[7]!),
  };
}

const STATE: Partial<Record<RunKind, CardState>> = {
  ok: "ok",
  quiet: "ok",
  late: "ok",
  duplicated: "ok",
  "check-failed": "ok",
  failed: "failed",
  missed: "missed",
  "nothing-new": "nothing",
  running: "running",
  starting: "running",
  queued: "running",
  waiting: "waiting",
};
const RANK: CardState[] = ["other", "planned", "nothing", "ok", "soon", "running", "missed", "waiting", "failed"];
const worst = (a: CardState, b: CardState) => (RANK.indexOf(a) >= RANK.indexOf(b) ? a : b);
export const stateOfRow = (row: RoutineHistoryRow): CardState => STATE[runKind(row)] ?? "other";

/** The days of a month, 0 for this one, on the zone's clock; `lead` is how many days of the month before share its first week. */
export function monthSpan(now: number, zone: string, offset: number): WeekSpan & { lead: number; month: Date } {
  const today = wall(now, zone);
  const month = new Date(Date.UTC(today.year, today.month + offset, 1));
  const count = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const here = Date.UTC(today.year, today.month, today.day);
  const at = (day: number) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), day));
  const midnight = (date: Date) => instantIn(`${date.toISOString().slice(0, 10)}T00:00`, zone);
  return {
    month,
    lead: (month.getUTCDay() + 6) % 7,
    days: Array.from({ length: count }, (_, index) => {
      const date = at(index + 1);
      return {
        day: index + 1,
        month: date.getUTCMonth(),
        year: date.getUTCFullYear(),
        weekday: date.getUTCDay(),
        today: date.getTime() === here,
        past: date.getTime() < here,
      };
    }),
    from: midnight(at(1)),
    to: midnight(at(count + 1)),
  };
}

/** The instant a day begins, on the zone's clock. */
export const dayStart = ({ year, month, day }: Pick<WeekDayHead, "year" | "month" | "day">, zone: string) =>
  instantIn(`${new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)}T00:00`, zone);
/** The instant a day ends, on the zone's clock. */
export const dayEnd = ({ year, month, day }: Pick<WeekDayHead, "year" | "month" | "day">, zone: string) =>
  instantIn(`${new Date(Date.UTC(year, month, day + 1)).toISOString().slice(0, 10)}T00:00`, zone);

/** How many weeks from this one a day is, for "See this week". */
export function weekOffset(now: number, zone: string, day: Pick<WeekDayHead, "year" | "month" | "day">): number {
  const today = wall(now, zone);
  const monday = (at: number) => at - ((new Date(at).getUTCDay() + 6) % 7) * DAY;
  return Math.round(
    (monday(Date.UTC(day.year, day.month, day.day)) - monday(Date.UTC(today.year, today.month, today.day))) / (7 * DAY),
  );
}

/** From when a routine will run again, and its last run where it ends. Null: it has none to come. */
export type Plan = { from: number; last: number };

/**
 * How much of a past day is still kept: "none" when the day is from before every routine's record, "some" when it is, whole
 * or in part, for one or more of them (a routine that runs every hour keeps a week of runs). A day like that with nothing in it isn't a day with no runs.
 */
export function keptOf(
  head: WeekDayHead,
  zone: string,
  record: { oldest: number; trimmed: Readonly<Record<string, number>> },
  ids: readonly string[],
): "all" | "some" | "none" {
  if (!head.past) return "all";
  const end = dayEnd(head, zone);
  const gone = ids.filter((id) => (record.trimmed[id] ?? 0) >= end).length;
  if (end <= record.oldest || (gone > 0 && gone === ids.length)) return "none";
  return ids.some((id) => (record.trimmed[id] ?? 0) > dayStart(head, zone)) ? "some" : "all";
}

/** What is to come of a routine: from now; from the end of its bot's pause; and up to its own end. */
export function planOf(
  { task, enabled }: Pick<RoutineView, "task" | "enabled">,
  {
    now,
    zone,
    end,
    pause,
  }: { now: number; zone: string; end?: RoutineEndView; pause?: Pick<BotPauseView, "phase" | "until" | "held"> },
): Plan | null {
  if (task.blockedByPolicy || (end && end.phase !== "on")) return null;
  let from = now;
  if (!enabled) {
    const back = pause?.phase === "paused" && pause.held.includes(task.id) ? Date.parse(pause.until ?? "") : NaN;
    if (!(back > now)) return null;
    from = back;
  }
  if (!end) return { from, last: Infinity };
  const { schedule } = task;
  // While it is paused T3 has no next time for it: the first after the pause.
  const next = enabled
    ? Date.parse(task.nextRunAt ?? "")
    : schedule.type === "fixed_time"
      ? slotTimes(schedule, zone, from, Infinity, 1)?.[0]
      : schedule.type === "interval"
        ? from + schedule.everyMs
        : undefined;
  if (next === undefined || !Number.isFinite(next)) return { from, last: Infinity };
  const last = lastRun(end.rule, end.done, { schedule, nextRunAt: new Date(next).toISOString() }, zone);
  return last ? { from, last: last.at } : null;
}

/** Whether the routine runs several times a day by an interval. */
const allDay = ({ task }: RoutineView) => task.schedule.type === "interval" && task.schedule.everyMs < DAY;

export function weekCards({
  views,
  rows,
  span,
  now,
  zone,
  plan = (view) => (view.enabled && !view.task.blockedByPolicy ? { from: now, last: Infinity } : null),
}: {
  /** What each has still to come (`planOf`). */
  plan?: (view: RoutineView) => Plan | null;
  views: readonly RoutineView[];
  /** Routine id → its runs of the week. */
  rows: Readonly<Record<string, readonly RoutineHistoryRow[] | undefined>>;
  span: WeekSpan;
  now: number;
  zone: string;
}): WeekCard[] {
  const cards: WeekCard[] = [];
  const dayOf = (at: number) => {
    const w = wall(at, zone);
    return span.days.findIndex((d) => d.day === w.day && d.month === w.month && d.year === w.year);
  };
  for (const view of views) {
    const { task } = view;
    const schedule = task.schedule;
    // One Kinbot watches for is called by nobody else.
    const started = view.trigger ? causeKind(view.trigger.trigger) : "call";
    const interval = allDay(view);
    const everyMs = schedule.type === "interval" ? schedule.everyMs : 0;
    const ahead = plan(view);
    const comes = (at: number) => ahead !== null && at > now && at >= ahead.from && at <= ahead.last;
    const add = (at: number, state: CardState, row?: RoutineHistoryRow) => {
      const day = dayOf(at);
      if (day < 0) return;
      const w = wall(at, zone);
      const called = row?.trigger === "webhook" ? (row.meta?.cause?.kind ?? started) : null;
      cards.push({
        key: row ? row.id : `${task.id}:${at}`,
        view,
        day,
        part: partOf(w.hour),
        at,
        time: state === "soon" ? inText(new Date(at).toISOString(), now) : clockText(`${w.hour}:${w.minute}`),
        state,
        cause: state === "soon" ? "quiet" : called,
        rows: row ? [row] : [],
      });
    };
    // That a run was sent says nothing once the run itself is there; that it couldn't be is all there is of it.
    const seen = (rows[task.id] ?? []).filter((row) => row.source !== "dispatch" || row.state === "failed");
    if (interval) {
      const perDay = Math.max(1, Math.round(DAY / everyMs));
      for (const [day, head] of span.days.entries()) {
        const own = seen
          .filter((row) => dayOf(Date.parse(row.at)) === day)
          .toSorted((a, b) => a.at.localeCompare(b.at));
        const start = instantIn(`${head.year}-${pad(head.month + 1)}-${pad(head.day)}T00:00`, zone);
        const going = ahead !== null && !head.past && start + DAY > ahead.from && start <= ahead.last;
        if (!own.length && !going) continue;
        const done = own.filter((row) => stateOfRow(row) === "ok" || stateOfRow(row) === "nothing").length;
        cards.push({
          key: `${task.id}:day:${day}`,
          view,
          day,
          part: "all",
          at: start,
          time: everyShort(everyMs),
          state: own.length ? own.map(stateOfRow).reduce(worst) : "planned",
          ...(own.length ? { done, of: Math.max(perDay, own.length) } : {}),
          cause: null,
          rows: own,
        });
      }
      continue;
    }
    for (const row of seen) add(Date.parse(row.at), stateOfRow(row), row);
    if (!ahead) continue;
    if (view.enabled && view.trigger?.quiet?.state === "counting" && !view.trigger.problem)
      add(Math.max(now, Date.parse(view.trigger.quiet.dueAt)), "soon");
    if (schedule.type === "fixed_time") {
      const [h = 0, m = 0] = schedule.timeOfDay.split(":").map(Number);
      const weekdays = daysOf(schedule);
      for (const head of span.days) {
        if (!weekdays.includes(head.weekday)) continue;
        const at = instantIn(`${head.year}-${pad(head.month + 1)}-${pad(head.day)}T${pad(h)}:${pad(m)}`, zone);
        if (comes(at)) add(at, "planned");
      }
    } else if (schedule.type === "once") {
      const at = Date.parse(schedule.runAt);
      if (comes(at)) add(at, "planned");
    } else if (schedule.type === "interval" && (task.nextRunAt || ahead.from > now)) {
      const next = task.nextRunAt ? Date.parse(task.nextRunAt) : ahead.from + everyMs;
      const first = next + Math.max(0, Math.ceil((Math.max(now + 1, span.from) - next) / everyMs)) * everyMs;
      for (let at = first; at < span.to; at += everyMs) if (comes(at)) add(at, "planned");
    }
  }
  return cards.toSorted((a, b) => a.at - b.at || a.view.title.localeCompare(b.view.title));
}

/** "16 ran · 2 failed · 13 to come": the runs of the week, each of them, and what is still to come. */
export function weekCounts(cards: readonly WeekCard[]) {
  const states = cards.flatMap((card) => card.rows.map(stateOfRow));
  return {
    ran: states.filter((state) => state !== "missed" && state !== "nothing" && state !== "other").length,
    failed: states.filter((state) => state === "failed").length,
    ahead: cards.filter((card) => card.state === "planned" || card.state === "soon").length,
  };
}

/** A day of the month in a few words: how it went, how much of it is done, or how many are to come. */
export type DaySum = { ran: number; worked: number; failed: number; missed: number; ahead: number };
export function daySum(cards: readonly WeekCard[]): DaySum {
  const count = (...states: CardState[]) => cards.filter(({ state }) => states.includes(state)).length;
  const [ahead, missed] = [count("planned", "soon"), count("missed")];
  return {
    ran: cards.length - ahead - missed,
    worked: count("ok", "nothing"),
    failed: count("failed"),
    missed,
    ahead,
  };
}

/** The run a card opens on: what went wrong, else the last. */
export const mainRow = ({ rows }: WeekCard): RoutineHistoryRow | null =>
  rows.findLast((row) => stateOfRow(row) === "failed") ?? rows.at(-1) ?? null;

/** The rows as the gateway sends them, with what the page reads of each. */
export function parseWeek(value: unknown): {
  rows: Record<string, RoutineHistoryRow[]>;
  oldest: number;
  /** A routine with more runs than are kept → its oldest one. */
  trimmed: Record<string, number>;
} {
  const body = (value ?? {}) as { tasks?: unknown; oldest?: unknown; trimmed?: object };
  // An answer that isn't a week is no empty week.
  if (!body.tasks || typeof body.tasks !== "object") throw new Error("not a week");
  const rows: Record<string, RoutineHistoryRow[]> = {};
  for (const [id, own] of Object.entries((body.tasks ?? {}) as Record<string, unknown>))
    if (Array.isArray(own))
      rows[id] = own
        .filter((row): row is RoutineHistoryRow =>
          Boolean(row && typeof row.id === "string" && typeof row.at === "string"),
        )
        .map((row) => ({ ...row, meta: parseRunMeta(row.meta) }));
  const oldest = Date.parse(String(body.oldest ?? ""));
  const trimmed = Object.fromEntries(
    Object.entries(body.trimmed ?? {}).flatMap(([id, at]) => {
      const time = Date.parse(String(at));
      return Number.isFinite(time) ? [[id, time]] : [];
    }),
  );
  return { rows, oldest: Number.isFinite(oldest) ? oldest : 0, trimmed };
}
