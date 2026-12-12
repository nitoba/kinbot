// The app's client for Settings › Usage and limits (issue #290; the route is `GET/PUT /api/plan-usage`) and the store that
// holds its answer: the person's choices, the quote of the dollar, and what the gateway read out of its usage ledger.
// What T3 reports about each plan comes from `useQuotaRows`; the words about it are `planWords.ts`.
import { useEffect } from "react";
import { create } from "zustand";
import { apiRequest } from "../api";
import { t } from "../i18n.ts";
import type { PlanSettings, PlanUsageView } from "../../../../shared/plan-usage.mts";
import { loadSpend } from "./spendStore";

type Store = {
  /** Null until the gateway has answered once. */
  view: PlanUsageView | null;
  error: string | null;
};

export const usePlanUsage = create<Store>(() => ({ view: null, error: null }));

const POLL_MS = 60_000;
let loading: Promise<void> | null = null;

const readable = (view: unknown): view is PlanUsageView =>
  !!view &&
  typeof view === "object" &&
  "settings" in view &&
  "facts" in view &&
  "rate" in view &&
  typeof view.settings === "object" &&
  !!view.settings;

/** `GET /api/plan-usage?fresh=1`. Callers that ask while it is on its way share the answer. */
export function loadPlanUsage(): Promise<void> {
  if (loading) return loading;
  const next: Promise<void> = apiRequest<PlanUsageView>("/api/plan-usage?fresh=1")
    .then(
      (view) =>
        readable(view)
          ? usePlanUsage.setState({ view, error: null })
          : usePlanUsage.setState({ error: t("plan.failed") }),
      (cause) => usePlanUsage.setState({ error: cause instanceof Error ? cause.message : t("plan.failed") }),
    )
    .finally(() => {
      if (loading === next) loading = null;
    });
  loading = next;
  return next;
}

/** Changes some of the choices. It answers with the new view, and the spend view (which carries the unit) is read again. */
export async function savePlanSettings(patch: Partial<PlanSettings>): Promise<void> {
  const view = await apiRequest<PlanUsageView>("/api/plan-usage", { method: "PUT", body: JSON.stringify(patch) });
  if (readable(view)) usePlanUsage.setState({ view, error: null });
  void loadSpend();
}

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** Keeps the view current while the page that shows it is open, and only while the tab is visible. */
export function useWatchPlanUsage() {
  useEffect(() => {
    watchers += 1;
    void loadPlanUsage();
    timer ??= setInterval(() => document.visibilityState === "visible" && void loadPlanUsage(), POLL_MS);
    const onShow = () => document.visibilityState === "visible" && void loadPlanUsage();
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
