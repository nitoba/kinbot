// (#296, #299) What the gateway keeps beside T3 for the routines (`GET /api/routine-checks`, server/routine-gate.mts): each
// routine's check (what its bot wrote, in words, and whether the person has it on), the runs held now because a check found
// nothing new, and "Keep the computer awake near routines".
import { create } from "zustand";
import { apiRequest } from "../api.ts";
import { parseAwake, parseCheck, record, type KeepAwakeStatus, type RoutineCheck } from "./routineCheckShapes.ts";

export { parseAwake, parseCheck };
export type { KeepAwakeStatus, RoutineCheck };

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
