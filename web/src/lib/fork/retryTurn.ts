// fork: "Try again" for a turn that got nowhere (#57): one that ended with no reply, one the watchdog says is stuck, one
// that failed. It sends the person's message again, once. The id of that message comes from the one it repeats
// (`retryMessageId`), and T3 keeps a command's id, so a double click, a reconnect or a second device cannot make two.
// This page also remembers what it already asked for, so the second click does not even leave the browser.
import { interrupt, sendMessage, threadClient, threadTarget, toast, useApp } from "../../store";
import type { Bot } from "../types";
import { lastPersonMessage, lastPersonMessageOfProjection, retryMessageId, type ResendableMessage } from "./silentTurn";

export type RetryResult = "sent" | "already" | "nothing";

/** What this page asked for already, by the id it was sent with. A failed send is taken back, so it can be asked again. */
const asked = new Map<string, Promise<RetryResult>>();

const inThread = (threadId: string, id: string) =>
  Object.values(useApp.getState().threadData[threadId]?.items ?? {}).some((item) => item.messageId === id);

/** Sends `message` again to `threadId`. Asking again for the same message is "already", never a second message. */
export function retryTurn(bot: Pick<Bot, "slug">, threadId: string, message: ResendableMessage): Promise<RetryResult> {
  const id = retryMessageId(message.id);
  const key = `${threadId}:${id}`;
  const pending = asked.get(key);
  if (pending) return pending.then(() => "already");
  if (inThread(threadId, id)) return Promise.resolve("already");
  const environmentId = threadTarget(threadId).environmentId;
  const send = sendMessage(
    bot.slug,
    message.text,
    message.attachments.map((attachment) => ({ ...attachment, ...(environmentId ? { environmentId } : {}) })),
    threadId,
    id,
  ).then(
    (): RetryResult => "sent",
    (error: unknown) => {
      asked.delete(key);
      throw error;
    },
  );
  asked.set(key, send);
  return send;
}

/** The message a thread's latest turn answered: from what this page holds, else from T3's projection of the thread. */
export async function messageToRepeat(threadId: string): Promise<ResendableMessage | null> {
  const data = useApp.getState().threadData[threadId];
  const held = data?.loaded ? lastPersonMessage(Object.values(data.runs), Object.values(data.items)) : null;
  if (held) return held.message;
  const projection = await threadClient(threadId)
    .call<{ runs?: unknown; messages?: unknown }>("orchestration.getThreadProjection", {
      threadId: threadTarget(threadId).threadId,
    })
    .catch(() => null);
  return lastPersonMessageOfProjection(projection);
}

/**
 * "Try again" on a thread: the person's last message goes again. `stop`: the turn is still running (stuck), so it is
 * stopped first; the new message then starts a clean turn instead of waiting in line behind one that never ends.
 */
export function tryAgain(
  bot: Pick<Bot, "slug" | "name">,
  threadId: string,
  { stop = false, message }: { stop?: boolean; message?: ResendableMessage | null } = {},
): Promise<RetryResult> {
  // One "Try again" per thread at a time: a second press while the first is still stopping the run joins it.
  const going = trying.get(threadId);
  if (going) return going;
  const attempt = (async (): Promise<RetryResult> => {
    const repeat = message ?? (await messageToRepeat(threadId));
    if (!repeat) {
      toast(`There's nothing to send ${bot.name} again here. Open the chat and write it again.`);
      return "nothing";
    }
    if (stop) await interrupt(threadId);
    return retryTurn(bot, threadId, repeat);
  })().finally(() => trying.delete(threadId));
  trying.set(threadId, attempt);
  return attempt;
}
const trying = new Map<string, Promise<RetryResult>>();
