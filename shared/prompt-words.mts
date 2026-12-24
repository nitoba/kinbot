// Other people's words in a prompt, made to be only words. Before the model reads a prompt, Claude and T3 Code act on some of what is in
// it, with no tool call and nobody's leave: `@~/some/file` puts the file, or the folder's list, in the conversation; `@agent-x`,
// `@server:uri` and T3's `$skill` start something; a message that begins with `/` is a command; T3 swaps a `t3-context:` link for what it
// names. A word joiner (U+2060) stops all of them. It has no width and no break, so a name (`@Alpha`) reads the same.
//
// - Only where something acts, so a link, a password, a decorator or a price is never touched. Where that is was measured, not guessed:
//   every sign and space of Unicode's first plane before an `@`, with Claude Code 2.1.346, and T3 Code 0.1.x's own rule for `$skill`.
//   `prompt-words.test.mts` asks the Claude installed here again.
// - Before the sign, never after it: `@tanstack/query` or `$HOME` copied out of the prompt is whole. Only Codex, which looks for
//   `$skill` with no regard for what comes before, needs it after the `$` (`codex`).
//
// Only what goes into a prompt is changed (`quiet`), where it is built. What is saved stays as typed. What comes back out, from a prompt or
// from a bot that copied one, loses every mark (`unquiet`): in the arguments of its tools and in all that T3 says of a conversation.
// The page imports this file: it imports nothing.
const MARK = "\u2060";

/** What Claude opens an `@` after, besides the start of the text: a space of any kind (U+FEFF is one) and `、。！？`. */
const AT = /(?<![^\s\u3001\u3002\uFF01\uFF1F])(?=@\S)/g;
/**
 * The same in a memory file, which Claude reads as Markdown before it looks: where one piece of it ends (emphasis, code, a link, a
 * tag, an escaped sign), the next begins.
 */
const AT_NOTE = /(?:(?<![^\s\u3001\u3002\uFF01\uFF1F*_`[\])>])|(?<=\\[!-/:-@[-`{-~]))(?=@\S)/g;

/** T3's own rule for a skill in a message (`composerInlineTokens`), piece by piece as it is there. Money isn't one. */
const EAST = String.raw`(?=[\u3000-\u303F\uFF00-\uFFEF\u060C\u061B\u061F\u06D4])[\p{P}\p{S}]`;
const PRICE = "[0-9][0-9_]*(?:[kK]|[mMbBtT]n?|[eE][0-9]+)?";
const NAME = String.raw`(?!${PRICE}(?:-${PRICE})?(?![a-zA-Z0-9_-]|:[a-zA-Z0-9_-]))(?=[a-zA-Z0-9:_-]*[a-zA-Z])[a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+)*`;
const ENDS = String.raw`(?=\s|$|${EAST}|[*~.,;:!?\u2026)\]}"'\u2019\u201D\u00BB]+(?:\s|$|${EAST}))`;
const SKILL = new RegExp(String.raw`(?=\p{Sc}${NAME}${ENDS})(?<=(?:^|\s|${EAST})[*~]*)`, "gu");
const SKILL_CODEX = /\p{Sc}(?=[a-z0-9:_-]*[a-z])/giu;

/** Only T3's link is read, not the word. */
const CONTEXT = /(?<=\]\()(?=t3-context:)/gi;
/** A message that begins like this is a command to Claude or to T3, or goes without T3's note of who sent it. */
const COMMAND = /^\s*(?=\/|\p{Sc}[a-zA-Z0-9:_-]*[a-zA-Z])/u;

/** Text whose `@` names nothing. For what only Claude reads, and where the owner's own commands go on working. */
export const quietAt = (text: string): string => text.replace(AT, MARK);
/** The same for what goes into a memory file. */
export const quietNote = (text: string): string => text.replace(AT_NOTE, MARK);
/** Text nothing in is acted on. `codex`: for a bot that runs on it. */
export function quiet(text: string, { codex = false } = {}): string {
  const said = quietAt(text).replace(CONTEXT, MARK).replace(SKILL, MARK).replace(COMMAND, `$&${MARK}`);
  return codex ? said.replace(SKILL_CODEX, `$&${MARK}`) : said;
}
/** The line over a person's routine that says whose words follow (`server/person-words.mts` writes it). */
const ROUTINE_FRAME = /^\[Routine of [\p{L}\p{N} .'_-]{1,80}, a person of the organization\. [^\]\n]*\]\n\n/u;
export const withoutRoutineFrame = (prompt: string): string => prompt.replace(ROUTINE_FRAME, "");
/** Whether a bot or a thread with this model runs on Codex, for `quiet`. */
export const onCodex = (model: unknown): { codex: boolean } => ({
  codex: /^codex(_|$)/.test(String((model as { instanceId?: unknown } | null | undefined)?.instanceId ?? "")),
});
/** The text with no mark, wherever it is: the prompts of before had it after the sign. One a person typed goes too. */
export const unquiet = (text: string): string => text.replaceAll(MARK, "");
/**
 * What T3 says in a frame (JSON as it came) about a conversation, clean for whoever shows it, sends it or reads it back. Not a routine:
 * its prompt is written back as it was read, and a person's must keep the marks.
 */
export const cleanFrom = (tag: string, frame: string) =>
  /^(?:orchestration|peerLinks)\./.test(tag) && /\u2060|\\u2060/i.test(frame) ? unquietAll : <T,>(value: T): T => value;
/** `unquiet` for every text in a value made of JSON, names of fields included. The same value when there is none. */
export function unquietAll<T>(value: T): T;
export function unquietAll(value: unknown): unknown {
  if (typeof value === "string") return unquiet(value);
  if (!value || typeof value !== "object" || !JSON.stringify(value).includes(MARK)) return value;
  const clean = (one: unknown): unknown =>
    typeof one === "string"
      ? unquiet(one)
      : Array.isArray(one)
        ? one.map(clean)
        : one && typeof one === "object"
          ? Object.fromEntries(Object.entries(one).map(([name, inside]) => [unquiet(name), clean(inside)]))
          : one;
  return clean(value);
}
