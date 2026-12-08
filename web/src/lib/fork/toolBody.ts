// fork: the pieces of an opened tool call (issue #117): a shell's output cut to its last lines, a diff cut to its changed
// hunks, and a tool's result read as a table or as text. Pure: the opened row (components/fork/ToolBodies.tsx) draws them.
import { resultText, stripAnsi } from "./toolCall.ts";

/** How many lines of output or of a result the opened row shows before "Show all". */
export const SHOWN_LINES = 12;
/** How many changed lines of a diff it shows before "Show all N lines". */
export const SHOWN_DIFF_LINES = 40;
/** The context kept around a change. */
const CONTEXT = 2;

/** An output made safe to read as lines: colour codes gone, one kind of line end, no trailing blank line. */
export function outputLines(output: string): string[] {
  const clean = stripAnsi(output).replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return clean ? clean.split("\n") : [];
}

/** Whether an output is bytes, not text: a NUL, or a good part of the start made of control characters. */
export function isBinary(output: string): boolean {
  if (!output) return false;
  if (output.includes("\u0000")) return true;
  const head = output.slice(0, 2000);
  let odd = 0;
  for (let at = 0; at < head.length; at++) {
    const code = head.charCodeAt(at);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13 && code !== 27) || code === 0xfffd) odd++;
  }
  return odd / head.length > 0.1;
}

/** "2.1 MB", "340 KB", "12 B". */
export function byteSize(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** What to show of a list of lines: the last (shell output) or the first (a result) `SHOWN_LINES`, or all of them. */
export function cutLines<T>(lines: readonly T[], all: boolean, from: "start" | "end") {
  if (all || lines.length <= SHOWN_LINES) return { shown: lines, cut: false };
  return { shown: from === "end" ? lines.slice(-SHOWN_LINES) : lines.slice(0, SHOWN_LINES), cut: true };
}

// ---------- diff ----------

export type DiffLine = { type: "add" | "del" | "ctx" | "gap"; text: string; old?: number; next?: number };
export type Diff = { lines: DiffLine[]; added: number; removed: number };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HEADER =
  /^(diff |index |--- |\+\+\+ |\*\*\* |new file mode|deleted file mode|similarity |rename |old mode|new mode)/;

/** Drops the context farther than `CONTEXT` lines from a change, with a gap line where it was cut. */
function trimContext(lines: DiffLine[]): DiffLine[] {
  const near = Array.from({ length: lines.length }, () => false);
  lines.forEach((line, at) => {
    if (line.type === "add" || line.type === "del") {
      for (let k = Math.max(0, at - CONTEXT); k <= Math.min(lines.length - 1, at + CONTEXT); k++) near[k] = true;
    } else if (line.type === "gap") near[at] = true;
  });
  const out: DiffLine[] = [];
  lines.forEach((line, at) => {
    if (line.type === "gap") {
      if (out.at(-1)?.type !== "gap") out.push(line);
    } else if (near[at]) out.push(line);
    else if (out.at(-1)?.type !== "gap") out.push({ type: "gap", text: "" });
  });
  // A gap at either end says nothing.
  while (out[0]?.type === "gap") out.shift();
  while (out.at(-1)?.type === "gap") out.pop();
  return out;
}

/** A unified diff read into numbered lines, only the changed hunks. Null when the text is not a diff. */
export function parseDiff(diff: string): Diff | null {
  const rows = diff.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const lines: DiffLine[] = [];
  let old = 0;
  let next = 0;
  let hunks = 0;
  let numbered = false;
  let added = 0;
  let removed = 0;
  for (const [at, row] of rows.entries()) {
    const hunk = HUNK.exec(row);
    if (hunk) {
      if (hunks > 0) lines.push({ type: "gap", text: "" });
      hunks++;
      numbered = true;
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      continue;
    }
    // A header before the first hunk, or the first lines of a diff with no hunk marks.
    if (hunks === 0 && (HEADER.test(row) || (at < 2 && /^(---|\+\+\+) /.test(row)))) continue;
    if (row.startsWith("\\")) continue;
    const mark = row[0];
    if (mark === "+") {
      added++;
      lines.push({ type: "add", text: row.slice(1), next: numbered ? next++ : undefined });
    } else if (mark === "-") {
      removed++;
      lines.push({ type: "del", text: row.slice(1), old: numbered ? old++ : undefined });
    } else if (hunks > 0 || mark === " ") {
      lines.push({
        type: "ctx",
        text: row.startsWith(" ") ? row.slice(1) : row,
        old: numbered ? old++ : undefined,
        next: numbered ? next++ : undefined,
      });
    } else if (row === "" && at > 0) {
      lines.push({ type: "ctx", text: "" });
    }
  }
  if (added + removed === 0) return null;
  return { lines: trimContext(lines), added, removed };
}

/** A diff between two texts, with the lines both share at either end kept as context. */
export function diffStrings(before: string, after: string): Diff {
  const a = before ? before.replace(/\n$/, "").split("\n") : [];
  const b = after ? after.replace(/\n$/, "").split("\n") : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const lines: DiffLine[] = [];
  for (let at = 0; at < head; at++) lines.push({ type: "ctx", text: a[at]!, old: at + 1, next: at + 1 });
  for (let at = head; at < a.length - tail; at++) lines.push({ type: "del", text: a[at]!, old: at + 1 });
  for (let at = head; at < b.length - tail; at++) lines.push({ type: "add", text: b[at]!, next: at + 1 });
  for (let at = 0; at < tail; at++) {
    lines.push({
      type: "ctx",
      text: a[a.length - tail + at]!,
      old: a.length - tail + at + 1,
      next: b.length - tail + at + 1,
    });
  }
  return {
    lines: trimContext(lines),
    added: b.length - head - tail,
    removed: a.length - head - tail,
  };
}

/** The diff an edit shows: T3's unified diff when it sent one; else the old and new text; else a new file's lines. */
export function editDiff(body: { diff: string; oldStr: string; newStr: string; created: boolean }): Diff | null {
  const parsed = body.diff ? parseDiff(body.diff) : null;
  if (parsed) return parsed;
  if (body.oldStr || body.newStr) return diffStrings(body.oldStr, body.newStr);
  // A new file arrives as its content, with no marks.
  if (body.created && body.diff) {
    const lines = outputLines(body.diff).map((text, at): DiffLine => ({ type: "add", text, next: at + 1 }));
    return { lines, added: lines.length, removed: 0 };
  }
  return null;
}

// ---------- results ----------

export type Result =
  { kind: "table"; columns: string[]; rows: string[][]; total: number } | { kind: "text"; lines: string[] };

const MAX_TABLE_ROWS = 50;
const MAX_TABLE_COLUMNS = 6;

const cell = (value: unknown) =>
  value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);

function tableOf(value: unknown): Result | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every((row) => row && typeof row === "object" && !Array.isArray(row))) return null;
  const columns: string[] = [];
  for (const row of value.slice(0, MAX_TABLE_ROWS))
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  if (columns.length === 0 || columns.length > MAX_TABLE_COLUMNS) return null;
  const rows = value
    .slice(0, MAX_TABLE_ROWS)
    .map((row: Record<string, unknown>) => columns.map((key) => cell(row[key])));
  return { kind: "table", columns, rows, total: value.length };
}

/** A result that is text holding JSON is read as JSON, so rows in it still make a table. */
function parseJson(source: string): unknown {
  const trimmed = source.trim();
  if (!/^[[{]/.test(trimmed)) return source;
  try {
    return JSON.parse(trimmed);
  } catch {
    return source;
  }
}

/** A tool's result as a table when it is a list of flat rows, else as lines of text (JSON pretty-printed). Null when empty. */
export function readResult(output: unknown): Result | null {
  if (output === undefined || output === null || output === "") return null;
  let value: unknown = output;
  if (typeof value === "string") value = parseJson(value);
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Array.isArray((value as { content?: unknown }).content)
  ) {
    const inner = resultText(value);
    value = parseJson(inner);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const rows = (value as { rows?: unknown }).rows;
    const table = tableOf(rows);
    if (table) return table;
  }
  const table = tableOf(value);
  if (table) return table;
  const text = typeof value === "string" ? value : resultText(value);
  const lines = outputLines(text);
  return lines.length ? { kind: "text", lines } : null;
}

/** The language tag for a file name, in the words the highlighter knows. */
export function languageOf(fileName: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    mjs: "js",
    cjs: "js",
    mts: "ts",
    cts: "ts",
    yml: "yaml",
    bash: "sh",
    zsh: "sh",
  };
  return map[ext] ?? ext;
}
