// fork: the sidebar's rosters (lib/fork/sidebar.ts), worked out once for every bot the list shows, per change of the
// threads, not once per row. A bot whose roster did not change keeps the same object, so its memoized row does not
// re-render. One minute clock serves the whole app (asleep follows the clock), not one timer per row.
import { useMemo, useSyncExternalStore } from "react";
import { rostersOf, type BotRoster } from "../../lib/fork/sidebar";
import { useQuietPass } from "../../lib/fork/useQuietPass";
import { useStuckThreads } from "../../lib/fork/watchdog";
import type { Bot } from "../../lib/types";
import { useApp } from "../../store";

const MINUTE = 60_000;
let minute = Math.floor(Date.now() / MINUTE);
const tickers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const subscribeMinute = (listener: () => void) => {
  tickers.add(listener);
  timer ??= setInterval(() => {
    minute = Math.floor(Date.now() / MINUTE);
    for (const tick of tickers) tick();
  }, MINUTE);
  return () => {
    tickers.delete(listener);
    if (tickers.size) return;
    clearInterval(timer);
    timer = undefined;
  };
};
const readMinute = () => minute;

/** The roster each bot showed last, with its JSON: an equal one is handed back as the same object. */
const kept = new Map<string, { key: string; roster: BotRoster }>();

/**
 * Each bot's roster, by slug; an unchanged roster is the same object as before. `selected` is the bot on screen: its
 * selected chat (else its main conversation) is the only chat never counted as unread.
 */
export function useRosters(bots: readonly Bot[], selected: string | null): Record<string, BotRoster> {
  const threads = useApp((state) => state.threads);
  const threadId = useApp((state) => (selected ? state.selectedThreadId : null));
  const at = useSyncExternalStore(subscribeMinute, readMinute, readMinute);
  const quiet = useQuietPass();
  const stuck = useStuckThreads(); // fork: a working chat the watchdog flagged (#57)
  return useMemo(() => {
    const all = rostersOf(bots, threads, { slug: selected, threadId }, at * MINUTE, quiet, stuck);
    for (const [slug, roster] of Object.entries(all)) {
      const key = JSON.stringify(roster);
      const before = kept.get(slug);
      if (before?.key === key) all[slug] = before.roster;
      else kept.set(slug, { key, roster });
    }
    return all;
  }, [bots, threads, selected, threadId, at, quiet, stuck]);
}
