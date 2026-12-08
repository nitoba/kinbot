// fork (#120): reading a skill's folder (a staged copy of one commit, or what a bot has installed) and saying what is in it:
// its files, its SKILL.md, what it can run, and what changed between two copies. Plain files only; nothing here runs.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { scriptFiles, scriptLanguage, usesNetwork } from "./fork-skills-source.mts";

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

export async function readText(dir: string, file: string, limit = MAX_TEXT): Promise<string | null> {
  const full = path.join(dir, ...file.split("/"));
  const info = await lstat(full).catch(() => null);
  if (!info?.isFile()) return null;
  const text = await readFile(full, "utf8").catch(() => null);
  return text === null ? null : text.slice(0, limit);
}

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

/** `allowed-tools` as one line, whether a string, a list or anything else YAML allows. */
function toolsOf(value: unknown): string | undefined {
  if (value === null || value === undefined || value === false) return undefined;
  if (Array.isArray(value)) return value.map((item) => plain(item) ?? JSON.stringify(item)).join(", ") || undefined;
  return plain(value) ?? JSON.stringify(value);
}

/**
 * The keys of a SKILL.md header the store shows, read with a real YAML parser: a quoted key, a space before the colon, a
 * flow map and a block list all count, as they do for Claude Code. A header that doesn't parse, or names a key twice, is
 * `invalid` (fail closed: the store refuses to add it).
 */
export function parseFrontmatter(source: string): { meta: Frontmatter; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  const meta: Frontmatter = { hooks: false, invalid: false };
  // A header that opens and never closes (or was cut at the read limit) can't be told apart from one hiding a key: fail closed.
  if (!match) return { meta: { ...meta, invalid: /^\uFEFF?---\r?\n/.test(source) }, body: source };
  const body = source.slice(match[0].length);
  const doc = parseDocument(match[1], { uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) return { meta: { ...meta, invalid: true }, body };
  const data: unknown = doc.toJS({ maxAliasCount: 50 });
  if (!data || typeof data !== "object" || Array.isArray(data)) return { meta, body };
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    const name = key.trim();
    if (name === "name") meta.name = plain(value);
    else if (name === "description") meta.description = plain(value);
    else if (name === "license") meta.license = plain(value);
    else if (/^allowed[-_]tools$/i.test(name)) {
      const tools = toolsOf(value);
      if (tools) meta.allowedTools = meta.allowedTools ? `${meta.allowedTools}, ${tools}` : tools;
    } else if (/^hooks$/i.test(name) && value !== null && value !== undefined && value !== false) meta.hooks = true;
  }
  return { meta, body };
}

export type Runs = {
  scripts: { count: number; language: string | null; examples: string[]; names: string[] };
  hooks: boolean;
  allowedTools: string | null;
  /** True when a script mentions the network; false when none does (it was looked for, not proven absent). */
  network: boolean;
};

/** What the skill can run: its scripts, hooks, pre-approved tools and whether a script reaches for the network. */
export async function describeRuns(dir: string, files: readonly TreeFile[], meta: Frontmatter): Promise<Runs> {
  const scripts = scriptFiles(files.map((file) => file.path));
  let network = false;
  for (const file of scripts.slice(0, 40)) {
    const text = await readText(dir, file, 60_000);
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
    hooks: meta.hooks,
    allowedTools: meta.allowedTools ?? null,
    network,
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

/** Plain-words notes on a change that matter more than the line counts: new scripts, and scripts that now reach for the network. */
export async function changeNotes(before: string, after: string, changes: readonly FileChange[]): Promise<string[]> {
  const notes: string[] = [];
  const added = changes.filter((change) => change.script && change.change === "added");
  if (added.length)
    notes.push(added.length === 1 ? "New: one script was added." : `New: ${added.length} scripts were added.`);
  let newNetwork = 0;
  for (const change of changes.filter((c) => c.script && c.change !== "removed")) {
    const now = await readText(after, change.path, 60_000);
    const was = change.change === "added" ? null : await readText(before, change.path, 60_000);
    if (now !== null && usesNetwork(now) && !(was !== null && usesNetwork(was))) newNetwork++;
  }
  if (newNetwork)
    notes.push(
      newNetwork === 1
        ? "New: one script now reaches for the network."
        : `New: ${newNetwork} scripts now reach for the network.`,
    );
  return notes;
}

const HASH_SKIP_FILES = new Set(["metadata.json"]);
const HASH_SKIP_DIRS = new Set([".git", "__pycache__", "__pypackages__"]);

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
        if (!HASH_SKIP_DIRS.has(entry.name)) await walk(full, relative);
      } else if (entry.isFile() && !HASH_SKIP_FILES.has(entry.name)) {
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
