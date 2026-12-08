// fork: the Needs you list, read from the same Work overview the sidebar and the Work page share.
import { useEffect, useMemo, useState } from "react";
import { needsItems } from "../../lib/fork/needsYou";
import { useDismissed } from "../../lib/fork/needsDismissed";
import { loadDismissed } from "../../lib/fork/needsDismissedSync";
import { useBudgetNeeds } from "../../lib/fork/spendHooks";
import { useStuckThreads } from "../../lib/fork/watchdog";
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

/** What waits on you: the Needs you page's items, and the bots and routines the budget has paused. */
export function useNeedsCount() {
  return useNeedsItems().length + useBudgetNeeds().length;
}

export function useNeedsItems() {
  const rows = useWorkRows();
  const now = useNow();
  const dismissed = useDismissed((state) => state.dismissed); // fork: a dismissed failure leaves the list at once
  useEffect(() => void loadDismissed(), []); // fork: what was dismissed on the gateway, on this device or another
  const stuck = useStuckThreads(); // fork: a run the watchdog says is stuck waits on you too (#57)
  return useMemo(() => needsItems(rows, now, dismissed, stuck), [rows, now, dismissed, stuck]);
}
