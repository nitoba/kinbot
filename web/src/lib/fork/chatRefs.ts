// fork: a chat's reference to another conversation of the same bot ("Compare with the monitor thread…").
//
// How it reaches the model: T3 stores one text per message, like Threebot's reply quote, so the reference travels as
// a leading `<chat-reference>` block. The block holds the conversation's id, its `t3-thread://` link and its title,
// and tells the bot to open it with `t3_thread_read`, the tool every Threebot bot already has for other threads
// (server/bot-template.mts, "Running other threads"). No excerpt is copied: the bot reads the thread as it is when
// it answers, so nothing goes stale, nothing is capped mid-sentence, and a long conversation costs nothing until the
// bot decides to read it. The transcript hides the block and draws it as a chip.
import { mentionQueryAt } from "../../../../server/mention-rules.mts";

export type ChatRef = { threadId: string; title: string };
export type ChatRefStatus = "ok" | "archived" | "deleted";

const BLOCK = /^<chat-reference thread="([\w:.-]{1,256})" title="([^"\n]*)">\n[\s\S]*?\n<\/chat-reference>\s*/;
const MAX_TITLE = 80;
export const MAX_CHAT_REFS = 5;

export const cleanTitle = (title: string) =>
  title
    .replace(/[<>"\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE) || "Chat";

/** The refs a draft can keep: a valid id, a clean title, no repeats, at most MAX_CHAT_REFS. */
export function cleanRefs(refs: readonly ChatRef[]): ChatRef[] {
  const seen = new Set<string>();
  const kept: ChatRef[] = [];
  for (const ref of refs) {
    if (!/^[\w:.-]{1,256}$/.test(ref.threadId) || seen.has(ref.threadId)) continue;
    seen.add(ref.threadId);
    kept.push({ threadId: ref.threadId, title: cleanTitle(ref.title) });
  }
  return kept.slice(0, MAX_CHAT_REFS);
}

function block({ threadId, title }: ChatRef) {
  return `<chat-reference thread="${threadId}" title="${title}">\nThe person points you at another conversation of yours, "${title}": t3-thread://v1/${threadId}\nOpen it with t3_thread_read (threadId ${threadId}) and use what it says as context for this message.\n</chat-reference>\n\n`;
}

/** The message text with its references in front. Built once per message: a retry or the outbox resends that text as is. */
export function withChatRefs(text: string, refs: readonly ChatRef[]) {
  return `${cleanRefs(refs).map(block).join("")}${text}`;
}

/** Splits the leading reference blocks from the text the person wrote. */
export function parseChatRefs(text: string): { refs: ChatRef[]; text: string } {
  const refs: ChatRef[] = [];
  let rest = text;
  for (let match = BLOCK.exec(rest); match; match = BLOCK.exec(rest)) {
    refs.push({ threadId: match[1]!, title: match[2]! });
    rest = rest.slice(match[0].length);
  }
  return { refs, text: rest };
}

/**
 * Text without any reference markup, for places that show a message's words (previews, search snippets): whole
 * leading blocks go, and so do the pieces of one a snippet cut in the middle.
 */
export function withoutChatRefMarkup(text: string) {
  return parseChatRefs(text)
    .text.replace(/^[^\n<]*\b(?:thread|title)="[^"\n]*"[^\n>]*>/, " ")
    .replace(/<\/?chat-r[\w-]*[^>\n]*(?:>|$)/g, " ")
    .replace(/[^\n]*(?:t3_thread_read|t3-thread:\/\/|points you at another conversation)[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a reference points at right now: a live chat, an archived one, or one T3 no longer has. */
export function chatRefStatus(
  threadId: string,
  threads: Record<string, { archivedAt?: string | null }>,
  archivedThreads: Record<string, { archivedAt?: string | null }>,
): ChatRefStatus {
  const thread = threads[threadId] ?? archivedThreads[threadId];
  if (!thread) return "deleted";
  return thread.archivedAt ? "archived" : "ok";
}

export const REF_PROBLEM: Record<Exclude<ChatRefStatus, "ok">, string> = {
  archived: "This conversation was archived. Remove it to send.",
  deleted: "This conversation was deleted. Remove it to send.",
};

/** The first reference that can't be sent, with why. */
export function brokenRef(
  refs: readonly ChatRef[],
  threads: Record<string, { archivedAt?: string | null }>,
  archivedThreads: Record<string, { archivedAt?: string | null }>,
): { ref: ChatRef; status: "archived" | "deleted" } | null {
  for (const ref of refs) {
    const status = chatRefStatus(ref.threadId, threads, archivedThreads);
    if (status !== "ok") return { ref, status };
  }
  return null;
}

/** The edit that takes the `@query` before `cursor` out of the draft: the chip is the reference, the typed text is not kept. */
export function chatMentionEdit(draft: string, cursor: number): { from: number; to: number; insert: string } {
  const q = mentionQueryAt(draft, cursor);
  const from = q ? q.start : cursor;
  // "see @mon now" leaves "see now", and "see @mon" leaves "see": never a double or trailing space.
  const spaced = from > 0 && draft[from - 1] === " " && (cursor >= draft.length || draft[cursor] === " ");
  return { from: spaced ? from - 1 : from, to: cursor, insert: "" };
}
