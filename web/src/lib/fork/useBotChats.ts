// fork: what a bot's chat list shows and does, shared by the desktop column (ChatList) and the phone's bottom sheet
// (ChatSwitcher): the same data, the same order, the same archived handling and the same way to start a chat.
import { useEffect, useMemo, useState } from "react";
import { loadArchivedThreads, toast, useApp } from "../../store";
import type { Bot } from "../types";
import { createChat } from "./chatActions";
import { botChats, groupChats } from "./chats";

export function useBotChats(bot: Bot) {
  const threads = useApp((state) => state.threads);
  const archivedThreads = useApp((state) => state.archivedThreads);
  const selected = useApp((state) => state.selectedThreadId ?? bot.mainThreadId);
  const all = useMemo(() => ({ ...archivedThreads, ...threads }), [threads, archivedThreads]);
  const { main, open, archived } = useMemo(() => botChats(bot, all), [bot, all]);
  const groups = useMemo(() => groupChats(main, open), [main, open]);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  // Archived chats live outside the live shell: read them for the count when the list mounts (the page remounts it per
  // bot, under the bot's ErrorBoundary key), and again when the archived part opens.
  useEffect(() => {
    void loadArchivedThreads();
  }, []);
  useEffect(() => {
    if (showArchived) void loadArchivedThreads();
  }, [showArchived]);

  /** Starts a chat and opens it. Resolves false when none was made (already starting one, or T3 refused). */
  const startChat = async () => {
    if (creating) return false;
    setCreating(true);
    try {
      await createChat(bot);
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't start a new chat.");
      return false;
    } finally {
      setCreating(false);
    }
  };

  return {
    groups,
    open,
    archived,
    selected,
    creating,
    canCreate: !!bot.projectId,
    showArchived,
    toggleArchived: () => setShowArchived((shown) => !shown),
    startChat,
  };
}

export type BotChats = ReturnType<typeof useBotChats>;
