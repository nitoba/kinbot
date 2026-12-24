// The other computers that keep a bot's memory to themselves (node-sync.mts), as this one was last told: its Memory tab says so. Kept in the
// app's own folder, beside the list of computers.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { memoryIs, withoutMemory } from "./bot-template.mts";
import { replaceFileSync } from "./safe-write.mts";

/**
 * What another computer may have of the instructions of a bot whose memory stays here: with the common part (`block`) when that is all the
 * file says, and with nothing the bot remembers otherwise (the parts are still being made, or are one). Never nothing at all: with none, a
 * new computer writes the ones of any bot, and those are then its own.
 */
export const forOthers = (text: string, block: string | null) =>
  block !== null && memoryIs(text, block) ? text : withoutMemory(text);

type Computer = { id: string; url: string; label: string };
/** By computer (its address): its name, and the bots. */
type Told = Record<string, { label: string; bots: string[] }>;

export function createMemoryElsewhere({
  file,
  changed = () => {},
}: {
  file: string;
  changed?: (slug: string) => void;
}) {
  let told: Told = {};
  try {
    const found: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (found && typeof found === "object" && !Array.isArray(found)) told = found as Told;
  } catch {
    /* none said yet: the next sync says again */
  }
  return {
    /** What a computer said at a sync. */
    heard({ url, label }: Computer, bots: readonly string[]) {
      const had = told[url]?.bots ?? [];
      const now = [...bots].toSorted();
      if (JSON.stringify(told[url]) === JSON.stringify(now.length ? { label, bots: now } : undefined)) return;
      const { [url]: _gone, ...rest } = told;
      told = now.length ? { ...rest, [url]: { label, bots: now } } : rest;
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      replaceFileSync(file, `${JSON.stringify(told, null, 2)}\n`, 0o600);
      for (const slug of new Set([...had, ...now])) if (had.includes(slug) !== now.includes(slug)) changed(slug);
    },
    /** The computers a bot's memory is kept separately on, by name, of the ones still linked. */
    of: (slug: string, linked: readonly { url: string }[]): string[] =>
      linked.flatMap(({ url }) => (told[url]?.bots.includes(slug) ? [told[url].label] : [])),
  };
}
