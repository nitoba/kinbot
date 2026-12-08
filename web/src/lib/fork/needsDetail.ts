// fork: what the Needs you detail pane says besides the request itself (frames g9JD5T and PVCls): the bot's last
// message in the thread, and whether earlier ones are hidden. Read from the thread's loaded items only: a thread that
// hasn't arrived says nothing, and nothing here is written for the bot.
import { previewMessages } from "./allChats.ts";
import { sameRequest } from "./needsYou.ts";
import { findRequest, requestStatus } from "../runtimeRequests.ts";
import type { RuntimeRequest, TurnItem } from "../types.ts";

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

/** What a reply to the request does: an approval is declined too, so the words are the answer "instead". */
export function replyDeclines(kind: "approval" | "question" | "failed" | "stuck" | "missed", requestId: string | null) {
  return kind === "approval" && !!requestId;
}

/** Whether the thread's loaded copy still has the request waiting on the person (false when it isn't loaded). */
export function requestWaiting(
  data: { items?: Record<string, TurnItem>; requests?: Record<string, RuntimeRequest> } | undefined,
  requestId: string,
) {
  const item = data?.items && Object.values(data.items).find((candidate) => sameRequest(candidate, requestId));
  return !!item && requestStatus(item, findRequest(data.requests ?? {}, requestId)) === "pending";
}

/**
 * How a reply sent "instead" of an approval ended. `sent`: the words went out and the request is no longer waiting
 * (declined, or answered meanwhile); `still-waiting`: the words went out but the decline didn't; `queued`: offline, the
 * words wait in the outbox and nothing was declined; `failed`: nothing went out and nothing was declined.
 */
export type ReplyOutcome = "sent" | "still-waiting" | "queued" | "failed";

/**
 * The words go first; only once they're delivered is the request declined, so a failure never leaves the person with
 * a declined request and lost words. `decline` resolves true once the answer went out; a decline that fails because the
 * request was answered elsewhere (`waiting` now false) counts as done.
 */
export async function replyInstead({
  send,
  decline,
  waiting,
}: {
  send: () => Promise<"delivered" | "queued">;
  decline: (() => Promise<boolean>) | null;
  waiting: () => boolean;
}): Promise<ReplyOutcome> {
  let sent: "delivered" | "queued";
  try {
    sent = await send();
  } catch {
    return "failed";
  }
  if (sent === "queued") return "queued";
  if (!decline || (await decline().catch(() => false))) return "sent";
  return waiting() ? "still-waiting" : "sent";
}
