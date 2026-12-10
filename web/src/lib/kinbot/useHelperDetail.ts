// The open helper's own conversation, read for its panel: the steps, the text it is writing, the files it changed. This is the one
// place that subscribes to a helper's thread: while the panel shows a helper it watches that thread (`watchThread` counts the
// watchers, so the chat's own approval card for the same child keeps its own), and the moment the panel closes or moves to
// another helper the watch is let go. The list of ten or more, and a helper whose work is gone or whose computer is off, watch nothing.
import { useEffect, useMemo } from "react";
import { loadOlderMessages, useApp, watchThread } from "../../store";
import { threadKey } from "../t3";
import type { RuntimeRequest, TurnItem } from "../types";
import type { HelperView } from "./useHelperViews";

/** The thread the panel reads for a helper, or null when there is none to read (no conversation, its work is gone, its computer is off). */
export function watchedThread(view: Pick<HelperView, "target" | "gone" | "seeable"> | undefined): string | null {
  if (!view?.target || view.gone || !view.seeable) return null;
  return view.target.kind === "remote"
    ? threadKey({ environmentId: view.target.environmentId, threadId: view.target.threadId })
    : view.target.threadId;
}

const NONE: TurnItem[] = [];
const NO_REQUESTS: Record<string, RuntimeRequest> = {};

/** `watch` false (the panel is on its way out) lets the thread go at once, while what was read stays on screen for the leave. */
export function useHelperDetail(view: Pick<HelperView, "target" | "gone" | "seeable"> | undefined, watch = true) {
  const key = watchedThread(view);
  useEffect(() => (key && watch ? watchThread(key) : undefined), [key, watch]);
  const data = useApp((s) => (key ? s.threadData[key] : undefined));
  const record = data?.items;
  const items = useMemo(() => (record ? Object.values(record) : NONE), [record]);
  return {
    /** The thread being read; null when nothing is. */
    key,
    items,
    requests: data?.requests ?? NO_REQUESTS,
    /** Its snapshot has arrived: until then there are no steps to say, only a wait. */
    loaded: !!data?.loaded,
    /** T3 could not open it. */
    failed: !!data?.loadError && !data.loaded,
    /** T3 keeps earlier items it did not send: the steps shown are the latest. */
    hasMore: !!data?.hasMoreHistory,
    older: () => (key ? loadOlderMessages(key) : Promise.resolve(false)),
  };
}
