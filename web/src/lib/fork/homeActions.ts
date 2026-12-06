// fork: what the Home composer does: a new chat with the bot (the gateway creates it at the bot's access level, delivery 2),
// opened, with the message sent in it. The chat is named after the message, the way a chat app names a new chat.
import { sendMessage } from "../../store";
import type { Attachment } from "../../store";
import type { Bot } from "../types";
import { createChat, renameChat } from "./chatActions";
import { titleFromMessage } from "./chats";

export async function askBot(bot: Bot, text: string, attachments: Attachment[] = []) {
  const threadId = await createChat(bot);
  await sendMessage(bot.slug, text, attachments, threadId);
  // The chat exists and has its message; a name that doesn't arrive leaves "New chat", which the user can change.
  if (text.trim()) await renameChat(threadId, titleFromMessage(text)).catch(() => {});
  return threadId;
}
