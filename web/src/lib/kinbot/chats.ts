// Many chats per bot (delivery 2). A chat is a normal T3 thread in the bot's project, tagged
// `kinbot:chat` so it never gets mixed up with Kinbot's own threads in that project: the main
// conversation, room members, routines, drawing jobs, side chats and subagents.
import type { Bot, ThreadPreview, ThreadShell } from "../types.ts";
import { cleanTitle, parseChatRefs, type ChatRef } from "./chatRefs.ts";
import { titleMatches } from "./chatSearch.ts";
import { CHAT_TAG, NEW_CHAT_TITLE, isTaggedBotChat } from "../../../../shared/bot-chat.mts";
import { t } from "../i18n.ts";

export { CHAT_TAG, NEW_CHAT_TITLE };

export type ChatThread = Pick<
  ThreadShell,
  "id" | "projectId" | "title" | "archivedAt" | "pinnedAt" | "updatedAt" | "latestVisibleMessage" | "lineage"
> &
  Partial<Pick<ThreadShell, "latestUserMessageAt" | "latestRunCompletedAt">> & {
    tags?: readonly string[];
    createdAt?: string;
  };

/** The last message of each chat, read from the gateway (`lib/kinbot/chatPreviews.ts`): real T3 shells carry none. */
export type ChatPreviews = Readonly<Record<string, Pick<ThreadPreview, "text" | "at">>>;

/** A chat Kinbot created: a tagged, top-level thread of the bot's project. The gateway reads the same rule. */
export function isBotChat(bot: Pick<Bot, "projectId" | "mainThreadId">, thread: ChatThread) {
  return isTaggedBotChat(bot, thread);
}

export type ChatGroup = { id: "pinned" | "today" | "week" | "earlier"; label: string; chats: ChatRow[] };
export type ChatRow = {
  threadId: string;
  title: string;
  preview: string;
  at: string;
  main: boolean;
  pinned: boolean;
  archived: boolean;
  /** The chat has no message yet. */
  empty: boolean;
};

const DAY = 86_400_000;

type Activity = Pick<ChatThread, "updatedAt" | "latestUserMessageAt" | "latestRunCompletedAt"> & {
  createdAt?: string | null;
  latestVisibleMessage?: { updatedAt: string } | null;
};

/**
 * When something last happened in a chat: its newest message, sent message or finished run. Never `updatedAt` while
 * there is any of those: T3 moves it for metadata writes and when the gateway restarts, so it can say "just now" for a
 * chat that was quiet for days.
 */
export function chatActivity(thread: Activity, preview?: { at: string | null } | null): string {
  let latest: string | null = null;
  for (const at of [
    preview?.at,
    thread.latestUserMessageAt,
    thread.latestRunCompletedAt,
    thread.latestVisibleMessage?.updatedAt,
    thread.createdAt,
  ]) {
    if (at && Number.isFinite(Date.parse(at)) && (!latest || Date.parse(at) > Date.parse(latest))) latest = at;
  }
  return latest ?? thread.updatedAt;
}

function row(thread: ChatThread, main: boolean, preview: ChatPreviews[string] | undefined): ChatRow {
  return {
    threadId: thread.id,
    title: main ? t("words.main") : chatTitle(thread.title),
    preview: parseChatRefs(preview?.text ?? thread.latestVisibleMessage?.text ?? "")
      .text.replace(/\s+/g, " ")
      .trim(),
    at: chatActivity(thread, preview),
    empty: !preview && !thread.latestVisibleMessage && !thread.latestUserMessageAt && !thread.latestRunCompletedAt,
    main,
    pinned: !!thread.pinnedAt,
    archived: !!thread.archivedAt,
  };
}

/** The bot's chats: its main conversation plus every chat it has, archived ones apart. */
export function botChats(
  bot: Pick<Bot, "projectId" | "mainThreadId">,
  threads: Record<string, ChatThread>,
  previews: ChatPreviews = {},
) {
  const main = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
  const chats = Object.values(threads).filter((thread) => isBotChat(bot, thread));
  const open = chats.filter((thread) => !thread.archivedAt).map((thread) => row(thread, false, previews[thread.id]));
  const archived = chats
    .filter((thread) => thread.archivedAt)
    .map((thread) => row(thread, false, previews[thread.id]))
    .toSorted((a, b) => b.at.localeCompare(a.at));
  return { main: main ? row(main, true, previews[main.id]) : null, open, archived };
}

/**
 * Pinned first (the main conversation is always pinned), then by last activity in Today, This week
 * and Earlier. Empty groups are left out.
 */
export function groupChats(main: ChatRow | null, open: ChatRow[], now = Date.now()): ChatGroup[] {
  const byRecent = (a: ChatRow, b: ChatRow) => b.at.localeCompare(a.at);
  const pinned = [...(main ? [main] : []), ...open.filter((chat) => chat.pinned).toSorted(byRecent)];
  const rest = open.filter((chat) => !chat.pinned).toSorted(byRecent);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const age = (chat: ChatRow) => Date.parse(chat.at);
  const groups: ChatGroup[] = [
    { id: "pinned", label: t("words.pinned"), chats: pinned },
    { id: "today", label: t("words.today"), chats: rest.filter((chat) => age(chat) >= today) },
    {
      id: "week",
      label: t("words.thisWeek"),
      chats: rest.filter((chat) => age(chat) < today && age(chat) >= today - 6 * DAY),
    },
    { id: "earlier", label: t("words.earlier"), chats: rest.filter((chat) => age(chat) < today - 6 * DAY) },
  ];
  return groups.filter((group) => group.chats.length > 0);
}

/** A title from the first message, the way chat apps name a new chat. */
/** A chat's title as it is read: T3 keeps an untitled chat as `NEW_CHAT_TITLE`, shown in the reader's language. */
export const chatTitle = (title: string | null | undefined) =>
  !title || title === NEW_CHAT_TITLE ? t("words.newChat") : title;

export function titleFromMessage(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return NEW_CHAT_TITLE;
  return line.length <= 48 ? line : `${line.slice(0, 47).trimEnd()}…`;
}

/**
 * The conversations the @ menu offers: this bot's main conversation and open chats (never another bot's, never an
 * archived one, never the conversation being typed in, never one already chosen), the ones whose title matches the
 * query first by recency.
 */
export function chatRefOptions(
  bot: Pick<Bot, "projectId" | "mainThreadId">,
  threads: Record<string, ChatThread>,
  query: string,
  skip: readonly string[],
  limit = 5,
): ChatRef[] {
  if (!bot.projectId) return [];
  const { main, open } = botChats(bot, threads);
  const rows = [...(main ? [main] : []), ...open.toSorted((a, b) => b.at.localeCompare(a.at))];
  const needle = query.trim();
  return rows
    .filter((chat) => !skip.includes(chat.threadId) && (!needle || titleMatches(chat.title, needle)))
    .slice(0, limit)
    .map((chat) => ({ threadId: chat.threadId, title: cleanTitle(chat.title) }));
}
