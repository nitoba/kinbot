// The conversations of a room or a private chat that is gone while T3 still has them: T3 refused to delete the thread. Nothing else says
// they ever were a room's, and what one goes on doing (a background command that ends, a watch) would count as the server owner's.
// `late-work.mts` takes what they do for nobody's.
//
// A file that can't be read is set aside and a new one started. Which conversations it had isn't known any more (`lost`), so one that
// nothing says is the owner's or a routine's may be one of them. Everything known goes on.
import { readFileSync } from "node:fs";
import { replaceFile } from "./safe-write.mts";
import { lastSetAside, setAside } from "./set-aside.mts";

export type LeftThread = { threadId: string; slug: string };

/** One of them is still working and is all that keeps Kinbot from telling whose the bot's work is: it can be named. */
export class LeftWork extends Error {
  readonly title: string;
  constructor(title: string) {
    super("A conversation of a room that is gone is still working.");
    this.title = title
      .replace(/[\s"]+/g, " ")
      .trim()
      .slice(0, 80);
  }
}

export function createLeftThreads(file: string, log: (line: string) => void = console.warn) {
  let threads: Record<string, string> = {};
  /** The file is there, can't be read and can't be moved: nothing is written over it. */
  let stuck = false;
  try {
    const read = JSON.parse(readFileSync(file, "utf8"))?.threads;
    if (!read || typeof read !== "object" || Array.isArray(read)) throw new Error("not a list of threads");
    threads = read;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      const why = (error as Error).message;
      try {
        log(`left threads: couldn't read (${why}); kept as ${setAside(file)}, and a new one started`);
      } catch (kept) {
        stuck = true;
        log(`left threads: couldn't read (${why}) nor set aside (${(kept as Error).message})`);
      }
    }
  }
  const lost = stuck || lastSetAside(file) !== null;
  let writes: Promise<void> = Promise.resolve();
  return {
    /** Written down before the room goes: when it can't be, this throws and the room stays. */
    add(left: readonly LeftThread[]): Promise<void> {
      if (!left.length) return writes;
      if (stuck) return Promise.reject(new Error("Kinbot can't read which conversations T3 kept."));
      for (const { threadId, slug } of left) threads[threadId] = slug;
      const text = `${JSON.stringify({ version: 1, threads }, null, 2)}\n`;
      writes = writes.catch(() => {}).then(() => replaceFile(file, text, 0o600));
      return writes;
    },
    has: (threadId: string) => Object.hasOwn(threads, threadId),
    /** Whether a bot left any, or may have. */
    of: (slug: string) => lost || Object.values(threads).includes(slug),
    /** Whether there were others, and nobody knows which. */
    lost,
  };
}
export type LeftThreads = ReturnType<typeof createLeftThreads>;
