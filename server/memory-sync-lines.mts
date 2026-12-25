// A bot's `memory/MEMORY.md` between two linked computers (#444), line by line. As a whole the newest file wins, and here that loses: a line
// that comes from another computer waits for a yes and isn't in this file, which is then the newest.
//
// So each computer says, beside its file, what it knows of each line (`MemoryMarks`): that it is saved, or that it was taken out, and when
// that was decided. The later one holds. A line that merely waits isn't said at all, neither its words nor that it waits: only a line that
// is saved is ever in what is sent, so a computer that is new to the bot, and takes the file as what the bot knows, gets nothing nobody
// said yes to.
//
// When: the hour of the computer it was decided on, but always after what that computer had heard of the line (`decidedAt`), and whoever
// hears of it keeps that hour, never its own. So a decision made knowing another is later than it, however far apart the two clocks are,
// and two made without knowing of each other go by the hour. A count for each line instead would have the one with more changes behind it
// win over a yes given long after it.
//
// A Kinbot from before this says no marks, and with it the newest file wins, as it did.
import { createHash } from "node:crypto";
import { lineKey, type MemoryEntry, type MemorySettings } from "../shared/memory-review.mts";
import { memorySegments } from "./memory-doc.mts";
import type { MemoryLedger } from "./memory-ledger.mts";

/** 1: saved. 0: the bot took it out, a tidy-up. -1: a person did, or said no to it, or made another line of it. */
export type MemoryMark = [is: 1 | 0 | -1, at: number];
/** By the hash of a line. */
export type MemoryMarks = Record<string, MemoryMark>;
type Bot = { slug: string; botDir: string };

export const markOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 24);
/** The hour of what is decided now of a line, knowing what was decided of it at `known`. */
export const decidedAt = (now: number, ...known: (number | undefined)[]) =>
  Math.max(now, ...known.map((at) => (at ?? -1) + 1));

/**
 * How far ahead of this computer's clock a mark may be: ten years. Nothing decided here could come after one at the end of what a date can
 * say. A computer whose clock is further ahead than this isn't heard until it is put right.
 */
const AHEAD_MS = 10 * 365 * 86_400_000;
/** What came over the network, or is in a file, as marks; anything else in it is left out. */
export function readMarks(value: unknown, now = Date.now()): MemoryMarks | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([hash, mark]) =>
        /^[0-9a-f]{24}$/u.test(hash) &&
        Array.isArray(mark) &&
        [1, 0, -1].includes(mark[0]) &&
        Number.isSafeInteger(mark[1]) &&
        mark[1] >= 0 &&
        mark[1] <= now + AHEAD_MS,
    ),
  ) as MemoryMarks;
}

/** What a ledger from before the marks knows of its lines. */
export function marksOf(entries: readonly MemoryEntry[]): MemoryMarks {
  const marks: MemoryMarks = {};
  for (const { scope, status, text, updatedAt, forgottenAt } of entries) {
    if (scope === "shared" || status === "pending") continue;
    const is = status === "active" ? 1 : status === "removed" ? 0 : -1;
    const at = Date.parse((is === 1 ? null : forgottenAt) ?? updatedAt) || 0;
    const [hash, before] = [markOf(lineKey(text)), marks[markOf(lineKey(text))]];
    if (!before || (before[0] !== 1 && (is === 1 || at > before[1]))) marks[hash] = [is, at];
  }
  return marks;
}

export function createMemoryLines({
  ledger,
  settingsOf,
}: {
  ledger: Pick<MemoryLedger, "snapshot" | "join" | "arrived">;
  settingsOf: (slug: string) => Promise<MemorySettings>;
}) {
  /** Whether the bot's memory takes anything new at all. */
  const takes = async (slug: string) => (await settingsOf(slug)).mode !== "off";
  return {
    /**
     * What goes with a bot's file. `held`: the file isn't sent now, because something in it wasn't looked at yet (the next look says
     * whether it is saved), or because nobody can say. No marks: there is no ledger yet, and the file is what the bot knows.
     */
    async sent(bot: Bot, text: string): Promise<{ held: boolean; marks: MemoryMarks | null; takes: boolean }> {
      try {
        const { revision, entries, blocks, marks = {} } = await ledger.snapshot(bot);
        const more = await takes(bot.slug);
        if (!revision) return { held: false, marks: null, takes: more };
        // One saved for every bot was said yes to as well, wherever it is written.
        const lines = new Set(
          entries.flatMap(({ status, text: said }) => (status === "active" ? [lineKey(said)] : [])),
        );
        const judged = blocks && new Set(blocks);
        const looked = memorySegments(text).every(({ kind, key }) =>
          kind === "line" ? lines.has(key) : !judged || judged.has(key),
        );
        return { held: !looked, marks, takes: more };
      } catch {
        return { held: true, marks: null, takes: false }; // as it is on the disk it could erase what is saved, or carry what nobody looked at
      }
    },
    /** Puts another computer's memory together with this one's. Whether anything changed; null when nothing here knows the bot's lines yet. */
    joined: async (bot: Bot, theirs: string, marks: MemoryMarks): Promise<boolean | null> =>
      ledger.join(bot, theirs, marks, { takes: await takes(bot.slug) }),
    /** The file came whole from another computer: what in it isn't known here is looked at as that, not as something the bot has just written. */
    arrived: async (bot: Bot, marks: MemoryMarks | null) => ledger.arrived(bot, marks, await settingsOf(bot.slug)),
  };
}
export type MemoryLines = ReturnType<typeof createMemoryLines>;
