// The Routines page (delivery 7; "06 · Routines" in docs/design). Every scheduled routine of every bot, grouped by
// how often it runs, with its state at a glance. This file is the data shape and nothing else: a typed `RoutineView`
// built by pure functions from T3's tasks, the bots, the Work overview's rows and the gateway's observed runs. A
// routine's `status` is a small state machine (`statusOf`). It reads the same sources the Work board and the Needs you
// page read (`needsItems`), so the three agree. Nothing here touches the store or the clock; the page hands both in.
import type { RoutineAuthorView } from "../../../../shared/routine-authors.mts";
import {
  routineOwner,
  routinePlace,
  type RoutinePlace,
  type RoutineRecord,
  type RoutineRunRef,
} from "../routineAlerts.ts";
import { markerOf } from "../../../../shared/routine-run-state.mts";
import { getLocale, t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import type { Bot, ScheduledTask } from "../types.ts";
import type { WorkRow } from "../workOverview.ts";
import { labels } from "./labels.ts";
import { FAILED_WINDOW, needsItems } from "./needsYou.ts";
import { clockText } from "./clockText.ts";
import { startedByKinbot, type TriggerView } from "../../../../shared/routine-triggers.mts";
import { problemText, triggerWhen } from "./triggerWords.ts";

export { clockText };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ---- Status ----

/**
 * Where a routine stands. `blocked` is T3 refusing to run it at all (an administrator's policy); `missed` is its time having
 * passed with nothing run, which the gateway found from T3's timestamps (#58).
 */
export type RoutineStatus = "needs-you" | "running" | "failed" | "missed" | "blocked" | "paused" | "on-schedule";

export const STATUS_LABEL = labels(
  ["on-schedule", "running", "failed", "missed", "needs-you", "paused", "blocked"] as const,
  (status) => `routines.status.${status}`,
);

// ---- Time, written the way the design writes it ----

/** English weekday names, what `Intl` says in en-US: they only read an instant's weekday. What a person reads is `weekdayName`. */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** A weekday's short name in the person's language, Sunday = 0: "Mon", "seg". */
export const weekdayName = (day: number) => t(`routines.weekday.${day}` as MessageKey);
const weekdayLong = (day: number) => t(`routines.weekdayLong.${day}` as MessageKey);
export const monthName = (month: number) => t(`routines.month.${month}` as MessageKey);
/** A list read aloud: "Thu 10 · Fri 11 · Sat 12" in English, "qui 10, sex 11 e sáb 12" in Portuguese. */
export function listText(items: readonly string[]) {
  if (items.length < 2) return items.join("");
  const separator = t("routines.list.separator");
  const last = t("routines.list.last");
  return `${items.slice(0, -1).join(separator)}${last}${items[items.length - 1]}`;
}
/** The first letter in capitals, for a phrase that starts a line ("dias úteis às 7:30" → "Dias úteis às 7:30"). */
export const upperFirst = (text: string) => text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);
/** The order the day toggles run in: Monday first. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

type Wall = { day: number; month: number; year: number; weekday: number; hour: number; minute: number };

/** One formatter a zone: making one is slow, and a week of routines asks for many wall clocks. */
const WALL_FORMAT = new Map<string, Intl.DateTimeFormat>();

/** The wall clock of an instant in a zone. */
export function wall(ms: number, zone: string): Wall {
  let formatter = WALL_FORMAT.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
    WALL_FORMAT.set(zone, formatter);
  }
  const part = Object.fromEntries(formatter.formatToParts(ms).map((p) => [p.type, p.value]));
  return {
    day: Number(part.day),
    month: Number(part.month) - 1,
    year: Number(part.year),
    weekday: WEEKDAYS.indexOf(part.weekday as (typeof WEEKDAYS)[number]),
    hour: Number(part.hour) % 24,
    minute: Number(part.minute),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-07T08:30": the wall clock of an instant in a zone, as a date-and-time field holds it. */
export function stampIn(ms: number, zone: string) {
  const w = wall(ms, zone);
  return `${w.year}-${pad(w.month + 1)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** A stamp read as if the zone kept UTC, and the zone's offset at an instant: the two halves of every conversion. */
function stampParts(stamp: string, zone: string) {
  const m = STAMP.exec(stamp);
  if (!m) return null;
  const offset = (ms: number) => {
    const w = wall(ms, zone);
    return Date.UTC(w.year, w.month, w.day, w.hour, w.minute) - Math.floor(ms / MIN) * MIN;
  };
  return { asUtc: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), offset };
}

/**
 * Every instant a wall-clock stamp names in a zone, earliest first: one on most nights, none when the clocks jump past
 * it (2:30 AM on a spring-forward night), two when they fall back over it. Takes one clock change a day at most.
 */
export function instantsOf(stamp: string, zone: string): number[] {
  const parts = stampParts(stamp, zone);
  if (!parts) return [];
  const { asUtc, offset } = parts;
  const candidates = new Set([asUtc - offset(asUtc - DAY), asUtc - offset(asUtc + DAY)]);
  return [...candidates].filter((at) => stampIn(at, zone) === stamp).toSorted((a, b) => a - b);
}

/**
 * The instant a wall-clock stamp ("2026-12-07T08:30") names in a zone; NaN when it isn't one. A repeated time is its
 * first; a skipped one reads on the clock before the jump (2:30 AM EST, which the zone calls 3:30 AM EDT).
 */
export function instantIn(stamp: string, zone: string) {
  const parts = stampParts(stamp, zone);
  if (!parts) return NaN;
  return instantsOf(stamp, zone)[0] ?? parts.asUtc - parts.offset(parts.asUtc - DAY);
}

/** "EDT", or "GMT+2" where the zone has no short name in English: which side of a clock change an instant is on. */
export function zoneAbbreviation(ms: number, zone: string) {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(ms)
      .find((part) => part.type === "timeZoneName")?.value ?? zone
  );
}

/** "Mar 8" from a stamp's date, written without asking a zone. */
export function stampDateText(stamp: string) {
  const m = STAMP.exec(stamp);
  return m ? t("routines.date", { month: monthName(+m[2] - 1), day: +m[3] }) : "";
}

/** "America/Fortaleza (GMT-3)": a zone as a person can tell it apart. */
export function zoneText(zone: string, now: number) {
  const offset =
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  return `${zone.replaceAll("_", " ")}${offset ? ` (${offset})` : ""}`;
}

/**
 * The zone a routine's time reads in: the T3 server's, the clock fixed-time routines run on. An older T3 that doesn't
 * say its zone, or names one this browser doesn't know, leaves the person's own.
 */
export function routineZone(server: string | null | undefined, own: string) {
  if (!server) return own;
  try {
    stampIn(0, server);
    return server;
  } catch {
    return own;
  }
}

/** The zone, named, when its clock reads differently from the person's own; two names for one clock are no news. */
export function zoneNote(zone: string, own: string, now: number) {
  return stampIn(now, zone) === stampIn(now, own) ? null : zoneText(zone, now);
}

const dayNumber = (w: Wall) => Math.round(Date.UTC(w.year, w.month, w.day) / DAY);
const wallClock = (w: Wall) => clockText(`${w.hour}:${w.minute}`);
export const dateText = (w: Wall) => t("routines.date", { month: monthName(w.month), day: w.day });

/** "Mon Dec 7" ("seg 7" in Portuguese, where the week's strip names the month once): the day of an instant in a zone. */
export function dayText(ms: number, zone: string) {
  const w = wall(ms, zone);
  return t("routines.dayText", { weekday: weekdayName(w.weekday), month: monthName(w.month), day: w.day });
}

/** "Tomorrow 7:30 AM", "Mon 7:30 AM", "Jan 5 7:30 AM": when it runs next. */
export function nextText(iso: string, now: number, zone: string) {
  const at = wall(Date.parse(iso), zone);
  const apart = dayNumber(at) - dayNumber(wall(now, zone));
  const day =
    apart === 0
      ? t("routines.today")
      : apart === 1
        ? t("routines.tomorrow")
        : apart > 1 && apart < 7
          ? weekdayName(at.weekday)
          : dateText(at);
  return t("routines.dayAt", { day, time: wallClock(at) });
}

/** "tomorrow at 3:15 AM", "Mon at 7:30 AM": the same, inside a sentence. */
export function nextWords(iso: string, now: number, zone: string) {
  const at = wall(Date.parse(iso), zone);
  const apart = dayNumber(at) - dayNumber(wall(now, zone));
  const day =
    apart === 0
      ? t("routines.todayLower")
      : apart === 1
        ? t("routines.tomorrowLower")
        : apart > 1 && apart < 7
          ? weekdayName(at.weekday)
          : dateText(at);
  return t("routines.app.sinceAt", { day, time: wallClock(at) });
}

/** "3:15 AM" today, "Yesterday 3:15 AM", else "Dec 5 3:15 AM": when it happened. */
export function pastText(iso: string, now: number, zone: string) {
  const at = wall(Date.parse(iso), zone);
  const apart = dayNumber(at) - dayNumber(wall(now, zone));
  return apart === 0
    ? wallClock(at)
    : t("routines.dayAt", { day: apart === -1 ? t("routines.yesterday") : dateText(at), time: wallClock(at) });
}

/** "today", "yesterday", "Mon" within the week, else "Dec 5": the day something happened, in few letters. */
export function pastDayText(iso: string, now: number, zone: string) {
  const at = wall(Date.parse(iso), zone);
  const apart = dayNumber(wall(now, zone)) - dayNumber(at);
  if (apart === 0) return t("routines.todayLower");
  if (apart === 1) return t("routines.yesterdayLower");
  return apart > 1 && apart < 7 ? weekdayName(at.weekday) : dateText(at);
}

/** "40 s ago", "3 min ago", "2 h ago", "4 d ago". */
export function agoText(iso: string, now: number) {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < MIN) return t("routines.agoSec", { n: Math.max(1, Math.round(ms / 1000)) });
  if (ms < HOUR) return t("routines.agoMin", { n: Math.round(ms / MIN) });
  if (ms < DAY) return t("routines.agoH", { n: Math.round(ms / HOUR) });
  return t("routines.agoD", { n: Math.round(ms / DAY) });
}

/** "in 38 min", "in 3 h", "in 2 days": how far off a moment is. */
export function inText(iso: string, now: number) {
  const ms = Math.max(0, Date.parse(iso) - now);
  if (ms < MIN) return t("routines.inUnderMin");
  if (ms < HOUR) return t("routines.inMin", { n: Math.round(ms / MIN) });
  if (ms < DAY) return t("routines.inH", { n: Math.round(ms / HOUR) });
  return t("routines.inD", { count: Math.round(ms / DAY) });
}

// ---- What the schedule says ----

type Schedule = ScheduledTask["schedule"];
const WEEKDAY_SET = [1, 2, 3, 4, 5];

/** The weekdays a fixed-time routine runs on, Sunday = 0. Every day when none are named. */
export function daysOf(schedule: Extract<Schedule, { type: "fixed_time" }>) {
  const days = [...new Set(schedule.weekdays ?? [])].toSorted((a, b) => a - b);
  return days.length === 0 || days.length === 7 ? [0, 1, 2, 3, 4, 5, 6] : days;
}

function daysText(days: readonly number[]) {
  if (days.length === 7) return t("routines.days.every");
  if (days.length === WEEKDAY_SET.length && WEEKDAY_SET.every((d) => days.includes(d)))
    return t("routines.days.weekdays");
  if (days.length === 2 && days.includes(0) && days.includes(6)) return t("routines.days.weekends");
  if (days.length === 1) return weekdayLong(days[0]);
  // Monday first: three or more days in a row read as a range ("Tue–Thu").
  const ordered = WEEK_ORDER.filter((d) => days.includes(d));
  const start = WEEK_ORDER.indexOf(ordered[0]);
  const run = ordered.every((d, i) => WEEK_ORDER[start + i] === d);
  return run && ordered.length >= 3
    ? `${weekdayName(ordered[0])}–${weekdayName(ordered[ordered.length - 1])}`
    : ordered.map((d) => weekdayName(d)).join(", ");
}

/** "Every 3 h", "Every min": the same on a chip of the week, where there is little room. */
export function everyShort(everyMs: number) {
  if (everyMs % HOUR === 0) return t("routines.everyShort.hour", { count: everyMs / HOUR });
  return everyMs % MIN === 0 ? t("routines.everyShort.minute", { count: everyMs / MIN }) : everyText(everyMs);
}

/** "Every 3 hours", "Every minute". */
export function everyText(everyMs: number) {
  for (const [ms, unit] of [
    [DAY, "day"],
    [HOUR, "hour"],
    [MIN, "minute"],
  ] as const) {
    if (everyMs % ms === 0) return t(`routines.every.${unit}` as MessageKey, { count: everyMs / ms });
  }
  return everyMs % 1000 === 0
    ? t("routines.every.seconds", { count: everyMs / 1000 })
    : t("routines.every.ms", { n: everyMs });
}

/** "Weekdays at 7:30 AM", "Every 3 hours", "Once · Dec 7 8:30 AM", "Webhook". */
export function whenText(schedule: Schedule, zone: string) {
  switch (schedule.type) {
    case "fixed_time":
      return t("routines.whenAt", { days: daysText(daysOf(schedule)), time: clockText(schedule.timeOfDay) });
    case "interval":
      return everyText(schedule.everyMs);
    case "once": {
      const at = Date.parse(schedule.runAt);
      if (Number.isNaN(at)) return t("routines.once");
      const w = wall(at, zone);
      return t("routines.onceAt", { date: dateText(w), time: wallClock(w) });
    }
    case "webhook":
      // Kinbot starts it, and what it watches isn't known here (yet, or any more): never another program.
      return t(startedByKinbot(schedule) ? "routines.when.event.any" : "routines.webhook");
  }
}

// ---- Groups: how often it runs ----

export type RoutineGroupId = "daily" | "weekly" | "events" | "once";

export const GROUP_LABEL = labels(["daily", "weekly", "events", "once"] as const, (group) => `routines.group.${group}`);
export const GROUP_ORDER: readonly RoutineGroupId[] = ["daily", "weekly", "events", "once"];

/**
 * A routine that runs on most days of the week, or at least once a day, is Daily. One that runs on fewer days (or
 * less often than a day) is Weekly and monthly. A webhook is On events and a single run is One time.
 */
export function groupOf(schedule: Schedule): RoutineGroupId {
  switch (schedule.type) {
    case "webhook":
      return "events";
    case "once":
      return "once";
    case "interval":
      return schedule.everyMs <= DAY ? "daily" : "weekly";
    case "fixed_time":
      return daysOf(schedule).length >= 5 ? "daily" : "weekly";
  }
}

// ---- The view ----

export type RoutineView = {
  /** The task's id. */
  id: string;
  task: ScheduledTask;
  bot: Bot;
  title: string;
  group: RoutineGroupId;
  /** "Weekdays at 7:30 AM". */
  when: string;
  status: RoutineStatus;
  /** What the right-hand column says: when it runs next, since when it runs, why it failed. */
  next: string;
  enabled: boolean;
  /** Where its runs answer, as T3 binds it. */
  place: RoutinePlace;
  /** The conversation of the run that matters now (running, waiting or failed), when it is known. */
  threadId: string | null;
  /** Why it failed, or what blocks it, in the words T3 or the run gave. */
  reason: string | null;
  /** What a waiting run asks for. */
  ask: "approval" | "question" | null;
  /** "Ran 42 times · last today 7:30 AM". */
  ran: string;
  /** (custom roles) The person it runs for, and why it is paused for them; absent when it is the server owner's. */
  author?: RoutineAuthorView;
  /** What Kinbot watches to start it; absent when the clock or another program does. */
  trigger?: TriggerView;
  /** Kinbot starts it, and doesn't know any more what it watched. */
  lost?: true;
  /** When it runs next, when that is known: T3's time, or the end of a silence going on. */
  nextAt: string | null;
};

export type RoutineInputs = {
  tasks: readonly ScheduledTask[];
  bots: readonly Bot[];
  records: Record<string, RoutineRecord>;
  /** The Work overview's rows. */
  rows: readonly WorkRow[];
  /** Task id → the conversation of the run we can prove is its own (see `runThreadOf`). */
  runThreads: Readonly<Record<string, string>>;
  now: number;
  /** The zone the person reads clocks in. */
  zone: string;
  /** Task id → the time of its missed run that nobody has answered (routineHealth.ts); absent when none. */
  missed?: Readonly<Record<string, { at: string; count: number } | null | undefined>>;
  /** (#296) Task id → the run's time its check held: T3 has it off for that minute, and it is on. */
  held?: Readonly<Record<string, string>>;
  /** (custom roles) Task id → whose it is, when it isn't the server owner's. */
  authors?: Readonly<Record<string, RoutineAuthorView>>;
  /** Task id → what Kinbot watches for it. */
  triggers?: Readonly<Record<string, TriggerView>>;
  /** Whether those were read: only then is one missing from them lost. */
  triggersRead?: boolean;
};

/** What is in the way only for now: Kinbot looks again by itself. */
const PASSING = new Set(["unreadable", "look-failed", "limit"]);

/** What the right-hand column says of a routine Kinbot starts: when the silence ends, what is in the way, or when it last ran. */
function triggerNext(trigger: TriggerView, task: ScheduledTask, now: number): string {
  if (trigger.problem) return problemText(trigger.problem);
  if (trigger.quiet?.state === "counting") return inText(trigger.quiet.dueAt, now);
  return task.lastRunAt ? agoText(task.lastRunAt, now) : t("routines.next.watching");
}

/**
 * The conversation a routine's current run is in: the one the gateway observed for it, when that is still the
 * conversation's latest run (a manual turn there has its own run id), else the routine's own conversation. A routine
 * that shares the bot's chat has none until a run is observed, so a chat approval is never taken for its.
 */
export function runThreadOf({
  task,
  bot,
  run,
  stale,
  latestRunId,
}: {
  task: Pick<ScheduledTask, "threadId" | "threadMode">;
  bot: Pick<Bot, "mainThreadId">;
  run: RoutineRunRef | undefined;
  stale: boolean;
  latestRunId: (threadId: string) => string | null | undefined;
}): string | null {
  if (run?.runId && !stale && latestRunId(run.threadId) === run.runId) return run.threadId;
  return task.threadId && routinePlace(task, bot) === "own" ? task.threadId : null;
}

/** The first line of what a run said, capitalised, so "disk full" reads "Disk full". */
function reasonText(text: string | null | undefined) {
  const line =
    (text ?? "")
      .split("\n")
      .find((candidate) => candidate.trim())
      ?.trim() ?? "";
  if (!line) return null;
  const short = line.length > 60 ? `${line.slice(0, 59)}…` : line;
  return short[0].toUpperCase() + short.slice(1);
}

/** The rows that belong to a routine: the ones T3 labelled with its id, and the ones in its run's conversation. */
function rowsOf(task: ScheduledTask, threadId: string | null, rows: readonly WorkRow[]) {
  return rows.filter((row) => row.facts?.taskId === task.id || (threadId !== null && row.id === threadId));
}

type Standing = Pick<RoutineView, "status" | "next" | "threadId" | "reason" | "ask">;

/**
 * The state machine. A routine is, in this order: blocked (T3 won't run it), waiting on you (a run asks for an
 * approval or an answer), running, failed, paused, or on schedule.
 *
 * Waiting and failed are `needsItems()`' own meaning: the Needs you page, the Work board's column and the sidebar
 * counts read that one function, so this page cannot say Failed for something they don't. Only the routine's newest
 * run counts for a failure: a later run that finished undoes it. A run T3 couldn't start has no conversation, so
 * the task's own record of it stands in, for as long as a failure stays recent. A time that passed with nothing run
 * (`missed`) is next: an enabled routine says so instead of "On schedule" with a time already gone.
 */
export function statusOf(
  task: ScheduledTask,
  mine: readonly WorkRow[],
  threadId: string | null,
  now: number,
  zone: string,
  missed: { at: string; count: number } | null = null,
): Standing {
  const items = needsItems(mine, now);
  const waiting = items.find((item) => item.kind !== "failed");
  const newest = mine.toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0];
  const failedRow =
    newest && newest.group === "done"
      ? items.find((item) => item.id === newest.id && item.kind === "failed")
      : undefined;
  const lastRunAt = task.lastRunAt ? Date.parse(task.lastRunAt) : NaN;
  // T3 writes "failed" on a task when it passes a slot over (missed, or the previous run held): that is the Missed state
  // below, not a run that couldn't start.
  const notStarted =
    task.lastRunStatus === "failed" &&
    !markerOf(task) &&
    lastRunAt >= now - FAILED_WINDOW &&
    (!newest || (newest.at ?? "") <= (task.lastRunAt ?? ""));
  const run = mine.find((row) => row.group === "working");

  if (task.blockedByPolicy)
    return { status: "blocked", next: t("routines.next.blocked"), threadId, reason: task.blockedByPolicy, ask: null };
  if (waiting) {
    const ask = waiting.kind;
    return {
      status: "needs-you",
      next: ask === "approval" ? t("routines.next.approval") : t("routines.next.answer"),
      threadId: waiting.id,
      reason: null,
      ask: ask === "approval" ? "approval" : "question",
    };
  }
  if (run) {
    const started = run.facts?.startedAt ?? run.at;
    return {
      status: "running",
      next: started ? t("routines.next.started", { ago: agoText(started, now) }) : t("routines.next.inProgress"),
      threadId: run.id,
      reason: null,
      ask: null,
    };
  }
  if (failedRow || notStarted) {
    const reason = reasonText(failedRow ? newest?.facts?.error : task.lastRunError) ?? reasonText(task.lastRunError);
    const at = failedRow ? newest?.at : task.lastRunAt;
    return {
      status: "failed",
      next: `${reason ?? t("routines.next.failed")}${at ? ` · ${pastText(at, now, zone)}` : ""}`,
      threadId: failedRow ? failedRow.id : threadId,
      reason,
      ask: null,
    };
  }
  if (missed && task.enabled)
    return {
      status: "missed",
      next: `${missed.count > 1 ? t("routines.next.missedMany", { count: missed.count }) : t("routines.next.missed")} · ${pastText(missed.at, now, zone)}`,
      threadId,
      reason: null,
      ask: null,
    };
  if (!task.enabled) {
    return {
      status: "paused",
      next: task.lastRunAt
        ? t("routines.next.pausedLast", { at: pastText(task.lastRunAt, now, zone) })
        : t("routines.next.paused"),
      threadId,
      reason: null,
      ask: null,
    };
  }
  const next =
    task.schedule.type === "webhook"
      ? t("routines.next.whenCalled")
      : task.nextRunAt
        ? nextText(task.nextRunAt, now, zone)
        : task.runCount
          ? t("routines.next.ran", { at: pastText(task.lastRunAt ?? "", now, zone) })
          : t("routines.next.none");
  return { status: "on-schedule", next, threadId, reason: null, ask: null };
}

/** "Ran 42 times · last today 7:30 AM". */
export function ranText(task: Pick<ScheduledTask, "runCount" | "lastRunAt">, now: number, zone: string) {
  const count = task.runCount ?? 0;
  if (!count) return t("routines.ran.never");
  const times = t("routines.ran.times", { count });
  if (!task.lastRunAt) return times;
  const at = wall(Date.parse(task.lastRunAt), zone);
  const apart = dayNumber(at) - dayNumber(wall(now, zone));
  const day = apart === 0 ? t("routines.todayLower") : apart === -1 ? t("routines.yesterdayLower") : dateText(at);
  return t("routines.ran.last", { times, day, time: wallClock(at) });
}

const byNext = (a: RoutineView, b: RoutineView) => {
  // Live ones first by their next run, a routine with nothing scheduled after them, paused ones last.
  const rank = (view: RoutineView) => (view.enabled ? (view.nextAt ? 0 : 1) : 2);
  return (
    rank(a) - rank(b) ||
    (a.nextAt ?? "").localeCompare(b.nextAt ?? "") ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)
  );
};

/** One view per routine a bot owns. A routine in a shared project that no link resolves has no bot: it is counted, not drawn. */
export function routineViews({
  tasks,
  bots,
  records,
  rows,
  runThreads,
  now,
  zone,
  missed = {},
  held = {},
  authors = {},
  triggers = {},
  triggersRead = false,
}: RoutineInputs) {
  const views: RoutineView[] = [];
  let unlinked = 0;
  for (const t3Task of tasks) {
    // Held by its check: on, with nothing to run this time (its next time comes back with T3's next snapshot).
    const task = held[t3Task.id] && !t3Task.enabled ? { ...t3Task, enabled: true } : t3Task;
    const owner = routineOwner(task, [...bots], records);
    if (owner.kind !== "bot") {
      if (owner.kind === "ambiguous") unlinked += 1;
      continue;
    }
    const place = routinePlace(task, owner.bot);
    const threadId = runThreads[task.id] ?? null;
    const found = statusOf(task, rowsOf(task, threadId, rows), threadId, now, zone, missed[task.id] ?? null);
    const author = authors[task.id];
    const trigger = task.schedule.type === "webhook" ? triggers[task.id] : undefined;
    const lost = triggersRead && !trigger && startedByKinbot(task.schedule);
    const standing: Standing = author?.paused
      ? {
          ...found,
          status: "paused",
          next: t("routines.next.pausedAccess", { name: author.name }),
          reason: null,
          ask: null,
        }
      : task !== t3Task && found.status === "on-schedule"
        ? { ...found, next: t("routines.next.nothingNew") }
        : lost && found.status === "on-schedule"
          ? { ...found, status: "blocked", next: t("routines.trigger.short.lost") }
          : trigger && found.status === "on-schedule"
            ? {
                ...found,
                status: trigger.problem && !PASSING.has(trigger.problem.why) ? "blocked" : found.status,
                next: triggerNext(trigger, task, now),
              }
            : found;
    const counting = trigger?.quiet?.state === "counting" && !trigger.problem ? trigger.quiet.dueAt : null;
    views.push({
      id: task.id,
      task,
      bot: owner.bot,
      title: task.title,
      group: groupOf(task.schedule),
      when: trigger ? triggerWhen(trigger, owner.bot.name) : whenText(task.schedule, zone),
      nextAt: counting ?? task.nextRunAt ?? null,
      ...(trigger ? { trigger } : {}),
      ...(lost ? { lost: true as const } : {}),
      enabled: task.enabled && !author?.paused,
      place,
      ran: ranText(task, now, zone),
      ...(author ? { author } : {}),
      ...standing,
    });
  }
  return { views: views.toSorted(byNext), unlinked };
}

export type RoutineGroup = { id: RoutineGroupId; label: string; views: RoutineView[] };

/** The groups that have routines, in the design's order: what happens comes first once Kinbot watches for something. */
export function groupRoutines(views: readonly RoutineView[]): RoutineGroup[] {
  const watching = views.some((view) => view.trigger);
  const order = watching ? (["events", ...GROUP_ORDER.filter((id) => id !== "events")] as const) : GROUP_ORDER;
  return order
    .map((id) => ({
      id,
      label: GROUP_LABEL[id],
      views: views.filter((view) => view.group === id),
    }))
    .filter((group) => group.views.length > 0);
}

/** "6 routines · next in 38 min": the header's second line. */
export function summaryText(views: readonly RoutineView[], now: number) {
  if (!views.length) return t("routines.summary.none");
  const count = t("routines.summary.count", { count: views.length });
  const upcoming = views
    .filter((view) => view.enabled && !view.task.blockedByPolicy && view.nextAt && Date.parse(view.nextAt) >= now)
    .map((view) => view.nextAt as string)
    .toSorted()[0];
  return upcoming
    ? t("routines.summary.next", { count, in: inText(upcoming, now) })
    : t("routines.summary.nothing", { count });
}

/** The routine to keep selected after the list changes: the same one, else the first. */
export function keepRoutine(views: readonly RoutineView[], selected: string | null) {
  return selected && views.some((view) => view.id === selected) ? selected : (views[0]?.id ?? null);
}
