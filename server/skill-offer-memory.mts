// What a bot took from its memory into an offer (skill-offer-evidence.mts). A memory can be what a page wrote or another person said,
// and the bot is sent to it before it offers. The memory's ledger keeps where each line came from (memory-ledger.mts `sources`): the
// owner's own lines, and what was said in the owner's own chats, say nothing on the offer; anything else is said, and what the
// ledger can't name (the work log, a note from before reviews, words that match no line) is `unknown`.
//
// Two ways in: what a conversation is on record for having read (memory_search, memory_read, its memory files), whole; and what every
// session is handed as it starts, of which only the lines that are about this work count, or every offer would carry the notice.
import type { OfferOutside } from "../shared/skill-offers.mts";
import { lineKey, type MemoryEntry } from "../shared/memory-review.mts";
import { fold } from "../shared/fold.mts";
import { memorySegments } from "./memory-doc.mts";
import { splitToolName } from "./memory-evidence.mts";
import { stems } from "./skill-offer-same.mts";

type Item = Record<string, any>;
export type MemorySources = {
  /** Every line the ledgers know that this bot can read, its own and the shared ones; `active`: a session is handed it. */
  lines: { text: string; author: MemoryEntry["author"]; source: MemoryEntry["source"]; active: boolean }[];
  /** Headings and comments that were judged with their file. */
  blocks: ReadonlySet<string>;
};
/** What a line said in this conversation carries: another person's words, another bot's; nothing in a chat of the owner's own. */
export type SaidIn = (threadId: string) => Promise<OfferOutside[]>;

const UNKNOWN: OfferOutside = { kind: "unknown", label: "" };
/** The bot's work log. Nobody keeps where its lines came from, and a bot opens it to add one: only a line about this work is said. */
const DIARY: OfferOutside = { kind: "diary", label: "" };
/** A path or a command that reaches the bot's memory: its folder, its main file, the file every bot shares. */
const MEMORY_FILE = /(?:^|[\s"'=:/\\])memory(?:[/\\\s"';&|)]|$)|MEMORY\.md|shared-memory/u;
/** The work log's page, in the bot's folder or in the owner's part (`own/log.md#2`). */
const LOG_PAGE = /(?:memory|own)\/log\.md/u;
/** The start of a line a search printed: its file, and its number. */
const FOUND_AT = /^\s*((?:\S*[/\\])?memory[/\\]\S*?\.\w{1,5})[:-](?:\d+[:-])?/u;
/** The name of a file and nothing else, as a listing prints it. */
const ONLY_NAME = /^\s*(?:\S*[/\\])?memory[/\\]\S*\.\w{1,5}\s*$/u;
/** Programs that say which files there are, never what is in them. */
const LISTS = /^\s*(?:(?:sudo\s+)?(?:ls|tree|find|stat|du|wc|cd|pwd|mkdir|touch|test|\[)\b|$)/u;
/** A command inside another, or one a program runs for each file, may read; and so may anything that isn't plainly one of those. */
const onlyLists = (command: string) =>
  !/-(?:exec|ok)|[$<>]\(|`/u.test(command) &&
  command
    .replace(/\d*>&\d+|\d*&?>+\s*\/dev\/null/gu, " ")
    .split(/[;&|\n]+/u)
    .every((part) => LISTS.test(part));
/** The bot's own tools whose answer is what an earlier run wrote, wherever that came from. */
const NOTES = new Set(["routine_progress_read", "dashboard_card_read"]);
const LISTINGS = new Set(["glob", "ls", "list_directory"]);
const OTHER_MEMORY = /MEMORY\.md|shared-memory|memory[/\\]notes/u;
const LOG_FILE = /(?:^|[\s"'=:/\\])memory[/\\]log\.md/u;
const WRITES = new Set(["edit", "write", "multiedit", "apply_patch", "write_file", "edit_file", "notebookedit"]);

/** `diary`: it is the bot's work log. */
type Text = { text: string; diary: boolean };
/** Every text in a tool's recorded answer, whichever way the agent wrote it down; null when nothing was recorded. */
function textsOf(output: unknown, diary = false): Text[] | null {
  if (output === undefined || output === null) return null;
  if (typeof output === "string") {
    try {
      const parsed: unknown = JSON.parse(output);
      if (parsed && typeof parsed === "object") return textsOf(parsed, diary);
    } catch {
      // Plain text
    }
    return [{ text: output, diary }];
  }
  if (Array.isArray(output)) return output.flatMap((one) => textsOf(one, diary) ?? []);
  if (typeof output !== "object") return [{ text: String(output), diary }];
  const found = output as Item;
  // Kinbot's own answers: the hits of a search, a page; else what MCP and the agents wrap a text in.
  if (Array.isArray(found.hits))
    return found.hits.map((hit: Item) => ({
      text: String(hit?.snippet ?? ""),
      diary: LOG_PAGE.test(String(hit?.path ?? "")),
    }));
  for (const key of ["content", "text", "stdout", "output", "result", "file"])
    if (found[key] !== undefined) return textsOf(found[key], diary);
  return [{ text: JSON.stringify(output), diary }];
}

export type MemoryRead = { how: "search" | "lines"; texts: Text[] | null };
/** What an item read of the bot's memory; null when it read none of it. */
export function memoryRead(item: Item): MemoryRead | null {
  const output = item.output ?? item.result;
  const read = (target: string): MemoryRead => ({
    how: "lines",
    texts: textsOf(output, LOG_FILE.test(target) && !OTHER_MEMORY.test(target)),
  });
  const ran = (command: string) =>
    MEMORY_FILE.test(command) && !onlyLists(command) && textsOf(output)?.some(({ text }) => text.trim())
      ? read(command)
      : null;
  if (item.type === "command_execution") return ran(String(item.input ?? item.command ?? ""));
  if (item.type !== "dynamic_tool" && item.type !== "mcp_tool_call") return null;
  const { server, tool } = splitToolName(String(item.toolName ?? item.tool ?? item.name ?? ""));
  const name = tool.toLowerCase();
  if (!server || /^(?:bot|kinbot)$/iu.test(server)) {
    if (name === "memory_search") return { how: "search", texts: textsOf(output) };
    if (name === "memory_read")
      return { how: "lines", texts: textsOf(output, LOG_PAGE.test(JSON.stringify(item.input ?? ""))) };
    if (NOTES.has(name)) return { how: "lines", texts: null };
  }
  // Which files there are is no part of what they say.
  if (server || WRITES.has(name) || LISTINGS.has(name)) return null;
  const target = typeof item.input === "string" ? item.input : Object.values(item.input ?? {}).join(" ");
  // A command says nothing when it only wrote.
  if (name === "bash") return ran(String((item.input as Item | null)?.command ?? target));
  return MEMORY_FILE.test(target) ? read(target) : null;
}

const words = (text: string) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const startsAt = (inside: string[], part: string[], at: number) =>
  part.every((word, index) => inside[at + index] === word);

/** Marks what of a snippet is this line's: whole, or cut at either end of the snippet, or the snippet a piece of it. */
function cover(snippet: string[], covered: boolean[], line: string[]): boolean {
  let found = false;
  const mark = (from: number, length: number) => {
    found = true;
    covered.fill(true, from, from + length);
  };
  for (let at = 0; at + line.length <= snippet.length; at++) if (startsAt(snippet, line, at)) mark(at, line.length);
  for (let at = 0; at + snippet.length <= line.length; at++) if (startsAt(line, snippet, at)) mark(0, snippet.length);
  for (let length = Math.min(line.length, snippet.length) - 1; length > 0; length--) {
    if (startsAt(snippet, line.slice(-length), 0)) mark(0, length);
    if (startsAt(snippet, line.slice(0, length), snippet.length - length)) mark(snippet.length - length, length);
  }
  return found;
}

type About = (text: string) => boolean;
/** Whether a line is about the work offered: two telling words in common. */
function aboutIn(offer: string): About {
  const about = stems(offer);
  return (text) => [...stems(text)].filter((stem) => about.has(stem)).length >= 2;
}

export function createOfferMemory(memory: MemorySources, saidIn: SaidIn) {
  type Line = MemorySources["lines"][number];
  const byKey = new Map<string, Line[]>();
  for (const line of memory.lines) {
    const key = lineKey(line.text);
    byKey.set(key, [...(byKey.get(key) ?? []), line]);
  }

  async function originOf({ author, source }: Line): Promise<OfferOutside[]> {
    if (author === "owner" || source.kind === "owner") return [];
    if (source.kind === "outside") return [{ kind: source.outside ?? "other", label: source.label ?? "" }];
    if ((source.kind === "chat" || source.kind === "routine") && source.threadId) return saidIn(source.threadId);
    return [UNKNOWN];
  }
  const originsOf = async (lines: readonly Line[]) => (await Promise.all(lines.map(originOf))).flat();

  /** A page or a file, line by line: a number an agent puts before each, or the file a search names, is no part of it. */
  async function ofLines({ text, diary }: Text, about: About) {
    const pages: Record<"diary" | "other", string[]> = { diary: [], other: [] };
    for (const raw of text.split(/\r?\n/u)) {
      if (ONLY_NAME.test(raw) || /^\s*<\/?memory[^>]*>\s*$/u.test(raw)) continue;
      const at = FOUND_AT.exec(raw);
      const line = at ? raw.slice(at[0].length) : raw.replace(/^\s*\d+(?:→|\t|:|\|)/u, "");
      pages[(at ? LOG_FILE.test(at[1]!) : diary) ? "diary" : "other"].push(line);
    }
    const found: OfferOutside[] = [];
    for (const [page, lines] of Object.entries(pages))
      for (const segment of memorySegments(lines.join("\n"))) {
        const known = segment.kind === "block" ? null : byKey.get(segment.key);
        if (known) found.push(...(await originsOf(known)));
        else if (page === "diary") found.push(...(about(segment.key) ? [DIARY] : []));
        else if (segment.kind !== "block" || !memory.blocks.has(segment.key)) found.push(UNKNOWN);
      }
    return found;
  }

  async function ofSnippet({ text, diary }: Text, about: About) {
    const snippet = words(text);
    if (!snippet.length) return [];
    const covered = snippet.map(() => false);
    const lines = memory.lines.filter((line) => cover(snippet, covered, words(line.text)));
    for (const block of memory.blocks) cover(snippet, covered, words(block.replace(/^\w+:/u, "")));
    const rest = covered.every(Boolean) ? [] : diary ? (about(text) ? [DIARY] : []) : [UNKNOWN];
    // In the diary a word or two may happen to be a line's: only what is about this work says where it came from.
    return [...(diary && !about(text) ? [] : await originsOf(lines)), ...rest];
  }

  return {
    /** `offer`: all the offer says, for what the diary holds about it. */
    async read({ how, texts }: MemoryRead, offer: string): Promise<OfferOutside[]> {
      if (!texts) return [UNKNOWN];
      const about = aboutIn(offer);
      return (
        await Promise.all(texts.map((text) => (how === "search" ? ofSnippet(text, about) : ofLines(text, about))))
      ).flat();
    },
    /** Of what every session starts with, the lines about this work: two telling words in common with what is offered. */
    async handed(offer: string): Promise<OfferOutside[]> {
      const about = aboutIn(offer);
      return originsOf(memory.lines.filter((line) => line.active && about(line.text)));
    },
  };
}
