// The conversations of a room or a private chat that is gone while T3 still has them: T3 refused to delete the thread. Nothing else says
// they ever were a room's, and what one goes on doing (a background command that ends, a watch) would count as the server owner's.
// `late-work.mts` takes what they do for nobody's, and `left-cleanup.mts` stops and deletes them.
//
// A file that can't be read is set aside and a new one started. Which conversations it had isn't known any more (`lost`), so one that
// nothing says is the owner's or a routine's may be one of them. Everything known goes on.
import { readFileSync } from "node:fs";
import { replaceFile } from "./safe-write.mts";
import { lastSetAside, setAside } from "./set-aside.mts";

/** `name`: what Kinbot called the conversation. `machine`: the one it is on ("local": this one), when known. */
export type LeftThread = { threadId: string; slug: string; name?: string; machine?: string };
/** `at`: when the person deleted the room. An entry of an older version has none, nor a name or a machine. */
export type LeftEntry = LeftThread & { at?: number; settled?: Settled };
/** `deleted`: its machine deleted it. `kept`: something in it may be the owner's, so Kinbot leaves it alone for good. */
export type Settled = "deleted" | "kept";
/** What Kinbot does about one: still ends it by itself, waits for the button, or leaves it alone. */
export type LeftState = "ending" | "waiting" | "kept";
/** How long Kinbot finishes, by itself, a deletion the person asked for. */
export const FINISH_MS = 15 * 60_000;

/** The name of a deleted room's conversation, to show; null for a private chat's, whose name is only a code. */
export function leftTitle(title: string | null | undefined): string | null {
  const name = (title ?? "")
    .replace(/[\s"]+/g, " ")
    .trim()
    .slice(0, 80);
  return !name || /^#?a-sos-/.test(name) ? null : name;
}

/** One of them is still working and is all that keeps Kinbot from telling whose the bot's work is: it can be named. */
export class LeftWork extends Error {
  readonly title: string | null;
  readonly state: LeftState;
  constructor(title: string | null | undefined, state: LeftState) {
    super("A conversation of a room that is gone is still working.");
    this.title = leftTitle(title);
    this.state = state;
  }
}

type Known = Pick<LeftEntry, "name" | "machine" | "at" | "settled">;
function readKnown(raw: unknown): Record<string, Known> {
  const known: Record<string, Known> = {};
  if (!raw || typeof raw !== "object") return known;
  for (const [id, value] of Object.entries(raw as Record<string, Partial<Known> | null>))
    if (value && typeof value === "object")
      known[id] = {
        ...(typeof value.name === "string" ? { name: value.name } : {}),
        ...(typeof value.machine === "string" && value.machine ? { machine: value.machine } : {}),
        ...(typeof value.at === "number" && Number.isFinite(value.at) ? { at: value.at } : {}),
        // A word this version doesn't know is one more reason to leave it alone.
        ...(value.settled ? { settled: value.settled === "deleted" ? "deleted" : "kept" } : {}),
      };
  return known;
}

export function createLeftThreads(file: string, log: (line: string) => void = console.warn, now = Date.now) {
  let threads: Record<string, string> = {};
  /** The rest of what is known of each. Beside `threads`, which older versions read. */
  let known: Record<string, Known> = {};
  /** The file is there, can't be read and can't be moved: nothing is written over it. */
  let stuck = false;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const read = saved?.threads;
    if (!read || typeof read !== "object" || Array.isArray(read)) throw new Error("not a list of threads");
    threads = read;
    known = readKnown(saved.known);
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
  /** A time that hasn't come is no time: the clock was wrong when it was written, or is now. */
  const recent = (at: number) => at <= now() && now() - at < FINISH_MS;
  let writes: Promise<void> = Promise.resolve();
  const save = () => {
    const text = `${JSON.stringify({ version: 1, threads, known }, null, 2)}\n`;
    return (writes = writes.catch(() => {}).then(() => replaceFile(file, text, 0o600)));
  };
  return {
    /** Written down before the room goes: when it can't be, this throws and the room stays. */
    add(left: readonly LeftThread[]): Promise<void> {
      if (!left.length) return writes;
      if (stuck) return Promise.reject(new Error("Kinbot can't read which conversations T3 kept."));
      for (const { threadId, slug, name, machine } of left) {
        threads[threadId] = slug;
        known[threadId] = { at: now(), ...(name ? { name } : {}), ...(machine ? { machine } : {}) };
      }
      return save();
    },
    list: (): LeftEntry[] =>
      Object.entries(threads).map(([threadId, slug]) => ({ threadId, slug, ...known[threadId] })),
    /** What became of it, for good. */
    async settle(threadId: string, settled: Settled): Promise<void> {
      if (stuck) throw new Error("Kinbot can't write which conversations T3 kept.");
      known[threadId] = { ...known[threadId], settled };
      await save();
    },
    /** Whether the person asked for its deletion just now. Once it isn't, it never is again, whatever the clock does later. */
    asked(threadId: string): boolean {
      const { at } = known[threadId] ?? {};
      if (at === undefined) return false;
      if (recent(at)) return true;
      delete known[threadId]!.at;
      void save().catch((error: Error) => log(`left threads: couldn't write (${error.message})`));
      return false;
    },
    state(threadId: string): LeftState {
      const { at, settled } = known[threadId] ?? {};
      if (settled) return "kept";
      return at !== undefined && recent(at) ? "ending" : "waiting";
    },
    has: (threadId: string) => Object.hasOwn(threads, threadId),
    /** Whether a bot left any, or may have. */
    of: (slug: string) => lost || Object.values(threads).includes(slug),
    /** Whether there were others, and nobody knows which. */
    lost,
  };
}
export type LeftThreads = ReturnType<typeof createLeftThreads>;
