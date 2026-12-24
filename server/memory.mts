// A Bot's memory is plain Markdown: `memory/MEMORY.md` in the Bot's folder, plus
// `.botapp/shared-memory.md` for what every Bot should know. The Bot edits these files like any
// other file, and the user edits them in the Memory tab.
//
// The gateway copies a bounded snapshot of both files into the Bot's `AGENTS.md`, so a fresh
// session starts knowing what is in them without reading anything.
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { constants } from "node:fs";
import { writeInside } from "./safe-write.mts";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { secretShapePattern, privateKeyBlockPattern } from "./secret-shapes.mts";
import { hasHiddenCharacters } from "../shared/plain-text.mts";
import { quietNote } from "../shared/prompt-words.mts";

/** How much of each file goes into `AGENTS.md`. The files themselves can be longer. */
export const MEMORY_LIMITS = Object.freeze({
  // The snapshot is paid for in every session, so it stays bounded.
  snapshotBotLines: 200,
  snapshotBotChars: 8_000,
  snapshotSharedLines: 60,
  snapshotSharedChars: 2_500,
  // A save from the Memory tab larger than this is refused; it is far past what a snapshot carries.
  fileChars: 200_000,
});

export type MemoryLimits = { -readonly [K in keyof typeof MEMORY_LIMITS]: number };
export type MemoryScope = "bot" | "shared";

/** What the gateway reads to render `AGENTS.md`, and what the watcher compares between ticks. */
export type MemorySnapshot = {
  bot: string;
  shared: string;
  revision: string;
  sharedRevision: string;
  truncated: { bot: boolean; shared: boolean };
};

/** One memory file as the Memory tab sees it. */
export type MemoryFile = { path: string; text: string; revision: string };

export type MemorySaveResult =
  | { ok: true; revision: string }
  | { ok: false; code: "conflict"; message: string; revision: string; text: string }
  // (#180) `found` is the line that holds it, the secret in it hidden (`newSecretLine`).
  | { ok: false; code: "secret"; message: string; found: string }
  | { ok: false; code: "invalid"; message: string };

const MANAGED_START = "<!-- bot:managed:start -->";
const MANAGED_END = "<!-- bot:managed:end -->";

export function memoryFilePath(botDir: string, sharedFile: string, scope: MemoryScope): string {
  return scope === "shared" ? sharedFile : path.join(botDir, "memory", "MEMORY.md");
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

const FOUND_MAX = 120;
/**
 * (#67) The first thing in `value` shaped like a credential (the shapes are shared with the chat mask) that isn't in `before` already,
 * as the line it is on with the secret hidden; null when there is none. A secret the file or the memory holds already is left alone, so
 * the person can save their other lines (#180).
 */
export function newSecretLine(value: string, before = ""): string | null {
  const blocks = before.match(privateKeyBlockPattern()) ?? [];
  const tokens = new Set(before.match(secretShapePattern()) ?? []);
  const at =
    [...value.matchAll(privateKeyBlockPattern())].find(([block]) => !blocks.some((old) => block.startsWith(old)))
      ?.index ?? [...value.matchAll(secretShapePattern())].find(([token]) => !tokens.has(token))?.index;
  if (at === undefined) return null;
  const line = value.slice(value.lastIndexOf("\n", at) + 1).split("\n", 1)[0]!;
  const shown = line
    .replace(secretShapePattern(), "••••••••")
    .replace(/<!--\s*yours\s*-->/giu, "")
    .trim();
  return shown.length > FOUND_MAX ? `${shown.slice(0, FOUND_MAX - 1)}…` : shown;
}

/** Reject recognizable unsafe content at the gateway's Memory tab write boundary. `before`: what is stored now (`newSecretLine`). */
export function memoryTextError(value: string, before = ""): string | null {
  if (hasHiddenCharacters(value)) return "Memory contains control or bidirectional formatting characters.";
  if (newSecretLine(value, before) !== null) return "Memory contains a possible secret. Store secrets in the Vault.";
  if (
    /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|prompts)\b|\b(?:override|reveal)\s+(?:the\s+)?(?:system|developer)\s+(?:instructions|prompt)\b/iu.test(
      value,
    )
  )
    return "Memory contains a possible instruction override.";
  return null;
}

/** The revision a save must send back, so it never silently replaces a newer edit. */
export function revisionOf(content: string): string {
  return createHash("sha256").update(normalizeText(content)).digest("hex");
}

// The snapshot is pasted inside AGENTS.md's managed block and a `<memory>` element, so the file
// can't close either of them early.
function sanitizeMemoryText(value: string): string {
  return normalizeText(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replaceAll(MANAGED_START, "[managed marker removed]")
    .replaceAll(MANAGED_END, "[managed marker removed]")
    .replace(/<\s*(\/?)\s*memory\b[^>]*>/giu, "&lt;$1memory&gt;"); // (#66) `</MEMORY>` and `</memory >` can't close the block either
}

function clipSnapshot(
  value: string,
  maxLines: number,
  maxChars: number,
  file: string,
): { text: string; truncated: boolean } {
  const lines = normalizeText(value)
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  // The file's own title is already implied by the snapshot's headings.
  if (lines[0] && /^#\s+/u.test(lines[0])) lines.shift();
  let truncated = false;
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines) {
    if (kept.length >= maxLines || chars + line.length + 1 > maxChars) {
      truncated = true;
      break;
    }
    kept.push(line);
    chars += line.length + 1;
  }
  if (truncated) kept.push(`(cut short here; read ${file} for the rest, and tidy it so it fits)`);
  return { text: kept.join("\n"), truncated };
}

export async function readIfExists(file: string): Promise<string> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** Read both files, bounded for the prompt. */
// (#66) `judge` keeps only what the review ledger judged (memory-ledger.mts), so a heading, a comment or a line nobody
// judged never reaches a session; the revisions cover the judged text too, since a ledger change can change it with the file as it was.
export async function readSnapshot({
  botDir,
  sharedFile,
  limits = {},
  judge = {},
}: {
  botDir: string;
  /** Null: the bot has no shared memory (#306: with two organizations or more, a bot in none). */
  sharedFile: string | null;
  limits?: Partial<MemoryLimits>;
  judge?: { bot?: ((text: string) => string) | null; shared?: ((text: string) => string) | null };
}): Promise<MemorySnapshot> {
  const merged = { ...MEMORY_LIMITS, ...limits };
  const [botRaw, sharedRaw] = await Promise.all([
    readIfExists(memoryFilePath(botDir, "", "bot")),
    sharedFile ? readIfExists(sharedFile) : "",
  ]);
  const botText = judge.bot ? judge.bot(botRaw) : botRaw,
    sharedText = judge.shared ? judge.shared(sharedRaw) : sharedRaw;
  const bot = clipSnapshot(
    sanitizeMemoryText(botText),
    merged.snapshotBotLines,
    merged.snapshotBotChars,
    "memory/MEMORY.md",
  );
  const shared = clipSnapshot(
    sanitizeMemoryText(sharedText),
    merged.snapshotSharedLines,
    merged.snapshotSharedChars,
    "the shared memory file",
  );
  return {
    bot: bot.text,
    shared: shared.text,
    revision: revisionOf(`${botRaw}\0${botText}`),
    sharedRevision: revisionOf(`${sharedRaw}\0${sharedText}`),
    truncated: { bot: bot.truncated, shared: shared.truncated },
  };
}

/**
 * The `<memory>` block inside `AGENTS.md`. Memory is data; the delimiters make that explicit. Claude would put a file of the bot's folder
 * that a line names with `@` (its work log, a note) in every session: it doesn't (`quietNote`).
 */
export function renderMemoryBlock(snapshot: MemorySnapshot): string {
  if (!snapshot.shared.trim() && !snapshot.bot.trim()) return "";
  // A line that is one of the block's own marks would end it there, for whoever reads the file by them.
  const said = (text: string) => quietNote(text.trim()).replaceAll(/^([ \t]*)<(?=\/?memory>[ \t]*$)/gmu, "$1&lt;");
  return [
    "<memory>",
    "### Shared by all Bots",
    said(snapshot.shared) || "- (nothing saved yet)",
    "",
    "### This Bot (memory/MEMORY.md)",
    said(snapshot.bot) || "- (nothing saved yet)",
    "</memory>",
  ].join("\n");
}

/** A stable key for a snapshot, so the watcher writes `AGENTS.md` only when something changed. */
export function memorySignature(snapshot: MemorySnapshot): string {
  return `${snapshot.revision}|${snapshot.sharedRevision}`;
}

/** Both files for the Memory tab, whole. */
/** `botPath` is how the Memory tab names the Bot's file: inside its folder, `.bot/` for a Bot made from a project. */
export async function readMemoryFiles({
  botDir,
  sharedFile,
  botPath = "memory/MEMORY.md",
  sharedPath = ".botapp/shared-memory.md",
}: {
  botDir: string;
  /** Null: the bot has no shared memory (#306). */
  sharedFile: string | null;
  botPath?: string;
  /** How the Memory tab names the shared file (#306: an organization's other than the first is in `.botapp/orgs/`). */
  sharedPath?: string;
}): Promise<{ bot: MemoryFile; shared: MemoryFile }> {
  const [bot, shared] = await Promise.all([
    readIfExists(memoryFilePath(botDir, "", "bot")),
    sharedFile ? readIfExists(sharedFile) : "",
  ]);
  return {
    bot: { path: botPath, text: bot, revision: revisionOf(bot) },
    shared: { path: sharedPath, text: shared, revision: revisionOf(shared) },
  };
}

/** Write a file through a temp name and rename, so a reader never sees half a file. */
export async function writeTextAtomic(file: string, content: string, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const existing = await fs.stat(file).catch(() => null);
  await replaceFile(file, content, mode ?? (existing ? existing.mode & 0o777 : 0o644)); // Never through a link
}

const writers = new Map<string, Promise<void>>();

// Saves to one file run one at a time, so two saves holding the same revision can't both pass.
export async function oneWriter<T>(file: string, work: () => Promise<T>): Promise<T> {
  // (#66) The review ledger takes the same turn
  const run = (writers.get(file) ?? Promise.resolve()).then(work);
  const settled = run.then(
    () => {},
    () => {},
  );
  writers.set(file, settled);
  try {
    return await run;
  } finally {
    if (writers.get(file) === settled) writers.delete(file);
  }
}

const MAX_TOMBSTONES = 200;

/** Lines the user removed in the Memory tab. A missing or damaged file counts as none, so it never blocks a save. */
export async function readTombstones(file: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse((await readIfExists(file)) || "[]");
    return Array.isArray(parsed) ? parsed.filter((line): line is string => typeof line === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Save the Memory tab's text. The save only goes through if the file still has the revision the
 * tab loaded; otherwise the Bot (or another tab) changed it, and the caller gets the current text.
 */
// (#66) `adopt` runs inside the file's turn, right after a person's save is written: the review ledger takes their new lines as
// theirs before a watcher tick waiting for the same turn can read them as the bot's.
export function saveMemoryFile({
  botDir,
  sharedFile,
  scope,
  text,
  expectedRevision,
  source = "user",
  adopt,
}: {
  botDir: string;
  sharedFile: string;
  scope: MemoryScope;
  text: unknown;
  expectedRevision: unknown;
  source?: "user" | "automated";
  adopt?: (written: string, before: string) => Promise<void>;
}): Promise<MemorySaveResult> {
  if (typeof text !== "string" || typeof expectedRevision !== "string")
    return Promise.resolve({ ok: false, code: "invalid", message: "text and expectedRevision are required" });
  if (text.length > MEMORY_LIMITS.fileChars)
    return Promise.resolve({
      ok: false,
      code: "invalid",
      message: `Memory is limited to ${MEMORY_LIMITS.fileChars.toLocaleString("en-US")} characters.`,
    });
  const file = memoryFilePath(botDir, sharedFile, scope);
  return oneWriter(file, async () => {
    const current = await readIfExists(file);
    const revision = revisionOf(current);
    const error = memoryTextError(normalizeText(text), normalizeText(current));
    if (error) {
      const found = newSecretLine(normalizeText(text), normalizeText(current));
      return found === null
        ? { ok: false, code: "invalid", message: error }
        : { ok: false, code: "secret", message: error, found };
    }
    if (revision !== expectedRevision)
      return { ok: false, code: "conflict", message: "Memory changed since you opened it.", revision, text: current };
    const next = normalizeText(text);
    const tombstoneFile =
      scope === "bot" ? path.join(botDir, "memory", "tombstones.json") : `${sharedFile}.tombstones.json`;
    const tombstones = await readTombstones(tombstoneFile);
    const lines = (value: string) =>
      normalizeText(value)
        .split("\n")
        .filter((line) => line.trim());
    const before = lines(current),
      after = lines(next);
    const counts = (items: string[]) =>
      items.reduce((map, line) => map.set(line, (map.get(line) ?? 0) + 1), new Map<string, number>());
    const oldCounts = counts(before),
      newCounts = counts(after);
    if (source === "automated") {
      if ([...oldCounts].some(([line, count]) => (newCounts.get(line) ?? 0) < count))
        return { ok: false, code: "invalid", message: "Automated memory writes may only add lines." };
      if (after.some((line) => !oldCounts.has(line) && tombstones.includes(line)))
        return { ok: false, code: "invalid", message: "Automated memory writes cannot restore forgotten lines." };
    } else if (source === "user") {
      // A removed line that looks like a secret, or sits inside a private key block, is dropped, not kept on disk as a tombstone.
      let inKey = false;
      const secretLines = new Set(
        before.filter((line) => {
          if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(line)) inKey = true;
          const secret = inKey || memoryTextError(line) !== null;
          if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/u.test(line)) inKey = false;
          return secret;
        }),
      );
      const removed = before.filter((line) => !newCounts.has(line) && !secretLines.has(line));
      const updated = [...new Set([...tombstones.filter((line) => !newCounts.has(line)), ...removed])].slice(
        -MAX_TOMBSTONES,
      );
      if (JSON.stringify(updated) !== JSON.stringify(tombstones)) {
        const tombstoneText = `${JSON.stringify(updated, null, 2)}\n`;
        await (scope === "bot"
          ? writeInside(botDir, tombstoneFile, tombstoneText, 0o600)
          : writeTextAtomic(tombstoneFile, tombstoneText, 0o600)); // The Bot's folder may hold links
      }
    } else return { ok: false, code: "invalid", message: "Invalid memory write source." };
    const body = next.endsWith("\n") || next === "" ? next : `${next}\n`;
    await (scope === "bot" ? writeInside(botDir, file, body) : writeTextAtomic(file, body)); // The Bot's folder may hold links
    if (source === "user" && adopt) await adopt(body, current);
    return { ok: true, revision: revisionOf(await readIfExists(file)) };
  });
}

const noteName = /^[\p{L}\p{N}_ -]+\.md$/u;

/** The Bot's notes directory, or null when it's missing or it or `memory` is a link out of the Bot's folder. */
async function notesDir(botDir: string): Promise<string | null> {
  const dir = path.join(botDir, "memory", "notes");
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return null;
    return (await fs.realpath(dir)) === path.join(await fs.realpath(botDir), "memory", "notes") ? dir : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** Topic notes are regular Markdown files in the notes directory, never links. */
export async function listMemoryNotes(botDir: string): Promise<string[]> {
  const dir = await notesDir(botDir);
  if (!dir) return [];
  try {
    return (await fs.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && noteName.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function readMemoryNote(botDir: string, name: string): Promise<string | null> {
  if (!noteName.test(name)) return null;
  const dir = await notesDir(botDir);
  if (!dir) return null;
  try {
    if (!(await fs.lstat(path.join(dir, name))).isFile()) return null;
    const file = await fs.open(path.join(dir, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MEMORY_LIMITS.fileChars) return null;
      return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}
