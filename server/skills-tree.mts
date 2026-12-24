// (#120) Reading a skill's folder (a staged copy of one commit, or what a bot has installed) and saying what is in it:
// its files, its SKILL.md, what it can run, and what changed between two copies. Plain files only; nothing here runs.
import { createHash } from "node:crypto";
import { lstat, open, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isMap, isScalar, parseDocument } from "yaml";
import { scriptFiles, scriptLanguage, usesNetwork } from "./skills-source.mts";

export type TreeFile = { path: string; size: number };
export type SkillTree = { files: TreeFile[]; truncated: boolean };

const MAX_FILES = 400;
const MAX_TEXT = 200_000;

/** Every regular file under `dir`, `/`-separated, never following a link. */
export async function readTree(dir: string): Promise<SkillTree> {
  const files: TreeFile[] = [];
  let truncated = false;
  async function walk(current: string, prefix: string) {
    for (const entry of (await readdir(current, { withFileTypes: true }).catch(() => [])).toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (files.length >= MAX_FILES) return void (truncated = true);
      const full = path.join(current, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) files.push({ path: relative, size: (await lstat(full)).size });
    }
  }
  await walk(dir, "");
  return { files, truncated };
}

/** The first `limit` bytes of a plain file (never more is read), or null for a link, a folder or a missing file. */
async function readBytes(dir: string, file: string, limit: number): Promise<Buffer | null> {
  const full = path.join(dir, ...file.split("/"));
  const info = await lstat(full).catch(() => null);
  if (!info?.isFile()) return null;
  try {
    const handle = await open(full, "r");
    try {
      const buffer = Buffer.alloc(Math.min(limit, info.size));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
/** The same, as text. */
export const readText = async (dir: string, file: string, limit = MAX_TEXT): Promise<string | null> =>
  (await readBytes(dir, file, limit))?.toString("utf8") ?? null;

export type Frontmatter = {
  name?: string;
  description?: string;
  license?: string;
  allowedTools?: string;
  hooks: boolean;
  /** The header isn't valid YAML (a syntax error, a key given twice): what it pre-approves can't be told, so it isn't added. */
  invalid: boolean;
};

const plain = (value: unknown): string | undefined =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : typeof value === "number" ? String(value) : undefined;

const scalar = (value: unknown): string | undefined => (typeof value === "boolean" ? String(value) : plain(value));

/**
 * `allowed-tools` as one line: a string, a number or a list of them. Anything else (a map, a `!!set`, `!!binary`, a list of
 * lists) is null: readers turn those into different things, so what it pre-approves can't be told.
 */
function toolsOf(value: unknown): string | undefined | null {
  if (value === null || value === undefined || value === false) return undefined;
  if (Array.isArray(value)) {
    const items = value.map(scalar);
    return items.every((item) => item !== undefined) ? items.join(", ") || undefined : null;
  }
  return scalar(value) ?? null;
}

/** A header longer than this is refused: no real skill needs more, and YAML's cost grows with it. */
export const MAX_HEADER = 16_384;

// Kinbot's fence: `---` (spaces or tabs after it allowed) on the first line and on a closing line; an empty header counts.
const FENCE = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
// The fences Claude Code 2.1.339 itself uses (both are in its binary): `^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)` and
// `^---\s*\n([\s\S]*?)---\s*\n?`. Each can take a different header than Kinbot's (the second ends at the first `---`
// anywhere, the first never takes an empty one), and the store must see every key any of them sees: each header they find is
// read too, and what it pre-approves is added. The second is written out by hand: as a regex it backtracks quadratically.
const AGENT_FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/;
function agentHeaders(source: string): string[] {
  const found: string[] = [];
  const first = AGENT_FENCE.exec(source)?.[1];
  if (first !== undefined) found.push(first);
  const opening = /^---\s*/.exec(source);
  const newline = opening ? opening[0].lastIndexOf("\n") : -1;
  if (opening && newline !== -1) {
    const close = source.indexOf("---", newline + 1);
    if (close !== -1) found.push(source.slice(newline + 1, close));
  }
  return found;
}

/** A key as the agents may match it: case, `-`, `_` and spaces don't count (`allowedTools`, `Allowed_Tools`). */
const keyOf = (key: string) => key.toLowerCase().replace(/[\s_-]/g, "");

/** A header's top-level keys and values, or null when it can't be told what an agent reads from it. */
function readHeader(text: string): Record<string, unknown> | null {
  if (text.length > MAX_HEADER) return null;
  try {
    // `uniqueKeys` is checked below instead (the package's own check is quadratic in the number of keys).
    const doc = parseDocument(text, { uniqueKeys: false, merge: false, prettyErrors: false });
    if (doc.errors.length) return null;
    if (isMap(doc.contents)) {
      const seen = new Set<string>();
      for (const { key } of doc.contents.items) {
        // A collection or alias key (`[allowed-tools]: Bash`) reads as a different string here than in Bun's reader, which
        // Claude Code uses and which turns `['allowed-tools']` into `allowed-tools`: refused rather than guessed.
        if (!isScalar(key)) return null;
        const value = key.value;
        // A merge key (`<<`, `!!merge`) pulls keys in from elsewhere, and readers disagree on it (YAML 1.2 has none, Bun's
        // reader applies it): refused rather than guessed.
        if (typeof value === "symbol" || value === "<<") return null;
        const name = String(value);
        if (seen.has(name)) return null;
        seen.add(name);
      }
    }
    const data: unknown = doc.toJS({ maxAliasCount: 50 });
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

/**
 * The keys of a SKILL.md header the store shows, read with a real YAML parser: a quoted key, a space before the colon, a
 * flow map and a block list all count, as they do for Claude Code. Fails closed (`invalid`, the store refuses to add it)
 * whenever what an agent would pre-approve can't be told: a first line that starts like a fence but isn't one, a header
 * that never closes or is over `MAX_HEADER`, one that doesn't parse, names a key twice or uses a merge key.
 */
export function parseFrontmatter(source: string): { meta: Frontmatter; body: string } {
  const meta: Frontmatter = { hooks: false, invalid: false };
  const match = FENCE.exec(source);
  if (!match) return { meta: { ...meta, invalid: /^\uFEFF?---/.test(source) }, body: source };
  const body = source.slice(match[0].length);
  const headers = [...new Set([match[1] ?? "", ...agentHeaders(source)])];
  const tools = new Set<string>();
  for (const [index, text] of headers.entries()) {
    const data = readHeader(text);
    if (!data) {
      // Kinbot's own header must read. Another fence's may not (the second ends inside a value that holds `---`): an agent
      // that can't read it sees nothing, unless it names a permission key, which fails closed.
      if (index === 0 || /allowedtools|hooks/.test(keyOf(text))) return { meta: { ...meta, invalid: true }, body };
      continue;
    }
    for (const [key, value] of Object.entries(data)) {
      const name = keyOf(key);
      if (index === 0 && name === "name") meta.name = plain(value);
      else if (index === 0 && name === "description") meta.description = plain(value);
      else if (index === 0 && name === "license") meta.license = plain(value);
      else if (name === "allowedtools") {
        const listed = toolsOf(value);
        if (listed === null) return { meta: { ...meta, invalid: true }, body };
        if (listed) tools.add(listed);
      } else if (name === "hooks" && value !== null && value !== undefined && value !== false) meta.hooks = true;
    }
  }
  if (tools.size) meta.allowedTools = [...tools].join(", ");
  return { meta, body };
}

/** What of a skill wasn't read: these files, whole or their end, and with `many` whatever comes after the first MAX_FILES. */
export type Unread = { files: string[]; many: boolean };

export type Runs = {
  scripts: { count: number; language: string | null; examples: string[]; names: string[] };
  /** Texts that run a command as the agent opens them, before anything is asked. */
  inline: string[];
  hooks: boolean;
  allowedTools: string | null;
  /** True when a script mentions the network; false when none does (it was looked for, not proven absent). */
  network: boolean;
  /** True when some of it wasn't read (too many files, or a long one): a finding of "none" doesn't cover everything, and it needs a yes. */
  partial: boolean;
  unread: Unread;
};

const MAX_SCRIPTS = 40;
const MAX_SCRIPT_BYTES = 60_000;

/** What an agent runs by itself as it opens a text of a skill, as Claude Code tells it (2.1.346): !`command` where a word starts, over several lines too, and a fence whose first word is "!". */
const INLINE = /(?<=^|\s)!`[^`]+`|(?:`{3,}|~{3,})[ \t]*!/u;
export const runsWhenOpened = (text: string) => INLINE.test(text);
const TEXT = /\.(?:md|markdown|mdx|txt)$/iu;
/** A text longer than this is looked at up to here, and said to be looked at in part. */
const LOOKED = 1 << 20;

/** Enough of a file to tell what it is. */
const HEAD = 4096;
/** Pictures, sound, fonts and PDF, by their first bytes and never by their name: what isn't text and still isn't a program. */
const DRAWN = [
  /^89504e47/u, // png
  /^ffd8ff/u, // jpeg
  /^47494638/u, // gif
  /^52494646.{8}57454250/u, // webp
  /^00000100/u, // ico
  /^.{8}66747970(?:61766966|68656963|6d696631)/u, // avif, heic
  /^(?:00010000|4f54544f|74746366|774f4646|774f4632)/u, // ttf, otf, ttc, woff, woff2
  /^255044462d/u, // pdf
  /^(?:494433|fff[ab23])/u, // mp3
];
/** A Word, Excel or PowerPoint file with no macros: a zip that says so in its name and in what it holds. One with macros is a program. */
const OFFICE = /\.(?:docx|xlsx|pptx)$/iu;
const isOffice = (file: string, head: Buffer) =>
  OFFICE.test(file) &&
  head.subarray(0, 4).toString("hex") === "504b0304" &&
  /\[Content_Types\]\.xml|_rels\/\.rels|docProps\/|(?:word|xl|ppt)\//u.test(head.toString("latin1")) &&
  !/META-INF\/|vbaProject/u.test(head.toString("latin1"));

/** Bytes no text has, in any of the ways one is written. */
const CONTROL = /[^\P{Cc}\t\n\v\f\r\u007f-\u009f]|\ufffd/u;
/** A text in the letters its first bytes say it has: UTF-16 with its mark, else UTF-8. */
function textFrom(bytes: Buffer): string {
  const mark = bytes.subarray(0, 2).toString("hex");
  if (mark !== "fffe" && mark !== "feff") return bytes.toString("utf8");
  const even = Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)));
  return (mark === "feff" ? even.swap16() : even).toString("utf16le");
}
/** Whether these first bytes are of something built, not written: neither text (UTF-8, UTF-16 with its mark, Latin-1) nor drawn. */
function isBuilt(file: string, head: Buffer): boolean {
  if (/^(?:fffe|feff)/u.test(head.toString("hex", 0, 2))) return CONTROL.test(textFrom(head));
  if (!head.includes(0)) {
    // A letter cut at the end of what was read isn't a broken one.
    const text = head.toString("utf8").slice(0, head.length < HEAD ? undefined : -3);
    if (!text.includes("\ufffd") || !CONTROL.test(head.toString("latin1"))) return false;
  }
  const start = head.subarray(0, 12).toString("hex");
  return !DRAWN.some((kind) => kind.test(start)) && !isOffice(file, head);
}

/**
 * What a list of names doesn't show (`scriptFiles` goes by folder and extension): a text that runs a command as it is opened, and a
 * program with no extension, or another one: it says so in its first bytes (`#!`), or is neither text nor drawn. The store and the owner's own skills both ask here.
 */
export async function hiddenPrograms(dir: string, files: readonly TreeFile[]) {
  const known = new Set(scriptFiles(files.map((file) => file.path)));
  const inline: string[] = [];
  const programs: string[] = [];
  const unread: string[] = [];
  for (const { path: file, size } of files) {
    const isText = TEXT.test(file);
    const bytes = await readBytes(dir, file, isText ? LOOKED : HEAD);
    if (bytes === null) {
      unread.push(file);
      continue;
    }
    const text = textFrom(bytes);
    if (isText) {
      if (runsWhenOpened(text)) inline.push(file);
      if (size > LOOKED) unread.push(file);
    }
    if (!known.has(file) && (text.startsWith("#!") || isBuilt(file, bytes.subarray(0, HEAD)))) programs.push(file);
  }
  return { inline, programs, unread };
}

/** A folder's files with its SKILL.md among them: past MAX_FILES it may not have been listed, and it is the one that is always opened. */
const withHeader = ({ files }: SkillTree): TreeFile[] =>
  files.some((file) => file.path === "SKILL.md") ? files : [{ path: "SKILL.md", size: 0 }, ...files];

/** What the skill can run: its scripts, hooks, pre-approved tools and whether a script reaches for the network. */
export async function describeRuns(dir: string, tree: SkillTree, meta: Frontmatter): Promise<Runs> {
  const hidden = await hiddenPrograms(dir, withHeader(tree));
  const scripts = [...scriptFiles(tree.files.map((file) => file.path)), ...hidden.programs];
  const sizes = new Map(tree.files.map((file) => [file.path, file.size]));
  let network = false;
  const unread = new Set([
    ...hidden.unread,
    ...scripts.filter((file, index) => index >= MAX_SCRIPTS || (sizes.get(file) ?? 0) > MAX_SCRIPT_BYTES),
  ]);
  for (const file of scripts.slice(0, MAX_SCRIPTS)) {
    const text = await readText(dir, file, MAX_SCRIPT_BYTES);
    if (text !== null && usesNetwork(text)) {
      network = true;
      break;
    }
  }
  return {
    scripts: {
      count: scripts.length,
      language: scriptLanguage(scripts),
      examples: scripts.slice(0, 3).map((file) => file.split("/").pop()!),
      names: scripts,
    },
    inline: hidden.inline,
    hooks: meta.hooks,
    allowedTools: meta.allowedTools ?? null,
    network,
    partial: tree.truncated || unread.size > 0,
    unread: { files: [...unread], many: tree.truncated },
  };
}

export type FileChange = {
  path: string;
  change: "added" | "removed" | "changed";
  added: number;
  removed: number;
  script: boolean;
};

const lineCount = (text: string) => (text === "" ? 0 : text.split("\n").length);

/** Lines added and removed between two texts: a longest-common-subsequence count, kept cheap for long files. */
export function lineDiffStats(before: string, after: string): { added: number; removed: number } {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000)
    return { added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length) };
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  let previous = Array.from({ length: y.length + 1 }, () => 0);
  for (let i = 1; i <= x.length; i++) {
    const row = Array.from({ length: y.length + 1 }, () => 0);
    for (let j = 1; j <= y.length; j++)
      row[j] = x[i - 1] === y[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], row[j - 1]);
    previous = row;
  }
  const common = previous[y.length];
  return { added: y.length - common, removed: x.length - common };
}

const isBinary = (text: string) => text.includes("\u0000");

/** The files that differ between two folders, by path. Binary files count as changed with no line numbers. */
export async function diffTrees(before: string, after: string): Promise<FileChange[]> {
  const [left, right] = await Promise.all([readTree(before), readTree(after)]);
  const paths = [...new Set([...left.files.map((f) => f.path), ...right.files.map((f) => f.path)])].toSorted();
  const scripts = new Set(scriptFiles(paths));
  const changes: FileChange[] = [];
  for (const file of paths) {
    const a = await readText(before, file, 1_000_000);
    const b = await readText(after, file, 1_000_000);
    if (a === null && b === null) continue;
    if (a === b) continue;
    if (a === null)
      changes.push({
        path: file,
        change: "added",
        added: isBinary(b!) ? 0 : lineCount(b!),
        removed: 0,
        script: scripts.has(file),
      });
    else if (b === null)
      changes.push({
        path: file,
        change: "removed",
        added: 0,
        removed: isBinary(a) ? 0 : lineCount(a),
        script: scripts.has(file),
      });
    else
      changes.push({
        path: file,
        change: "changed",
        ...(isBinary(a) || isBinary(b) ? { added: 0, removed: 0 } : lineDiffStats(a, b)),
        script: scripts.has(file),
      });
  }
  return changes;
}

/** What the `skills` package leaves out of a skill's hash; the copy into a bot leaves the same out (`hashedFiles`). */
const HASH_SKIP_FILES = new Set(["metadata.json"]);
const HASH_SKIP_DIRS = new Set([".git", "__pycache__", "__pypackages__"]);

/** Whether `folderHash` covers a folder or file of this name: what it doesn't cover is never copied into a bot either. */
export const hashCovers = (name: string, folder: boolean) =>
  folder ? !HASH_SKIP_DIRS.has(name) : !HASH_SKIP_FILES.has(name);

/**
 * The hash the `skills` package records in `skills-lock.json` as `computedHash` for a skill's folder (its documented
 * algorithm: SHA-256 over the sorted paths and contents, line endings normalised). Kinbot recomputes it to tell a
 * store skill a bot has edited ("Changed here"); a test holds it equal to the package's own, so an upgrade that changes
 * it fails there and not in the field.
 */
export async function folderHash(dir: string): Promise<string | null> {
  const entries: { path: Buffer; content: Buffer }[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (hashCovers(entry.name, true)) await walk(full, relative);
      } else if (entry.isFile() && hashCovers(entry.name, false)) {
        let content = await readFile(full);
        if (!content.includes(0) && content.includes("\r\n"))
          content = Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
        entries.push({ path: Buffer.from(relative, "utf8"), content });
      }
    }
  }
  try {
    await walk(dir, "");
  } catch {
    return null;
  }
  entries.sort((a, b) => Buffer.compare(a.path, b.path));
  const hash = createHash("sha256");
  for (const { path: file, content } of entries) {
    hash.update(file);
    hash.update("\0");
    hash.update(String(content.length));
    hash.update("\0");
    hash.update(content);
  }
  return hash.digest("hex");
}
