// fork: the app's client for the gateway's spend API (issues #55 and #56; the routes are FORK.md "Spend and caps") and the
// store that holds its answer. One view, `useSpend`, read while something on screen watches it (`useWatchSpend`): every
// action answers with the new view, so what the person changed is on screen at once.
import { useEffect } from "react";
import { create } from "zustand";
import { apiRequest } from "../api";
import type { SpendView } from "./spend";

type Store = {
  /** Null until the gateway has answered once. */
  view: SpendView | null;
  error: string | null;
};

export const useSpend = create<Store>(() => ({ view: null, error: null }));

const POLL_MS = 20_000;
let loading: Promise<void> | null = null;

/** `GET /api/spend`. Callers that ask while it is on its way share the answer. */
export function loadSpend(): Promise<void> {
  loading ??= apiRequest<SpendView>("/api/spend")
    .then(
      (view) =>
        readable(view)
          ? useSpend.setState({ view, error: null })
          : useSpend.setState({ error: "Couldn't read spending." }),
      (cause) => useSpend.setState({ error: cause instanceof Error ? cause.message : "Couldn't read spending." }),
    )
    .finally(() => {
      loading = null;
    });
  return loading;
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

/** How long a run may go without progress before the kill switch stops it. */
export async function setStallMinutes(stallMinutes: number): Promise<void> {
  take(await apiRequest<SpendView>("/api/spend/config", json({ stallMinutes })));
}

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** Keeps the view fresh while the calling component is mounted. */
export function useWatchSpend() {
  useEffect(() => {
    watchers += 1;
    void loadSpend();
    timer ??= setInterval(() => void loadSpend(), POLL_MS);
    const onShow = () => document.visibilityState === "visible" && void loadSpend();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      watchers -= 1;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
}
