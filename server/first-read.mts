// A small store's file, read once and then held in memory (#387). The first read is shared by everyone who asks before it ends:
// with a read each, one that began before a save and ended after it put the old state back in memory, and the next save took it
// to the disk, over what had been saved.
import { promises as fs } from "node:fs";
import path from "node:path";
import { setAside } from "./set-aside.mts";

/** `held`: what the store has in memory, if anything. `read` reads the file and sets it; one that fails is tried again by the next caller. */
export function firstRead<T>(held: () => T | null | undefined, read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null;
  return async () =>
    held() ??
    (reading ??= read().finally(() => {
      reading = null;
    }));
}

const IN_THE_WAY: Record<string, string> = {
  EISDIR: "A folder is where one of Kinbot's files should be. Take it away and try again.",
  ELOOP: "A link that leads back to itself is where one of Kinbot's files should be. Take it away and try again.",
};

/** What went wrong, for who runs Kinbot: with the file it is about, which the words themselves leave out. */
export function saidToOwner(error: unknown): string {
  const { file } = (error ?? {}) as { file?: unknown };
  return `${error instanceof Error ? error.message : String(error)}${typeof file === "string" ? ` (${file})` : ""}`;
}

/** A file that was read and isn't what a store writes: it never will be. */
export class DamagedFile extends Error {}

/**
 * The object a store's JSON file holds; null when there is no file. Only a file that doesn't exist is empty (#406): one that can't be
 * read now (a busy disk, too many files open) throws, so nothing is saved over it and the next call reads it again. Changes nothing.
 */
export async function readObject(file: string): Promise<object | null> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    // Neither goes away by itself, and nothing is saved over it.
    const words = IN_THE_WAY[code ?? ""];
    if (!words) throw error;
    // Where it is goes to who runs Kinbot (the log, a command), not in words a page may show to anybody.
    throw Object.assign(new Error(words, { cause: error }), { code, status: 503, file });
  }
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    /* said below */
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  throw new DamagedFile(`${path.basename(file)} is damaged`);
}

/** `readObject`, where a damaged file is kept beside its place (Health says so) and a new one starts. */
export async function readJson(file: string, log: (line: string) => void = console.warn): Promise<object | null> {
  try {
    return await readObject(file);
  } catch (error) {
    if (!(error instanceof DamagedFile)) throw error;
    log(`${error.message}; kept as ${setAside(file)}, and a new one started`);
    return null;
  }
}

/**
 * What a store saved, for one that keeps a copy of its last save beside it (`<file>.last`). The copy takes the place of a damaged file,
 * which is kept beside it, and of one that isn't there: the gateway may have stopped between the two. `again`: it has to be written.
 */
export async function readOrLast<T>(
  file: string,
  take: (saved: object | null) => T,
  log: (line: string) => void,
): Promise<{ value: T; again: boolean }> {
  let damaged = false;
  try {
    const saved = await readObject(file);
    if (saved) return { value: take(saved), again: false };
  } catch (error) {
    if (!(error instanceof DamagedFile)) throw error; // can't be read now: asked again
    log(`${path.basename(file)} is damaged; kept as ${setAside(file)}`);
    damaged = true;
  }
  try {
    const copy = await readObject(`${file}.last`);
    return { value: take(copy), again: damaged || copy !== null };
  } catch (error) {
    if (!(error instanceof DamagedFile)) throw error;
    return { value: take(null), again: true };
  }
}

/** Does `job` now, and again every `everyMs` until it goes through: a file that couldn't be read at the start. Settles after the first try. */
export async function keepTrying(job: () => Promise<unknown>, failed: (error: Error) => void, everyMs = 30_000) {
  try {
    await job();
  } catch (error) {
    failed(error as Error);
    setTimeout(() => void keepTrying(job, failed, everyMs), everyMs).unref?.();
  }
}
