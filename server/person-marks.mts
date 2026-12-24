// What a person of an organization, and not the server's owner, set on something every conversation uses. Kept by the gateway beside
// what it says, so the thing itself holds nothing new and nobody has to say when the owner changes it: a mark counts only while the
// value is still the one that was marked.
//
// - A word (a bot's name or job line, a room's name and what it says it is for): whose it is, for the prompt that carries it
//   (`person-words.mts`).
// - A bot's access level: the one the owner had set, which is the least a person may have it ask.
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import type { AccessLevel } from "../shared/access-level.mts";
import { setAside } from "./set-aside.mts";
import { replaceFile } from "./safe-write.mts";

type Level = AccessLevel | null;
/** Spaces aside: a store may keep fewer of them than were typed. */
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
type State = {
  version: 1;
  words: Record<string, { text: string; by: string }>;
  levels: Record<string, { owner: Level; now: Level }>;
};

export function createPersonMarks({
  file,
  log = (line) => console.warn(line),
}: {
  file: string;
  log?: (line: string) => void;
}) {
  let state: State = { version: 1, words: {}, levels: {} };
  let unread = false;
  try {
    const read = JSON.parse(readFileSync(file, "utf8")) as State;
    if (read?.version !== 1 || !read.words || !read.levels) throw new Error("not a file of marks");
    state = read;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    // Not to be read now (a busy disk) isn't empty: nothing is saved over it, and every word may be a person's.
    if (code !== undefined && code !== "ENOENT") unread = true;
    if (code === undefined) log(`person marks: ${message}; kept as ${setAside(file)}, and a new one started`);
    else if (unread) log(`person marks: couldn't be read (${message})`);
  }
  let writes: Promise<void> = Promise.resolve();
  const save = () => {
    if (unread) throw Object.assign(new Error("Kinbot can't save this right now. Try again later."), { status: 503 });
    const text = `${JSON.stringify(state, null, 2)}\n`;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, text, 0o600);
      });
    return writes;
  };
  return {
    /**
     * Written before the value is saved, so no prompt carries it unmarked. `what`: `bot:<slug>:label`, `room:<id>:name`;
     * `by`: null for the server's owner.
     */
    async wrote(what: string, text: string, by: string | null): Promise<void> {
      if (by === null) {
        if (!state.words[what]) return;
        delete state.words[what];
      } else state.words[what] = { text: flat(text), by };
      await save();
    },
    /** Who wrote the words that are there now; null: the server's owner. */
    writer: (what: string, now: string): string | null => {
      if (unread) return "somebody";
      const mark = state.words[what];
      return mark && mark.text === flat(now) ? mark.by : null;
    },
    /** The level the server's owner left the bot at, given the one it has now. */
    ownersLevel: (slug: string, now: Level): Level => {
      const mark = state.levels[slug];
      return mark && mark.now === now ? mark.owner : now;
    },
    async levelSet(slug: string, owner: Level, now: Level): Promise<void> {
      if (owner === now) {
        if (!state.levels[slug]) return;
        delete state.levels[slug];
      } else state.levels[slug] = { owner, now };
      await save();
    },
    async forgetRoom(id: string): Promise<void> {
      const its = Object.keys(state.words).filter((what) => what.startsWith(`room:${id}:`));
      for (const what of its) delete state.words[what];
      if (its.length) await save();
    },
    /** The bot is gone: one made later with its name starts with nothing. */
    async forgetBot(slug: string): Promise<void> {
      for (const what of Object.keys(state.words)) if (what.startsWith(`bot:${slug}:`)) delete state.words[what];
      delete state.levels[slug];
      await save();
    },
  };
}
export type PersonMarks = ReturnType<typeof createPersonMarks>;
