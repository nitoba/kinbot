// The week, full screen (board `IeTvk`): the days in columns and the parts of the day in rows, since a grid of 24 hours would be almost
// empty. What happened is the gateway's own rows (`GET /api/routine-history/week`), never guessed; what is to come is each routine's
// schedule, and the end of a silence going on. A routine that runs through the day is one card a day, with how many of its runs it had.
// Pure: the page hands in the routines, the rows, the time and the zone.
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

/** Whether the routine runs several times a day by an interval. */
const allDay = ({ task }: RoutineView) => task.schedule.type === "interval" && task.schedule.everyMs < DAY;

export function weekCards({
  views,
  rows,
  span,
  now,
  zone,
}: {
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
        const ahead = !head.past && view.enabled && !task.blockedByPolicy;
        if (!own.length && !ahead) continue;
        const done = own.filter((row) => stateOfRow(row) === "ok" || stateOfRow(row) === "nothing").length;
        cards.push({
          key: `${task.id}:day:${day}`,
          view,
          day,
          part: "all",
          at: span.from + day * DAY,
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
    if (!view.enabled || task.blockedByPolicy) continue;
    if (view.trigger?.quiet?.state === "counting" && !view.trigger.problem)
      add(Math.max(now, Date.parse(view.trigger.quiet.dueAt)), "soon");
    if (schedule.type === "fixed_time") {
      const [h = 0, m = 0] = schedule.timeOfDay.split(":").map(Number);
      const weekdays = daysOf(schedule);
      for (const head of span.days) {
        if (!weekdays.includes(head.weekday)) continue;
        const at = instantIn(`${head.year}-${pad(head.month + 1)}-${pad(head.day)}T${pad(h)}:${pad(m)}`, zone);
        if (at > now) add(at, "planned");
      }
    } else if (schedule.type === "once") {
      const at = Date.parse(schedule.runAt);
      if (at > now) add(at, "planned");
    } else if (schedule.type === "interval" && task.nextRunAt) {
      const next = Date.parse(task.nextRunAt);
      const first = next + Math.max(0, Math.ceil((Math.max(now + 1, span.from) - next) / everyMs)) * everyMs;
      for (let at = first; at < span.to; at += everyMs) add(at, "planned");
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

/** The run a card opens on: what went wrong, else the last. */
export const mainRow = ({ rows }: WeekCard): RoutineHistoryRow | null =>
  rows.findLast((row) => stateOfRow(row) === "failed") ?? rows.at(-1) ?? null;

/** The rows as the gateway sends them, with what the page reads of each. */
export function parseWeek(value: unknown): { rows: Record<string, RoutineHistoryRow[]>; oldest: number } {
  const body = (value ?? {}) as { tasks?: unknown; oldest?: unknown };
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
  return { rows, oldest: Number.isFinite(oldest) ? oldest : 0 };
}
