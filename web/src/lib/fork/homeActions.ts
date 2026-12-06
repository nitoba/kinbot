// fork: what the Home composer does: a new chat with the bot (the gateway creates it at the bot's access level, delivery 2),
// whose own draft then takes the message and sends it, exactly as the chat's composer would. From there the message is
// the chat's: its id, retries, offline queue, uploads and a failed send's Retry all live in that chat's composer.
import { selectThread, toast, useApp } from "../../store";
import { chatDraft } from "../chatDrafts";
import type { Bot } from "../types";
import { makeChat, renameChat } from "./chatActions";
import { titleFromMessage } from "./chats";
import { clearHomeBox } from "./homeBox";

/**
 * Starts a chat with the bot whose first message is `text` with `files`. Resolves once the chat exists, with its id;
 * rejects, having made nothing, when it can't be created, leaving the Home box as it was. The chat opens if the user is still on Home; anywhere else a
 * toast offers it.
 */
export async function askBot(bot: Bot, text: string, files: File[] = []) {
  const threadId = await makeChat(bot);
  const draft = chatDraft(bot, threadId);
  draft.setText(text);
  const uploads = draft.addFiles(files);
  clearHomeBox();
  if (useApp.getState().page === "home") selectThread(bot, threadId);
  else toast(`Started a chat with ${bot.name}.`, { href: "#", label: "Open", open: () => selectThread(bot, threadId) });
  void (async () => {
    await uploads;
    // A file that didn't upload has left the draft with its own toast: the rest waits in the chat for the user.
    if (draft.getSnapshot().attachments.length < files.length) return;
    draft.submit();
    // A name that doesn't arrive leaves "New chat", which the user can change.
    if (text.trim()) await renameChat(threadId, titleFromMessage(text)).catch(() => {});
  })();
  return threadId;
}
