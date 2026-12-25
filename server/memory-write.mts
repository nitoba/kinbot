// Writing over a memory file (`memory/MEMORY.md`, the shared one) that somebody else writes too. A bot edits it with its own tools and the
// person with any editor, and neither waits for the gateway's turn: between the gateway's read and its write, a line of theirs may have come
// in. So the file that is replaced gets a second name first (the aside), and what it turns out to hold that the gateway hadn't read is
// joined to the new text. One who had the file open then still writes into the one replaced, so that is looked at once more a moment later.
// A line taken out meanwhile isn't taken out again: at worst a line is there twice in two wordings, never gone.
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { memoryFrom, memorySegments } from "./memory-doc.mts";
import { folderInside, openNoLink, processAlive, removeInside, replaceFile, writeInside } from "./safe-write.mts";

/** `root`: the bot's folder, where anything on the way to the file may be a link the bot made. `mode`: without it, the one it has. */
export type MemoryTarget = { file: string; root?: string | null; mode?: number };

/** How long after a write the file it replaced is looked at again. */
const LATE_MS = 1_000;
/** The same, for one that mustn't stay (`soon`): the caller waits for it. */
const SOON_MS = 100;
/** An aside this old, of another process, is from one that stopped, whoever has its number now. */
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

const missing = (error: NodeJS.ErrnoException) => {
  if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) return null;
  throw error;
};
/** A plain file's text; null for anything else there (a folder, a pipe, a link a bot put at the name). */
const textOf = async (file: string): Promise<string | null> => {
  if (!(await fs.lstat(file).catch(missing))?.isFile()) return null;
  const handle = await openNoLink(file).catch(missing);
  return handle ? handle.readFile("utf8").finally(() => handle.close()) : null;
};

/** The asides of this process, until the later look: `known`, the lines of each that the file has or that the gateway took out of it. */
const waiting = new Map<string, { target: MemoryTarget; known: ReadonlySet<string> }>();
const asideOf = (file: string) =>
  path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.was.tmp`);
const LEFT = /^\.(.+)\.(\d+)\.[0-9a-f-]{36}\.(?:was|known)\.tmp$/u;
/** `known`, by hash, for the gateway that finds the aside after this one stopped. */
const LIST_END = "end";
const listOf = (aside: string) => aside.replace(/\.was\.tmp$/u, ".known.tmp");

const write = async ({ file, root, mode }: MemoryTarget, text: string, kept: { aside?: string; mtime?: Date }) => {
  if (root) return writeInside(root, file, text, mode, kept);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const existing = await fs.stat(file).catch(() => null);
  await replaceFile(file, text, mode ?? (existing ? existing.mode & 0o777 : 0o644), kept);
};
async function keep(target: MemoryTarget, aside: string, known: ReadonlySet<string>) {
  waiting.set(aside, { target, known });
  await write(
    { file: listOf(aside), root: target.root, mode: 0o600 },
    [...[...known].map(hashed), LIST_END].join("\n"),
    {},
  );
}
const removeAside = async ({ root }: MemoryTarget, aside: string) => {
  // The list last: with none, an aside says nothing that can be told from what was taken out.
  for (const file of [aside, listOf(aside)])
    await (root ? removeInside(root, file) : fs.rm(file, { force: true })).catch(() => {});
  waiting.delete(aside);
};

/** The asides already joined: what is joined may read as something else there (inside an open code fence), and never goes in twice. */
const joinedOnce = new Set<string>();
/** Joins to the file what an aside has that isn't known, in the file's turn. */
async function lookAgain(target: MemoryTarget, aside: string, isKnown: (key: string) => boolean, soon = false) {
  const late = joinedOnce.has(aside) ? "" : memoryFrom((await textOf(aside)) ?? "", ({ key }) => !isKnown(key));
  waiting.delete(aside); // the write below looks at the ones that wait: not at this one again. If it fails, the next read does
  if (late) {
    const now = (await textOf(target.file)) ?? "";
    const more = newIn(late, keysOf(now));
    if (more) await replaceMemory(target, now, joined(now, more), { soon });
    joinedOnce.add(aside);
  }
  await removeAside(target, aside);
}
const lookAt = async (aside: string, soon = false) => {
  const one = waiting.get(aside);
  if (one) await lookAgain(one.target, aside, (key) => one.known.has(key), soon);
};
/** The later look at what the writes until now left aside, already: none of it stays. In the file's turn. */
export async function lookAtAll({ file }: MemoryTarget) {
  for (const [aside, { target }] of waiting) if (target.file === file) await lookAt(aside, true);
}
/** The same for every file, as the gateway stops. */
export async function settleMemory() {
  const targets = new Map([...waiting.values()].map(({ target }) => [target.file, target]));
  await Promise.allSettled([...targets.values()].map((target) => oneWriter(target.file, () => lookAtAll(target))));
}

/**
 * Writes `text`, made from `read`, over the file. What came in since `read` is added at its end, unless `text` has it. Gives what the file
 * holds. The caller has the file's turn (`oneWriter`). `soon`: what was in the file isn't for whoever reads the folder any more, so nothing
 * of it stays there after this. `mtime`: the file's date, if nothing came in.
 */
export async function replaceMemory(
  target: MemoryTarget,
  read: string,
  text: string,
  { soon = false, mtime }: { soon?: boolean; mtime?: Date } = {},
): Promise<string> {
  /** What each file replaced here held: known only once the file has it all. A write that fails half way leaves it to the later look. */
  const held: { aside: string; read: string; was: string }[] = [];
  for (;;) {
    const aside = asideOf(target.file);
    try {
      await keep(target, aside, keysOf(read));
      await write(target, text, { aside, ...(held.length || !mtime ? {} : { mtime }) });
    } catch (error) {
      await removeAside(target, aside);
      throw error;
    }
    setTimeout(
      () => void oneWriter(target.file, () => lookAt(aside)).catch(() => waiting.delete(aside)), // the next read looks again
      LATE_MS,
    ).unref();
    if (soon) await new Promise((resolve) => setTimeout(resolve, SOON_MS));
    const was = (await textOf(aside)) ?? "";
    held.push({ aside, read, was });
    const more = was === read ? "" : newIn(was, keysOf(read, text));
    if (!more) break;
    read = text;
    text = joined(text, more);
  }
  for (const { aside, ...texts } of held)
    if (texts.was !== texts.read) await keep(target, aside, keysOf(texts.read, texts.was)).catch(() => {});
  if (soon) await lookAtAll(target);
  return text;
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
    const [, of, pid] = LEFT.exec(name) ?? [];
    const aside = path.join(dir, name.replace(/\.known\.tmp$/u, ".was.tmp"));
    if (of !== path.basename(file) || waiting.has(aside)) continue;
    const stats = await fs.lstat(path.join(dir, name)).catch(() => null);
    if (!stats?.isFile()) continue;
    const running = Number(pid) !== process.pid && processAlive(Number(pid));
    if (running && Date.now() - stats.ctimeMs < LEFT_MS) continue; // another process is at it
    const list = (await textOf(listOf(aside)))?.split("\n");
    // One that was cut, or is damaged, can't say what was taken out: as with none, nothing is brought back.
    if (list?.at(-1) !== LIST_END) await removeAside(target, aside);
    else {
      const known = new Set(list);
      // What can't be joined now (a full disk) stays there for the next read: the file is read all the same.
      await lookAgain(target, aside, (key) => known.has(hashed(key))).catch(() => {});
    }
  }
  return fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
}
