// fork: the Needs you list, read from the same Work overview the sidebar and the Work page share.
import { HeartPulse } from "lucide-react";
import { createElement, useEffect, useMemo, useState } from "react";
import { needsItems } from "../../lib/fork/needsYou";
import { missedItems } from "../../lib/fork/routineHealth";
import { useRoutineHealth, watchRoutineHealth } from "../../lib/fork/routineHealthStore";
import { useHealthIssue, useHealthNeeds } from "../../lib/fork/health";
import { openHealth, useApp } from "../../store";
import type { MenuItem } from "../ui";
import { useDismissed } from "../../lib/fork/needsDismissed";
import { loadDismissed } from "../../lib/fork/needsDismissedSync";
import { useBudgetNeeds } from "../../lib/fork/spendHooks";
import { useLiveStuck } from "../../lib/fork/useStuck";
import { useWorkRows } from "../useWorkOverview";
import { useSignInNeeds } from "./useSignInNeeds";
import { useHelperRequestCount } from "../../lib/fork/helperBots";

/** The clock, ticking every half minute: ages and the failed-work window follow it. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** What waits on you: the Needs you page's items, the bots and routines the budget has paused, and what is past a Health limit. */
export function useNeedsCount() {
  return (
    useNeedsItems().length +
    useBudgetNeeds().length +
    useHealthNeeds().length +
    (useSignInNeeds().length > 0 ? 1 : 0) +
    useHelperRequestCount()
  ); // fork (#72): every sign-in is one item
}

/** fork: the routines' missed runs the gateway found and nobody has answered (#58), as Needs you items. */
export function useMissedItems() {
  const tasks = useApp((state) => state.tasks);
  const bots = useApp((state) => state.bots);
  const records = useApp((state) => state.routineAlerts);
  const health = useRoutineHealth((state) => state.tasks);
  const dismissed = useDismissed((state) => state.dismissed);
  const now = useNow();
  const own = tasks
    .filter((task) => !task.environmentId)
    .map((task) => task.id)
    .join("\n");
  useEffect(() => watchRoutineHealth(own ? own.split("\n") : []), [own]);
  return useMemo(
    () => missedItems({ tasks, health, bots: Object.values(bots), records, dismissed, now }),
    [tasks, health, bots, records, dismissed, now],
  );
}

export function useNeedsItems() {
  const rows = useWorkRows();
  const now = useNow();
  const dismissed = useDismissed((state) => state.dismissed); // fork: a dismissed failure leaves the list at once
  const missed = useMissedItems(); // fork
  useEffect(() => void loadDismissed(), []); // fork: what was dismissed on the gateway, on this device or another
  const stuck = useLiveStuck(); // fork: a run the watchdog says is stuck waits on you too (#57)
  return useMemo(() => needsItems(rows, now, dismissed, stuck, missed), [rows, now, dismissed, stuck, missed]);
}

/** The account menu's "Health" entry, with how many things need a look (the menu itself is Kinbot's, in Sidebar.tsx). */
export function useHealthMenuItem(): MenuItem {
  const { count } = useHealthIssue();
  return {
    label: "Health",
    icon: createElement(HeartPulse, { size: 14 }),
    detail: count ? `${count} to look at` : undefined,
    chevron: true,
    onSelect: openHealth,
  };
}
