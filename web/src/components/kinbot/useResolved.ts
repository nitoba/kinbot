// What leaves the Needs you list while a page that shows it is open is remembered, so "Resolved today" can say how it
// ended (Needs you) and Home can show the answered card as a receipt for a few seconds before the next request rises.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { requestInfo, type NeedsItem } from "../../lib/kinbot/needsYou";
import {
  noteResolved,
  resolvedOutcome,
  resolvedSnapshot,
  subscribeResolved,
  type Resolved,
} from "../../lib/kinbot/resolvedToday";
import { useApp } from "../../store";
import { DEFAULT_TITLE } from "./NeedsParts";

/** Notes each item that leaves `items` with the outcome its thread says. Mount it on a page that shows the list. */
export function useTrackResolved(items: readonly NeedsItem[]) {
  const seen = useRef(new Map<string, NeedsItem>());
  useEffect(() => {
    const at = new Date().getTime();
    const left = [...seen.current.values()].filter(
      (item) => item.requestId && !items.some((entry) => entry.id === item.id),
    );
    for (const item of left) {
      const thread = useApp.getState().threadData[item.id];
      const outcome = resolvedOutcome(thread, item.requestId!);
      if (!outcome) continue;
      noteResolved({
        id: item.id,
        botSlug: item.bot.slug,
        title: requestInfo(thread?.items, item.requestId)?.title ?? DEFAULT_TITLE[item.kind],
        at,
        ...outcome,
      });
    }
    seen.current = new Map(items.map((item) => [item.id, item]));
  }, [items]);
}

/** What was answered from this page a moment ago: the entry for `ms`, then null. */
export function useRecentReceipt(ms = 5000): Resolved | null {
  const list = useSyncExternalStore(subscribeResolved, resolvedSnapshot);
  const head = list[0] ?? null;
  const [shown, setShown] = useState<Resolved | null>(null);
  const first = useRef(head);
  useEffect(() => {
    // The ones noted before this page opened are history, not a moment ago.
    if (!head || head === first.current) return;
    first.current = head;
    setShown(head);
    const timer = window.setTimeout(() => setShown((now) => (now === head ? null : now)), ms);
    return () => window.clearTimeout(timer);
  }, [head, ms]);
  return shown;
}
