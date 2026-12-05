// fork: the Needs you list, read from the same Work overview the sidebar and the Work page share.
import { useEffect, useMemo, useState } from "react";
import { needsItems } from "../../lib/fork/needsYou";
import { useApp } from "../../store";
import { useWorkRows } from "../useWorkOverview";

/** The clock, ticking every half minute: ages and the failed-work window follow it. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function useNeedsItems() {
  const rows = useWorkRows();
  const threads = useApp((state) => state.threads);
  const now = useNow();
  return useMemo(() => needsItems(rows, threads, now), [rows, threads, now]);
}
