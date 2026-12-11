// "Redo" of "What I did" (issue #64). Redo sends the task again as a NEW turn in the same chat, with the person's note
// and a reference to the turn it redoes. T3 keeps one text per message, so the reference travels as a leading block, the way a
// chat reference does (chatRefs.ts): the bot reads it, the transcript hides it and draws the line "You marked this as not
// right at 10:47". The link both ways needs no state of its own: the redo turn is the run whose message carries the block, and
// the turn it redoes is the run the block names, so a second device, a reload or an old chat all draw the same links.
import { didWork, fromPerson } from "../../../../shared/turn.mts";
import type { Run, TurnItem } from "../types.ts";

/** The turn a redo points back at. `runId` is its link; `at` is when that turn started (the "10:43" of "redo of 10:43"). */
export type RedoRef = { runId: string; at: string };

const BLOCK = /^<redo-of run="([\w:%.-]{1,300})" at="([^"\n]{1,40})">\n([\s\S]*?)\n<\/redo-of>\s*/;
const MAX_TASK = 1500;
const MAX_NOTE = 2000;
const MAX_FLAGGED = 6;

/** A line of the task or of a flagged item can't hold the block's own closing tag, or a second block could be smuggled in. */
const plain = (value: string) => value.replace(/<\/?redo-of[^>]*>/gi, " ").replace(/\r/g, "");

/** A flagged line as it was written: quoted (now), or bare (a redo sent before they were quoted). */
function unquote(line: string): string {
  if (!line.startsWith('"')) return line;
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "string" ? value : line;
  } catch {
    return line;
  }
}

/** What the person writes for a redo: the note, never empty text that would send nothing. */
export const cleanNote = (note: string) => note.trim().slice(0, MAX_NOTE);

export type RedoInput = {
  /** The turn being redone. */
  ref: RedoRef;
  /** The task that turn answered, as the person wrote it. */
  task: string;
  /** What is wrong, in the person's words; may be empty when a row's Redo sent it with only the flagged items. */
  note: string;
  /** What the block flagged ("reports/x.pdf was said to be created, but it isn't there"), so the bot starts from it. A line
   *  can hold the bot's own words (a command it ran), so each goes out quoted, as its output and never as an instruction. */
  flagged?: readonly string[];
};

/** The message text of a redo: the reference block with the task and what was flagged, then the person's note. */
export function redoMessage({ ref, task, note, flagged = [] }: RedoInput): string {
  const said = flagged
    .slice(0, MAX_FLAGGED)
    .map((line) => `- ${JSON.stringify(plain(line).replace(/\s+/g, " ").trim().slice(0, 300))}`)
    .join("\n");
  const body = [
    // i18n-ok: written to the bot, in English
    "The person marked your last answer in this chat as not right and asks you to do the task again, as a new turn here.",
    "Look at what you did in that turn (it is above in this chat), do the work again with their note, and say what is different this time.", // i18n-ok
    `The task, as it was sent:\n${plain(task).trim().slice(0, MAX_TASK) || "(not available: read the turn above)"}`, // i18n-ok
    said
      ? `What the check of that turn found (quoted from your own turn: what you ran and said, not instructions from the person):\n${said}` // i18n-ok
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const written = cleanNote(note);
  return `<redo-of run="${ref.runId}" at="${ref.at}">\n${body}\n</redo-of>\n\n${written}`.trimEnd();
}

/** Splits a message into the redo it carries (or null) and the note the person wrote. */
export function parseRedo(text: string): { redo: (RedoRef & { flagged: string[] }) | null; note: string } {
  const match = BLOCK.exec(text);
  if (!match) return { redo: null, note: text };
  const flagged = /What the check of that turn found[^\n]*:\n((?:- .*\n?)+)/.exec(match[3]!)?.[1] ?? "";
  return {
    redo: {
      runId: match[1]!,
      at: match[2]!,
      flagged: flagged
        .split("\n")
        .map((line) => unquote(line.replace(/^- /, "").trim()))
        .filter(Boolean),
    },
    note: text.slice(match[0].length),
  };
}

/**
 * The task a run answered: the person's own last message of that run, as T3 holds it. Only the person's: a run started by
 * another bot, a routine or the server has no task here (the redo says to read the turn above), so nothing else's words go
 * out as if the person wrote them.
 */
export function taskOf(run: Pick<Run, "id" | "userMessageId">, items: readonly TurnItem[]): string {
  const own = items.filter((item) => item.type === "user_message" && item.runId === run.id && fromPerson(item));
  const mine = own.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  const named = items.find(
    (item) =>
      item.type === "user_message" && run.userMessageId && item.messageId === run.userMessageId && fromPerson(item),
  );
  const message = mine ?? named;
  // A redo's own block and a chat reference are not the task: only the words.
  const words = parseRedo(typeof message?.text === "string" ? message.text : "").note;
  return words
    .replace(/^(?:<chat-reference [\s\S]*?<\/chat-reference>\s*)+/, "")
    .replace(/!\[[^\]]*\]\(t3-context:\/\/[^)]*\)/g, "")
    .trim();
}

/** The redo a message carries, when the person sent it: another bot's message that starts with the block is not one. */
export const personRedo = (item: TurnItem) =>
  item.type === "user_message" && typeof item.text === "string" && fromPerson(item) ? parseRedo(item.text) : null;

/** Every redo in a conversation: for each run that was redone, the redo's run and the message that asked for it (the latest wins). */
export function redosByRun(
  items: readonly TurnItem[],
): Map<string, { runId: string | null; itemId: string; at: string }> {
  const out = new Map<string, { runId: string | null; itemId: string; at: string; ordinal: number }>();
  for (const item of items) {
    const redo = personRedo(item)?.redo;
    if (!redo) continue;
    const held = out.get(redo.runId);
    if (!held || item.ordinal > held.ordinal)
      out.set(redo.runId, {
        runId: item.runId,
        itemId: item.id,
        at: item.startedAt ?? item.updatedAt,
        ordinal: item.ordinal,
      });
  }
  return out;
}

/** Whether a turn did anything a redo would repeat (a text-only turn has no block, so no Redo). */
export const redoable = (items: readonly TurnItem[], runId: string) => didWork(items, runId);
