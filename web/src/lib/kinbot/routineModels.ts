// (#71) The model and effort each routine was given, as the gateway keeps them (`/api/routine-models`,
// server/model-guard.mts). T3 uses a routine's own model only when the routine starts a new thread each run; a
// routine bound to a thread runs on the thread's model. The gateway holds the pin where T3 drops it and reads back what
// each run ran on, so the editor can say when a run didn't use the model the routine was given.
import { create } from "zustand";
import { apiRequest } from "../api";
import { inPersonMode } from "./people/mode.ts";
import { parseModelSelection, sameModel } from "../../../../shared/model.mts";
import type { ModelSelection } from "../types";

/** What a run ran on, against what the routine was given. */
export type RunCheck = { at: string; ranOn: ModelSelection | null; pinned: ModelSelection; matches: boolean };
type State = { pins: Record<string, ModelSelection>; runs: Record<string, RunCheck>; loaded: boolean };
export const useRoutineModels = create<State>(() => ({ pins: {}, runs: {}, loaded: false }));

const record = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

export function readRoutineModels(raw: unknown): Pick<State, "pins" | "runs"> {
  const body = record(raw);
  const pins: Record<string, ModelSelection> = {};
  for (const [id, value] of Object.entries(record(body.pins))) {
    const selection = parseModelSelection(value);
    if (selection) pins[id] = selection;
  }
  const runs: Record<string, RunCheck> = {};
  for (const [id, value] of Object.entries(record(body.runs))) {
    const { at, ranOn, pinned, matches } = record(value);
    const pin = parseModelSelection(pinned);
    if (typeof at === "string" && pin && typeof matches === "boolean")
      runs[id] = { at, ranOn: parseModelSelection(ranOn), pinned: pin, matches };
  }
  return { pins, runs };
}

let loading: Promise<void> | null = null;
let loadedFor: string | null = null;
/**
 * `GET /api/routine-models`, one at a time, and again only when `key` changes (the routine and its last run: a new run is
 * a new thing to read back). A gateway without the route simply has no pins.
 */
export function loadRoutineModels(key = ""): Promise<void> {
  if (inPersonMode()) return Promise.resolve();
  if (!loading && loadedFor === key && useRoutineModels.getState().loaded) return Promise.resolve();
  loadedFor = key;
  loading ??= apiRequest<unknown>("/api/routine-models", { cache: "no-store" })
    .then((raw) => useRoutineModels.setState({ ...readRoutineModels(raw), loaded: true }))
    .catch(() => useRoutineModels.setState({ loaded: true }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * Keeps `selection` as the model of routine `taskId`. A save that can't reach the gateway is not a failed save: the gateway
 * pins what T3 holds the next time it sees the routine, so this only makes the choice exact (effort included) at once.
 */
export async function pinRoutineModel(taskId: string, selection: ModelSelection): Promise<void> {
  const before = useRoutineModels.getState().pins[taskId];
  if (!sameModel(before, selection)) useRoutineModels.setState((s) => ({ pins: { ...s.pins, [taskId]: selection } }));
  try {
    await apiRequest(`/api/routine-models/${encodeURIComponent(taskId)}`, {
      method: "PUT",
      body: JSON.stringify({ modelSelection: selection }),
    });
  } catch {
    // see above
  }
}

/** A deleted routine keeps no pin. */
export async function forgetRoutineModel(taskId: string): Promise<void> {
  useRoutineModels.setState((s) => ({
    pins: Object.fromEntries(Object.entries(s.pins).filter(([id]) => id !== taskId)),
  }));
  await apiRequest(`/api/routine-models/${encodeURIComponent(taskId)}`, { method: "DELETE" }).catch(() => {});
}
