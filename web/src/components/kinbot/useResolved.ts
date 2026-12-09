// What leaves the Needs you list while a page that shows it is open is remembered, so "Resolved today" can say how it
// ended (Needs you) and Home can show the answered card as a receipt for a few seconds before the next request rises.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { requestInfo, requestKey, type NeedsItem } from "../../lib/kinbot/needsYou";
import {
  noteResolved,
  resolvedOutcome,
  resolvedSnapshot,
  subscribeResolved,
  type Resolved,
} from "../../lib/kinbot/resolvedToday";
import { useApp, watchThread } from "../../store";
import { DEFAULT_TITLE } from "./NeedsParts";

/** How long a request that left the list may wait for its thread to say how it ended. */
const OUTCOME_MS = 10_000;

/**
 * Notes each request that leaves `items` with the outcome its thread says. The list can hear of the answer before the
 * thread does, so a request its thread still calls pending is followed for a moment. Mount it on a page that shows the list.
 */
export function useTrackResolved(items: readonly NeedsItem[]) {
  const seen = useRef(new Map<string, NeedsItem>());
  const [following] = useState(() => new Map<string, { release: () => void }>());
  useEffect(() => {
    const note = (item: NeedsItem) => {
      const thread = useApp.getState().threadData[item.id];
      const outcome = resolvedOutcome(thread, item.requestId!);
      if (!outcome) return false;
      noteResolved({
        id: item.id,
        requestId: item.requestId!,
        botSlug: item.bot.slug,
        title: requestInfo(thread?.items, item.requestId)?.title ?? DEFAULT_TITLE[item.kind],
        at: Date.now(),
        ...outcome,
      });
      return true;
    };
    const now = new Map(items.flatMap((item) => (item.requestId ? [[requestKey(item), item] as const] : [])));
    // It is back in the list: it never left.
    for (const key of now.keys()) following.get(key)?.release();
    for (const [key, item] of seen.current) {
      if (now.has(key) || following.has(key) || note(item)) continue;
      const unwatch = watchThread(item.id);
      const unsubscribe = useApp.subscribe(() => note(item) && release());
      const timer = window.setTimeout(() => release(), OUTCOME_MS);
      const release = () => {
        unsubscribe();
        window.clearTimeout(timer);
        unwatch();
        following.delete(key);
      };
      following.set(key, { release });
    }
    seen.current = now;
  }, [items, following]);
  useEffect(() => () => [...following.values()].forEach(({ release }) => release()), [following]);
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
