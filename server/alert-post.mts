// How a machine alert reaches a bot's main thread. The alert goes through the bot's access queue (the thread is
// put at the bot's mode, acknowledged, then the message is sent in the same turn), and T3 bounds the dispatch itself.
import { isBotPaused } from "./bot-pause-gate.mts";
import { randomUUID } from "node:crypto";
import type { WithThreadAccess } from "./access-levels.mts";
import { withTimeout } from "./timeout.mts";
import { onCodex, quiet } from "../shared/prompt-words.mts";

type Dispatcher = { dispatch: (command: object, options: { timeoutMs: number }) => Promise<unknown> };

/** How long the alert's dispatch may take; the client drops it after that (the access queue puts no deadline on it). */
export const ALERT_DISPATCH_TIMEOUT_MS = 15_000;

/** How long an alert waits to reach the T3 that holds the thread before it gives up (and is retried later). */
export const ALERT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * The connection an alert uses: the client of the machine that holds the bot's main thread (a bot may live on another
 * machine), bounded as it always was. `environmentForThread` says which machine that is.
 */
export function createAlertConnect<Client>({
  environmentForThread,
  connect,
  timeoutMs = ALERT_CONNECT_TIMEOUT_MS,
}: {
  environmentForThread: (threadId: string) => Promise<string | null>;
  connect: (environmentId: string | null) => Promise<Client>;
  timeoutMs?: number;
}) {
  return async (mainThreadId: string): Promise<Client> =>
    withTimeout(connect(await environmentForThread(mainThreadId)), timeoutMs, "T3 timed out");
}

export function createAlertPost({
  connect,
  bots,
  withThreadAccess,
  timeoutMs = ALERT_DISPATCH_TIMEOUT_MS,
  keep,
}: {
  /** (section 54) The bot is paused: the alert waits with what else waits for it, instead of being lost. */
  keep?: (slug: string, threadId: string, command: Record<string, unknown>) => Promise<void>;
  /** The T3 that holds this thread (a Bot may live on another machine), bounded by the caller. */
  connect: (mainThreadId: string) => Promise<Dispatcher>;
  bots: () => Promise<Array<{ slug: string; mainThreadId?: string | null; model?: unknown }>>;
  withThreadAccess: WithThreadAccess;
  timeoutMs?: number;
}) {
  /**
   * Posts `text` to a bot's main thread under `messageId`: a retry of the same alert passes the same id. The command id
   * is the message id, so a retry after a lost answer is the same command and T3 runs it once. `slug`: the bot whose thread it is,
   * when it is another conversation of its own and not its main one.
   */
  return async (mainThreadId: string, text: string, messageId: string = randomUUID(), slug?: string) => {
    const owner = (await bots()).find((bot) => (slug ? bot.slug === slug : bot.mainThreadId === mainThreadId));
    const command = {
      commandId: messageId,
      type: "message.dispatch",
      threadId: mainThreadId,
      messageId,
      text: quiet(text, onCodex(owner?.model)), // It may hold a conversation's title, or a machine's name
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "queue_after_active" },
    };
    const send = async () => (await connect(mainThreadId)).dispatch(command, { timeoutMs });
    try {
      return await (owner ? withThreadAccess(owner.slug, mainThreadId, send) : send());
    } catch (error) {
      if (!keep || !isBotPaused(error)) throw error;
      return await keep(error.slug, mainThreadId, command);
    }
  };
}
