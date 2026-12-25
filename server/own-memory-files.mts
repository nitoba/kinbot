// The files of the owner's part of a bot's memory (`own-memory.mts`): what a bot writes straight into its `memory/` folder goes out of it
// here, into a folder no session sees. Everything in the bot's folder may be a link the bot made, and is taken as one until it is looked at.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { judgedText, memorySegments } from "./memory-doc.mts";
import { replaceMemory } from "./memory-write.mts";
import { createFileOnce, folderInside, openNoLink, replaceFile, writeInside } from "./safe-write.mts";

export const WORK_LOG = "# Work log\n\n";
const INCOMING = "incoming";
/** What a note said before it was written again, out of the way of every search: the last few of each. */
const OLDER = "older";
const KEEP_OLDER = 5;
/** Two texts are put together up to here; past it, each stays a file of its own. */
const MAX_MERGED = 8 << 20;
const TEMPORARY = /^\..*\.tmp$/u;

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};

const strings = (text: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
};
/** Two files of the same name as one. */
const together = (name: string, had: string, next: string) =>
  path.basename(name) === "tombstones.json"
    ? `${JSON.stringify([...new Set([...strings(had), ...strings(next)])], null, 2)}\n`
    : addText(had, next);

/**
 * `next` added to `had`, or put in its place when it goes on from it. Doing it again changes nothing, so a move that was cut short can be
 * done over.
 */
export function addText(had: string, next: string): string {
  if (!had.trim() || next.startsWith(had)) return next;
  const body = next.replace(/^# Work log\s*/u, "").trim();
  if (!body || had.trimEnd().endsWith(body)) return had;
  return `${had.replace(/\n*$/u, "\n")}\n${body}\n`;
}

const titleOf = (text: string) => /^\s*(#+ .*)/u.exec(text)?.[1]!.trim().replace(/\s+/gu, " ") ?? null;
/** A note written again whole, not added to: it begins with the title the one there has. */
export function rewrites(name: string, had: string, next: string): boolean {
  return path.dirname(name) === "notes" && titleOf(had) !== null && titleOf(had) === titleOf(next);
}

export async function keepOlder(ownDir: string, name: string, text: string, stamp: string) {
  const dir = path.join(ownDir, OLDER, name);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await replaceFile(path.join(dir, `${stamp}.md`), text, 0o600);
  const names = (await fs.readdir(dir)).toSorted();
  for (const old of names.slice(0, -KEEP_OLDER)) await fs.rm(path.join(dir, old), { force: true });
}

async function readText(file: string): Promise<string | null> {
  const handle = await openNoLink(file).catch(missing);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    return stat.isFile() && stat.size <= MAX_MERGED ? await handle.readFile("utf8") : null;
  } finally {
    await handle.close();
  }
}

/** A move that also works to another disk. */
async function move(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    await fs.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    const part = `${to}.part`;
    const handle = await openNoLink(from);
    try {
      await fs.writeFile(part, await handle.readFile(), { mode: 0o600 });
    } finally {
      await handle.close();
    }
    await fs.rename(part, to);
    await fs.unlink(from);
  }
}

/** The regular files below `root`, by their path from it, never through a link. */
export async function filesIn(root: string, at = ""): Promise<string[]> {
  const found: string[] = [];
  const listed = await fs.readdir(path.join(root, at), { withFileTypes: true }).catch(missing);
  for (const entry of listed ?? []) {
    const name = path.join(at, entry.name);
    if (entry.isDirectory()) found.push(...(await filesIn(root, name)));
    else if (entry.isFile() && !TEMPORARY.test(entry.name)) found.push(name);
  }
  return found.toSorted();
}

/**
 * What the owner's conversations know of the owner's notes. `may`: whether `next` can take the place of `had`. `wrote`: it did, or nothing was
 * there (`had` null). Which conversation wrote it, nobody says.
 */
export type KnownNotes = {
  may: (name: string, had: string, next: string) => boolean;
  wrote: (name: string, had: string | null, next: string) => void;
};
/**
 * What came in before (a move that was cut short too) takes its place among the owner's files. A note written again whole takes the place of
 * the one there only if whoever wrote it knew that one; if not, what it wrote is added, or what it had no idea of would go.
 */
export async function settleIncoming(ownDir: string, known?: KnownNotes) {
  const incoming = path.join(ownDir, INCOMING);
  for (const batch of ((await fs.readdir(incoming).catch(missing)) ?? []).toSorted()) {
    const from = path.join(incoming, batch);
    for (const name of await filesIn(from)) {
      const target = path.join(ownDir, "memory", name);
      const [had, next] = await Promise.all([readText(target), readText(path.join(from, name))]);
      if (had === null && !(await fs.lstat(target).catch(missing))) {
        if (next !== null) known?.wrote(name, null, next);
        await move(path.join(from, name), target);
      } else if (had !== null && next !== null) {
        const again = rewrites(name, had, next) && known?.may(name, had, next) === true;
        if (again && had !== next) await keepOlder(ownDir, name, had, batch);
        if (again) known!.wrote(name, had, next);
        const both = again ? next : together(name, had, next);
        if (both !== had) await writeInside(ownDir, target, both, 0o600);
        // One who had it open when it was moved may still have been writing.
        const late = await readText(path.join(from, name));
        if (late !== null && late !== next) await writeInside(ownDir, target, together(name, both, late), 0o600);
        await fs.unlink(path.join(from, name));
      } else {
        const { dir, name: base, ext } = path.parse(target);
        await move(path.join(from, name), path.join(dir, `${base}-${batch.slice(-8)}${ext}`));
      }
    }
    await fs.rm(from, { recursive: true, force: true });
  }
}

/**
 * Takes what the bot wrote straight into `memory/` to the owner's part: its work log, its notes and anything else but `MEMORY.md`, which
 * the ledger follows. No conversation with people writes there, so it all comes from the owner's. The lines of a note `common` knows stay
 * (a tidy-up moves them there from `MEMORY.md`). Says whether anything moved.
 */
export async function takeFiles(
  botDir: string,
  ownDir: string,
  common: (key: string) => boolean,
  known?: KnownNotes,
): Promise<boolean> {
  const memory = path.join(botDir, "memory");
  if (!(await folderInside(botDir, memory))) return false;
  await settleIncoming(ownDir, known);
  let batch: string | null = null;
  const into = (name: string) => path.join(ownDir, INCOMING, (batch ??= `${Date.now()}-${randomUUID()}`), name);
  for (const name of await filesIn(memory)) {
    if (name === "MEMORY.md") continue;
    const file = path.join(memory, name);
    const text = await readText(file);
    if (name === "log.md") {
      if (text !== null && !text.replace(WORK_LOG.trim(), "").trim()) continue;
      await move(file, into(name));
      await createFileOnce(file, WORK_LOG).catch(() => {});
      continue;
    }
    if (text !== null && path.dirname(name) === "notes") {
      const segments = memorySegments(text);
      const stays = (segment: (typeof segments)[number]) => segment.kind === "line" && common(segment.key);
      if (segments.length && segments.every(stays)) continue;
      await move(file, into(name));
      // The bot may have made it again meanwhile: nothing was there when it was moved.
      if (segments.some(stays)) await replaceMemory({ file, root: botDir }, "", `${judgedText(text, stays).trim()}\n`);
      continue;
    }
    await move(file, into(name));
  }
  if (batch) await settleIncoming(ownDir, known);
  return batch !== null;
}

/** Puts the owner's files back in the bot's folder, beside what is there. */
export async function giveFilesBack(botDir: string, ownDir: string) {
  await settleIncoming(ownDir);
  const from = path.join(ownDir, "memory");
  for (const name of await filesIn(from)) {
    if (name === "MEMORY.md") continue;
    const target = path.join(botDir, "memory", name);
    const [had, own] = await Promise.all([readText(target), readText(path.join(from, name))]);
    if (own === null) {
      // Too big to put together: it goes back under its name, or beside the one there.
      if (await fs.lstat(target).catch(missing)) continue;
      await writeInside(botDir, target, await fs.readFile(path.join(from, name)));
    } else if (had === null) await writeInside(botDir, target, own);
    else {
      const both = together(name, own, had);
      if (both !== had) await writeInside(botDir, target, both);
    }
  }
}

/** A copy of `names` of the bot's folder, whole before it has its name. */
export async function copyBefore(botDir: string, names: readonly string[], to: string, extra: Record<string, string>) {
  const part = `${to}.part`;
  await fs.rm(part, { recursive: true, force: true });
  await fs.mkdir(part, { recursive: true, mode: 0o700 });
  for (const top of names) {
    if (!(await folderInside(botDir, path.join(botDir, top)).catch(() => false))) continue;
    for (const name of await filesIn(path.join(botDir, top))) {
      const handle = await openNoLink(path.join(botDir, top, name)).catch(missing);
      if (!handle) continue;
      try {
        const target = path.join(part, top, name);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await fs.writeFile(target, await handle.readFile(), { mode: 0o600 });
      } finally {
        await handle.close();
      }
    }
  }
  for (const [name, text] of Object.entries(extra)) await fs.writeFile(path.join(part, name), text, { mode: 0o600 });
  await fs.rename(part, to);
}
