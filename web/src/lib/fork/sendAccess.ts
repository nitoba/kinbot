// fork: a message to a thread of a bot goes out only at the bot's access level. The app doesn't write a thread's mode
// itself (the gateway owns that, in the bot's queue); when the thread's shell shows a mode other than the bot's, this asks
// the gateway to repair it first, and the send waits for the answer. A repair that fails stops the send: the message stays
// in the composer (or the outbox) with its id, never goes out at the wrong mode, and a retry sends it under the same id.
import { api } from "../api";
import { botsOf } from "./access";
import { isBotChat } from "./chats";
import { threadTarget } from "../t3";
import { runtimeMode } from "../../store/botsSlice";
import { get } from "../../store/context";
import type { Bot } from "../types";

/** The gateway could not put a thread at its bot's level, so a message to it was not sent. */
export class AccessNotApplied extends Error {
  name = "AccessNotApplied";
}

/** The bot whose main conversation or chat this thread is. Anything else in a bot's project isn't the bot's. */
export function botOfThread(state: ReturnType<typeof get>, threadId: string): Bot | undefined {
  const bots = botsOf(state.bots);
  const main = bots.find((bot) => bot.mainThreadId === threadId);
  if (main) return main;
  const thread = state.threads[threadId];
  const owner = bots.find((bot) => thread && bot.projectId && bot.projectId === thread.projectId);
  return owner && thread && isBotChat(owner, thread) ? owner : undefined;
}

/**
 * Before a send: when the thread belongs to a bot and its mode differs from the bot's effective one, the gateway repairs
 * it (`POST /api/bots/:slug/chats/:threadId/ensure`). Resolves when the thread is at the bot's mode; rejects otherwise.
 */
export async function ensureAccessBeforeSend(threadId: string) {
  if (threadTarget(threadId).environmentId) return; // another machine's threads aren't this gateway's bots'
  const state = get();
  const bot = botOfThread(state, threadId);
  if (!bot) return;
  const shown = state.threads[threadId]?.runtimeMode;
  // T3's shell always carries the mode; a thread this device hasn't got a shell for has nothing to compare.
  if (!shown || shown === runtimeMode(state, bot)) return;
  try {
    await api.ensureBotThread(bot.slug, threadId);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new AccessNotApplied(
      `${bot.name}'s access level isn't applied to this chat yet, so the message wasn't sent. ${why}`,
    );
  }
}
