// a memory file as the review ledger reads it (issue #66). Every line that isn't blank or a rule is one of two things: a memory
// line (one fact, `- text`), or a block that isn't a memory: a heading, an HTML comment, a fenced code block. Both reach a fresh
// session's `<memory>` and the search copy, so both are judged: a memory line by the ledger's entries, a block by the ledger's list
// of known blocks. What neither knows is text nobody has judged, and it is left out of what a session reads.
import { lineKey } from "../shared/memory-review.mts";
import type { MemoryEntry } from "../shared/memory-review.mts";
import { entryLine } from "../shared/memory-review.mts";

export type MemorySegment =
  { kind: "line"; at: number; key: string } | { kind: "block"; start: number; end: number; key: string };

const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/u;
const FENCE = /^\s*(?:```|~~~)/u;

const split = (file: string) => file.replace(/\r\n?/gu, "\n").split("\n");

/** The file's memory lines and blocks, in order. A fence or comment that never closes is a loose line, and so is what follows it. */
export function memorySegments(file: string): MemorySegment[] {
  const lines = split(file);
  const found: MemorySegment[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const trimmed = line.trim();
    if (!trimmed || RULE.test(trimmed)) continue;
    if (FENCE.test(line)) {
      let end = at + 1;
      while (end < lines.length && !FENCE.test(lines[end]!)) end += 1;
      // A fence that never closes is not a block: its lines are read (and judged) one by one, so nothing hides inside it.
      if (end >= lines.length) {
        found.push({ kind: "line", at, key: lineKey(line) });
        continue;
      }
      found.push({
        kind: "block",
        start: at,
        end,
        key: `fence:${lines
          .slice(at, end + 1)
          .join("\n")
          .trim()}`,
      });
      at = end;
      continue;
    }
    if (trimmed.startsWith("<!--")) {
      let end = at;
      while (end < lines.length && !lines[end]!.includes("-->")) end += 1;
      if (end >= lines.length) {
        found.push({ kind: "line", at, key: lineKey(line) });
        continue;
      }
      found.push({
        kind: "block",
        start: at,
        end,
        key: `comment:${lines
          .slice(at, end + 1)
          .join("\n")
          .trim()}`,
      });
      at = end;
      continue;
    }
    if (trimmed.startsWith("#")) {
      found.push({ kind: "block", start: at, end: at, key: `heading:${trimmed.replace(/\s+/gu, " ")}` });
      continue;
    }
    const key = lineKey(line);
    if (key) found.push({ kind: "line", at, key });
  }
  return found;
}

/** The memory lines of a file: not headings, comments, rules or the inside of a code fence. */
export const memoryLines = (file: string): { at: number; key: string }[] =>
  memorySegments(file).flatMap((segment) => (segment.kind === "line" ? [{ at: segment.at, key: segment.key }] : []));

/** The blocks' keys. */
export const memoryBlocks = (file: string): string[] =>
  memorySegments(file).flatMap((segment) => (segment.kind === "block" ? [segment.key] : []));

const withNewline = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

/** `file` without the lines and blocks whose keys are in `keys`. */
export function dropLines(file: string, keys: ReadonlySet<string>): string {
  if (!keys.size) return file;
  const lines = split(file);
  const drop = new Set<number>();
  for (const segment of memorySegments(file)) {
    if (!keys.has(segment.key)) continue;
    if (segment.kind === "line") drop.add(segment.at);
    else for (let at = segment.start; at <= segment.end; at += 1) drop.add(at);
  }
  return lines.filter((_, at) => !drop.has(at)).join("\n");
}

/** `file` with `entry`'s line added at the end. */
export const appendLine = (file: string, entry: Pick<MemoryEntry, "text" | "author">) =>
  `${withNewline(file)}${entryLine(entry)}\n`;

/** `file` with the line of `key` replaced by `next`, or `next` at the end when no line has that key. */
export function replaceLine(file: string, key: string, next: string): string {
  const lines = split(file);
  const at = memoryLines(file).find((line) => line.key === key)?.at;
  if (at === undefined) return `${withNewline(file)}${next}\n`;
  lines[at] = next;
  return lines.join("\n");
}

/** Only the memory lines and blocks of `file` that `wanted` takes, as they are written there; "" for none. */
export function memoryFrom(file: string, wanted: (segment: MemorySegment) => boolean): string {
  const lines = split(file);
  return memorySegments(file)
    .filter(wanted)
    .flatMap((segment) =>
      segment.kind === "line" ? [lines[segment.at]!] : lines.slice(segment.start, segment.end + 1),
    )
    .join("\n");
}

/**
 * What a session may read of `file`: the memory lines and blocks `known` accepts, with blank lines and rules as they are. The rest
 * is text nobody judged (a heading or comment a bot slipped in, a line written straight into a file no ledger covers).
 */
export function judgedText(file: string, known: (segment: MemorySegment) => boolean): string {
  const lines = split(file);
  const keep = new Set<number>();
  const covered = new Set<number>();
  for (const segment of memorySegments(file)) {
    const [start, end] = segment.kind === "line" ? [segment.at, segment.at] : [segment.start, segment.end];
    for (let at = start; at <= end; at += 1) covered.add(at);
    if (known(segment)) for (let at = start; at <= end; at += 1) keep.add(at);
  }
  return lines.filter((_, at) => keep.has(at) || !covered.has(at)).join("\n");
}
