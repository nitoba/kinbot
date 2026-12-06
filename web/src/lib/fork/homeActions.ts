// fork: what the Home composer does: a new chat with the bot (the gateway creates it at the bot's access level, delivery 2),
// with the message sent in it, then opened. The chat is named after the message, the way a chat app names a new chat.
import { useSyncExternalStore } from "react";
import { selectThread, sendMessage, toast, useApp } from "../../store";
import type { Attachment } from "../../store";
import { previouslyRejected } from "../chatDrafts";
import { T3RpcError, uuid } from "../t3";
import type { Bot } from "../types";
import { makeChat, renameChat } from "./chatActions";
import { titleFromMessage } from "./chats";

/**
 * A Home message on its way, or one that didn't go out. It lives here, not in Home, so leaving Home and coming back
 * finds it. `threadId` is the chat an earlier try made, and `messageId` the id every try sends it under, so a retry
 * after a lost answer is the same message to T3, never a second one.
 */
export type HeldAsk = {
  slug: string;
  text: string;
  attachments: Attachment[];
  threadId: string | null;
  messageId: string;
  sending: boolean;
};

let held: HeldAsk | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
function hold(next: HeldAsk | null) {
  held = next;
  for (const listener of listeners) listener();
}

export const useHeldAsk = () =>
  useSyncExternalStore(
    subscribe,
    () => held,
    () => null,
  );

/** A chat a retry can still send into: on this device, and neither archived nor deleted. */
function stillOpen(threadId: string) {
  const { threads, archivedThreads } = useApp.getState();
  return !!threads[threadId] && !threads[threadId].archivedAt && !archivedThreads[threadId];
}

/**
 * Sends `text` as the first message of a new chat with the bot. A failed send keeps the message held, so the retry goes
 * to the same chat under the same id. The chat opens when the send lands only if the user is still on Home; anywhere
 * else a toast offers it.
 */
export async function askBot(bot: Bot, text: string, attachments: Attachment[] = []) {
  if (held?.sending) return;
  const was = held?.slug === bot.slug ? held : null;
  const reuse = !!was?.threadId && stillOpen(was.threadId);
  // A message never dispatched (its chat wasn't made) keeps its id; one aimed at a chat that's gone starts over.
  let ask: HeldAsk = {
    slug: bot.slug,
    text,
    attachments,
    threadId: reuse ? was!.threadId : null,
    messageId: was && (reuse || !was.threadId) ? was.messageId : uuid(),
    sending: true,
  };
  hold(ask);
  try {
    const threadId = ask.threadId ?? (await makeChat(bot));
    hold((ask = { ...ask, threadId }));
    try {
      await sendMessage(bot.slug, text, attachments, threadId, ask.messageId);
    } catch (error) {
      // Only T3 saying it refused this id proves a new id can't send the message twice.
      if (!(error instanceof T3RpcError && previouslyRejected(error.cause))) throw error;
      hold((ask = { ...ask, messageId: uuid() }));
      await sendMessage(bot.slug, text, attachments, threadId, ask.messageId);
    }
    hold(null);
    if (useApp.getState().page === "home") selectThread(bot, threadId);
    else
      toast(`Sent to ${bot.name} in a new chat.`, {
        href: "#",
        label: "Open",
        open: () => selectThread(bot, threadId),
      });
    // The chat exists and has its message; a name that doesn't arrive leaves "New chat", which the user can change.
    if (text.trim()) await renameChat(threadId, titleFromMessage(text)).catch(() => {});
  } catch (error) {
    hold({ ...ask, sending: false });
    throw error;
  }
}
