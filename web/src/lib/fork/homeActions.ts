// fork: what the Home composer does: a new chat with the bot (the gateway creates it at the bot's access level, delivery 2),
// with the message sent in it, then opened. The chat is named after the message, the way a chat app names a new chat.
import { selectThread, sendMessage } from "../../store";
import type { Attachment } from "../../store";
import type { Bot } from "../types";
import { makeChat, renameChat } from "./chatActions";
import { titleFromMessage } from "./chats";

/** A chat made for a message that didn't go out yet. A retry sends into it instead of making another. */
export type Draft = { slug: string; threadId: string };

/**
 * Sends `text` as the first message of a new chat with the bot and opens that chat. Home stays until the message is
 * sent, so a failed send leaves the words on Home. `onMade` hears the new chat before the send, and `made` is the chat
 * an earlier try made for this draft.
 */
export async function askBot(
  bot: Bot,
  text: string,
  attachments: Attachment[] = [],
  { made, onMade }: { made?: Draft | null; onMade?: (draft: Draft) => void } = {},
) {
  const threadId = made?.slug === bot.slug ? made.threadId : await makeChat(bot);
  onMade?.({ slug: bot.slug, threadId });
  await sendMessage(bot.slug, text, attachments, threadId);
  selectThread(bot, threadId);
  // The chat exists and has its message; a name that doesn't arrive leaves "New chat", which the user can change.
  if (text.trim()) await renameChat(threadId, titleFromMessage(text)).catch(() => {});
  return threadId;
}
