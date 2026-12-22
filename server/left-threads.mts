// The conversations of a room or a private chat that is gone while T3 still has them: T3 refused to delete the thread. Nothing else says
// they ever were a room's, and what one goes on doing (a background command that ends, a watch) would count as the server owner's.
// `late-work.mts` takes what they do for nobody's. A file that can't be read: any conversation may be one.
import { readFileSync } from "node:fs";
import { replaceFile } from "./safe-write.mts";

export type LeftThread = { threadId: string; slug: string };

export function createLeftThreads(file: string, log: (line: string) => void = console.warn) {
  let threads: Record<string, string> | null = {};
  try {
    const read = JSON.parse(readFileSync(file, "utf8"))?.threads;
    if (!read || typeof read !== "object" || Array.isArray(read)) throw new Error("not a list of threads");
    threads = read;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      threads = null;
      log(`left threads: couldn't read (${(error as Error).message})`);
    }
  }
  let writes: Promise<void> = Promise.resolve();
  return {
    /** Written down before the room goes: when it can't be, this throws and the room stays. */
    add(left: readonly LeftThread[]): Promise<void> {
      if (!left.length) return writes;
      if (!threads) return Promise.reject(new Error("Kinbot can't read which conversations T3 kept."));
      for (const { threadId, slug } of left) threads[threadId] = slug;
      const text = `${JSON.stringify({ version: 1, threads }, null, 2)}\n`;
      writes = writes.catch(() => {}).then(() => replaceFile(file, text, 0o600));
      return writes;
    },
    has: (threadId: string) => threads === null || Object.hasOwn(threads, threadId),
    /** Whether a bot left any. */
    of: (slug: string) => threads === null || Object.values(threads).includes(slug),
  };
}
export type LeftThreads = ReturnType<typeof createLeftThreads>;
