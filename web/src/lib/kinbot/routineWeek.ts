// The week strip on the Routines page ("30 · Routines": "Esta semana"). Each routine sits on the day it runs, at its
// time, in its bot's colour; the days that have passed show what worked and what failed. Nothing here is guessed:
//   - a day that has passed (and today up to now) shows the runs the gateway observed, the same dots a row carries,
//     so only the last runs it kept are known; an older day with no dot is empty, not "nothing ran";
//   - a time still to come shows the schedule: a fixed time on its days, a one-time run, an interval from its next run;
//   - a webhook has no time to come, so only the calls that already happened are on the strip;
//   - a routine that runs through the day is one chip a day. Only the last runs are known, so a day with no failure among
//     them says that it ran, never that all of the day went well.
// Pure: the page hands in the views, the health the gateway reported, the time and the zone.
import type { HealthDot } from "./routineHealth.ts";
import { clockText, daysOf, everyShort, everyText, instantIn, wall, type RoutineView } from "./routines.ts";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const pad = (n: number) => String(n).padStart(2, "0");

/** How a chip reads: a run that happened (ok, failed, missed), one going on (running, or waiting on the person), some of a
 * day's runs seen (ran), the next one coming, or a time still ahead. */
export type WeekState = "ok" | "quiet" | "ran" | "failed" | "missed" | "running" | "waiting" | "next" | "planned";

export type WeekEntry = {
  key: string;
  taskId: string;
  bot: RoutineView["bot"];
  /** "7:30", or "Every 3 h" for a routine that runs through the day. */
  time: string;
  /** The same, for a screen reader: "Every 3 hours". */
  timeText: string;
  /** When it is, for sorting; a routine that runs through the day is first. */
  at: number;
  state: WeekState;
  interval: boolean;
};

export type WeekDay = {
  /** 0 is Monday. */
  index: number;
  /** Sunday = 0. */
  weekday: number;
  day: number;
  month: number;
  year: number;
  today: boolean;
  past: boolean;
  entries: WeekEntry[];
};

export type Week = { days: WeekDay[]; from: { day: number; month: number }; to: { day: number; month: number } };

const worse = (a: WeekState, b: WeekState): WeekState => {
  const rank: Record<WeekState, number> = {
    waiting: 7,
    failed: 6,
    missed: 5,
    running: 4,
    next: 3,
    ok: 2,
    quiet: 2,
    ran: 2,
    planned: 0,
  };
  return rank[a] >= rank[b] ? a : b;
};

const STATE_OF: Partial<Record<HealthDot["state"], WeekState>> = {
  ok: "ok",
  duplicated: "ok",
  quiet: "quiet",
  failed: "failed",
  missed: "missed",
  running: "running",
};

/** Whether a routine runs by itself, and when T3 says it runs next. */
const planned = (view: RoutineView) => view.task.enabled && !view.task.blockedByPolicy;
const nextOf = (view: RoutineView) => (view.task.nextRunAt ? Date.parse(view.task.nextRunAt) : NaN);

export function buildWeek({
  views,
  dots,
  now,
  zone,
}: {
  views: readonly RoutineView[];
  /** Task id → its last runs, oldest first (the health store's). */
  dots: Readonly<Record<string, readonly HealthDot[] | undefined>>;
  now: number;
  zone: string;
}): Week {
  const today = wall(now, zone);
  const mondayOffset = (today.weekday + 6) % 7;
  const days: WeekDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(today.year, today.month, today.day - mondayOffset + index));
    return {
      index,
      weekday: date.getUTCDay(),
      day: date.getUTCDate(),
      month: date.getUTCMonth(),
      year: date.getUTCFullYear(),
      today: index === mondayOffset,
      past: index < mondayOffset,
      entries: [],
    };
  });
  const stampOf = (d: WeekDay, time: string) => {
    const date = new Date(Date.UTC(today.year, today.month, today.day - mondayOffset + d.index));
    return `${date.toISOString().slice(0, 10)}T${time}`;
  };
  const dayOf = (ms: number) => {
    const w = wall(ms, zone);
    return days.find((d) => d.day === w.day && d.month === w.month && d.year === w.year);
  };
  const weekEnd = instantIn(stampOf(days[6], "23:59"), zone);
  // One run is next, of all of them: the mark says which.
  const soonest = views
    .filter((view) => planned(view) && nextOf(view) > now)
    .reduce<RoutineView | null>((best, view) => (best && nextOf(best) <= nextOf(view) ? best : view), null);

  for (const view of views) {
    const { task, bot } = view;
    const interval = task.schedule.type === "interval" && task.schedule.everyMs < DAY;
    const everyMs = task.schedule.type === "interval" ? task.schedule.everyMs : 0;
    const add = (d: WeekDay, at: number, state: WeekState, key: string) => {
      if (interval) {
        // A routine that runs through the day is one chip a day: the worst of what happened that day.
        const found = d.entries.find((entry) => entry.taskId === task.id);
        if (found) {
          found.state = worse(found.state, state);
          return;
        }
        d.entries.push({
          key: `${task.id}:${d.index}`,
          taskId: task.id,
          bot,
          time: everyShort(everyMs),
          timeText: everyText(everyMs),
          at: d.index,
          state,
          interval,
        });
        return;
      }
      const w = wall(at, zone);
      const time = clockText(`${w.hour}:${w.minute}`);
      d.entries.push({
        key,
        taskId: task.id,
        bot,
        time,
        timeText: time,
        at,
        state,
        interval,
      });
    };

    // What happened: the runs the gateway kept.
    for (const dot of dots[task.id] ?? []) {
      const at = Date.parse(dot.at);
      const seen = STATE_OF[dot.state];
      const state =
        seen === "running" && view.status === "needs-you"
          ? "waiting" // the run goes on, but it is the person it waits for
          : interval && (seen === "ok" || seen === "quiet")
            ? "ran"
            : seen;
      const d = Number.isFinite(at) && at <= now ? dayOf(at) : undefined;
      if (d && state) add(d, at, state, `${task.id}:${dot.id}`);
    }

    // What is still to come: only a routine that is on.
    if (!planned(view)) continue;
    const nextAt = nextOf(view);
    const mark = (at: number): WeekState => (view === soonest && Math.abs(at - nextAt) < MIN ? "next" : "planned");
    const s = task.schedule;
    if (s.type === "fixed_time") {
      const [h = 0, m = 0] = s.timeOfDay.split(":").map(Number);
      const weekdays = daysOf(s);
      for (const d of days) {
        if (!weekdays.includes(d.weekday)) continue;
        const at = instantIn(stampOf(d, `${pad(h)}:${pad(m)}`), zone);
        if (at > now) add(d, at, mark(at), `${task.id}:${d.index}:plan`);
      }
    } else if (s.type === "once") {
      const at = Date.parse(s.runAt);
      const d = Number.isFinite(at) && at > now ? dayOf(at) : undefined;
      if (d) add(d, at, mark(at), `${task.id}:once`);
    } else if (s.type === "interval") {
      if (!Number.isFinite(nextAt) || !(everyMs > 0)) continue;
      // The first run from a moment on, counting from the next one T3 has planned.
      const from = (ms: number) => nextAt + Math.max(0, Math.ceil((ms - nextAt) / everyMs)) * everyMs;
      if (interval) {
        for (const d of days) {
          const start = Math.max(now + 1, instantIn(stampOf(d, "00:00"), zone));
          const at = from(start);
          if (at <= instantIn(stampOf(d, "23:59"), zone) + MIN - 1) add(d, at, mark(at), `${task.id}:${d.index}:plan`);
        }
      } else {
        for (let at = from(now + 1); at <= weekEnd; at += everyMs) {
          const d = dayOf(at);
          if (d) add(d, at, mark(at), `${task.id}:${at}`);
        }
      }
    }
  }
  for (const d of days) d.entries.sort((a, b) => a.at - b.at || a.taskId.localeCompare(b.taskId));
  return { days, from: { day: days[0].day, month: days[0].month }, to: { day: days[6].day, month: days[6].month } };
}
