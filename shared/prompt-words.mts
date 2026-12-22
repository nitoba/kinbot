// Other people's words in a prompt, made to be only words. Before the model reads a prompt, Claude and T3 Code act on some of what is in
// it, with no tool call and nobody's leave: `@~/some/file` puts the file, or the folder's list, in the conversation; `@agent-x`,
// `@server:uri` and T3's `$skill` start something; a message that begins with `/` is a command; T3 swaps a `t3-context:` link for what it
// names. A word joiner (U+2060) after the sign stops all of them, as T3 itself does with a webhook's words. It has no width and no break,
// so a name (`@Alpha`) reads the same to the model and on the screen. Checked with Claude Code 2.1.346 (`prompt-words.test.mts`);
// `!command`, `#note`, a bare path, `![](path)` and `file://` do nothing there.
//
// Only what goes into a prompt is changed (`quiet`), where it is built. What is saved stays as typed, and what is read back out of a
// prompt, or of a bot's answer that copied it, loses the mark (`unquiet`). The page imports this file: it imports nothing.
const MARK = "⁠";

/** Every `@` but one inside an e-mail or `git@host`, which nothing acts on: those must stay whole to be copied. */
const AT = /(?<![A-Za-z0-9_](?=@[A-Za-z0-9]))@(?!⁠)/g;
/** `$skill`, not money (`$50`, `R$ 10`). */
const SKILL = /\p{Sc}(?=[a-z0-9:_-]*[a-z])/giu;
const CONTEXT = /t3-context(?=:)/gi;
const COMMAND = /^\s*\/(?!⁠)/;

/** Text whose `@` names nothing. For what only Claude reads, and where the owner's own commands go on working. */
export const quietAt = (text: string): string => text.replace(AT, `$&${MARK}`);
/** Text nothing in is acted on. */
export const quiet = (text: string): string =>
  quietAt(text).replace(SKILL, `$&${MARK}`).replace(CONTEXT, `$&${MARK}`).replace(COMMAND, `$&${MARK}`);
/** The text as it was before `quiet`. */
export const unquiet = (text: string): string => text.replace(/(@|\p{Sc}|t3-context|^\s*\/)⁠/giu, "$1");
