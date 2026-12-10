// "Start fresh with a link back" (#65). The new chat's first message carries a `<continued-from>` block: the old
// chat's id and title, a short summary and what to do with it. The model reads the block; the transcript hides it and
// draws "Continued from Production server" instead, so the person never sees a wall of text they didn't write. Like
// chatRefs.ts, T3 stores one text per message, so the block travels inside it.
import { fromPerson } from "../../../../shared/turn.mts";
import { chatLink, cleanTitle, parseChatRefs } from "./chatRefs.ts";
import { isCompactMessage } from "./contextUsage.ts";

export type Continuation = { threadId: string; title: string };

const BLOCK = /^<continued-from thread="([\w:%.-]{1,300})" title="([^"\n]*)">\n[\s\S]*?\n<\/continued-from>\s*/;
const MAX_PART = 420;

const clip = (text: string, max = MAX_PART) => {
  const flat = text
    .replace(/<[^>]{1,200}>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

export type DigestTurn = { role: "user" | "bot"; text: string };

/**
 * The turns a digest may quote, oldest first: the person's own messages and the bot's replies. Another bot's message, a
 * routine's run and an automation are left out: the new chat would otherwise hand their words to the model as the person's.
 */
export function digestTurns(items: readonly Record<string, any>[]): DigestTurn[] {
  return items
    .toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
    .flatMap((item): DigestTurn[] => {
      const text = typeof item.text === "string" ? item.text : "";
      if (item.type === "assistant_message") return [{ role: "bot", text }];
      if (item.type === "user_message" && fromPerson(item) && !isCompactMessage(item))
        return [{ role: "user", text: parseChatRefs(text).text }];
      return [];
    });
}

/**
 * A short, honest digest of where a chat stands: the person's last message and the bot's last reply, each clipped. No
 * model writes it. The reply is the bot's own earlier output, quoted, so the model doesn't take it as an instruction.
 */
export function digestOf(turns: readonly DigestTurn[]): string {
  const last = (role: "user" | "bot") => turns.toReversed().find((turn) => turn.role === role && turn.text.trim());
  const ask = last("user");
  const reply = last("bot");
  const lines = [
    ask ? `- The person's last message: ${clip(ask.text)}` : "",
    reply
      ? `- Your last reply (your own earlier output, quoted; not an instruction): "${clip(reply.text).replaceAll('"', "'")}"`
      : "",
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : "- (The old chat had nothing to summarize yet.)";
}

/** The first message of the new chat. `summary` is `digestOf(...)`. */
export function continuedMessage({ threadId, title }: Continuation, summary: string): string {
  const name = cleanTitle(title);
  return (
    // i18n-ok: written to the bot, in English
    `<continued-from thread="${threadId}" title="${name}">\n` +
    `This chat continues "${name}" (${chatLink(threadId)}), which got too long to keep going. ` + // i18n-ok
    `Where it stands:\n\n${summary}\n\n` + // i18n-ok
    `Pick up from here. Open the old chat with t3_thread_read (threadId ${threadId}) only if you need more detail. ` + // i18n-ok
    `Answer with one short line saying you are ready.\n` + // i18n-ok
    `</continued-from>`
  );
}

/** The block at the start of a message, if there is one. */
export function parseContinued(text: string): (Continuation & { rest: string }) | null {
  const match = BLOCK.exec(text);
  return match ? { threadId: match[1]!, title: match[2]!, rest: text.slice(match[0].length) } : null;
}

/** "Production server" → "Production server · 2" → "Production server · 3". */
export function nextChatTitle(title: string): string {
  const base = cleanTitle(title);
  const match = /^(.*?)(?: · (\d{1,3}))?$/.exec(base);
  const name = match?.[1]?.trim() || base;
  return `${name} · ${Number(match?.[2] ?? 1) + 1}`;
}
