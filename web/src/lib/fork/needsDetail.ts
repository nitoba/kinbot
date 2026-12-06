// fork: what the Needs you detail pane says besides the request itself (frames g9JD5T and PVCls): the bot's last
// message in the thread, and whether earlier ones are hidden. Read from the thread's loaded items only: a thread that
// hasn't arrived says nothing, and nothing here is written for the bot.
import { previewMessages } from "./allChats.ts";

/** The bot's latest message in the thread and whether anything came before it; null when it hasn't said anything yet. */
export function lastBotMessage(
  items: Readonly<Record<string, { id: string; type: string; ordinal: number; text?: unknown }>> | undefined,
  { room = false, moreHistory = false }: { room?: boolean; moreHistory?: boolean } = {},
): { id: string; text: string; earlierHidden: boolean } | null {
  if (!items) return null;
  const { messages } = previewMessages(items, Number.MAX_SAFE_INTEGER, room);
  const index = messages.findLastIndex((message) => message.role === "assistant");
  if (index === -1) return null;
  const { id, text } = messages[index];
  return { id, text, earlierHidden: index > 0 || moreHistory };
}

/** What a reply to the request does: an approval is declined first, so the words are the answer "instead". */
export function replyDeclines(kind: "approval" | "question" | "failed", requestId: string | null) {
  return kind === "approval" && !!requestId;
}
