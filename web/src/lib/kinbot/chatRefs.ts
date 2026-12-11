// a chat's reference to another conversation of the same bot ("Compare with the monitor thread…").
//
// How it reaches the model: T3 stores one text per message, like Kinbot's reply quote, so the reference travels as
// a leading `<chat-reference>` block. The block holds the conversation's id, its `t3-thread://` link and its title,
// and tells the bot to open it with `t3_thread_read`, the tool every Kinbot bot already has for other threads
// (server/bot-template.mts, "Running other threads"). No excerpt is copied: the bot reads the thread as it is when
// it answers, so nothing goes stale, nothing is capped mid-sentence, and a long conversation costs nothing until the
// bot decides to read it. The transcript hides the block and draws it as a chip.
import { mentionQueryAt } from "../../../../server/mention-rules.mts";
import { t } from "../i18n.ts";

export type ChatRef = { threadId: string; title: string };
export type ChatRefStatus = "ok" | "archived" | "deleted";

// T3 writes a delegated task's id with %3A in it, as it is: the alphabet is thread-meta's (`[\w:%.-]`), `%` included.
const BLOCK = /^<chat-reference thread="([\w:%.-]{1,300})" title="([^"\n]*)">\n[\s\S]*?\n<\/chat-reference>\s*/;
const MAX_TITLE = 80;
export const MAX_CHAT_REFS = 5;

export const cleanTitle = (title: string) =>
  title
    .replace(/[<>"\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE) || t("words.chat");

/** The refs a draft can keep: a valid id, a clean title, no repeats, at most MAX_CHAT_REFS. */
export function cleanRefs(refs: readonly ChatRef[]): ChatRef[] {
  const seen = new Set<string>();
  const kept: ChatRef[] = [];
  for (const ref of refs) {
    if (!/^[\w:%.-]{1,300}$/.test(ref.threadId) || seen.has(ref.threadId)) continue;
    seen.add(ref.threadId);
    kept.push({ threadId: ref.threadId, title: cleanTitle(ref.title) });
  }
  return kept.slice(0, MAX_CHAT_REFS);
}

/** The link T3 gives a conversation, the one a reference carries and a pasted link points at. */
export const chatLink = (threadId: string) => `t3-thread://v1/${threadId}`;

function block({ threadId, title }: ChatRef) {
  return `<chat-reference thread="${threadId}" title="${title}">\nThe person points you at another conversation of yours, "${title}": ${chatLink(threadId)}\nOpen it with t3_thread_read (threadId ${threadId}) and use what it says as context for this message.\n</chat-reference>\n\n`;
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

// A block's lines as steps of one character each; a RegExp step is a slot that repeats (an id, a title).
const ID = /[\w:%.-]/;
const TITLE = /[^<>"\n]/;
// i18n-ok: written to the bot, in English
const BLOCK_LINES: (string | RegExp)[][] = [
  ['<chat-reference thread="', ID, '" title="', TITLE, '">'],
  ['The person points you at another conversation of yours, "', TITLE, '": t3-thread://v1/', ID], // i18n-ok
  ["Open it with t3_thread_read (threadId ", ID, ") and use what it says as context for this message."], // i18n-ok
  ["</chat-reference>"],
].map((line) => line.flatMap<string | RegExp>((piece) => (typeof piece === "string" ? [...piece] : [piece])));
const CLOSE_LINE = BLOCK_LINES[3]!;
const LONE_MARKUP =
  /[<>"]|t3_thread_read \(|\(threadId |t3-thread:\/\/v1\/|points you at another|as context for this message/;

/** Whether `text` is a block line, or a piece of one when it may start or stop mid-line. */
function fits(text: string, steps: (string | RegExp)[], cutStart: boolean, cutEnd: boolean) {
  const skipSlots = (at: Set<number>) => {
    for (const index of at) if (steps[index] instanceof RegExp) at.add(index + 1);
    return at;
  };
  let at = skipSlots(new Set(cutStart ? steps.keys() : [0]));
  for (const char of text) {
    const next = new Set<number>();
    for (const index of at) {
      const step = steps[index];
      if (typeof step === "string" ? step === char : step?.test(char))
        next.add(typeof step === "string" ? index + 1 : index);
    }
    at = skipSlots(next);
    if (!at.size) return false;
  }
  return cutEnd ? at.size > 0 : at.has(steps.length);
}

/**
 * Text without any reference markup, for places that show a message's words (previews, search snippets). Blocks only
 * lead a message, so a snippet cut out of one holds block lines first, then a blank line, then the person's words.
 */
export function withoutChatRefMarkup(text: string) {
  const lines = parseChatRefs(text).text.split("\n");
  const last = lines.length - 1;
  const blockLine = (line: string, index: number) =>
    line === "" || BLOCK_LINES.some((steps) => fits(line, steps, index === 0, index === last));
  let words = 0;
  while (words <= last && blockLine(lines[words]!, words)) words++;
  const closed = words >= 2 && lines[words - 1] === "" && fits(lines[words - 2]!, CLOSE_LINE, words === 2, false);
  // One line on its own may be the person's words that happen to fit a title slot ("The threadId field"): it goes
  // only with what a title never holds (`<>"`) or a long, exact piece of the block's instruction.
  const inBlocks = words > last && (last > 0 || LONE_MARKUP.test(lines[0]!));
  const kept = inBlocks ? [] : lines.slice(closed ? words : 0);
  return kept.join(" ").replace(/\s+/g, " ").trim();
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
  get archived() {
    return t("chatRefs.archivedProblem");
  },
  get deleted() {
    return t("chatRefs.deletedProblem");
  },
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
