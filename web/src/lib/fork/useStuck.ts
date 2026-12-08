// fork: the watchdog's notices as the screens read them (#57): only the ones that are still about what the thread is doing. A
// notice can outlive its run by a minute and a half (the gateway scans once a minute, the page polls every twenty seconds),
// and after a retry that is a notice about a run that is over. Each screen reads the raw poll through the thread's own shell.
import { useMemo } from "react";
import { useApp } from "../../store";
import { isStuckSignal, liveStuck, useStuckThreads, type StuckMap, type StuckSignal } from "./watchdog";

/** Every thread the watchdog flagged whose run is the one going now. */
export function useLiveStuck(enabled = true): StuckMap {
  const raw = useStuckThreads(enabled);
  const threads = useApp((state) => state.threads);
  return useMemo(() => liveStuck(raw, threads), [raw, threads]);
}

/** The stuck signal of one thread, for its face: null when it is fine, when its run moved on, or when nobody can say which thread. */
export function useStuckFace(threadId: string | null | undefined): StuckSignal | null {
  const raw = useStuckThreads(!!threadId)[threadId ?? ""];
  const running = useApp((state) => (threadId ? (state.threads[threadId]?.activeRunId ?? null) : null));
  const known = useApp((state) => (threadId ? !!state.threads[threadId] : false));
  if (!isStuckSignal(raw)) return null;
  if (known && (!running || (raw.runId && raw.runId !== running))) return null;
  return raw;
}
