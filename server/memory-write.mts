// Writing over a memory file (`memory/MEMORY.md`, the shared one) that somebody else writes too. A bot edits it with its own tools and the
// person with any editor, and neither waits for the gateway's turn: between the gateway's read and its write, a line of theirs may have come
// in. So the file that is replaced gets a second name first (the aside), and what it turns out to hold that the gateway hadn't read is
// joined to the new text. One who had the file open then still writes into the one replaced, so that is looked at once more a moment later.
// A line taken out meanwhile isn't taken out again: at worst a line is there twice in two wordings, never gone.
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { memoryFrom, memorySegments } from "./memory-doc.mts";
import { folderInside, openNoLink, removeInside, replaceFile, writeInside } from "./safe-write.mts";

/** `root`: the bot's folder, where anything on the way to the file may be a link the bot made. `mode`: without it, the one it has. */
export type MemoryTarget = { file: string; root?: string | null; mode?: number };

/** How long after a write the file it replaced is looked at again. */
const LATE_MS = 1_000;
/** The same, for one that mustn't stay (`soon`): the caller waits for it. */
const SOON_MS = 100;
/** An aside this old, that this process doesn't know, is from a gateway that stopped. */
const LEFT_MS = 10_000;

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

const keysOf = (...texts: string[]) =>
  new Set(texts.flatMap((text) => memorySegments(text).map((segment) => segment.key)));
/** The lines and blocks of `text` that are none of `known`, as they are written there; "" for none. */
export const newIn = (text: string, known: ReadonlySet<string>) => memoryFrom(text, ({ key }) => !known.has(key));
/** What somebody else put in `text`, which the gateway wrote as `written`. */
export const joinedSince = (text: string, written: string) => (text === written ? "" : newIn(text, keysOf(written)));

const joined = (text: string, more: string) => `${text === "" || text.endsWith("\n") ? text : `${text}\n`}${more}\n`;
const hashed = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const textOf = async (file: string): Promise<string | null> => {
  const handle = await openNoLink(file).catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) return null;
    throw error;
  });
  return handle ? handle.readFile("utf8").finally(() => handle.close()) : null;
};

/** The asides of this process that wait for the later look: of which file, and what was already read of each. */
const waiting = new Map<string, { file: string; known: ReadonlySet<string> }>();
/** An aside says what the gateway had read of it, so one left by a gateway that stopped tells whether it holds anything else. */
const asideOf = (file: string, read: string) =>
  path.join(path.dirname(file), `.${path.basename(file)}.${hashed(read)}.${randomUUID()}.was.tmp`);
const ASIDE = /^\.(.+)\.([0-9a-f]{16})\.[0-9a-f-]{36}\.was\.tmp$/u;

const removeAside = async ({ root }: MemoryTarget, aside: string) => {
  await (root ? removeInside(root, aside) : fs.rm(aside, { force: true })).catch(() => {});
  waiting.delete(aside);
};

async function write({ file, root, mode }: MemoryTarget, text: string, aside: string) {
  if (root) return writeInside(root, file, text, mode, { aside });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const existing = await fs.stat(file).catch(() => null);
  await replaceFile(file, text, mode ?? (existing ? existing.mode & 0o777 : 0o644), { aside });
}

/** Joins to the file what an aside got after it was read, in the file's turn. */
async function lookAgain(target: MemoryTarget, aside: string, known: ReadonlySet<string>, soon = false) {
  const late = newIn((await textOf(aside)) ?? "", known);
  if (late) {
    const now = (await textOf(target.file)) ?? "";
    const more = newIn(late, keysOf(now));
    if (more) await replaceMemory(target, now, joined(now, more), { soon });
  }
  await removeAside(target, aside);
}

/** The later look at what the writes until now left aside, already: none of it stays. In the file's turn. */
export async function lookAtAll(target: MemoryTarget) {
  for (const [aside, { file, known }] of waiting) if (file === target.file) await lookAgain(target, aside, known, true);
}

/**
 * Writes `text`, made from `read`, over the file. What came in since `read` is added at its end, unless `text` has it. Gives what the file
 * holds. The caller has the file's turn (`oneWriter`). `soon`: what was in the file isn't for whoever reads the folder any more, so nothing
 * of it stays there after this.
 */
export async function replaceMemory(
  target: MemoryTarget,
  read: string,
  text: string,
  { soon = false }: { soon?: boolean } = {},
): Promise<string> {
  for (;;) {
    const aside = asideOf(target.file, read);
    waiting.set(aside, { file: target.file, known: keysOf(read) });
    let was: string | null;
    try {
      await write(target, text, aside);
      was = await textOf(aside);
    } catch (error) {
      await removeAside(target, aside);
      throw error;
    }
    if (was === null) {
      waiting.delete(aside);
      if (soon) await lookAtAll(target);
      return text;
    }
    if (soon) {
      await new Promise((resolve) => setTimeout(resolve, SOON_MS));
      was = (await textOf(aside)) ?? was;
      await removeAside(target, aside);
    } else {
      const known = keysOf(read, was);
      waiting.set(aside, { file: target.file, known });
      setTimeout(
        () => void oneWriter(target.file, () => lookAgain(target, aside, known)).catch(() => waiting.delete(aside)),
        LATE_MS,
      ).unref();
    }
    const more = was === read ? "" : newIn(was, keysOf(read, text));
    if (!more) {
      if (soon) await lookAtAll(target);
      return text;
    }
    read = text;
    text = joined(text, more);
  }
}

/**
 * The file's text, "" when there is none, with what a gateway that stopped left aside joined first. In the file's turn.
 */
export async function readMemory(target: MemoryTarget): Promise<string> {
  const { file, root } = target;
  const dir = path.dirname(file);
  const names =
    root && !(await folderInside(root, dir).catch(() => false)) ? [] : await fs.readdir(dir).catch(() => []);
  for (const name of names) {
    const found = ASIDE.exec(name);
    const aside = path.join(dir, name);
    if (found?.[1] !== path.basename(file) || waiting.has(aside)) continue;
    const stats = await fs.lstat(aside).catch(() => null);
    if (!stats || Date.now() - stats.ctimeMs < LEFT_MS) continue; // another process may be at it
    const text = await textOf(aside);
    if (text === null || hashed(text) === found[2]) await removeAside(target, aside);
    else await lookAgain(target, aside, new Set());
  }
  return fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
}
