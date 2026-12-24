// What a bot's chat list shows and does, shared by the desktop column (ChatList) and the phone's bottom sheet
// (ChatSwitcher): the same data, the same order, the same archived handling and the same way to start a chat.
import { useEffect, useMemo, useState } from "react";
import { loadArchivedThreads, toast, useApp } from "../../store";
import type { Bot, ThreadShell } from "../types";
import { createChat } from "./chatActions";
import { fold } from "./chatSearch";
import { botChats, groupChats, type ChatRow } from "./chats";
import { isOpen, useSkillOffers } from "./skillOffers";
import { chatLive, withOffer, type ChatLive } from "./chatStatus";
import { useQuietPass } from "./useQuietPass";
import { useLiveStuck } from "./useStuck";
import { isStuckSignal } from "./watchdog";
import { t } from "../i18n.ts";

/**
 * `query` narrows the list by title (the phone's sheet has a search box; the column passes none). The match is case and
 * accent blind, like every search in the app. `chatCount` stays the bot's own count, so "New chat" and the empty
 * invite don't depend on what the words left.
 */
export function useBotChats(bot: Bot, query = "") {
  const threads = useApp((state) => state.threads);
  const archivedThreads = useApp((state) => state.archivedThreads);
  const previews = useApp((state) => state.previews);
  const selected = useApp((state) => state.selectedThreadId ?? bot.mainThreadId);
  const all = useMemo(() => ({ ...archivedThreads, ...threads }), [threads, archivedThreads]);
  const everything = useMemo(() => botChats(bot, all, previews), [bot, all, previews]);
  const needle = fold(query.trim()).text;
  const { main, open, archived } = useMemo(() => {
    if (!needle) return everything;
    const matches = (chat: ChatRow) => fold(chat.title).text.includes(needle);
    return {
      main: everything.main && matches(everything.main) ? everything.main : null,
      open: everything.open.filter(matches),
      archived: everything.archived.filter(matches),
    };
  }, [everything, needle]);
  const groups = useMemo(() => groupChats(main, open), [main, open]);
  // What each chat is doing (its live line, its unread dot), from the shells the app already holds.
  const quiet = useQuietPass();
  const stuck = useLiveStuck(); // a working chat the watchdog flagged (#57)
  const offers = useSkillOffers((state) => state.offers);
  const lives = useMemo(() => {
    const result: Record<string, ChatLive> = {};
    for (const chat of [...(main ? [main] : []), ...open, ...archived]) {
      const shell = all[chat.threadId];
      const live = chatLive(shell, undefined, !!shell && quiet(shell as ThreadShell)); // a quiet pass is no news
      const offer = offers.find((one) => isOpen(one) && one.place.threadId === chat.threadId);
      result[chat.threadId] =
        live.kind === "working" && isStuckSignal(stuck[chat.threadId])
          ? { ...live, stuck: true }
          : offer
            ? withOffer(live, offer.instructions !== undefined)
            : live;
    }
    return result;
  }, [all, main, open, archived, quiet, stuck, offers]);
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
  // A chat that is archived and open sits inside the archived part, so the part opens to show where you are (once per
  // chat: closing it afterwards is the person's choice). Worked out while drawing, not in an effect.
  const selectedArchived = archived.some((chat) => chat.threadId === selected);
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (selectedArchived && shownFor !== selected) {
    setShownFor(selected);
    setShowArchived(true);
  }
  // Words that match an archived chat open the part too, so the match is in view (once per search: closing it is kept
  // until the words change).
  const [searchedFor, setSearchedFor] = useState("");
  if (needle && archived.length > 0 && searchedFor !== needle) {
    setSearchedFor(needle);
    setShowArchived(true);
  }

  /** Starts a chat and opens it. Resolves false when none was made (already starting one, or T3 refused). */
  const startChat = async () => {
    if (creating) return false;
    setCreating(true);
    try {
      await createChat(bot);
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : t("sm.newChatFailed"));
      return false;
    } finally {
      setCreating(false);
    }
  };

  return {
    groups,
    open,
    archived,
    chatCount: everything.open.length,
    /** Words were typed and no chat matches them anywhere: not Main, not the open chats, not the archived ones. */
    noMatch: !!needle && !main && open.length === 0 && archived.length === 0,
    selected,
    lives,
    creating,
    canCreate: !!bot.projectId,
    showArchived,
    toggleArchived: () => setShowArchived((shown) => !shown),
    startChat,
  };
}

export type BotChats = ReturnType<typeof useBotChats>;
