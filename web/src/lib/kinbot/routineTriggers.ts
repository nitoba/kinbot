// What starts a routine besides the clock, as the gateway keeps it (`/api/routine-triggers`, server/routine-triggers.mts): what each
// one watches, where that stands now and what is in its way.
import { useEffect } from "react";
import { create } from "zustand";
import type {
  AppPreview,
  RoutineTrigger,
  TriggerAnswer,
  TriggerRoom,
  TriggerView,
  WatchableAccount,
} from "../../../../shared/routine-triggers.mts";
import { apiRequest } from "../api.ts";
import { record } from "./routineCheckShapes.ts";

type Store = {
  views: Record<string, TriggerView>;
  loaded: boolean;
  /** The gateway answered at least once: what it doesn't have, it lost. */
  read: boolean;
};
export const useRoutineTriggers = create<Store>(() => ({ views: {}, loaded: false, read: false }));

const BASE = "/api/routine-triggers";
const of = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
let reading: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Reads them all again. A gateway that doesn't answer leaves the page as it was. */
export function loadRoutineTriggers(): Promise<void> {
  reading ??= apiRequest<{ triggers?: unknown }>(BASE, { cache: "no-store" })
    .then((body) =>
      useRoutineTriggers.setState({ views: record(body?.triggers) as Store["views"], loaded: true, read: true }),
    )
    .catch(() => useRoutineTriggers.setState({ loaded: true }))
    .finally(() => {
      reading = null;
    });
  return reading;
}
/** The gateway said the routines changed: read again in a moment, once for a burst. */
export function receiveRoutineTriggers(delayMs = 400) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void loadRoutineTriggers();
  }, delayMs);
}

/** Saves what starts a routine; gives the conversation the gateway bound it to, where it answers. */
export async function saveTrigger(
  id: string,
  body: { bot: string; trigger: RoutineTrigger; answer: TriggerAnswer | null },
): Promise<string | null> {
  const { bound = null, ...view } = await apiRequest<TriggerView & { bound?: string | null }>(of(id), {
    method: "PUT",
    body: JSON.stringify(body),
  });
  useRoutineTriggers.setState((s) => ({ views: { ...s.views, [id]: view } }));
  return bound;
}
export async function clearTrigger(id: string) {
  if (!(id in useRoutineTriggers.getState().views)) return;
  await apiRequest(of(id), { method: "DELETE" });
  useRoutineTriggers.setState((s) => {
    const { [id]: _gone, ...views } = s.views;
    return { views };
  });
}
export const runTriggered = (id: string) => apiRequest(`${of(id)}/run`, { method: "POST", body: "{}" });
/** How a trigger that isn't saved yet stands now; of an app, what it had in the last seven days (`all`: whatever the conditions). */
export const lookTrigger = (bot: string, trigger: RoutineTrigger, signal?: AbortSignal, all = false) =>
  apiRequest<TriggerView & { preview?: AppPreview }>(`${BASE}/look`, {
    method: "POST",
    body: JSON.stringify({ bot, trigger, ...(all ? { all } : {}) }),
    signal,
  });
/** Looks at the app now, instead of at the next time. */
export async function checkTrigger(id: string) {
  const view = await apiRequest<TriggerView>(`${of(id)}/check`, { method: "POST", body: "{}" });
  useRoutineTriggers.setState((s) => ({ views: { ...s.views, [id]: view } }));
}
/** The e-mails and calendars a bot can watch. */
export const accountsOf = (bot: string, signal?: AbortSignal) =>
  apiRequest<{ accounts: WatchableAccount[] }>(`${BASE}/accounts?bot=${encodeURIComponent(bot)}`, { signal }).then(
    ({ accounts }) => accounts,
  );
/** The rooms a bot is in. */
export const roomsOf = (bot: string, signal?: AbortSignal) =>
  apiRequest<{ rooms: TriggerRoom[] }>(`${BASE}/rooms?bot=${encodeURIComponent(bot)}`, { signal }).then(
    ({ rooms }) => rooms,
  );

/** What Kinbot watches for one routine, for a place that doesn't read the whole page. */
export function useTriggerOf(id: string): TriggerView | undefined {
  const loaded = useRoutineTriggers((s) => s.loaded);
  useEffect(() => {
    if (!loaded) void loadRoutineTriggers();
  }, [loaded]);
  return useRoutineTriggers((s) => s.views[id]);
}
