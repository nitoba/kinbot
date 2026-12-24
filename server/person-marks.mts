// What a person of an organization, and not the server's owner, set on something every conversation uses. Kept by the gateway beside
// what it says, so the thing itself holds nothing new.
//
// - A word (a bot's name or job line, a room's name and what it says it is for): whose it is, for the prompt that carries it
//   (`person-words.mts`). It has a mark for every text that may be there: a person's is written before their text is saved, beside the
//   ones already there, and one goes only once what is saved was read and is another text, with nobody else saving theirs. So a save
//   that is refused, cut or crossed by another leaves the words somebody's, never the owner's.
// - A bot's access level: the one the owner had set, which is the least a person may have it ask. In doubt, the one it has now.
//
// Marks that can't be read now, or were damaged and lost, count for every word there is: until the owner writes over it, it is somebody's.
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import type { AccessLevel } from "../shared/access-level.mts";
import { setAside } from "./set-aside.mts";
import { replaceFile } from "./safe-write.mts";

type Level = AccessLevel | null;
/** `by`: null, the server's owner, said only while marks were lost (`lost`). */
type Word = { text: string; by: string | null };
/** `seen`: what persons may have left it at since the owner's. `doubt`: the owner was changing it. */
type LevelMark = { owner: Level; seen: Level[]; doubt?: true };
type State = {
  version: 1;
  words: Record<string, Word[]>;
  levels: Record<string, LevelMark>;
  lost?: true;
};

/** Whose words are that nobody can tell. */
export const SOMEBODY = "somebody";
/** Spaces aside: a store may keep fewer of them than were typed. */
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const unable = () =>
  Object.assign(new Error("Kinbot can't save this right now. Try again later."), { status: 503, code: "marks" });

export function createPersonMarks({
  file,
  log = (line) => console.warn(line),
}: {
  file: string;
  log?: (line: string) => void;
}) {
  let state: State = { version: 1, words: {}, levels: {} };
  let unread = false;
  let said = false;
  let writes: Promise<void> = Promise.resolve();
  function read() {
    try {
      const found = JSON.parse(readFileSync(file, "utf8")) as State;
      if (found?.version !== 1 || !found.words || !found.levels) throw new Error("not a file of marks");
      state = found;
      unread = false;
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      unread = code !== undefined && code !== "ENOENT";
      if (unread && !said) log(`person marks: couldn't be read (${message})`);
      said = unread;
      if (code !== undefined) return;
      log(`person marks: ${message}; kept as ${setAside(file)}, and a new one started`);
      state = { version: 1, words: {}, levels: {}, lost: true };
      void save().catch((failed: Error) => log(`person marks: ${failed.message}`));
    }
  }
  /** Whether the marks are there: read again when they couldn't be. */
  const ready = () => {
    if (unread) read();
    return !unread;
  };
  function save(): Promise<void> {
    const text = `${JSON.stringify(state, null, 2)}\n`;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, text, 0o600);
      });
    return writes;
  }
  read();

  const add = (what: string, word: Word) => {
    state.words[what] = [...(state.words[what] ?? []).filter(({ text }) => text !== word.text), word];
  };
  /** Who wrote the words that are there now; null: the server's owner. */
  const writer = (what: string, now: string): string | null => {
    if (!flat(now)) return null;
    if (!ready()) return SOMEBODY;
    const marks = (state.words[what] ?? []).filter(({ text }) => text === flat(now));
    return marks.find(({ by }) => by !== null)?.by ?? (state.lost && !marks.length ? SOMEBODY : null);
  };
  /** The marks of saves that aren't over. */
  const saving = new Set<Word>();
  /** How many changes of each bot's level aren't over. */
  const changing = new Map<string, number>();
  const quietly = (work: Promise<unknown>) =>
    work.then(
      () => {},
      (error: Error) => log(`person marks: ${error.message}`),
    );

  /**
   * Saves words (`save`), `by` a person or, null, the server's owner. `current` reads what is saved now, null when it can't be told.
   * `what`: `bot:<slug>:label`, `room:<id>:name`; `was`: the words there when the save was asked for. The same words again change
   * nothing of whose they are, but a person's are marked all the same: somebody may write others before these land.
   */
  async function writing<T>(
    words: readonly { what: string; text: string; was: string }[],
    by: string | null,
    current: (what: string) => Promise<string | null>,
    work: () => Promise<T>,
  ): Promise<T> {
    const mine = words.flatMap(({ what, text, was }) => {
      const whose = flat(text) === flat(was) ? writer(what, was) : by;
      return flat(text) === flat(was) && (by === null || whose === null)
        ? []
        : [{ what, word: { text: flat(text), by: whose } }];
    });
    if (!mine.length) return work();
    if (by !== null) {
      if (!ready()) throw unable();
      for (const { what, word } of mine) {
        saving.add(word);
        add(what, word);
      }
    }
    const settle = async (saved: boolean) => {
      for (const { word } of mine) saving.delete(word);
      if (!ready()) return;
      for (const { what, word } of mine) {
        const now = await current(what).catch(() => null);
        if (now === null) continue;
        state.words[what] = (state.words[what] ?? []).filter((one) => one.text === flat(now) || saving.has(one));
        if (state.lost && saved && by === null && !state.words[what].some(({ text }) => text === word.text))
          add(what, word);
        if (!state.words[what].length) delete state.words[what];
      }
      await save();
    };
    let saved = false;
    try {
      if (by !== null) await save();
      const done = await work();
      saved = true;
      return done;
    } finally {
      await quietly(settle(saved));
    }
  }

  const known = (slug: string, now: Level): LevelMark | null => {
    const mark = state.levels[slug];
    return mark && !mark.doubt && mark.seen.includes(now) ? mark : null;
  };
  /**
   * Changes a bot's level (`work`): a person's, from `from` to `to`, or the server's owner's (`person` false). `current` reads the one
   * it has; `kept` says of an error whether the level was saved all the same.
   */
  async function changingLevel<T>(
    slug: string,
    { person, from, to }: { person: boolean; from: Level; to: Level },
    current: () => Promise<Level>,
    kept: (error: unknown) => boolean,
    work: () => Promise<T>,
  ): Promise<T> {
    if (person) {
      if (!ready()) throw unable();
      const mark = known(slug, from);
      state.levels[slug] = { owner: mark ? mark.owner : from, seen: [...new Set([...(mark?.seen ?? []), to])] };
      changing.set(slug, (changing.get(slug) ?? 0) + 1);
      await save().catch((error) => {
        changing.set(slug, changing.get(slug)! - 1);
        throw error;
      });
    } else if (ready() && state.levels[slug]) {
      state.levels[slug] = { ...state.levels[slug], doubt: true };
      await quietly(save());
    }
    const settle = async (saved: boolean) => {
      if (person) changing.set(slug, changing.get(slug)! - 1);
      const mark = state.levels[slug];
      if (!ready() || !mark) return;
      if (!person) {
        if (saved) delete state.levels[slug];
        else state.levels[slug] = { owner: mark.owner, seen: mark.seen };
      } else {
        const now = await current();
        if (changing.get(slug) || state.levels[slug] !== mark) return;
        if (now === mark.owner || !mark.seen.includes(now)) delete state.levels[slug];
        else state.levels[slug] = { ...mark, seen: [now] };
      }
      await save();
    };
    let saved = false;
    try {
      const done = await work();
      saved = true;
      return done;
    } catch (error) {
      saved = kept(error);
      throw error;
    } finally {
      await quietly(settle(saved));
    }
  }

  const forget = async (starts: string, slug?: string): Promise<void> => {
    const its = Object.keys(state.words).filter((what) => what.startsWith(starts));
    if (!ready() || (!its.length && !(slug && state.levels[slug]))) return;
    for (const what of its) delete state.words[what];
    if (slug) delete state.levels[slug];
    await save();
  };

  return {
    writing,
    changingLevel,
    /** Whose the words of something being made are, before it is there: an import's, a moved profile's. */
    async made(what: string, text: string, by: string | null): Promise<void> {
      if (by === null && (!ready() || !state.lost)) return;
      if (!ready()) throw unable();
      add(what, { text: flat(text), by });
      await save();
    },
    writer,
    /** The level the server's owner left the bot at, given the one it has now. */
    ownersLevel: (slug: string, now: Level): Level => {
      const mark = ready() ? known(slug, now) : null;
      return mark ? mark.owner : now;
    },
    forgetRoom: (id: string) => forget(`room:${id}:`),
    /** The bot is gone: one made later with its name starts with nothing. */
    forgetBot: (slug: string) => forget(`bot:${slug}:`, slug),
  };
}
export type PersonMarks = ReturnType<typeof createPersonMarks>;
