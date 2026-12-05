// fork: a message to a thread of a bot goes out only at the bot's access level. The app doesn't write a thread's mode
// itself (the gateway owns that, in the bot's queue). A live send compares the thread's shell mode with the bot's and
// asks the gateway to repair a difference first; a send replayed from the outbox always asks, because what this device
// cached before it went away can be older than the level the gateway saved. The send waits for the answer. A repair
// that fails stops the send: the message stays in the composer (or the outbox) with its id, never goes out at the
// wrong mode, and a retry sends it under the same id.
import { api } from "../api";
import { botsOf } from "./access";
import { isBotChat } from "./chats";
import { threadTarget } from "../t3";
import { runtimeMode } from "../../store/botsSlice";
import { get } from "../../store/context";
import { toast } from "../../store/uiSlice";
import type { Bot } from "../types";

/** How long a send waits for the gateway to put the thread at its bot's level before holding the message. */
export const ENSURE_TIMEOUT_MS = 20_000;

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
 * Before a send: when the thread belongs to a bot, the gateway puts it at the bot's mode
 * (`POST /api/bots/:slug/chats/:threadId/ensure`). A live send asks only when the thread's mode differs from the bot's
 * effective one; a `replay` (an outbox entry) always asks, and for a thread this device hasn't loaded it asks the gateway
 * by the thread's id alone (`POST /api/access/threads/:threadId/ensure`), since only the gateway knows whose it is.
 * Resolves when the thread is at its bot's mode, or is no bot's; rejects otherwise.
 */
export async function ensureAccessBeforeSend(threadId: string, { replay = false }: { replay?: boolean } = {}) {
  if (threadTarget(threadId).environmentId) return; // another machine's threads aren't this gateway's bots'
  const state = get();
  const bot = botOfThread(state, threadId);
  if (!bot) {
    if (replay && !state.threads[threadId]) {
      await ensureOrHold("The", () => api.ensureThreadAccess(threadId, AbortSignal.timeout(ENSURE_TIMEOUT_MS)));
    }
    return;
  }
  const shown = state.threads[threadId]?.runtimeMode;
  // T3's shell always carries the mode; a thread this device hasn't got a shell for has nothing to compare.
  if (!replay && (!shown || shown === runtimeMode(state, bot))) return;
  // Bounded: the bot's queue can be busy (a slow room send), and a held message must not stall the outbox.
  await ensureOrHold(`${bot.name}'s`, () =>
    api.ensureBotThread(bot.slug, threadId, AbortSignal.timeout(ENSURE_TIMEOUT_MS)),
  );
}

/** The gateway's ensure, or an `AccessNotApplied` that holds the message back. */
async function ensureOrHold(whose: string, ensure: () => Promise<unknown>) {
  try {
    await ensure();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new AccessNotApplied(
      `${whose} access level isn't applied to this chat yet, so the message wasn't sent. ${why}`,
    );
  }
}

/** A held message is retried with a modest backoff: 5 s, doubling, never more than a minute apart. */
const HELD_RETRY_MS = 5_000;
const HELD_RETRY_MAX_MS = 60_000;
let heldFailures = 0;
let heldTimer: ReturnType<typeof setTimeout> | undefined;
const told = new Set<string>();

/**
 * After a pass over the outbox: the entries whose repair failed stay queued (the pass went on to other threads). Says why,
 * once per reason, and tries again later; `again` also runs sooner whenever the bots refresh or the gateway reports a level applied.
 */
export function holdBack(held: AccessNotApplied[], again: () => void) {
  clearTimeout(heldTimer);
  if (!held.length) {
    heldFailures = 0;
    told.clear();
    return;
  }
  for (const { message } of held) {
    if (told.has(message)) continue;
    told.add(message);
    toast(message);
  }
  heldTimer = setTimeout(again, Math.min(HELD_RETRY_MAX_MS, HELD_RETRY_MS * 2 ** heldFailures));
  (heldTimer as { unref?: () => void }).unref?.();
  heldFailures += 1;
}
