// A bot's `memory/MEMORY.md` between two linked computers (#444), line by line. As a whole the newest file wins, and here that loses: a line
// that comes from another computer has no record of where it was said, so it waits for a yes and leaves this file, which is then the newest.
//
// So each computer says, beside its file, what its ledger knows of each line (`MemoryMarks`): that it is saved, or that it was taken out, and
// when. A line the other's file doesn't have goes only if the other says it was taken out, later than it was saved here. One that merely
// waits there isn't said at all, neither its words nor that it waits: only a line that is saved is ever in what is sent, so a computer that
// is new to the bot, and takes the file as what the bot knows, gets nothing nobody said yes to.
//
// A Kinbot from before this says no marks, and with it the newest file wins, as it did.
import { createHash } from "node:crypto";
import { isLocked, lineKey, MAX_PENDING, type MemoryEntry } from "../shared/memory-review.mts";
import { dropLines, memoryFrom, memoryLines, memorySegments } from "./memory-doc.mts";

/** By the hash of a line: 1, it is saved; 0, it was taken out (or corrected into another); and since when (ms). */
export type MemoryMarks = Record<string, [saved: 0 | 1, at: number]>;
type Bot = { slug: string; botDir: string };
type Ledger = { entries: MemoryEntry[]; blocks: string[] | null; gone?: Record<string, number>; revision: number };

export const markOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 24);

/** What came over the network, as marks; anything else in it is left out. */
export function readMarks(value: unknown): MemoryMarks | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, mark]) => Array.isArray(mark) && (mark[0] === 0 || mark[0] === 1) && Number.isFinite(mark[1]),
    ),
  ) as MemoryMarks;
}

const isOwn = (entry: MemoryEntry) => entry.scope !== "shared";
const saved = (ledger: Ledger) => ledger.entries.filter((entry) => entry.status === "active");

function marksOf(ledger: Ledger): MemoryMarks {
  const marks: MemoryMarks = {};
  const say = (hash: string, is: 0 | 1, at: number) => {
    const before = marks[hash];
    if (!before || is > before[0] || (is === before[0] && at > before[1])) marks[hash] = [is, at];
  };
  for (const [hash, at] of Object.entries(ledger.gone ?? {})) say(hash, 0, at);
  for (const entry of ledger.entries) {
    if (entry.status === "pending") continue;
    const at = Date.parse((entry.status === "active" ? null : entry.forgottenAt) ?? entry.updatedAt) || 0;
    say(markOf(lineKey(entry.text)), entry.status === "active" ? 1 : 0, at);
  }
  return marks;
}

export function createMemoryLines({
  botOf,
  ledgerOf,
  takes,
}: {
  botOf: (slug: string) => Promise<Bot | null>;
  /** Throws when it can't be read. Its revision is 0 when there is none yet. */
  ledgerOf: (bot: Bot) => Promise<Ledger>;
  /** Whether the bot's memory takes anything new at all (it isn't off). */
  takes: (slug: string) => Promise<boolean>;
}) {
  /** The ledger of a bot; null when there is none yet: its file is then what the bot knows. */
  async function known(slug: string): Promise<Ledger | null> {
    const bot = await botOf(slug);
    const ledger = bot && (await ledgerOf(bot));
    return ledger && ledger.revision > 0 ? { ...ledger, entries: ledger.entries.filter(isOwn) } : null;
  }
  return {
    /**
     * What goes with a bot's file. `held`: the file isn't sent now, because something in it wasn't looked at yet (the next look says
     * whether it is saved), or because nobody can say. No marks: there is no ledger yet.
     */
    async sent(slug: string, text: string): Promise<{ held: boolean; marks: MemoryMarks | null }> {
      try {
        const ledger = await known(slug);
        if (!ledger) return { held: false, marks: null };
        const lines = new Set(saved(ledger).map((entry) => lineKey(entry.text)));
        const blocks = ledger.blocks && new Set(ledger.blocks);
        const looked = memorySegments(text).every(({ kind, key }) =>
          kind === "line" ? lines.has(key) : !blocks || blocks.has(key),
        );
        return { held: !looked, marks: marksOf(ledger) };
      } catch {
        return { held: true, marks: null }; // as it is on the disk it could erase what waits, or carry what nobody looked at
      }
    },

    /**
     * What this computer's file becomes with another's: the lines saved there come in, to be looked at here as any line that comes from
     * elsewhere, and the ones taken out there go. `mine` itself when nothing changes; null when nothing here knows the bot's lines yet.
     */
    async joined(slug: string, mine: string, theirs: string, marks: MemoryMarks): Promise<string | null> {
      const ledger = await known(slug);
      if (!ledger) return null;
      const own = marksOf(ledger);
      const locked = new Set(saved(ledger).flatMap((entry) => (isLocked(entry) ? [lineKey(entry.text)] : [])));
      const here = new Set(memoryLines(mine).map(({ key }) => key));
      // The person's own line is theirs to take out where they wrote it: here it would only be put back.
      const out = [...here].filter((key) => {
        const [is, at] = marks[markOf(key)] ?? [1, 0];
        const mark = own[markOf(key)];
        return is === 0 && !locked.has(key) && mark?.[0] === 1 && at > mark[1];
      });
      const settled = new Set(
        ledger.entries.flatMap(({ status, text }) =>
          status === "pending" || status === "forgotten" || status === "declined" ? [lineKey(text)] : [],
        ),
      );
      const waiting = ledger.entries.filter((entry) => entry.status === "pending").length;
      let room = (await takes(slug)) ? MAX_PENDING - waiting : 0;
      const seen = new Set<string>();
      const more = memoryFrom(theirs, ({ kind, key }) => {
        if (kind !== "line" || here.has(key) || settled.has(key) || seen.has(key)) return false;
        const [is, at] = marks[markOf(key)] ?? [0, 0];
        if (is !== 1 || at <= (own[markOf(key)]?.[1] ?? 0) || room <= 0) return false;
        room -= 1;
        seen.add(key);
        return true;
      });
      const left = dropLines(mine, new Set(out));
      return more ? `${left.replace(/\n*$/u, "\n")}${more}\n` : left;
    },
  };
}
export type MemoryLines = ReturnType<typeof createMemoryLines>;
