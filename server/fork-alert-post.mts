// fork: how a machine alert reaches a bot's main thread. The alert goes through the bot's access queue (the thread is
// put at the bot's mode, acknowledged, then the message is sent in the same turn), and T3 bounds the dispatch itself.
import { randomUUID } from "node:crypto";
import type { WithThreadAccess } from "./fork-access.mts";

type Dispatcher = { dispatch: (command: object, options: { timeoutMs: number }) => Promise<unknown> };

/** How long the alert's dispatch may take; the client drops it after that (the access queue puts no deadline on it). */
export const ALERT_DISPATCH_TIMEOUT_MS = 15_000;

export function createAlertPost({
  connect,
  bots,
  withThreadAccess,
  timeoutMs = ALERT_DISPATCH_TIMEOUT_MS,
}: {
  /** The T3 that holds this thread (a Bot may live on another machine), bounded by the caller. */
  connect: (mainThreadId: string) => Promise<Dispatcher>;
  bots: () => Promise<Array<{ slug: string; mainThreadId?: string | null }>>;
  withThreadAccess: WithThreadAccess;
  timeoutMs?: number;
}) {
  /**
   * Posts `text` to a bot's main thread under `messageId`: a retry of the same alert passes the same id. The command id
   * is the message id, so a retry after a lost answer is the same command and T3 runs it once.
   */
  return async (mainThreadId: string, text: string, messageId: string = randomUUID()) => {
    const send = async () =>
      (await connect(mainThreadId)).dispatch(
        {
          commandId: messageId,
          type: "message.dispatch",
          threadId: mainThreadId,
          messageId,
          text,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "queue_after_active" },
        },
        { timeoutMs },
      );
    const owner = (await bots()).find((bot) => bot.mainThreadId === mainThreadId);
    return owner ? withThreadAccess(owner.slug, mainThreadId, send) : send();
  };
}
