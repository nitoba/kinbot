// fork: what the gateway last said about each routine's runs (`GET /api/routine-history/health`, routine-history.mts), and
// when to ask again. The words and the Needs you items made from it are routineHealth.ts.
import { create } from "zustand";
import { apiRequest } from "../api";
import { HEALTH_DOTS, parseHealth, type RoutineHealth } from "./routineHealth";

type Store = { tasks: Record<string, RoutineHealth>; loaded: boolean };
export const useRoutineHealth = create<Store>(() => ({ tasks: {}, loaded: false }));

let wanted: string[] = [];
let reading: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** `GET /api/routine-history/health`. Asked while it is on its way, it asks once more after: nothing is lost, nothing stacks. */
export function refreshRoutineHealth(): Promise<void> {
  if (!wanted.length) return Promise.resolve();
  if (reading) {
    again = true;
    return reading;
  }
  const ids = wanted.slice(0, 100);
  reading = apiRequest<{ tasks?: unknown }>(
    `/api/routine-history/health?tasks=${encodeURIComponent(ids.join(","))}&n=${HEALTH_DOTS}`,
    { cache: "no-store" },
  )
    .then(({ tasks }) => useRoutineHealth.setState({ tasks: parseHealth(tasks), loaded: true }))
    .catch(() => {
      // A gateway without the route, or T3 away: the dots are simply not there. Never an error on the page.
      if (!useRoutineHealth.getState().loaded) useRoutineHealth.setState({ loaded: true });
    })
    .finally(() => {
      reading = null;
      if (again) {
        again = false;
        void refreshRoutineHealth();
      }
    });
  return reading;
}

/** The routines to keep dots for (this machine's own); reading starts when the list changes. */
export function watchRoutineHealth(taskIds: readonly string[]) {
  const next = [...new Set(taskIds)].toSorted();
  if (next.join("\n") === wanted.join("\n")) return;
  wanted = next;
  void refreshRoutineHealth();
}

/** The gateway said a routine's runs changed: read again in a moment, once for a burst of changes. */
export function receiveRoutineHealth(delayMs = 400) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void refreshRoutineHealth();
  }, delayMs);
}
