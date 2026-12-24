// The app's client for the gateway's spend API (issues #55 and #56; the routes are docs/internals.md "Spend and caps") and the
// store that holds its answer. One view, `useSpend`, read while something on screen watches it (`useWatchSpend`): every
// action answers with the new view, so what the person changed is on screen at once. The watch is quiet where it can be:
// nothing is read while the tab is hidden, and the gateway is asked for a current ledger only while a screen that shows
// money is mounted (`passive` watchers, like the app's own, only need to know what is paused).
import { inPersonMode } from "./people/mode.ts";
import { useEffect } from "react";
import { create } from "zustand";
import { apiRequest } from "../api";
import { setSpendDisplay, type SpendView } from "./spend";
import { t } from "../i18n.ts";

type Store = {
  /** Null until the gateway has answered once. */
  view: SpendView | null;
  error: string | null;
};

export const useSpend = create<Store>(() => ({ view: null, error: null }));
// Money is written in the unit the gateway says the person chose: every view that arrives sets it before anything draws it.
useSpend.subscribe((state) => setSpendDisplay(state.view?.display));

const POLL_MS = 20_000;
let loading: Promise<void> | null = null;
/** Whether the read on its way asked for a current ledger (prices included). */
let loadingFresh = false;
/** How many mounted watchers show money, and so want the gateway's ledger current. */
let showingMoney = 0;

/**
 * `GET /api/spend`. Callers that ask while it is on its way share the answer, unless a screen that shows money opened
 * after a background read began: that read has no prices, so a current one follows it.
 */
export function loadSpend(): Promise<void> {
  const fresh = showingMoney > 0;
  if (loading && (loadingFresh || !fresh)) return loading;
  const read = () => {
    return apiRequest<SpendView>(fresh ? "/api/spend?fresh=1" : "/api/spend").then(
      (view) =>
        readable(view) ? useSpend.setState({ view, error: null }) : useSpend.setState({ error: t("spendLib.failed") }),
      (cause) => useSpend.setState({ error: cause instanceof Error ? cause.message : t("spendLib.failed") }),
    );
  };
  const next: Promise<void> = (loading ? loading.then(read) : read()).finally(() => {
    if (loading === next) loading = null;
  });
  // The latest read scheduled is the one a caller asking now would share.
  loadingFresh = fresh;
  loading = next;
  return next;
}

/** A gateway that is older than this feature, or a proxy's page, answers with something that is not a view. */
const readable = (view: unknown): view is SpendView =>
  !!view &&
  typeof view === "object" &&
  "caps" in view &&
  "bots" in view &&
  typeof view.caps === "object" &&
  !!view.caps;

const json = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });
const take = (view: SpendView) => (readable(view) ? useSpend.setState({ view, error: null }) : void 0);

/** Sets (a number of dollars) or removes (`null`) a cap. `key` is `bot:<slug>` or `routine:<task id>`. */
export async function setCapLimit(key: string, limitUsd: number | null): Promise<void> {
  take(await apiRequest<SpendView>(`/api/spend/caps/${encodeURIComponent(key)}`, json({ limitUsd })));
}

/** "Continue anyway": the bot or routine the cap paused works again. */
export async function continueAnyway(key: string): Promise<void> {
  take(await apiRequest<SpendView>(`/api/spend/caps/${encodeURIComponent(key)}/continue`, { method: "POST" }));
}

/** "Dismiss" on an 80% warning: the person has seen it, so Needs you stops listing it for the period. */
export async function markWarningSeen(key: string): Promise<void> {
  take(await apiRequest<SpendView>(`/api/spend/caps/${encodeURIComponent(key)}/seen`, { method: "POST" }));
}

/** How long a run may go without progress before the kill switch stops it. */
export async function setStallMinutes(stallMinutes: number): Promise<void> {
  take(await apiRequest<SpendView>("/api/spend/config", json({ stallMinutes })));
}

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Keeps the view fresh while the calling component is mounted, and only while the tab is visible. `passive`: the caller
 * only needs to know what is paused (the app's own watch), not what money was spent.
 */
export function useWatchSpend({ passive = false }: { passive?: boolean } = {}) {
  useEffect(() => {
    if (inPersonMode()) return; // the owner's money: no person's page asks for it
    watchers += 1;
    if (!passive) showingMoney += 1;
    void loadSpend();
    timer ??= setInterval(() => document.visibilityState === "visible" && void loadSpend(), POLL_MS);
    const onShow = () => document.visibilityState === "visible" && void loadSpend();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      watchers -= 1;
      if (!passive) showingMoney -= 1;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [passive]);
}
