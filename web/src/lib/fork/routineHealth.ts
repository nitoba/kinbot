// fork: how each routine has been doing (issue #58): the last runs as dots, and the missed run that waits on a person.
// The gateway reads T3's run records and timestamps and says which of five states each run was (ok, quiet, failed,
// missed, duplicated; shared/fork-routine-run-state.mts); this file keeps what it said, and says it in words. The words are the
// accessible labels too: a dot is never only a colour. Pure: the store that holds what the gateway said is routineHealthStore.ts.
import {
  HEALTH_DOTS,
  MISSED_WINDOW_MS,
  RUN_STATES,
  type DotState,
  type HealthDot,
} from "../../../../shared/fork-routine-run-state.mts";
import { isDismissed, type Dismissed } from "../../../../shared/fork-needs-dismissed.mts";
import type { Bot, ScheduledTask } from "../types.ts";
import { routineOwner, type RoutineRecord } from "../routineAlerts.ts";
import type { NeedsItem } from "./needsYou.ts";
import { pastText } from "./routines.ts";

export { HEALTH_DOTS };
export type { DotState, HealthDot };
/** `missed` is the time of the missed run that waits on a person, `missedCount` how many slots that one event passed over. */
export type RoutineHealth = { dots: HealthDot[]; missed: string | null; missedCount: number };

/** What a run's state says in words: the History tab's line, a dot's accessible name. */
export const STATE_LABEL: Record<DotState, string> = {
  ok: "Ran",
  quiet: "Quiet · nothing to report",
  failed: "Failed",
  missed: "Missed",
  duplicated: "Ran twice",
  running: "Running now",
  skipped: "Skipped",
};

/** The sentence under a state in the History tab. */
export const STATE_NOTE: Partial<Record<DotState, string>> = {
  failed: "The run didn't finish.",
  missed: "Its time passed and nothing ran.",
  duplicated: "It ran twice for the same time.",
  skipped: "The last run was still going.",
};

/** "Failed · Yesterday 3:15 AM": one dot, in words. */
export const dotLabel = (dot: Pick<HealthDot, "state" | "at">, now: number, zone: string) =>
  `${STATE_LABEL[dot.state]} · ${pastText(dot.at, now, zone)}`;

const STATES = new Set<string>([...RUN_STATES, "running", "skipped"]);

/** What the gateway sent, kept only where it has the shape: a bad answer is no dots, never a made-up one. */
export function parseHealth(input: unknown): Record<string, RoutineHealth> {
  const out: Record<string, RoutineHealth> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [id, value] of Object.entries(input)) {
    if (!value || typeof value !== "object") continue;
    const { dots, missed, missedCount } = value as { dots?: unknown; missed?: unknown; missedCount?: unknown };
    out[id] = {
      dots: (Array.isArray(dots) ? dots : []).flatMap((dot): HealthDot[] => {
        const item = dot as Partial<HealthDot> | null;
        return item &&
          typeof item.id === "string" &&
          typeof item.at === "string" &&
          typeof item.state === "string" &&
          STATES.has(item.state)
          ? [{ id: item.id, at: item.at, state: item.state as DotState }]
          : [];
      }),
      missed: typeof missed === "string" && Number.isFinite(Date.parse(missed)) ? missed : null,
      missedCount:
        typeof missedCount === "number" && Number.isInteger(missedCount) && missedCount > 0
          ? Math.min(missedCount, 9999)
          : 1,
    };
  }
  return out;
}

/** The id Needs you and its dismissals know a missed run by: one per routine, so "Dismiss" is for that routine's missed run. */
export const missedId = (taskId: string) => `missed:${taskId}`;

/**
 * The missed runs waiting on a person, as Needs you items: one per routine whose newest missed slot is within the week,
 * that no run has answered (the gateway says so: `missed` is null once the routine ran again), that was not dismissed,
 * and whose routine a bot owns. The same chat failing again is a new item for a failure; here a new missed slot is.
 */
export function missedItems({
  tasks,
  health,
  bots,
  records,
  dismissed,
  now,
}: {
  tasks: readonly ScheduledTask[];
  health: Record<string, RoutineHealth>;
  bots: readonly Bot[];
  records: Record<string, RoutineRecord>;
  dismissed: Dismissed;
  now: number;
}): NeedsItem[] {
  return tasks.flatMap<NeedsItem>((task) => {
    const at = task.environmentId ? null : health[task.id]?.missed;
    if (!at || Date.parse(at) < now - MISSED_WINDOW_MS || isDismissed(dismissed, missedId(task.id), at)) return [];
    const owner = routineOwner(task, [...bots], records);
    if (owner.kind !== "bot") return [];
    return [
      {
        id: missedId(task.id),
        bot: owner.bot,
        kind: "missed",
        thread: task.title,
        at,
        requestId: null,
        inApp: true,
        taskId: task.id,
        count: health[task.id]?.missedCount ?? 1,
      },
    ];
  });
}
