// The Needs you list, read from the same Work overview the sidebar and the Work page share.
import { HeartPulseIcon } from "../../icons";
import { createElement, useEffect, useMemo, useState } from "react";
import { needsItems } from "../../lib/kinbot/needsYou";
import { missedItems } from "../../lib/kinbot/routineHealth";
import { useRoutineHealth, watchRoutineHealth } from "../../lib/kinbot/routineHealthStore";
import { useHealthIssue, useHealthNeeds } from "../../lib/kinbot/health";
import { openHealth, useApp } from "../../store";
import type { MenuItem } from "../ui";
import { useDismissed } from "../../lib/kinbot/needsDismissed";
import { loadDismissed } from "../../lib/kinbot/needsDismissedSync";
import { useBudgetNeeds } from "../../lib/kinbot/spendHooks";
import { useLiveStuck } from "../../lib/kinbot/useStuck";
import { useWorkRows } from "../useWorkOverview";
import { useSignInNeeds } from "./useSignInNeeds";
import { useAutomaticBots } from "../../lib/kinbot/approvalNotice";
import { useLostBots } from "../../lib/kinbot/botHomes";
import { useHelperRequestCount } from "../../lib/kinbot/helperBots";
import { usePendingCallCount } from "../../lib/kinbot/callApprovals";
import { useOpenOfferCount } from "../../lib/kinbot/skillOffers";
import { t } from "../../lib/i18n.ts";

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
    (useAutomaticBots().length > 0 ? 1 : 0) +
    (useLostBots().length > 0 ? 1 : 0) +
    useHelperRequestCount() +
    usePendingCallCount() +
    useOpenOfferCount()
  ); // (#72) Every sign-in is one item
}

/** The routines' missed runs the gateway found and nobody has answered (#58), as Needs you items. */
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
  const dismissed = useDismissed((state) => state.dismissed); // a dismissed failure leaves the list at once
  const missed = useMissedItems();
  useEffect(() => void loadDismissed(), []); // What was dismissed on the gateway, on this device or another
  const stuck = useLiveStuck(); // a run the watchdog says is stuck waits on you too (#57)
  return useMemo(() => needsItems(rows, now, dismissed, stuck, missed), [rows, now, dismissed, stuck, missed]);
}

/** The account menu's "Health" entry, with how many things need a look (the menu itself is Kinbot's, in Sidebar.tsx). */
export function useHealthMenuItem(): MenuItem {
  const { count } = useHealthIssue();
  return {
    label: t("words.health"),
    icon: createElement(HeartPulseIcon, { size: 14 }),
    detail: count ? t("needsMenu.toLook", { count }) : undefined,
    chevron: true,
    onSelect: openHealth,
  };
}
