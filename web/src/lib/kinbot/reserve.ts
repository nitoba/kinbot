// The app's client for the reserve model (#423; the routes are in server/reserve-routes.mts): the owner's choices, which
// conversations are on their reserve, and what each account says about itself. The rules are the gateway's
// (shared/reserve.mts); this file only decides what the screens say.
import { useEffect, useState } from "react";
import { create } from "zustand";
import {
  type PlanProvider,
  type ReserveChoice,
  type ReserveEvent,
  type ReserveProblem,
  type ReserveSettings,
  type ReserveView,
} from "../../../../shared/reserve.mts";
import { apiRequest } from "../api";
import { t } from "../i18n.ts";
import { isRecord, providerRecords, watchProviderData } from "../providerData";

type Store = { view: ReserveView | null; error: string | null };
export const useReserve = create<Store>(() => ({ view: null, error: null }));

/** Whether the owner ever turned this on or chose anything: until then Settings shows one card, and nothing else says a word. */
export const reserveUsed = ({ on, plans, bots }: ReserveSettings) =>
  on || Object.keys(plans).length > 0 || Object.keys(bots).length > 0;

const readable = (view: unknown): view is ReserveView =>
  isRecord(view) && isRecord(view.settings) && isRecord(view.threads) && Array.isArray(view.runs);

let loading: Promise<void> | null = null;
let again = false;
/** `GET /api/reserve`. Asked while it is on its way, it asks once more after. */
export function loadReserve(): Promise<void> {
  if (loading) {
    again = true;
    return loading;
  }
  loading = apiRequest<unknown>("/api/reserve", { cache: "no-store" })
    .then(
      // A gateway without the route has no reserve: nothing of it shows.
      (view) => useReserve.setState(readable(view) ? { view, error: null } : { error: t("reserve.failed") }),
      (cause: unknown) => useReserve.setState({ error: cause instanceof Error ? cause.message : t("reserve.failed") }),
    )
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        void loadReserve();
      }
    });
  return loading;
}
export const receiveReserve = () => void loadReserve();

/** A choice as it is sent: `acceptsCompany` says the owner read who else gets the conversations. */
export type AskedChoice = ReserveChoice & { acceptsCompany?: string };
type Patch = {
  on?: boolean;
  at?: ReserveSettings["at"];
  plans?: Record<string, AskedChoice | null>;
  bots?: Record<string, { mode: "never" } | { mode: "own"; choice: AskedChoice } | null>;
};
export async function saveReserve(patch: Patch): Promise<void> {
  const view = await apiRequest<unknown>("/api/reserve", { method: "PUT", body: JSON.stringify(patch) });
  if (readable(view)) useReserve.setState({ view, error: null });
}
/** What a refused choice still needs, when the gateway says so. */
export const refusal = (error: unknown): ReserveProblem | null => {
  const { status, code } = (error ?? {}) as { status?: number; code?: ReserveProblem };
  return status === 409 ? (code ?? null) : null;
};

/** The accounts as T3 describes them now, for as long as a screen shows them. */
export function usePlans(): PlanProvider[] | null {
  const [plans, setPlans] = useState<PlanProvider[] | null>(null);
  useEffect(
    () =>
      watchProviderData(
        (value) => {
          try {
            setPlans(providerRecords(value).filter((entry) => typeof entry.instanceId === "string") as PlanProvider[]);
          } catch {
            /* not a provider list: the last one stands */
          }
        },
        () => {},
      ),
    [],
  );
  return plans;
}

/** The gateway holds a message back: on a paid account past its limit, or for a model that wasn't told what was already done. */
export class ReserveHold extends Error {
  name = "ReserveHold";
}
const paidNow = (view: ReserveView | null, threadId: string) => {
  const on = view?.threads[threadId]?.on;
  const choices = on
    ? [
        ...Object.values(view.settings.plans),
        ...Object.values(view.settings.bots).map((own) => "choice" in own && own.choice),
      ]
    : [];
  return choices.some((choice) => !!choice && !!choice.limit && choice.model.instanceId === on!.to.instanceId);
};
/**
 * Before the app sends to a conversation of this machine: the gateway moves it, or brings it back. It holds a message back only when
 * the gateway says so, or can't be asked while the conversation spends money or its model wasn't told what was already done.
 */
export async function readyForAnswer(threadId: string): Promise<void> {
  if (!useReserve.getState().view) await loading; // the app just opened: what is on is still on its way
  const view = useReserve.getState().view;
  const here = view?.threads[threadId];
  if (!view?.settings.on && !here?.on && !here?.owes) return;
  await apiRequest(`/api/reserve/threads/${encodeURIComponent(threadId)}/ready`, {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
  }).catch((error: unknown) => {
    const { status, code } = (error ?? {}) as { status?: number; code?: string };
    const owes = here?.owes || useReserve.getState().view?.threads[threadId]?.owes; // it may have changed model meanwhile
    if ((status === 409 && code === "reserve-hold") || paidNow(view, threadId) || owes)
      throw new ReserveHold(t("reserve.hold"));
  });
}
/** The same before "Run now". */
export async function readyForRoutine(taskId: string): Promise<void> {
  if (!useReserve.getState().view?.settings.on) return;
  await apiRequest(`/api/reserve/routines/${encodeURIComponent(taskId)}/ready`, {
    method: "POST",
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {});
}

const NO_EVENTS: readonly ReserveEvent[] = [];
/** The model a conversation left for its reserve: what is made from it starts on that one, not on the stand-in. */
export const leftModel = (threadId: string | null | undefined) =>
  (threadId && useReserve.getState().view?.threads[threadId]?.on?.from) || null;

/** What the reserve did in a conversation of this machine, oldest first. */
export const useReserveEvents = (threadId: string | null | undefined): readonly ReserveEvent[] =>
  useReserve((state) => (threadId && state.view?.threads[threadId]?.events) || NO_EVENTS);
export const useReserveThread = (threadId: string | null | undefined) =>
  useReserve((state) => (threadId ? state.view?.threads[threadId] : undefined));

/** "Go back now", "Cancel the message", go on with a kept one. */
export async function reserveAction(threadId: string, action: "back" | "cancel" | "resume" | "ready"): Promise<void> {
  await apiRequest(`/api/reserve/threads/${encodeURIComponent(threadId)}/${action}`, { method: "POST" });
  await loadReserve();
}
