// When a routine ends (section 54): on a day, or after a number of times. T3 has no such thing, so Kinbot keeps it beside the routine
// (server/routine-end.mts) and switches the routine off in T3. What the app and the gateway must say the same is here.
import { offsetOf, slotTimes, type MissedTask } from "./routine-run-state.mts";

export type RoutineEndRule =
  | {
      type: "day";
      /** The last day it runs, `2026-12-31`, on the clock of the zone T3 runs routines in. */ day: string;
    }
  | { type: "times"; times: number };

/**
 * `on`: it still runs. `last`: the last run is under way, and T3 already has it off. `failed`: the last one failed, so it wasn't
 * counted and a person says. `over`: it ended, and stays kept.
 */
export type RoutineEndPhase = "on" | "last" | "failed" | "over";

export type RoutineEndView = {
  rule: RoutineEndRule;
  /** The scheduled runs that worked since the end was set. */
  done: number;
  /** Those under way now: none of them is the next, so the last date counts them as done until they fail. */
  running?: number;
  phase: RoutineEndPhase;
  notify: boolean;
  endedAt?: string;
};

/** How many of its times are taken: those done, and those under way until they fail. */
export const taken = ({ done, running = 0 }: Pick<RoutineEndView, "done" | "running">) => done + running;
export const MAX_TIMES = 1_000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** How far ahead a last day is counted run by run. */
const MOST = 2_000;

export function parseEndRule(value: unknown): RoutineEndRule | null {
  const rule = value as Partial<RoutineEndRule> | null;
  if (rule?.type === "times") {
    const { times } = rule as { times?: unknown };
    return Number.isInteger(times) && (times as number) >= 1 && (times as number) <= MAX_TIMES
      ? { type: "times", times: times as number }
      : null;
  }
  if (rule?.type === "day") {
    const { day } = rule as { day?: unknown };
    const match = typeof day === "string" ? DAY.exec(day) : null;
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().startsWith(day as string) ? { type: "day", day: day as string } : null;
  }
  return null;
}

/** The first instant after `day` in `zone`: 23 or 25 hours after it began, where the clocks change. */
export function endOfDay(day: string, zone: string): number {
  const [, y, m, d] = DAY.exec(day) ?? [];
  const wall = Date.UTC(Number(y), Number(m) - 1, Number(d) + 1);
  const instant = wall - offsetOf(zone, wall);
  return wall - offsetOf(zone, instant);
}

export type EndingTask = Pick<MissedTask, "nextRunAt" | "enabled"> & {
  schedule?: (NonNullable<MissedTask["schedule"]> & { everyMs?: unknown }) | null;
};

/**
 * The last run a routine will have, and how many are left, when none fails: null when it can't be known (something other than the
 * clock starts it, or T3 hasn't said when the next one is).
 */
export function lastRun(
  rule: RoutineEndRule,
  done: number,
  task: EndingTask,
  zone: string,
): { at: number; left: number } | null {
  const next = Date.parse(task.nextRunAt ?? "");
  if (!Number.isFinite(next)) return null;
  const { schedule } = task;
  const until = rule.type === "day" ? endOfDay(rule.day, zone) - 1 : Infinity;
  const left = rule.type === "times" ? rule.times - done : MOST;
  if (next > until || left < 1) return null;
  if (schedule?.type === "interval") {
    const every = Number(schedule.everyMs);
    if (!(every > 0)) return null;

    const all = rule.type === "times" ? left : Math.floor((until - next) / every) + 1;
    return { at: next + (all - 1) * every, left: all };
  }
  if (schedule?.type !== "fixed_time") return null;
  const slots = slotTimes(schedule, zone, next, until, left);
  return slots?.length ? { at: slots.at(-1)!, left: slots.length } : null;
}
