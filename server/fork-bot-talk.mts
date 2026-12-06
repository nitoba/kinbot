// fork: the Bot map's "who works with whom", the server half.
//
// Threebot's `bot-map.mts` counts the messages one Bot's agent sent into another Bot's main conversation, but it keeps
// no time, so it can't answer "last 24 h" or "last 7 days". It now saves when each message arrived (`times`), and this
// lists them: one entry per message, who sent it, who got it, when, and which thread sent it (the app names the
// exchange after that thread's title). The app turns the list into lines and counts (web/src/lib/fork/botTalk.ts).
import { botThreadOwner, type BotThread } from "./auto-update.mts";
import type { Bot } from "./main-bot.mts";

type TalkBot = Pick<Bot, "slug" | "projectId" | "mainThreadId"> & { adopted?: boolean };
type TalkThread = Pick<BotThread, "id" | "projectId" | "lineage">;
type TalkReceiver = { messages: Record<string, string>; times?: Record<string, string> };

export type BotMessage = { id: string; from: string; to: string; at: string; threadId: string };

/** The longest range the app shows (30 days) and a day of slack for a clock a little off. */
export const TALK_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * Every message one Bot's thread sent into another Bot's main conversation, oldest first. A message without a time, from
 * the same Bot, from a thread no Bot owns, or older than `since` is left out: nothing here is guessed.
 */
export function botMessages(
  bots: TalkBot[],
  senders: Record<string, TalkThread>,
  receivers: Record<string, TalkReceiver>,
  since = 0,
): BotMessage[] {
  const owner = botThreadOwner(bots);
  const out: BotMessage[] = [];
  for (const { slug: to, mainThreadId } of bots) {
    const receiver = mainThreadId ? receivers[mainThreadId] : undefined;
    if (!receiver?.times) continue;
    for (const [id, threadId] of Object.entries(receiver.messages)) {
      const from = owner(senders[threadId] ?? { id: threadId })?.slug;
      const at = receiver.times[id];
      const ms = at ? Date.parse(at) : NaN;
      if (!from || from === to || !Number.isFinite(ms) || ms < since) continue;
      out.push({ id, from, to, at: new Date(ms).toISOString(), threadId });
    }
  }
  return out.toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
