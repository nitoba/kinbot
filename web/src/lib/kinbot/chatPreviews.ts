// The last message of every bot chat, for All chats, Home, the chat lists and the hover card. Real T3 sends
// `latestVisibleMessage: null` on every thread shell, so the words come from the gateway's `/api/thread-previews` (the
// one upstream reads for each bot's main conversation). A chat is asked for again only when its `updatedAt` stamp moved;
// the gateway keeps its own cache by the same stamp.
import { isTaggedBotChat } from "../../../../shared/bot-chat.mts";
import { get, PREVIEWS_KEY, set, storeShared } from "../../store/context";
import { api } from "../api";
import type { Bot, ThreadPreview, ThreadShell } from "../types";

/** The gateway refuses more stamps than this in one request. */
const BATCH = 200;

/** The stamps of the bots' chats whose preview hasn't been read at their current stamp. */
export function staleChatStamps(
  bots: readonly Pick<Bot, "projectId" | "mainThreadId">[],
  threads: Readonly<Record<string, ThreadShell>>,
  read: ReadonlyMap<string, string>,
): Record<string, string> {
  const owners = bots.filter((bot) => bot.projectId);
  const stamps: Record<string, string> = {};
  for (const thread of Object.values(threads)) {
    if (read.get(thread.id) === thread.updatedAt) continue;
    if (owners.some((bot) => isTaggedBotChat(bot, thread))) stamps[thread.id] = thread.updatedAt;
  }
  return stamps;
}

const read = new Map<string, string>();
let running: Promise<void> | null = null;
let again = false;

/** Reads the previews of the chats that changed, a batch at a time. Calls that land while one runs fold into one more. */
export function refreshChatPreviews(fetch = api.threadPreviews): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      const { bots, threads } = get();
      const entries = Object.entries(staleChatStamps(Object.values(bots), threads, read));
      for (let at = 0; at < entries.length; at += BATCH) {
        const stamps = Object.fromEntries(entries.slice(at, at + BATCH));
        const previews = await fetch(stamps).catch(() => null);
        if (!previews) continue;
        // The gateway leaves out a chat whose projection failed and retries it on the next request, so only a chat it
        // answered, or one with nothing to answer, counts as read.
        for (const [id, stamp] of Object.entries(stamps)) {
          const thread = get().threads[id];
          const silent = !thread?.latestUserMessageAt && !thread?.latestRunCompletedAt;
          if (previews[id] || silent) read.set(id, stamp);
        }
        // A chat that moved while the request ran is read again on the next pass.
        const current: Record<string, ThreadPreview> = Object.fromEntries(
          Object.entries(previews).filter(([id]) => get().threads[id]?.updatedAt === stamps[id]),
        );
        if (Object.keys(current).length) set((state) => ({ previews: { ...state.previews, ...current } }));
      }
    } while (again);
    if (storeShared.forgetting) return; // signed out: nothing is kept
    try {
      localStorage.setItem(PREVIEWS_KEY, JSON.stringify(get().previews));
    } catch {
      // The cache only speeds up the next launch.
    }
  })().finally(() => {
    running = null;
  });
  return running;
}
