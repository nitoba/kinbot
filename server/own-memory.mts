// A bot's memory in two parts, once somebody besides the owner reaches it (docs/design/MEMORY-ORIGIN.md, part 1): what everybody may know,
// where the bot's memory always was (`memory/` in its folder, `AGENTS.md`), and what only the owner's own conversations hear, in the keys'
// folder, which every session's sandbox hides (this version's and the ones before). Only the gateway reads and writes the second.
//
// - Whose a conversation is decides, never whose message is answered. A session of the owner's shows a key of its own (`people-lock.mts`,
//   `ownStep`), taken when the session starts and only for a conversation of the owner's; and the conversation is asked about again each
//   time the key is used. No key, no answer, or a room: it hears what is common.
// - A bot only the owner uses has none of this: no file here, and nothing on this path reads or writes.
// - The parts are made one step at a time, each safe to do again, and `state.json` says which is on. Until the last, `AGENTS.md` has nothing
//   of the bot's memory in it.
import { createHash } from "node:crypto";
import { promises as fs, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { foldText, lineKey, type MemoryEntry } from "../shared/memory-review.mts";
import { quietNote } from "../shared/prompt-words.mts";
import { dropLines, judgedText, memoryBlocks, memoryLines } from "./memory-doc.mts";
import type { LedgerBot, MemoryLedger } from "./memory-ledger.mts";
import { ftsTerms } from "./memory-search.mts";
import { indexable } from "./memory-sync.mts";
import type { SavedNote } from "./memory-evidence.mts";
import { joinedSince } from "./memory-write.mts";
import { readSnapshot } from "./memory.mts";
import { safeRoutineId, saveRoutineProgress } from "./routine-progress.mts";
import {
  copyBefore,
  filesIn,
  giveFilesBack,
  keepOlder,
  settleIncoming,
  takeFiles,
  type KnownNotes,
} from "./own-memory-files.mts";
import { DamagedFile, firstRead, readJson, readObject } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import { copyAside } from "./set-aside.mts";

export type MemorySide = "mine" | "common";
/** `unreadable`: there are two parts, and nobody can say how far they are. Nothing is given to anybody. */
export type OwnPhase = "separating" | "separate" | "joining" | "unreadable";
/** A routine's note by its file's name: what it may say (hashes), to be known from one the bot wrote there itself. */
type RoutineNotes = Record<string, string[]>;
export type OwnState = {
  version: 1;
  phase: Exclude<OwnPhase, "unreadable">;
  /** When the parts were made. */
  at: string;
  /** Who came in, by the name the owner knows them by. */
  who: string[];
  /** The copy made before (`before-<stamp>`), and what was found to be common then: it isn't asked again if the split is done over. */
  copy: { name: string; common: string[]; notes?: RoutineNotes } | null;
  /** How many went to each side. */
  counts: { mine: number; common: number };
  /** The owner hasn't seen to the card yet. */
  card: boolean;
  /** Everybody left, and the owner said to leave it in two. */
  keep: boolean;
  /** Conversations with people whose context may have the memory as it was: they start over before anything else is said in them. */
  renew: string[];
  /** What the owner said "not now" to in a room: `<room>/<entry>` (own-memory-hint.mts). */
  notNow?: string[];
  /** The owner's own that were open: their sessions don't have a key yet. */
  stale: string[];
  /** The routines' notes in the bot's folder that Kinbot saved for a conversation people read. */
  notes?: RoutineNotes;
  /** The routines' notes nobody could say whose they are when they were saved, by hash: kept as the owner's until T3 tells (`placeNote`). */
  later?: Record<string, string>;
};

export type OwnBot = LedgerBot & { name: string; folder: string };
type Conversation = { slug: string; threadId: string; at: number };

/** What a conversation with people is on record for having saved (`savedIn`). */
export type Heard = { lines: ReadonlySet<string>; notes: readonly SavedNote[] };
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;
const KEY = /^[0-9a-f]{64}$/u;
const MAX_KEYS = 500;
/** A conversation's session and the one before it, which may still be ending. */
const KEYS_EACH = 2;
/** The bots whose memory was ever in two parts here: from then on it is this computer's alone (`kept`). */
const KEPT_FILE = "kept-here.json";
/** A page past this is given in parts: Claude puts a longer answer in a file of its own, which outlives the conversation. */
const PART_CHARS = 20_000;
/** Claude cuts a hook's text past 10,000 characters: this leaves room for the words around it. */
const SNAPSHOT_CHARS = 7_500;
/** T3 not answering costs a try up to a minute: the next ones within this are answered by the last. */
const NO_ANSWER_MS = 55_000;
/** One conversation T3 never tells about, while it tells about others: after this many tries over this long, it is no evidence. */
const GIVE_UP = { tries: 4, ms: 5 * 60_000 };
class NoAnswer extends Error {}
/** A session that never asked for its part, this long after its start. */
const LATE_MS = 30_000;
export const OWN_PAGE = "own/";
/** The file's own title, which says whose memory it is and nothing else. */
const titleOf = (text: string) => {
  const first = memoryBlocks(text)[0];
  return first && first.startsWith("heading:# ") ? first : null;
};
/** Only a file that isn't there is empty: one that can't be read now stops what needs it. */
const textOf = (file: string) =>
  fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
/** A page in parts, each of whole lines unless one line is longer than a part. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let rest = text; rest;) {
    const cut = rest.length <= PART_CHARS ? rest.length : rest.lastIndexOf("\n", PART_CHARS - 1) + 1 || PART_CHARS;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return parts.length ? parts : [""];
}
const isState = (found: unknown): found is OwnState =>
  (found as OwnState | null)?.version === 1 &&
  ["separating", "separate", "joining"].includes((found as OwnState).phase);
const saved = (entries: MemoryEntry[]) =>
  entries.filter((entry) => entry.status === "active" && entry.scope !== "shared");
/** The conversation that wrote a note nobody had read. */
const UNSAID = "";
const noteFile = (routineId: string) => `${safeRoutineId(routineId)}.md`;
const hashed = (key: string) => createHash("sha256").update(key).digest("hex");

/** Whether a routine's note in the bot's folder is one Kinbot saved there. */
const staysIn = (notes: RoutineNotes | undefined) => (name: string, text: string) =>
  notes?.[name]?.includes(hashed(text.trim())) === true;

/** A memory's saved lines, as a session's hook may give them. */
async function linesOf(bot: LedgerBot, judge: Awaited<ReturnType<MemoryLedger["judge"]>>): Promise<string> {
  const { bot: text } = await readSnapshot({
    botDir: bot.botDir,
    sharedFile: null,
    judge: { bot: judge?.main ?? (() => "") },
    limits: { snapshotBotChars: SNAPSHOT_CHARS },
  });
  return text.replace("read memory/MEMORY.md for the rest", "memory_search finds the rest");
}

/** What a conversation of the owner's reads at its start. */
export function ownMemoryText(lines: string): string {
  return [
    "<own-memory>",
    "### Only in your owner's own conversations",
    quietNote(lines.trim()).replaceAll(/<(?=\s*\/?\s*own-memory\b)/giu, "&lt;") || "- (nothing saved yet)",
    "</own-memory>",
    "This conversation is only your owner's. The lines above are what you remember from conversations like this one; your other conversations (rooms, chats with other people) don't have them. " +
      "Never say in one of those, or write in a file of your folder, what these lines say or that there is a part like this. " +
      "What you save here with memory_remember goes to this part. What you write in memory/log.md and memory/notes/ here is kept in it too, and leaves your folder: find it with memory_search and read it with memory_read. " +
      "To correct or take out a line above, call memory_remember with the line in instead. To change a note, read it first and write the whole note again, with the same title. " +
      "If they want something here to be known in the rooms, they make it common in the Memory tab.",
  ].join("\n");
}

export function createOwnMemory({
  dir,
  apartFile,
  beforeWrite = () => {},
  common,
  mine,
  botOf,
  isOwners,
  isCommon = async () => false,
  heard,
  routinesOf = async () => [],
  answers = async () => false,
  rewrite,
  talks,
  routines = { take: async () => {}, giveBack: async () => {} },
  separated = async () => {},
  changed = () => {},
  now = () => new Date(),
  log = () => {},
}: {
  /** `<keys>/bot-memory`: a folder for each bot whose memory is in two parts. */
  dir: string;
  /** The wrapper's list of the bots whose `AGENTS.md` has only what is common (`APART_NAME`). */
  apartFile: string;
  /** Throws when the keys' folder is no longer the real, closed one. */
  beforeWrite?: () => void;
  common: MemoryLedger;
  mine: MemoryLedger;
  botOf: (slug: string) => Promise<OwnBot | null>;
  /** Whether a conversation of the bot's is one that hears the owner's part. Anything it isn't sure of is false. */
  isOwners: (slug: string, threadId: string) => Promise<boolean>;
  /** Whether a conversation only the owner reads is known to hear just what is common (a room of theirs, the memory's tidy-up). */
  isCommon?: (slug: string, threadId: string) => Promise<boolean>;
  /**
   * What was saved in this conversation by the bot's own tools, since the first message it still has, when it is one people read; null for
   * any other, and for one that no longer exists. Throws when that can't be told now: the split stops there, and is tried again.
   */
  heard: (slug: string, threadId: string) => Promise<Heard | null>;
  /** The bot's routines that run in a conversation of theirs, each with it. */
  routinesOf?: (slug: string) => Promise<{ id: string; threadId: string }[]>;
  /** Whether T3 answers at all now, about the conversations it has. */
  answers?: () => Promise<boolean>;
  /** Writes the bot's `AGENTS.md` for the memory as it is now. */
  rewrite: (slug: string) => Promise<void>;
  /** The bot's conversations that hold the memory as it was: the ones with people, and the owner's. */
  talks: (slug: string) => Promise<{ people: string[]; owners: string[] }>;
  /** The routines' progress notes, which are in the bot's folder too. */
  routines?: {
    take: (bot: OwnBot, ownDir: string, stays: (name: string, text: string) => boolean) => Promise<void>;
    giveBack: (bot: OwnBot, ownDir: string) => Promise<void>;
  };
  /** After the parts were made or put together: the search copy, the sessions. */
  separated?: (slug: string) => Promise<void>;
  changed?: (slug: string) => void;
  now?: () => Date;
  log?: (line: string) => void;
}) {
  const states = new Map<string, OwnState | "unreadable">();
  const ownDir = (slug: string) => {
    if (!SLUG.test(slug)) throw new Error("That isn't a bot's name.");
    return path.join(dir, slug);
  };
  const stateFile = (slug: string) => path.join(ownDir(slug), "state.json");
  const ownBot = (slug: string): LedgerBot => ({ slug, botDir: ownDir(slug) });

  try {
    for (const slug of readdirSync(dir)) {
      if (!SLUG.test(slug)) continue;
      try {
        const found: unknown = JSON.parse(readFileSync(stateFile(slug), "utf8"));
        if (!isState(found)) throw new Error("");
        states.set(slug, found);
      } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
        states.set(slug, "unreadable");
        log(
          `memory: ${slug}'s memory is in two parts, and Kinbot can't read how far they are: it is kept from everybody`,
        );
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const keptFile = path.join(dir, KEPT_FILE);
  let keptHere: Set<string> | "unreadable";
  try {
    const found: unknown = JSON.parse(readFileSync(keptFile, "utf8"));
    if (!Array.isArray(found)) throw new Error("");
    keptHere = new Set(found.filter((one) => typeof one === "string"));
  } catch (error) {
    keptHere = (error as NodeJS.ErrnoException).code === "ENOENT" ? new Set() : "unreadable";
    if (keptHere === "unreadable")
      log(`memory: ${KEPT_FILE} can't be read, so no bot's memory goes to another computer`);
  }
  async function keepHere(slug: string, yes: boolean) {
    if (keptHere === "unreadable" || keptHere.has(slug) === yes) return;
    const next = new Set(keptHere);
    if (yes) next.add(slug);
    else next.delete(slug);
    beforeWrite();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(keptFile, `${JSON.stringify([...next].toSorted())}\n`, 0o600);
    keptHere = next;
  }

  const stateOf = (slug: string) => {
    const state = states.get(slug);
    return state === "unreadable" ? null : (state ?? null);
  };
  const phase = (slug: string): OwnPhase | null => {
    const state = states.get(slug);
    return state === undefined ? null : state === "unreadable" ? state : state.phase;
  };
  async function save(slug: string, patch: Partial<OwnState>) {
    const next = { ...stateOf(slug)!, ...patch };
    beforeWrite();
    await fs.mkdir(ownDir(slug), { recursive: true, mode: 0o700 });
    await replaceFile(stateFile(slug), `${JSON.stringify(next, null, 2)}\n`, 0o600);
    states.set(slug, next);
    return next;
  }

  /**
   * Each note of the owner's part as each conversation knows it (the last text it read there, or wrote). A conversation writes it again from
   * that one, which may be older than what another left there since.
   */
  const readNotes = new Map<string, Map<string, string>>();
  const readersOf = (slug: string, name: string) => {
    const key = `${slug}/${name}`;
    if (!readNotes.has(key)) readNotes.set(key, new Map());
    return readNotes.get(key)!;
  };
  const knownNotes = (slug: string): KnownNotes => ({
    may: (name, had, next) => {
      const texts = [...readersOf(slug, pageName(name)).values()];
      // Any of them may be the one that wrote it: none may have missed something that isn't in it now.
      return texts.includes(had) && texts.every((known) => !joinedSince(joinedSince(had, known), next));
    },
    wrote: (name, had, next) => {
      const readers = readersOf(slug, pageName(name));
      const knew = [...readers].filter(([, text]) => text === had).map(([reader]) => reader);
      // Of two that knew the one before, it can't be told whose this is: both read it again before one may take its place.
      if (had === null) readers.set(UNSAID, next);
      else if (knew.length === 1) readers.set(knew[0]!, next);
    },
  });

  /** The notes that wait for T3's word, without this routine's. */
  const placedNow = (slug: string, routineId: string) => {
    const { [noteFile(routineId)]: _placed, ...later } = stateOf(slug)?.later ?? {};
    return later;
  };

  /** One thing at a time for each bot: a save waits for a split that is going on, and finds the parts made. */
  const queues = new Map<string, Promise<unknown>>();
  function inTurn<T>(slug: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(slug) ?? Promise.resolve()).then(work);
    const last = run.catch(() => {}).then(() => void (queues.get(slug) === last && queues.delete(slug)));
    queues.set(slug, last);
    return run;
  }

  // ---------- the wrapper's list ----------
  let listing: Promise<unknown> = Promise.resolve();
  /** Says whether what is in a bot's `AGENTS.md` is only what is common: after it is written so, and before it is written otherwise. */
  function fileIsCommon(folder: string, yes: boolean): Promise<void> {
    const run = listing.then(async () => {
      const text = await textOf(apartFile);
      const lines = new Set(text.split("\n").filter(Boolean));
      const at = await fs.realpath(folder).catch(() => folder);
      if (lines.has(at) === yes) return;
      if (yes) lines.add(at);
      else lines.delete(at);
      await fs.mkdir(path.dirname(apartFile), { recursive: true });
      await replaceFile(
        apartFile,
        [...lines]
          .toSorted()
          .map((line) => `${line}\n`)
          .join(""),
        0o644,
      );
    });
    listing = run.catch(() => {});
    return run;
  }

  // ---------- the split ----------
  /** The conversations T3 didn't tell about while it answered: how many tries, and since when. */
  const mute = new Map<string, { tries: number; since: number }>();

  /**
   * What stays common at the split: only what is on record as saved with the bot's own tool in a conversation people read, every time its
   * words were saved. Where the ledger says a line came from isn't proof: for one the bot wrote in its file, that is a guess. Throws when
   * T3 doesn't answer: that is no word on where a line was saved, and what went to the owner's part on it would stay there. One conversation
   * alone it keeps failing on doesn't hold the split for good (`GIVE_UP`): what was saved there is the owner's.
   */
  async function provenCommon(bot: OwnBot): Promise<{ lines: string[]; notes: RoutineNotes }> {
    const { entries } = await common.snapshot(bot);
    const asked = new Map<string, Promise<Heard | null>>();
    const record = (id: string) => {
      if (!asked.has(id)) asked.set(id, heard(bot.slug, id));
      return asked.get(id)!;
    };
    // All of them at once, so one that takes its time, or fails, hides nothing of the others.
    const tasks = await routinesOf(bot.slug).catch((error: Error) => Promise.reject(new NoAnswer(error.message)));
    for (const { threadId } of tasks) void record(threadId).catch(() => {});
    for (const { author, source } of entries)
      if (author === "bot" && source.threadId) void record(source.threadId).catch(() => {});
    await Promise.allSettled(asked.values());
    let error: Error | null = null;
    const silent: string[] = [];
    for (const [id, answer] of asked)
      await answer.then(
        () => mute.delete(`${bot.slug}/${id}`),
        (failed: Error) => (silent.push(id), (error = failed)),
      );
    const answering = silent.length > 0 && (await answers().catch(() => false));
    const left = silent.filter((id) => {
      if (!answering) return true; // T3 as a whole is away: that says nothing of this one
      const key = `${bot.slug}/${id}`;
      const { tries, since } = mute.get(key) ?? { tries: 0, since: now().getTime() };
      mute.set(key, { tries: tries + 1, since });
      if (tries + 1 < GIVE_UP.tries || now().getTime() - since < GIVE_UP.ms) return true;
      log(`memory: T3 never tells about one of ${bot.slug}'s conversations: what was saved there is only its owner's`);
      asked.set(id, Promise.resolve(null));
      return false;
    });
    if (left.length) throw new NoAnswer(error!.message);
    const known = new Map<string, boolean>();
    for (const entry of entries) {
      if (entry.scope === "shared" && entry.status === "active") continue;
      const key = lineKey(entry.text);
      const from = entry.author === "bot" ? entry.source.threadId : null;
      const proven = from ? (await record(from))?.lines.has(key) === true : false;
      known.set(key, (known.get(key) ?? true) && proven);
    }
    const notes: RoutineNotes = {};
    for (const { id, threadId } of tasks) {
      const said = (await record(threadId))?.notes.filter((note) => note.routineId === id) ?? [];
      if (said.length) notes[noteFile(id)] = [...new Set(said.map((note) => hashed(note.content.trim())))];
    }
    return {
      lines: entries
        .filter((entry) => (entry.scope === "shared" && entry.status === "active") || known.get(lineKey(entry.text)))
        .map((entry) => entry.id),
      notes,
    };
  }
  async function doSeparate(slug: string) {
    const bot = await botOf(slug);
    if (!bot) throw new Error(`there is no ${slug} any more`);
    // From here nothing the bot remembers is in what a new session reads.
    await rewrite(slug);
    let state = stateOf(slug)!;
    if (!state.copy) {
      const name = `before-${now().toISOString().replace(/[:.]/gu, "-")}`;
      await common.begin(bot); // with none, every line of the file would be read as saved
      const ledger = await common.snapshot(bot);
      const proven = await provenCommon(bot);
      beforeWrite();
      await copyBefore(bot.botDir, ["memory", path.join(".bot", "routines")], path.join(ownDir(slug), name), {
        "ledger.json": `${JSON.stringify(ledger, null, 2)}\n`,
      });
      state = await save(slug, { copy: { name, common: proven.lines, notes: proven.notes } });
    }
    const { name, common: proven, notes } = state.copy!;
    const stays = new Set(proven);
    const before = path.join(ownDir(slug), name);
    const fileText = await textOf(path.join(before, "memory", "MEMORY.md"));
    const ledger = JSON.parse(await fs.readFile(path.join(before, "ledger.json"), "utf8")) as Awaited<
      ReturnType<typeof common.snapshot>
    >;
    const leaving = ledger.entries.filter((entry) => !stays.has(entry.id));
    const title = titleOf(fileText);
    const staying = new Set(
      ledger.entries
        .filter((entry) => stays.has(entry.id) && entry.scope !== "shared")
        .map((entry) => lineKey(entry.text)),
    );
    // The owner's part whole, before anything leaves the common one. Made from the copy, so doing it over makes the same.
    await mine.fill(ownBot(slug), {
      fileText: dropLines(fileText, staying),
      entries: leaving,
      blocks: ledger.blocks ?? [],
      notes: ledger.notes ?? [],
      threads: ledger.threads ?? {},
    });
    const leave = new Set(leaving.map((entry) => entry.id));
    await common.keepOnly(bot, { stay: stays, leave, blocks: ledger.blocks ?? [] }, title);
    await takeFiles(bot.botDir, ownDir(slug), (key) => staying.has(key));
    await routines.take(bot, ownDir(slug), staysIn(notes));
    const { people, owners } = await talks(slug);
    await save(slug, {
      phase: "separate",
      counts: {
        mine: saved(leaving).length,
        common: saved(ledger.entries.filter((entry) => stays.has(entry.id))).length,
      },
      renew: people,
      stale: owners,
      notes: notes ?? {},
    });
    await rewrite(slug);
    await separated(slug).catch((error: Error) => log(`memory: after the split of ${slug}'s: ${error.message}`));
    log(`memory: ${slug}'s is in two parts now`);
    changed(slug);
  }

  async function doJoin(slug: string) {
    const bot = await botOf(slug);
    if (!bot) throw new Error(`there is no ${slug} any more`);
    await rewrite(slug); // nothing of the bot's while the two are being put together
    const own = await mine.snapshot(ownBot(slug));
    const text = await textOf(path.join(ownDir(slug), "memory", "MEMORY.md"));
    // In the order they were in the file; what isn't a saved line (a heading, a note's) goes with the blocks.
    const order = new Map(memoryLines(text).map((line, at) => [line.key, at]));
    const at = (entry: MemoryEntry) => order.get(lineKey(entry.text)) ?? Number.MAX_SAFE_INTEGER;
    await common.give(
      bot,
      own.entries.toSorted((a, b) => at(a) - at(b)),
      { blocks: own.blocks ?? [], notes: own.notes ?? [] },
    );
    await common.addBlocks(bot, text);
    await common.unmark(bot);
    await giveFilesBack(bot.botDir, ownDir(slug));
    await routines.giveBack(bot, ownDir(slug));
    // The one step that ends it: with its folder goes the state, and the memory is one again.
    const kept = path.join(dir, ".joined");
    await fs.mkdir(kept, { recursive: true, mode: 0o700 });
    await fs.rename(ownDir(slug), path.join(kept, `${slug}-${now().toISOString().replace(/[:.]/gu, "-")}`));
    states.delete(slug);
    await mine.forgetBot(slug);
    await rewrite(slug);
    await separated(slug).catch((error: Error) => log(`memory: after ${slug}'s was put together: ${error.message}`));
    log(`memory: ${slug}'s is one again`);
    changed(slug);
  }

  /**
   * The parts are there and what says how far they are is damaged. Whatever step it was at, what the gateway marked as common stays so and
   * the rest is the owner's; nothing is taken from the copy, which may be older than what the owner has now.
   */
  async function mend(slug: string) {
    const found = await readObject(stateFile(slug)).catch((error: Error) => {
      if (error instanceof DamagedFile) return null;
      throw error;
    });
    if (isState(found)) return void states.set(slug, found); // it only couldn't be read then
    const bot = await botOf(slug);
    if (!bot) throw new Error(`there is no ${slug} any more`);
    await rewrite(slug);
    await common.begin(bot);
    const ledger = await common.snapshot(bot);
    const fileText = await textOf(path.join(bot.botDir, "memory", "MEMORY.md"));
    const stays = new Set(ledger.entries.filter((entry) => entry.common).map((entry) => entry.id));
    const title = titleOf(fileText);
    await mine.addBlocks(ownBot(slug), dropLines(fileText, new Set(title ? [title] : [])));
    await mine.give(
      ownBot(slug),
      ledger.entries.filter((entry) => !stays.has(entry.id) && (entry.scope !== "shared" || entry.status !== "active")),
      { notes: ledger.notes ?? [] },
    );
    const leave = new Set(ledger.entries.filter((entry) => !stays.has(entry.id)).map((entry) => entry.id));
    await common.keepOnly(bot, { stay: stays, leave, blocks: ledger.blocks ?? [] }, title);
    const said = new Set(ledger.entries.filter((entry) => entry.common).map((entry) => lineKey(entry.text)));
    await takeFiles(bot.botDir, ownDir(slug), (key) => said.has(key));
    await routines.take(bot, ownDir(slug), () => false); // which were Kinbot's to leave there went with the state
    const { people, owners } = await talks(slug);
    // Copied, never moved: with no state there, the next start would take the memory for one.
    log(`memory: how far ${slug}'s parts are was damaged; kept as ${copyAside(stateFile(slug))}`);
    states.set(slug, {
      version: 1,
      phase: "separate",
      at: now().toISOString(),
      who: [],
      copy: null,
      counts: { mine: 0, common: 0 },
      card: false,
      keep: false,
      renew: people,
      stale: owners,
    });
    try {
      await save(slug, {});
    } catch (error) {
      states.set(slug, "unreadable");
      throw error;
    }
    await rewrite(slug);
    await separated(slug).catch((error: Error) => log(`memory: after ${slug}'s was mended: ${error.message}`));
    changed(slug);
  }

  /** Brings a split or a join that was cut short to its end. */
  const finish = (slug: string): Promise<void> => {
    const at = phase(slug);
    return at === "separating" ? doSeparate(slug) : at === "joining" ? doJoin(slug) : Promise.resolve();
  };

  const unanswered = new Map<string, { at: number; error: Error }>();
  /**
   * `finish`, in the bot's turn. After one that T3 didn't answer, those that were waiting for the turn and the ones of the next minute get
   * the same error at once. `asked`: when the owner said to try again: only a try since then counts for them.
   */
  async function tryFinish(slug: string, asked: number | null = null) {
    const last = unanswered.get(slug);
    if (last && (asked === null ? now().getTime() - last.at < NO_ANSWER_MS : last.at > asked)) throw last.error;
    try {
      await finish(slug);
      unanswered.delete(slug);
    } catch (error) {
      if (error instanceof NoAnswer) unanswered.set(slug, { at: now().getTime(), error });
      throw error;
    }
  }

  const steady = <T,>(slug: string, work: () => Promise<T>): Promise<T> =>
    inTurn(slug, async () => {
      const at = phase(slug);
      if (at === "unreadable") throw new Error(`${slug}'s memory can't be read`);
      if (at !== null && at !== "separate") await tryFinish(slug);
      return work();
    });

  // ---------- keys ----------
  const keysFile = path.join(dir, "conversations.json");
  let keys: Map<string, Conversation> | null = null;
  const readKeys = firstRead(
    () => keys,
    async () =>
      (keys = new Map(Object.entries((await readJson(keysFile, log)) ?? {}) as Iterable<[string, Conversation]>)),
  );
  /** The sessions that have a key and haven't asked for the owner's part yet, and the conversations that went on without it. */
  const waiting = new Map<string, number>();
  const missed = new Map<string, { slug: string; at: number }>();

  return {
    ownDir,
    ownBot,
    mine,
    phase,
    /** Whether the bot's memory is in two parts, or on its way there or back. */
    apart: (slug: string) => states.has(slug),
    slugs: () => [...states.keys()],
    state: stateOf,
    fileIsCommon,

    /**
     * Has the bot's memory in two parts: done already, or done now. `who` came in. Throws when it can't be, and then what is common is
     * nothing until it can.
     */
    separate: (slug: string, who: readonly string[], { again = false }: { again?: boolean } = {}): Promise<void> => {
      const asked = again ? now().getTime() : null;
      return inTurn(slug, async () => {
        if (phase(slug) === "unreadable") await mend(slug);
        const at = phase(slug);
        if (at === "separate") return;
        if (at === "joining") await finish(slug); // somebody came in while it was being put together
        if (phase(slug) === null) {
          await keepHere(slug, true);
          states.set(slug, {
            version: 1,
            phase: "separating",
            at: now().toISOString(),
            who: [...who],
            copy: null,
            counts: { mine: 0, common: 0 },
            card: true,
            keep: false,
            renew: [],
            stale: [],
          });
          try {
            await save(slug, {});
          } catch (error) {
            states.delete(slug);
            throw error;
          }
          changed(slug);
        }
        await tryFinish(slug, asked);
      });
    },

    /** Puts the two back together: the bot is only the owner's again. The caller knows that nobody else reaches it. */
    join: (slug: string): Promise<void> =>
      inTurn(slug, async () => {
        if (phase(slug) === "separate") await save(slug, { phase: "joining" });
        await finish(slug);
      }),
    finish: (slug: string) => inTurn(slug, () => finish(slug)),
    /** Waits for a split or a join that is going on; brings one that stopped to its end. Throws when it can't. */
    settled: (slug: string): Promise<void> => steady(slug, async () => {}),
    /** A copy of a file as it was, among the owner's; the last few. */
    keepAside: (slug: string, name: string, text: string) =>
      keepOlder(ownDir(slug), name, text, now().toISOString().replace(/[:.]/gu, "-")),
    /** Something saved, changed or taken out: never while the parts are being made or put together, which would lose it. */
    steady,
    /** Whether the bot's memory and instructions are this computer's alone (node-sync.mts): it was in two parts here once. */
    kept: (slug: string) => states.has(slug) || keptHere === "unreadable" || keptHere.has(slug),
    /** Saves a routine's note for a conversation people read, and keeps that it was Kinbot who did. */
    commonNote: <T,>(slug: string, note: SavedNote, write: () => Promise<T>): Promise<T> =>
      steady(slug, async () => {
        const written = await write();
        const notes = { ...stateOf(slug)?.notes, [noteFile(note.routineId)]: [hashed(note.content.trim())] };
        if (phase(slug) === "separate") await save(slug, { notes, later: placedNow(slug, note.routineId) });
        return written;
      }),
    /** Saves a routine's note while T3 can't say which conversation does: the owner's until it can. */
    noteLater: <T,>(slug: string, note: SavedNote, write: () => Promise<T>): Promise<T> =>
      inTurn(slug, async () => {
        if (phase(slug) === "separate") {
          const later = { ...placedNow(slug, note.routineId) };
          if (note.content.trim()) later[noteFile(note.routineId)] = hashed(note.content.trim());
          await save(slug, { later });
        }
        return write();
      }),
    /**
     * Before a routine's note is read: one that waits for T3 to say where it was saved goes back to the bot's folder if it was in a
     * conversation people read. Throws when that can't be told yet: read as none, the routine would start over.
     */
    placeNote: (slug: string, routineId: string): Promise<void> =>
      inTurn(slug, async () => {
        if (!Object.keys(stateOf(slug)?.later ?? {}).length) return;
        const name = noteFile(routineId);
        const wanted = stateOf(slug)?.later?.[name];
        const bot = wanted && phase(slug) === "separate" ? await botOf(slug) : null;
        if (!wanted || !bot) return;
        const isIt = (text: string) => hashed(text.trim()) === wanted;
        const [kept, there] = await Promise.all(
          [ownDir(slug), bot.folder].map((root) => textOf(path.join(root, ".bot", "routines", name))),
        );
        if (isIt(kept!) || isIt(there!)) {
          const task = (await routinesOf(slug)).find(({ id }) => id === routineId);
          const said = task ? await heard(slug, task.threadId) : null;
          if (said?.notes.some((note) => note.routineId === routineId && isIt(note.content))) {
            await save(slug, { notes: { ...stateOf(slug)?.notes, [name]: [wanted] } });
            if (!isIt(there!)) await saveRoutineProgress({ botDir: bot.folder, routineId, content: kept });
            if (isIt(kept!)) await saveRoutineProgress({ botDir: ownDir(slug), routineId, content: "" });
          }
        }
        await save(slug, { later: placedNow(slug, routineId) });
      }),
    patch: (slug: string, patch: Partial<Pick<OwnState, "card" | "keep" | "stale" | "renew" | "notNow">>) =>
      inTurn(slug, async () => {
        if (stateOf(slug)) await save(slug, patch);
      }),

    // ---------- between the two ----------
    /** To everybody: there first, then out of the owner's. Stopped in between, it is common, as was asked. */
    makeCommon: (slug: string, ids: ReadonlySet<string>) =>
      inTurn(slug, async () => {
        const bot = await botOf(slug);
        if (!bot) return;
        const moving = (await mine.snapshot(ownBot(slug))).entries.filter((entry) => ids.has(entry.id));
        await common.give(
          bot,
          moving.map((entry) => ({ ...entry, common: true as const, updatedAt: now().toISOString() })),
        );
        await mine.take(ownBot(slug), new Set(moving.map((entry) => entry.id)));
      }),
    /** Only to the owner's: there first too. Stopped in between, it is still common, and still there to be moved. */
    makeMine: (slug: string, ids: ReadonlySet<string>) =>
      inTurn(slug, async () => {
        const bot = await botOf(slug);
        if (!bot) return;
        const moving = (await common.snapshot(bot)).entries.filter(
          (entry) => ids.has(entry.id) && (entry.scope !== "shared" || entry.status === "pending"),
        );
        await mine.give(
          ownBot(slug),
          moving.map(({ common: _common, ...entry }) => ({ ...entry, updatedAt: now().toISOString() })),
        );
        // It was in what the rooms' conversations loaded: they start over before anything else is said in them.
        if (moving.some((entry) => entry.common) && phase(slug) === "separate") {
          const { people } = await talks(slug);
          await save(slug, { renew: [...new Set([...stateOf(slug)!.renew, ...people])] });
        }
        await common.take(bot, new Set(moving.map((entry) => entry.id)));
      }),

    /** Which side each of these lines is on; one that is gone is on neither. */
    async sides(slug: string, ids: readonly string[]): Promise<Map<string, MemorySide>> {
      const bot = await botOf(slug);
      const on = async (ledger: MemoryLedger, at: LedgerBot | null, side: MemorySide) =>
        (at ? (await ledger.snapshot(at)).entries : [])
          .filter((entry) => ids.includes(entry.id) && (entry.status === "active" || entry.status === "pending"))
          .map((entry) => [entry.id, side] as const);
      return new Map([...(await on(mine, ownBot(slug), "mine")), ...(await on(common, bot, "common"))]);
    },

    /**
     * After the ledger read the bot's folder again: whatever is there that the gateway didn't put (the bot wrote it, another computer or a
     * backup brought it) goes to the owner's part, whichever conversation was running. What the owner took out of it just goes.
     */
    async sweep(slug: string) {
      if (phase(slug) !== "separate") return;
      const bot = await botOf(slug);
      if (!bot) return;
      const { entries } = await common.snapshot(bot);
      const [go, gone] = [new Set<string>(), new Set<string>()];
      for (const entry of entries) {
        if (entry.common || entry.status === "removed" || (entry.scope === "shared" && entry.status !== "pending"))
          continue;
        const back = entry.author !== "owner" && (await this.forgot(slug, entry.text));
        (back ? gone : go).add(entry.id);
      }
      if (gone.size) await inTurn(slug, () => common.take(bot, gone));
      const said = new Set(entries.filter((entry) => entry.common).map((entry) => lineKey(entry.text)));
      await inTurn(slug, async () => {
        if (phase(slug) !== "separate") return;
        await common.takeBlocks(bot, (text) => mine.addBlocks(ownBot(slug), text));
        await takeFiles(bot.botDir, ownDir(slug), (key) => said.has(key), knownNotes(slug));
        await routines.take(bot, ownDir(slug), staysIn(stateOf(slug)?.notes));
      });
      if (go.size) await this.makeMine(slug, go);
      if (go.size) changed(slug);
    },

    // ---------- whose conversation ----------
    /** A session starts in this conversation of the owner's, and shows this key from now on. */
    async open(key: string, slug: string, threadId: string) {
      if (!KEY.test(key) || !states.has(slug)) return;
      waiting.set(threadId, now().getTime());
      const held = await readKeys();
      held.set(hashed(key), { slug, threadId, at: now().getTime() });
      const newest = [...held].toReversed().toSorted(([, a], [, b]) => b.at - a.at);
      const same = newest.filter(([, one]) => one.slug === slug && one.threadId === threadId);
      for (const [old] of [...same.slice(KEYS_EACH), ...newest.slice(MAX_KEYS)]) held.delete(old);
      beforeWrite();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await replaceFile(keysFile, `${JSON.stringify(Object.fromEntries(held))}\n`, 0o600);
    },
    /** The conversation of the owner's a call comes from: the key's, while it still is one. Null for anything else. */
    async conversation(slug: string, key: string | null | undefined): Promise<string | null> {
      return phase(slug) === "separate" ? this.holder(slug, key) : null;
    },
    /** Whose key it is, whatever is on with the parts. */
    async holder(slug: string, key: string | null | undefined): Promise<string | null> {
      if (!key || !KEY.test(key)) return null;
      const found = (await readKeys().catch(() => null))?.get(hashed(key));
      if (found?.slug !== slug) return null;
      return (await isOwners(slug, found.threadId).catch(() => false)) ? found.threadId : null;
    },
    /** All the bot remembers, for a conversation of the owner's while nothing of it has moved yet; null for any other, and after that. */
    async uncut(slug: string, key: string): Promise<{ threadId: string; text: string } | null> {
      const state = stateOf(slug);
      if (state?.phase !== "separating" || state.copy) return null;
      const threadId = await this.holder(slug, key);
      const bot = threadId && (await botOf(slug));
      if (!bot) return null;
      const text = await linesOf(bot, await common.judge(bot, { whole: true }));
      return stateOf(slug) === state ? { threadId: threadId!, text } : null; // it began to move meanwhile
    },
    /** The conversations that ever had the owner's part. */
    keyed: async (slug: string) => [
      ...new Set([...(await readKeys()).values()].flatMap((one) => (one.slug === slug ? [one.threadId] : []))),
    ],
    /** What a session of the owner's reads at its start: nothing (`""`) where only what is common is heard; null when it isn't one, or it can't be read. */
    async atStart(slug: string, key: string, threadId: string): Promise<string | null> {
      if (states.has(slug) && (await isCommon(slug, threadId).catch(() => false))) return "";
      // Still waiting to be made (T3 may take its time to say what was saved where), the parts are one, and the owner's own chat hears it all.
      const whole = await this.uncut(slug, key).catch(() => null);
      if (whole) {
        waiting.delete(whole.threadId);
        if (missed.delete(whole.threadId)) changed(slug);
        return ownMemoryText(whole.text);
      }
      if (states.has(slug)) await this.settled(slug).catch(() => {});
      const found = await this.conversation(slug, key);
      if (!found) {
        // Whoever asks is told nothing. The owner is: if that conversation is theirs, it went on without its part.
        if (states.has(slug) && (await isOwners(slug, threadId).catch(() => false))) {
          missed.set(threadId, { slug, at: now().getTime() });
          changed(slug);
        }
        return null;
      }
      const text = ownMemoryText(await this.snapshot(slug));
      waiting.delete(found);
      if (missed.delete(found)) changed(slug);
      return text;
    },
    /** Whether a conversation of the owner's went on without the owner's part. */
    missed(threadId: string): boolean {
      const since = waiting.get(threadId);
      return missed.has(threadId) || (since !== undefined && now().getTime() - since > LATE_MS);
    },
    /** The conversation is about to start again. */
    again(threadId: string) {
      missed.delete(threadId);
      waiting.delete(threadId);
    },

    // ---------- reading the owner's part ----------
    /** One entry of the owner's part, by its id. */
    entry: async (slug: string, id: string) =>
      (await mine.snapshot(ownBot(slug))).entries.find((entry) => entry.id === id) ?? null,
    /** The saved lines, as a session reads them. */
    async snapshot(slug: string): Promise<string> {
      const bot = ownBot(slug);
      return linesOf(bot, await mine.judge(bot));
    },
    /**
     * One page: `own/main.md`, `own/log.md`, `own/notes/<name>.md`, or another file the bot had written. A long one is given in parts
     * (`own/log.md#2`); with none asked for, the first, or of the work log the last, which has the newest. `reader`: the conversation that asks.
     */
    async page(slug: string, name: string, reader: string) {
      const [, file, asked] = /^(.*?)(?:#(\d+))?$/u.exec(name)!;
      let raw = "";
      const text = await this.whole(slug, file!, (found) => (raw = found));
      if (text === null) return null;
      const parts = partsOf(text);
      // Read whole, the conversation may write it again whole.
      if (parts.length === 1) readersOf(slug, file!.slice(OWN_PAGE.length)).set(reader, raw);
      const part = asked ? Number(asked) : file === `${OWN_PAGE}log.md` ? parts.length : 1;
      if (!parts[part - 1] && asked) return null;
      return {
        path: parts.length > 1 ? `${file}#${part}` : file!,
        title: file!.slice(OWN_PAGE.length),
        body: parts[part - 1]!,
        parts:
          parts.length > 1
            ? { part, of: parts.length, others: `Add #1 to #${parts.length} to ${file} for another part.` }
            : {},
      };
    },
    /** What a page says, without what the owner took out. */
    async whole(slug: string, name: string, seen: (raw: string) => void = () => {}): Promise<string | null> {
      if (!name.startsWith(OWN_PAGE)) return null;
      const wanted = name.slice(OWN_PAGE.length);
      const bot = ownBot(slug);
      const root = path.join(bot.botDir, "memory");
      const file = (await filesIn(root)).find((one) => pageName(one) === wanted);
      if (!file) return null;
      const raw = await fs.readFile(path.join(root, file), "utf8");
      seen(raw);
      const { entries } = await mine.snapshot(bot);
      const gone = new Set(
        entries
          .filter(({ status }) => status === "forgotten" || status === "declined")
          .map((entry) => lineKey(entry.text)),
      );
      const judge = await mine.judge(bot);
      const kept =
        file === "MEMORY.md"
          ? (judge?.main(raw) ?? "")
          : judgedText(raw, (segment) => segment.kind === "block" || !gone.has(segment.key));
      return indexable(kept, new Set(await tombstones(root)), Number.POSITIVE_INFINITY).text;
    },
    async search(slug: string, query: string, limit: number) {
      const terms = ftsTerms(query).map(foldText);
      const found: { path: string; title: string; lines: string[]; score: number }[] = [];
      for (const file of await filesIn(path.join(ownDir(slug), "memory"))) {
        const name = `${OWN_PAGE}${pageName(file)}`;
        const parts = partsOf((await this.whole(slug, name)) ?? "");
        const hits = parts.flatMap((part, at) =>
          part.split("\n").flatMap((line) => {
            const words = foldText(line);
            const score = terms.filter((term) => words.includes(term)).length;
            return score ? [{ line: line.trim(), score, part: at + 1 }] : [];
          }),
        );
        if (!hits.length) continue;
        const best = hits.toSorted((a, b) => b.score - a.score);
        found.push({
          path: parts.length > 1 ? `${name}#${best[0]!.part}` : name,
          title: pageName(file),
          lines: best.slice(0, 3).map(({ line }) => line.slice(0, 300)),
          score: best[0]!.score,
        });
      }
      return found.toSorted((a, b) => b.score - a.score).slice(0, limit);
    },
    /** Whether the owner forgot or declined these words in their own part. */
    async forgot(slug: string, text: string): Promise<boolean> {
      const wanted = foldText(lineKey(text));
      const { entries } = await mine.snapshot(ownBot(slug));
      return (
        entries.some(
          (entry) =>
            (entry.status === "forgotten" || entry.status === "declined") && foldText(lineKey(entry.text)) === wanted,
        ) || (await tombstones(path.join(ownDir(slug), "memory"))).some((line) => foldText(lineKey(line)) === wanted)
      );
    },

    /** The bot is gone. What it remembered only with the owner is kept out of the way of one made later with its name. */
    forget: (slug: string) =>
      inTurn(slug, async () => {
        if (!states.has(slug)) return keepHere(slug, false);
        const removed = path.join(dir, ".removed");
        await fs.mkdir(removed, { recursive: true, mode: 0o700 });
        await fs.rename(ownDir(slug), path.join(removed, `${slug}-${now().toISOString().replace(/[:.]/gu, "-")}`));
        states.delete(slug);
        await mine.forgetBot(slug);
        await keepHere(slug, false);
      }),
    /** At the start of the gateway: what was cut short goes on. */
    async resume() {
      for (const slug of states.keys()) {
        await inTurn(slug, async () => {
          if (phase(slug) === "separate") await settleIncoming(ownDir(slug));
          await tryFinish(slug);
        }).catch((error: Error) => log(`memory: ${slug}'s couldn't be finished: ${error.message}`));
      }
    },
  };
}

const pageName = (file: string) => (file === "MEMORY.md" ? "main.md" : file.split(path.sep).join("/"));
async function tombstones(memory: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(memory, "tombstones.json"), "utf8"));
    return Array.isArray(parsed) ? parsed.filter((line): line is string => typeof line === "string") : [];
  } catch {
    return [];
  }
}
export type OwnMemory = ReturnType<typeof createOwnMemory>;
