// fork: the Bot map's "who works with whom", the server half.
//
// Threebot's `bot-map.mts` counts the messages one Bot's agent sent into another Bot's main conversation, but it keeps
// no time, so it can't answer "last 24 h" or "last 7 days". It now saves when each message arrived (`times`), and this
// lists them: one entry per message, who sent it, who got it, when, and which thread sent it (the app names the
// exchange after that thread's title). The app turns the list into lines and counts (web/src/lib/fork/botTalk.ts).
import { isTaggedBotChat } from "../shared/bot-chat.mts";
import { botThreadOwner, type BotThread } from "./auto-update.mts";
import type { Bot } from "./main-bot.mts";

type TalkBot = Pick<Bot, "slug" | "projectId" | "mainThreadId"> & {
  adopted?: boolean;
  ownedThreadIds?: Iterable<string>;
};
type TalkThread = Pick<BotThread, "id" | "projectId" | "lineage"> & { tags?: readonly string[] | null };
type RoomMembers = {
  members: { slug: string; threadId?: string | null }[];
  formerMembers: { slug: string; threadId?: string | null }[];
};
type TalkReceiver = { messages: Record<string, string>; times?: Record<string, string> };

export type BotMessage = { id: string; from: string; to: string; at: string; threadId: string };

/** The longest range the app shows (30 days) and a day of slack for a clock a little off. */
export const TALK_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * The times worth keeping: those within TALK_WINDOW_MS of `now`, the only ones `botMessages` serves. An older message
 * keeps its entry in `messages`, which is what the all-time counts read, so dropping its time loses nothing.
 */
export function recentTimes(times: Record<string, string> | undefined, now: number) {
  if (!times) return times;
  return Object.fromEntries(Object.entries(times).filter(([, at]) => !(Date.parse(at) < now - TALK_WINDOW_MS)));
}

/** Each Bot with the threads it speaks in rooms, which are plain threads of its project and so known only from the rooms. */
export function withRoomThreads<B extends TalkBot>(bots: B[], rooms: RoomMembers[]): B[] {
  const owned = new Map<string, string[]>();
  for (const room of rooms) {
    for (const { slug, threadId } of [...room.members, ...room.formerMembers]) {
      if (threadId) owned.set(slug, [...(owned.get(slug) ?? []), threadId]);
    }
  }
  return bots.map((bot) => ({
    ...bot,
    ownedThreadIds: [...(bot.ownedThreadIds ?? []), ...(owned.get(bot.slug) ?? [])],
  }));
}

/**
 * The Bot a sending thread belongs to, only when Kinbot knows the thread is the Bot's: its main thread or a room
 * thread it owns, a thread started under one of those, or one of its tagged chats. Being in the Bot's project
 * is not enough: a person can open their own T3 conversation there, and what it sends is not the Bot's work.
 */
function senderBot<B extends TalkBot>(bots: B[], senders: Record<string, TalkThread>) {
  const owner = botThreadOwner(bots);
  return (threadId: string): B | undefined => {
    const thread = senders[threadId] ?? { id: threadId };
    // A side chat is the person's own aside, even under a Bot's conversation: its sends are theirs.
    if ((thread.lineage as { sideChat?: boolean } | null | undefined)?.sideChat) return undefined;
    return owner({ id: thread.id, lineage: thread.lineage }) ?? bots.find((bot) => isTaggedBotChat(bot, thread));
  };
}

/**
 * Every message one Bot's thread sent into another Bot's main conversation, oldest first. A message without a time, from
 * the same Bot, from a thread `senderBot` can't tie to a Bot, or older than `since` is left out: nothing here is guessed.
 */
export function botMessages(
  bots: TalkBot[],
  senders: Record<string, TalkThread>,
  receivers: Record<string, TalkReceiver>,
  since = 0,
): BotMessage[] {
  const owner = senderBot(bots, senders);
  const out: BotMessage[] = [];
  for (const { slug: to, mainThreadId } of bots) {
    const receiver = mainThreadId ? receivers[mainThreadId] : undefined;
    if (!receiver?.times) continue;
    for (const [id, threadId] of Object.entries(receiver.messages)) {
      const from = owner(threadId)?.slug;
      const at = receiver.times[id];
      const ms = at ? Date.parse(at) : NaN;
      if (!from || from === to || !Number.isFinite(ms) || ms < since) continue;
      out.push({ id, from, to, at: new Date(ms).toISOString(), threadId });
    }
  }
  return out.toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
