// What the All chats page reads from the app: every bot's chats, and whether the archived ones have come.
import { useCallback, useEffect, useMemo, useState } from "react";
import { loadArchivedThreads, useApp } from "../../store";
import { allChatRows } from "./allChats";
import { useQuietPass } from "./useQuietPass";

export type Sweep = "loading" | "ready" | "error";

/** Since when the app has been offline, for "showing chats from 10:51 AM". Null while online. */
function useOfflineSince(offline: boolean) {
  const [mounted] = useState(Date.now);
  const [changed, setChanged] = useState<{ offline: boolean; at: number } | null>(null);
  useEffect(
    () =>
      useApp.subscribe((state, previous) => {
        if (state.offline !== previous.offline) setChanged({ offline: state.offline, at: Date.now() });
      }),
    [],
  );
  if (!offline) return null;
  return changed?.offline ? changed.at : mounted;
}

/** `everywhere`: every organization's bots (#306: search's "All"), not only the current one's. */
export function useAllChats(everywhere = false) {
  const bots = useApp((state) => (everywhere ? state.allBots : state.bots));
  const threads = useApp((state) => state.threads);
  const archivedThreads = useApp((state) => state.archivedThreads);
  const previews = useApp((state) => state.previews);
  const quiet = useQuietPass();
  const offline = useApp((state) => state.offline);
  const offlineSince = useOfflineSince(offline);
  const [sweep, setSweep] = useState<Sweep>("loading");
  // The bots with a T3 project; a hidden bot's chats are put away with it.
  const visible = useMemo(() => Object.values(bots).filter((bot) => !bot.hidden && bot.projectId), [bots]);
  const rows = useMemo(
    () => allChatRows(visible, { ...archivedThreads, ...threads }, previews, quiet),
    [visible, threads, archivedThreads, previews, quiet],
  );

  // Archived chats live outside the live shell: one sweep reads them all, for every bot.
  useEffect(() => {
    void loadArchivedThreads().then(() => setSweep(useApp.getState().archiveError ? "error" : "ready"));
  }, []);
  const retry = useCallback(() => {
    setSweep("loading");
    void loadArchivedThreads().then(() => setSweep(useApp.getState().archiveError ? "error" : "ready"));
  }, []);

  return { bots: visible, rows, sweep, retry, offline, offlineSince };
}
