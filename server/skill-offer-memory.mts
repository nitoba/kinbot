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
/** A path or a command that reaches the bot's memory: its folder, its main file, the file every bot shares. */
const MEMORY_FILE = /(?:^|[\s"'=:/\\])memory(?:[/\\\s"']|$)|MEMORY\.md|shared-memory/u;
/** The work log's page, in the bot's folder or in the owner's part (`own/log.md#2`). */
const LOG_PAGE = /(?:memory|own)\/log\.md/u;
const LOG_FILE = /(?:^|[\s"'=:/\\])memory[/\\]log\.md/u;
const WRITES = new Set(["edit", "write", "multiedit", "apply_patch", "write_file", "edit_file", "notebookedit"]);

/** Every text in a tool's recorded answer, whichever way the agent wrote it down; null when nothing was recorded. */
function textsOf(output: unknown): string[] | null {
  if (output === undefined || output === null) return null;
  if (typeof output === "string") {
    try {
      const parsed: unknown = JSON.parse(output);
      if (parsed && typeof parsed === "object") return textsOf(parsed);
    } catch {
      // Plain text
    }
    return [output];
  }
  if (Array.isArray(output)) return output.flatMap((one) => textsOf(one) ?? []);
  if (typeof output !== "object") return [String(output)];
  const found = output as Item;
  // Kinbot's own answers: the hits of a search, a page; else what MCP and the agents wrap a text in.
  if (Array.isArray(found.hits)) return found.hits.map((hit: Item) => String(hit?.snippet ?? ""));
  for (const key of ["content", "text", "stdout", "output", "result", "file"])
    if (found[key] !== undefined) return textsOf(found[key]);
  return [JSON.stringify(output)];
}

export type MemoryRead = { how: "search" | "lines"; texts: string[] | null };
/** What an item read of the bot's memory; null when it read none of it. */
export function memoryRead(item: Item): MemoryRead | null {
  const output = item.output ?? item.result;
  if (item.type === "command_execution") {
    const command = String(item.input ?? item.command ?? "");
    const texts = textsOf(output);
    if (!MEMORY_FILE.test(command) || !texts?.some((text) => text.trim())) return null;
    return { how: "lines", texts: LOG_FILE.test(command) ? null : texts };
  }
  if (item.type !== "dynamic_tool" && item.type !== "mcp_tool_call") return null;
  const { server, tool } = splitToolName(String(item.toolName ?? item.tool ?? item.name ?? ""));
  const name = tool.toLowerCase();
  if (!server || /^(?:bot|kinbot)$/iu.test(server)) {
    if (name === "memory_search") {
      const raw = JSON.stringify(output ?? "");
      return { how: "search", texts: LOG_PAGE.test(raw) ? null : textsOf(output) };
    }
    if (name === "memory_read")
      return {
        how: "lines",
        texts: LOG_PAGE.test(JSON.stringify(item.input ?? "")) ? null : textsOf(output),
      };
  }
  if (server || WRITES.has(name)) return null;
  const target = typeof item.input === "string" ? item.input : Object.values(item.input ?? {}).join(" ");
  if (!MEMORY_FILE.test(target)) return null;
  const texts = textsOf(output);
  // A command says nothing when it only wrote.
  if (name === "bash" && !texts?.some((text) => text.trim())) return null;
  return { how: "lines", texts: LOG_FILE.test(target) ? null : texts };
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

  /** A page or a file, line by line: a number an agent puts before each is no part of it. */
  async function ofLines(text: string) {
    const clean = text
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*\d+(?:→|\t|:|\|)/u, ""))
      .filter((line) => !/^\s*<\/?memory[^>]*>\s*$/u.test(line))
      .join("\n");
    const found: OfferOutside[] = [];
    for (const segment of memorySegments(clean)) {
      if (segment.kind === "block") {
        if (!memory.blocks.has(segment.key)) found.push(UNKNOWN);
        continue;
      }
      const lines = byKey.get(segment.key);
      found.push(...(lines ? await originsOf(lines) : [UNKNOWN]));
    }
    return found;
  }

  async function ofSnippet(text: string) {
    const snippet = words(text);
    if (!snippet.length) return [];
    const covered = snippet.map(() => false);
    const lines = memory.lines.filter((line) => cover(snippet, covered, words(line.text)));
    for (const block of memory.blocks) cover(snippet, covered, words(block.replace(/^\w+:/u, "")));
    return [...(await originsOf(lines)), ...(covered.every(Boolean) ? [] : [UNKNOWN])];
  }

  return {
    async read({ how, texts }: MemoryRead): Promise<OfferOutside[]> {
      if (!texts) return [UNKNOWN];
      return (await Promise.all(texts.map(how === "search" ? ofSnippet : ofLines))).flat();
    },
    /** Of what every session starts with, the lines about this work: two telling words in common with what is offered. */
    async handed(offer: string): Promise<OfferOutside[]> {
      const about = stems(offer);
      return originsOf(
        memory.lines.filter(
          (line) => line.active && [...stems(line.text)].filter((stem) => about.has(stem)).length >= 2,
        ),
      );
    },
  };
}
