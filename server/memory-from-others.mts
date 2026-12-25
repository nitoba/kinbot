// The memory another computer sent, when this one doesn't keep all of it (#444). A line that comes by the sync has no record here of where it
// was said, so it waits for a yes and leaves the file; this file is then the newer one, and going back as it is it would erase the line where
// it was already saved. So what is sent of a bot's `memory/MEMORY.md` is the file with the lines that still wait here, or that this computer
// doesn't take. One the person said no to, or that was saved here and taken out, isn't among them.
import { promises as fs } from "node:fs";
import path from "node:path";
import { lineKey, type MemoryEntry } from "../shared/memory-review.mts";
import { judgedText, memorySegments } from "./memory-doc.mts";
import { readIfExists, readTombstones } from "./memory.mts";
import { replaceFile } from "./safe-write.mts";

type Ledger = { entries: MemoryEntry[]; blocks: string[] | null };

export function createMemoryFromOthers({
  dir,
  beforeWrite = () => {},
  botOf,
  ledgerOf,
}: {
  /** `<keys>/memory-from-others`: for each bot, the file as it last came. */
  dir: string;
  beforeWrite?: () => void;
  botOf: (slug: string) => Promise<{ slug: string; botDir: string } | null>;
  ledgerOf: (bot: { slug: string; botDir: string }) => Promise<Ledger>;
}) {
  const fileOf = (slug: string) => path.join(dir, `${slug}.md`);
  return {
    /** Before the file that came takes the place of the one here. */
    async took(slug: string, text: string) {
      beforeWrite();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await replaceFile(fileOf(slug), text, 0o600);
    },
    /** What the other computers may have of the file, which says `text`. */
    async given(slug: string, text: string): Promise<string> {
      const came = await readIfExists(fileOf(slug));
      const bot = came ? await botOf(slug) : null;
      if (!bot) return text;
      const { entries, blocks } = await ledgerOf(bot);
      const here = new Set(memorySegments(text).map(({ key }) => key));
      const settled = new Set([
        ...entries.filter(({ status }) => status !== "pending").map((entry) => lineKey(entry.text)),
        ...(await readTombstones(path.join(bot.botDir, "memory", "tombstones.json"))).map(lineKey),
        ...(blocks ?? []),
      ]);
      const stays = ({ key }: { key: string }) => here.has(key) || !settled.has(key);
      if (memorySegments(came).every(({ key }) => here.has(key) || settled.has(key))) return text;
      // With nothing of its own here, it goes as it came: the two computers then have the same file.
      const lines = new Set(came.split(/\r?\n/u).map((line) => line.trim()));
      if (text.split(/\r?\n/u).every((line) => lines.has(line.trim())))
        return memorySegments(came).every(stays) ? came : judgedText(came, stays);
      const waiting = judgedText(came, (segment) => !here.has(segment.key) && stays(segment)).trim();
      return `${text.replace(/\n*$/u, "\n")}${waiting}\n`;
    },
    forget: (slug: string) => fs.rm(fileOf(slug), { force: true }),
  };
}
export type MemoryFromOthers = ReturnType<typeof createMemoryFromOthers>;
