// (#296, #299) What the gateway keeps beside T3 for the routines (`GET /api/routine-checks`, server/routine-gate.mts): each
// routine's check (what its bot wrote, in words, and whether the person has it on), the runs held now because a check found
// nothing new, and "Keep the computer awake near routines".
import { create } from "zustand";
import { apiRequest } from "../api.ts";

export type RoutineCheck = {
  bot: string;
  says: string;
  on: boolean;
  at: string;
  /** The last week of checks: how many ran, how many found nothing new. */
  week: { checked: number; quiet: number };
};
export type KeepAwakeStatus = { on: boolean; supported: boolean; until: string | null; error: string | null };

type Store = {
  checks: Record<string, RoutineCheck>;
  /** Task id → the run's time it is held for: T3 shows it off, the person sees it on. */
  held: Record<string, string>;
  awake: KeepAwakeStatus | null;
  loaded: boolean;
  /** Health's "Adjust" asked for the keep-awake switch: the Routines page shows it lit once. */
  focusAwake: boolean;
};
export const useRoutineChecks = create<Store>(() => ({
  checks: {},
  held: {},
  awake: null,
  loaded: false,
  focusAwake: false,
}));

/** The Routines page, at "Keep the computer awake near routines". */
export function focusKeepAwake() {
  useRoutineChecks.setState({ focusAwake: true });
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function parseCheck(value: unknown): RoutineCheck | null {
  const v = record(value);
  if (typeof v.bot !== "string" || typeof v.says !== "string" || typeof v.on !== "boolean") return null;
  const week = record(v.week);
  return {
    bot: v.bot,
    says: v.says,
    on: v.on,
    at: typeof v.at === "string" ? v.at : "",
    week: {
      checked: typeof week.checked === "number" ? week.checked : 0,
      quiet: typeof week.quiet === "number" ? week.quiet : 0,
    },
  };
}

export function parseAwake(value: unknown): KeepAwakeStatus | null {
  const v = record(value);
  if (typeof v.on !== "boolean") return null;
  return {
    on: v.on,
    supported: v.supported !== false,
    until: typeof v.until === "string" ? v.until : null,
    error: typeof v.error === "string" ? v.error : null,
  };
}

let reading: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Reads it all again. A gateway without the route leaves the page as it was: no check, no switch. */
export function loadRoutineChecks(): Promise<void> {
  reading ??= apiRequest<unknown>("/api/routine-checks", { cache: "no-store" })
    .then((body) => {
      const v = record(body);
      const checks: Record<string, RoutineCheck> = {};
      for (const [id, value] of Object.entries(record(v.tasks))) {
        const parsed = parseCheck(value);
        if (parsed) checks[id] = parsed;
      }
      const held = Object.fromEntries(
        Object.entries(record(v.held)).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      useRoutineChecks.setState({ checks, held, awake: parseAwake(v.awake), loaded: true });
    })
    .catch(() => useRoutineChecks.setState({ loaded: true }))
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** The gateway said the routines changed: read again in a moment, once for a burst. */
export function receiveRoutineChecks(delayMs = 400) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void loadRoutineChecks();
  }, delayMs);
}

/** The person's switch for one routine's check. */
export async function saveCheckOn(taskId: string, on: boolean) {
  const body = await apiRequest<{ task?: unknown }>(`/api/routine-checks/${encodeURIComponent(taskId)}`, {
    method: "PUT",
    body: JSON.stringify({ on }),
  });
  const parsed = parseCheck(body.task);
  if (parsed) useRoutineChecks.setState((s) => ({ checks: { ...s.checks, [taskId]: parsed } }));
}

/** "Keep the computer awake near routines". */
export async function saveKeepAwake(on: boolean) {
  const body = await apiRequest<{ awake?: unknown }>("/api/keep-awake", {
    method: "PUT",
    body: JSON.stringify({ on }),
  });
  const awake = parseAwake(body.awake);
  if (awake) useRoutineChecks.setState({ awake });
}
