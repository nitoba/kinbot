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

/**
 * What a store's JSON file holds; null when there is none. Only a file that doesn't exist is empty (#406): one that can't be read now (a
 * busy disk, too many files open) throws, so nothing is saved over it and the next call reads it again. One that was read and isn't JSON
 * never will be: it is kept beside its place and a new one starts.
 */
export async function readJson(file: string, log: (line: string) => void = console.warn): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    log(`${path.basename(file)} is damaged; kept as ${setAside(file)}, and a new one started`);
    return null;
  }
}
