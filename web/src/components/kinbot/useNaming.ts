// "Giving it a name…" (#293): a new chat's first answer is on its way, and when it is done its bot may name the chat. It says so
// only for a chat nobody named yet, still on its first run and working; the moment the run ends, or the chat has a name, it is gone.
import type { ChatRow } from "../../lib/kinbot/chats";
import type { ChatLive } from "../../lib/kinbot/chatStatus";
import { useChatTitles } from "../../lib/kinbot/chatTitles";
import { useApp } from "../../store";

export function useNaming(chat: Pick<ChatRow, "threadId" | "main" | "archived">, live: ChatLive | undefined): boolean {
  const named = useChatTitles((state) => !!state.titles[chat.threadId]);
  // The runs this chat has had, when the app holds them: the first one is the one that is named after.
  const runs = useApp((state) =>
    state.threadData[chat.threadId]?.loaded ? Object.keys(state.threadData[chat.threadId]!.runs).length : 0,
  );
  return !chat.main && !chat.archived && !named && live?.kind === "working" && runs === 1;
}
