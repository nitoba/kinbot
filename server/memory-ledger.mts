// The review ledger behind "What Atlas knows about you" (issue #66, step 2 of #112). One JSON file per bot in the keys' folder
// (`<keys>/memory-ledger/<slug>.json`): what the bot remembers, where each memory came from, who wrote it and whether it waits for
// a yes. That folder is the one place no bot writes (the isolation wrapper hides it whole), so a bot can't unlock a line, change a
// source or approve its own memory. The bot's Markdown file (`memory/MEMORY.md`) stays what a fresh session reads: the ledger keeps
// it in step, one line per active memory, and is the only thing that decides what a line is.
//
// Four rules live here, in code and not in the bot's instructions:
//   1. What the person wrote is locked. A save, a cleanup or a hand-edit of the file that drops or rewords such a line is undone on the
//      next reconcile (in its own place, and the rewording waits for a yes), and `remember` has no way to change a line at all.
//   2. Outside content, an unreadable turn and "Ask me first" put a memory in the queue instead of the file; "Off" saves nothing.
//   3. Every memory has a source the gateway worked out itself (memory-evidence.mts); the bot's words about it are not read.
//   4. Nothing reaches a session unjudged: headings, comments and fenced blocks are judged like lines (memory-doc.mts), and the
//      shared memory file and the notes are read through the ledgers (`judge`), so a line no one judged is left out.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  cleanMemoryText,
  entryLine,
  foldText,
  isLocked,
  lineKey,
  MAX_PENDING,
  MEMORY_GROUPS,
  MEMORY_LABEL_MAX,
  MEMORY_TEXT_MAX,
  memoryStats,
  type MemoryEntry,
  type MemoryGroup,
  type MemoryReview,
  type MemorySettings,
  type MemorySource,
} from "../shared/memory-review.mts";
import { replaceFile } from "./safe-write.mts";
import { dedupe, sourceFromEvidence, UNREADABLE, type Evidence, type OutsideSource } from "./memory-evidence.mts";
import {
  appendLine,
  dropLines,
  judgedText,
  memoryBlocks,
  memoryLines,
  memorySegments,
  replaceLine,
} from "./memory-doc.mts";
import {
  listMemoryNotes,
  memoryFilePath,
  memoryTextError,
  newSecretLine,
  readIfExists,
  readMemoryNote,
  readTombstones,
} from "./memory.mts";
import { decidedAt, markOf, marksOf, readMarks, type MemoryMarks } from "./memory-sync-lines.mts";
import { lookAtAll, oneWriter, readMemory, replaceMemory, type MemoryTarget } from "./memory-write.mts";

export { appendLine, dropLines, memoryLines, replaceLine } from "./memory-doc.mts";

export type LedgerBot = { slug: string; botDir: string };

/** A thread that read something from outside, kept until its context is compacted: what it read is still in the model's context. */
type ThreadFlag = { outside: OutsideSource[]; at: number };

type LedgerFile = {
  version: 1;
  revision: number;
  entries: MemoryEntry[];
  /** Headings, comments and fenced blocks of the file that were judged (or were there before reviews). */
  blocks: string[];
  /**
   * The lines and blocks the notes (`memory/notes/*.md`) already held when the ledger began: written before reviews, they stay
   * searchable as they were. What a bot writes into a note after that is searchable only once it was a saved memory.
   */
  notes: string[];
  threads: Record<string, ThreadFlag>;
  /** What is said of each line to the other computers (memory-sync-lines.mts). `writeLedger` keeps it as the entries are. */
  marks: MemoryMarks;
};

/** As read: a ledger from before blocks (or notes) were judged has none (`null`), and takes the files as they are, once. */
type StoredLedger = Omit<LedgerFile, "blocks" | "notes"> & { blocks: string[] | null; notes: string[] | null };

/** What the shared memory file holds that no bot's ledger accounts for: what was there before reviews, and what the person saved. */
type SharedFile = { version: 1; known: string[]; blocks: string[] };

/** What `remember` answers the bot with: always one plain sentence it can pass on. */
export type RememberResult =
  | { result: "saved"; entry: MemoryEntry; message: string }
  | { result: "pending"; entry: MemoryEntry; message: string }
  | { result: "duplicate" | "off" | "refused"; entry?: MemoryEntry; message: string };

export type LedgerFailure = {
  ok: false;
  /** `secret`: the text holds something shaped like a credential that wasn't in the memory already; `found` is its line, with a mark. */
  code: "not-found" | "changed" | "invalid" | "secret" | "state";
  message: string;
  found?: string;
  entry?: MemoryEntry;
};
export type LedgerOk = { ok: true; entry: MemoryEntry };
export type LedgerResult = LedgerOk | LedgerFailure;

/** What a session may read of a file: text in, the judged part out. */
export type Judge = (text: string) => string;

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;
const SHARED_NAME = "_shared";
const KEEP_GONE = 200;
/** A line the bot moved into a note stays searchable while the ledger remembers it was judged. */
const KEEP_MOVED = 2000;
const KEEP_BLOCKS = 500;
const KEEP_NOTES = 5000;
const KEEP_THREADS = 200;
const KEEP_TAKEN_OUT = 3000;

const withNewline = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);
const ownScope = (entry: MemoryEntry) => entry.scope !== "shared";
/** In the memory now, or moved out of its file by the bot (into a note, say). */
const wasSaved = (entry: MemoryEntry) => entry.status === "active" || entry.status === "removed";
const unique = (items: Iterable<string>) => [...new Set(items)];

const newest = (a: MemoryEntry, b: MemoryEntry) =>
  (b.forgottenAt ?? b.updatedAt).localeCompare(a.forgottenAt ?? a.updatedAt);

const clean = (entries: MemoryEntry[]): MemoryEntry[] => {
  const live = entries.filter((entry) => entry.status === "active" || entry.status === "pending");
  const moved = entries
    .filter((entry) => entry.status === "removed")
    .toSorted(newest)
    .slice(0, KEEP_MOVED);
  const gone = entries
    .filter((entry) => entry.status === "forgotten" || entry.status === "declined")
    .toSorted(newest)
    .slice(0, KEEP_GONE);
  return [...live, ...moved, ...gone];
};

/**
 * The evidence with each judged thread's flag: a thread that read something from outside keeps the flag until its context is
 * compacted, so a save many turns later (or after T3 stops returning the old turns) still asks. The flags are updated in place.
 */
export function withThreadFlags(threads: Record<string, ThreadFlag>, evidence: Evidence): Evidence {
  if (!evidence.readable || !evidence.contexts?.length) return evidence;
  const outside = [...evidence.outside];
  for (const context of evidence.contexts) {
    const flag = threads[context.threadId];
    const holds = !!flag && (context.resetAt === null || flag.at > context.resetAt);
    if (flag && !holds) delete threads[context.threadId];
    // What only the flag remembers was read before what T3 still returns: "earlier on", with no count of turns.
    if (holds) outside.push(...flag.outside.map((item) => ({ ...item, turnsAgo: null })));
    if (context.outside.length)
      threads[context.threadId] = {
        outside: dedupe([...context.outside, ...(holds ? flag.outside : [])])
          .slice(0, 10)
          .map(({ turnsAgo: _turns, ...item }) => item),
        at: Math.max(context.outsideAt ?? 0, holds ? flag.at : 0),
      };
  }
  const kept = Object.entries(threads).toSorted(([, a], [, b]) => b.at - a.at);
  for (const [id] of kept.slice(KEEP_THREADS)) delete threads[id];
  return { ...evidence, outside: dedupe(outside) };
}

/** The person made another line, `into`, of one that was `key`; `heard`, as of the entry (`MemoryEntry.heard`). */
const corrected = (ledger: LedgerFile, key: string, into: string, at: string, heard?: number) => {
  if (key !== into) ledger.marks[markOf(key)] = [-1, decidedAt(Date.parse(at), ledger.marks[markOf(key)]?.[1], heard)];
};
/** The person has just said this fact themselves: whatever waits with the same one, in any letters, has its answer. */
const answered = (ledger: LedgerFile, entry: MemoryEntry, at: string) => {
  const key = lineKey(entry.text);
  const same = (one: MemoryEntry) =>
    one !== entry && one.status === "pending" && ownScope(one) && foldText(lineKey(one.text)) === foldText(key);
  for (const one of ledger.entries.filter(same)) {
    corrected(ledger, lineKey(one.text), key, at, one.heard);
    if (lineKey(one.text) === key) entry.heard = Math.max(entry.heard ?? -1, one.heard ?? -1);
  }
  ledger.entries = ledger.entries.filter((one) => !same(one));
};
/** The marks as the entries are now: what is new in these was decided here, just now. What came from another computer has its own already. */
const settleMarks = (ledger: LedgerFile, now: number) => {
  const { marks } = ledger;
  const lines = new Map<string, MemoryEntry[]>();
  for (const entry of ledger.entries.filter(ownScope)) {
    const hash = markOf(lineKey(entry.text));
    lines.set(hash, [...(lines.get(hash) ?? []), entry]);
  }
  for (const [hash, entries] of lines) {
    const has = (...statuses: MemoryEntry["status"][]) => entries.some(({ status }) => statuses.includes(status));
    const was = marks[hash]?.[0];
    const is = has("active") ? 1 : has("pending") ? null : has("forgotten", "declined") ? -1 : 0;
    const heard = Math.max(-1, ...entries.map((entry) => entry.heard ?? -1));
    // A person's word on a line isn't undone by the bot having tidied it up before. A second no, to a line said again since, is a new one.
    const isNew = was !== is ? !(was === -1 && is === 0) : heard > marks[hash]![1];
    // One that is out and has no mark any more (`KEEP_TAKEN_OUT`) was taken out when it says, not now.
    const when = was === undefined && is !== 1 ? (Object.values(marksOf(entries))[0]?.[1] ?? now) : now;
    if (is !== null && isNew) marks[hash] = [is, decidedAt(when, marks[hash]?.[1], heard)];
    for (const entry of entries) if (entry.status !== "pending") delete entry.heard;
  }
  for (const [hash, [is]] of Object.entries(marks))
    if (is === 1 && !lines.get(hash)?.some(({ status }) => status === "active")) delete marks[hash];
  const out = Object.entries(marks).filter(([, [is]]) => is !== 1);
  if (out.length > KEEP_TAKEN_OUT)
    for (const [hash] of out.toSorted(([, a], [, b]) => b[1] - a[1]).slice(KEEP_TAKEN_OUT)) delete marks[hash];
};
const byKey = (ledger: LedgerFile, key: string, statuses?: MemoryEntry["status"][]) =>
  ledger.entries.find((entry) => lineKey(entry.text) === key && (!statuses || statuses.includes(entry.status)));
/** The same fact in other capitals, accents or spacing: what "already remembered" means. */
const byFact = (ledger: LedgerFile, text: string, statuses: MemoryEntry["status"][]) => {
  const wanted = foldText(lineKey(text));
  return ledger.entries.find((entry) => statuses.includes(entry.status) && foldText(lineKey(entry.text)) === wanted);
};
const find = (ledger: LedgerFile, id: string) => ledger.entries.find((entry) => entry.id === id);
const judged = async (ledger: LedgerFile, evidence: () => Promise<Evidence>) =>
  withThreadFlags(ledger.threads, await evidence().catch(() => UNREADABLE));
const asks = (settings: MemorySettings, found: Evidence) =>
  settings.mode === "ask-all" || !found.readable || !found.origin || found.outside.length > 0;
/** Why a memory with no outside source waits: the setting, or a save Kinbot couldn't tie to a chat. */
const askedWhy = (settings: MemorySettings) =>
  settings.mode === "ask-all"
    ? "You asked to see every new memory first."
    : "Kinbot couldn't tell which chat this came from.";
/** The person said it themselves: theirs, and locked. */
const makeOwner = (entry: MemoryEntry, text: string, at: string) => {
  if (entry.author !== "owner" && entry.status === "active") entry.from = entry.source;
  entry.text = text;
  entry.author = "owner";
  entry.status = "active";
  entry.scope = null;
  entry.source = { kind: "owner", label: "You", quoteAt: at };
  entry.createdAt = at;
  entry.updatedAt = at;
  entry.forgottenAt = null;
};
/** What the Memory tab draws. Forgotten and declined entries stay in the ledger only so a line isn't saved or asked again. */
const review = (ledger: LedgerFile, settings: MemorySettings): MemoryReview => {
  const entries = ledger.entries
    .filter((entry) => entry.status === "active" || entry.status === "pending")
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { settings, entries, stats: memoryStats(entries), revision: ledger.revision };
};
const fail = (code: LedgerFailure["code"], message: string, entry?: MemoryEntry): LedgerFailure => ({
  ok: false,
  code,
  message,
  ...(entry ? { entry } : {}),
});
/** Why a text of the person's can't be saved, or null. `before` is what the memory says now: a secret already in it is no reason. */
const refusedText = (text: string, before = ""): LedgerFailure | null => {
  const error = memoryTextError(text, before);
  if (!error) return null;
  const found = newSecretLine(text, before);
  return found === null ? fail("invalid", error) : { ...fail("secret", error), found };
};
/** Where an entry's line lives: the bot's own file, or the shared one. */
const placed = (entry: MemoryEntry, change: (text: string) => string, fileText: string) =>
  entry.scope === "shared" ? { shared: change } : { file: change(fileText) };

/** Every line and block the bot's notes hold now: what the ledger takes as known the first time it opens. */
async function notesAsTheyAre(botDir: string): Promise<string[]> {
  const keys: string[] = [];
  for (const name of (await listMemoryNotes(botDir).catch(() => [] as string[])).slice(0, 300)) {
    const text = await readMemoryNote(botDir, name).catch(() => null);
    if (text) keys.push(...memorySegments(text).map((segment) => segment.key));
  }
  return unique(keys).slice(-KEEP_NOTES);
}

/** What was in the shared file before reviews is known, once: nothing new is judged by being old. */
const firstShared = (text: string): SharedFile => ({
  version: 1,
  known: unique(memoryLines(text).map((line) => line.key)),
  blocks: memoryBlocks(text),
});

export function createMemoryLedger({
  dir,
  sharedFile = null,
  sharedFileFor = null,
  now = () => new Date(),
  newId = () => `mem_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
  beforeWrite = () => {},
  onChange = () => {},
  apart = () => false,
}: {
  dir: string;
  /** `<botsRoot>/.botapp/shared-memory.md`: where facts for every bot go. Null: a bot can't save one. */
  sharedFile?: string | null;
  /**
   * (#306) Where a bot's facts for every bot go: its organization's shared file (shared-memory-places.mts), made when it isn't
   * there yet; null when it has none. Without it, `sharedFile`.
   */
  sharedFileFor?: ((slug: string) => Promise<string | null>) | null;
  now?: () => Date;
  newId?: () => string;
  /** Run before every write: it throws when the keys' folder is no longer the real, closed one. */
  beforeWrite?: () => void;
  /** Told what changed, after it was saved, so every tab and device follows. */
  onChange?: (change: {
    slug: string;
    action: "saved" | "pending" | "kept" | "declined" | "forgotten" | "restored" | "edited" | "added" | "synced";
    entry?: MemoryEntry;
  }) => void;
  /**
   * Whether this is the common part of a memory in two (`own-memory.mts`). Then what is in the file is common only where the gateway put it
   * there (`MemoryEntry.common`): a line or a block found in it otherwise is nobody's to read here, whichever conversation ran, and goes
   * to the owner's part.
   */
  apart?: (slug: string) => boolean;
}) {
  const chains = new Map<string, Promise<unknown>>();
  /** One job at a time per name: only for what no bot file's turn covers (a bot's ledger going away, the shared list). */
  const exclusive = <T,>(name: string, job: () => Promise<T>): Promise<T> => {
    const next = (chains.get(name) ?? Promise.resolve()).then(job);
    const settled = next.catch(() => {});
    chains.set(name, settled);
    void settled.then(() => {
      if (chains.get(name) === settled) chains.delete(name);
    });
    return next;
  };
  const sharedOf = async (slug: string) => (sharedFileFor ? sharedFileFor(slug) : sharedFile);
  /**
   * (#306) Each shared file has its own list of what was judged: `_shared.json` is the first one's (`sharedFile`, the one from
   * before organizations, so that list is where it always was); another organization's is named after its path from there.
   */
  const sharedNameOf = (file: string) => {
    if (file === sharedFile) return SHARED_NAME;
    const from = sharedFile ? path.relative(path.dirname(sharedFile), file) : file;
    return `${SHARED_NAME}.${from.replace(/[^A-Za-z0-9_-]+/gu, "-")}`;
  };
  /** Only the first file holds what was there before reviews; an organization's own file starts with nothing judged. */
  const startShared = (file: string, text: string): SharedFile =>
    file === sharedFile ? firstShared(text) : { version: 1, known: [], blocks: [] };
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw new Error("That isn't a bot's name.");
    return path.join(dir, `${slug}.json`);
  };
  const stamp = () => now().toISOString();

  async function readLedger(slug: string): Promise<StoredLedger | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(fileOf(slug), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      // A ledger that can't be read is an error, never "no ledger": importing the file again would unlock what the person wrote.
      throw new Error(
        `Kinbot couldn't read ${slug}'s memory ledger, so it won't guess what is locked. Fix or remove that file.`,
        { cause: error },
      );
    }
    const found = parsed as (Partial<LedgerFile> & { blocks?: unknown; threads?: unknown }) | null;
    if (!found || found.version !== 1 || !Array.isArray(found.entries))
      throw new Error(`Kinbot couldn't read ${slug}'s memory ledger: it isn't one.`);
    const entries = found.entries.filter(
      (entry): entry is MemoryEntry => !!entry && typeof entry.id === "string" && typeof entry.text === "string",
    );
    return {
      version: 1,
      revision: Number(found.revision) || 0,
      entries,
      blocks: Array.isArray(found.blocks) ? found.blocks.filter((key): key is string => typeof key === "string") : null,
      notes: Array.isArray(found.notes) ? found.notes.filter((key): key is string => typeof key === "string") : null,
      threads:
        found.threads && typeof found.threads === "object" && !Array.isArray(found.threads)
          ? (found.threads as Record<string, ThreadFlag>)
          : {},
      // A Kinbot from before them writes the ledger without.
      marks: readMarks(found.marks, now().getTime()) ?? marksOf(entries),
    };
  }
  async function writeLedger(slug: string, ledger: LedgerFile) {
    beforeWrite();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    ledger.revision += 1;
    settleMarks(ledger, now().getTime());
    ledger.entries = clean(ledger.entries);
    ledger.blocks = unique(ledger.blocks).slice(-KEEP_BLOCKS);
    ledger.notes = unique(ledger.notes).slice(-KEEP_NOTES);
    await replaceFile(fileOf(slug), `${JSON.stringify(ledger, null, 2)}\n`, 0o600);
  }

  /** `existed`: there was a ledger, with all its parts. `first`: there was none. */
  type State = { ledger: LedgerFile; file: MemoryTarget; fileText: string; existed: boolean; first: boolean };

  /**
   * The ledger and the bot's file, read together under the file's own turn (the Memory tab's editor takes the same one). `written`: what
   * the holder of the turn has just written there, for one who mustn't take what the bot added since for a part of it.
   */
  async function load(bot: LedgerBot, written?: string): Promise<State> {
    const file = { file: memoryFilePath(bot.botDir, "", "bot"), root: bot.botDir };
    const existing = await readLedger(bot.slug);
    const fileText = written ?? (await readMemory(file));
    const ledger: LedgerFile = {
      version: 1,
      revision: existing?.revision ?? 0,
      entries: existing?.entries ?? importFile(fileText, stamp(), await modified(file.file)),
      blocks: existing?.blocks ?? memoryBlocks(fileText),
      notes: existing?.notes ?? (await notesAsTheyAre(bot.botDir)),
      threads: existing?.threads ?? {},
      marks: existing?.marks ?? {},
    };
    return { ledger, file, fileText, existed: existing?.blocks != null && existing?.notes != null, first: !existing };
  }
  const open = <T,>(bot: LedgerBot, work: (state: State) => Promise<T>): Promise<T> =>
    oneWriter(memoryFilePath(bot.botDir, "", "bot"), async () => work(await load(bot)));
  const modified = async (file: string) =>
    await fs
      .stat(file)
      .then((stat) => stat.mtime.toISOString())
      .catch(() => stamp());

  /**
   * Writes what changed: the bot's file (and the shared file) first, then the ledger. A ledger that can't be written puts the files
   * back, so a kept memory is never in the ledger without its line, nor a line in the file that the next tick would take for new.
   * `ledgerFirst`: for a tick that takes lines out of the file to wait in the ledger. Stopped between the two, a line would be in neither;
   * this way it is in both, and the next tick takes it out.
   * `soon`: lines go to the owner's part, and the bot's folder keeps nothing of them (`replaceMemory`).
   */
  async function persist(
    bot: LedgerBot,
    state: State,
    {
      file,
      shared,
      ledgerFirst = false,
      soon = false,
    }: { file?: string; shared?: (text: string) => string; ledgerFirst?: boolean; soon?: boolean } = {},
  ) {
    const target = shared ? await sharedOf(bot.slug) : null;
    const run = async (sharedBefore: string | null) => {
      const undo: (() => Promise<unknown>)[] = [];
      let back = true;
      try {
        if (ledgerFirst) {
          const before = await readIfExists(fileOf(bot.slug));
          await writeLedger(bot.slug, state.ledger);
          // Not when the file couldn't go back: a line that waits in the ledger is then in neither.
          undo.push(async () => {
            if (!back) return;
            await (before ? replaceFile(fileOf(bot.slug), before, 0o600) : fs.rm(fileOf(bot.slug), { force: true }));
          });
        }
        if (file !== undefined && file !== state.fileText) {
          const written = withNewline(file);
          // Before: it may stop half way, or before anything changed.
          undo.push(async () => {
            if ((await readIfExists(state.file.file)) !== state.fileText)
              await replaceMemory(state.file, written, state.fileText);
          });
          await replaceMemory(state.file, state.fileText, written, { soon });
        } else if (soon) await lookAtAll(state.file);
        if (shared && target && sharedBefore !== null) {
          const after = shared(sharedBefore);
          if (after !== sharedBefore) {
            const written = withNewline(after);
            undo.push(() => replaceMemory({ file: target }, written, sharedBefore));
            await replaceMemory({ file: target }, sharedBefore, written);
          }
        }
        if (!ledgerFirst) await writeLedger(bot.slug, state.ledger);
      } catch (error) {
        for (const step of undo.toReversed()) await step().catch(() => (back = false));
        throw error;
      }
    };
    return shared && target ? oneWriter(target, async () => run(await readMemory({ file: target }))) : run(null);
  }

  /** The first time: every line already in the file is an entry the bot (or the person, before reviews) wrote. Nothing is locked. */
  function importFile(fileText: string, at: string, modifiedAt: string): MemoryEntry[] {
    const seen = new Set<string>();
    const entries: MemoryEntry[] = [];
    for (const line of memoryLines(fileText)) {
      if (seen.has(line.key) || line.key.length > MEMORY_TEXT_MAX * 2) continue;
      seen.add(line.key);
      entries.push({
        id: newId(),
        text: line.key,
        label: null,
        group: null,
        author: "earlier",
        status: "active",
        source: { kind: "earlier", label: "Earlier notes" },
        createdAt: modifiedAt,
        updatedAt: at,
      });
    }
    return entries;
  }

  /**
   * Makes the file say what the ledger says, and the ledger learn what the file now says:
   *  - a line of the person's that is gone is put back, where the bot's rewording of it was (and the rewording waits for a yes);
   *  - a line the person forgot or declined is removed again, unless the person typed it again in their own editor;
   *  - a bot's own line that is gone is the bot's tidy-up: it stops being an entry;
   *  - a line, heading, comment or fenced block nobody knows is new: kept, queued or dropped by the settings and the evidence.
   * `lines: "owner"` is for a save from the Memory tab's own editor, whose new lines are the person's and so are locked.
   */
  async function reconcileOpen(
    bot: LedgerBot,
    state: State,
    {
      settings,
      evidence,
      lines = "bot",
    }: { settings: MemorySettings; evidence: () => Promise<Evidence>; lines?: "bot" | "owner" },
  ) {
    const { ledger } = state;
    const owner = lines === "owner";
    let text = state.fileText;
    let changed = !state.existed;
    const created: MemoryEntry[] = [];
    const at = stamp();
    const legacy = new Set(
      (await readTombstones(path.join(bot.botDir, "memory", "tombstones.json")).catch(() => [])).map(lineKey),
    );
    const segments = memorySegments(text);
    const present = new Set(segments.flatMap((segment) => (segment.kind === "line" ? [segment.key] : [])));

    // 1. The ledger's side: what is missing from the file.
    const restore: MemoryEntry[] = [];
    for (const entry of ledger.entries) {
      if (!ownScope(entry) || entry.status !== "active" || present.has(lineKey(entry.text))) continue;
      if (!owner && isLocked(entry)) restore.push(entry);
      else {
        // The person took it out in their own editor: that is a "forget". The bot took out its own line: a tidy-up.
        entry.status = owner ? "forgotten" : "removed";
        if (owner) entry.forgottenAt = at;
        entry.updatedAt = at;
        changed = true;
      }
    }

    // 2. The file's side: lines no active entry has, and blocks never judged.
    const drop = new Set<string>();
    const fresh: string[] = [];
    const seen = new Set<string>();
    for (const line of memoryLines(state.fileText)) {
      if (seen.has(line.key)) continue;
      seen.add(line.key);
      if (byKey(ledger, line.key, ["active"])) continue;
      const waiting = byKey(ledger, line.key, ["pending", "forgotten", "declined"]);
      if (owner && waiting) {
        // They typed it again in their own editor: it is theirs now, the same as adding it.
        makeOwner(waiting, line.key, at);
        if (apart(bot.slug)) waiting.common = true;
        created.push(waiting);
        text = replaceLine(text, line.key, entryLine(waiting));
        changed = true;
        continue;
      }
      if (waiting || (!owner && legacy.has(line.key))) {
        drop.add(line.key);
        continue;
      }
      const gone = byKey(ledger, line.key, ["removed"]);
      if (gone && !owner) {
        gone.status = "active";
        gone.updatedAt = at;
        changed = true;
        continue;
      }
      fresh.push(line.key);
    }
    const knownBlocks = new Set(ledger.blocks);
    const freshBlocks = unique(
      segments.flatMap((segment) => (segment.kind === "block" && !knownBlocks.has(segment.key) ? [segment.key] : [])),
    );

    // A tick that puts back a line of the person's and finds a new line of the bot's is the bot rewording theirs: that waits.
    const rewords = restore.length > 0 && fresh.length > 0;
    const queued: string[] = [];
    if (owner) {
      for (const key of fresh) {
        const entry: MemoryEntry = {
          id: newId(),
          text: key,
          label: null,
          group: null,
          author: "owner",
          status: "active",
          source: { kind: "owner", label: "You", quoteAt: at },
          createdAt: at,
          updatedAt: at,
          ...(apart(bot.slug) ? { common: true as const } : {}), // the editor is over the common part's file
        };
        ledger.entries.push(entry);
        created.push(entry);
        text = replaceLine(text, key, entryLine(entry));
      }
      ledger.blocks.push(...freshBlocks);
    } else if (settings.mode === "off") {
      for (const key of [...fresh, ...freshBlocks]) drop.add(key);
    } else if (fresh.length || freshBlocks.length) {
      // The bot wrote the file itself, without the tool: the same judgement as the tool's, on the gateway's own evidence.
      const found = await judged(ledger, evidence);
      const ask = asks(settings, found);
      for (const key of fresh) {
        const wait = ask || rewords;
        if (wait) {
          drop.add(key);
          queued.push(key);
          if (ledger.entries.filter((candidate) => candidate.status === "pending").length >= MAX_PENDING) continue;
        }
        const entry = newEntry(key, null, null, found, at, wait ? "pending" : "active");
        if (wait && !ask) entry.source.why = "It came as a line of yours was rewritten.";
        else if (wait) entry.source.why ??= askedWhy(settings);
        ledger.entries.push(entry);
        created.push(entry);
      }
      // A heading, a comment or a fenced block isn't a memory to keep or decline: it stays if a line would, and goes if not.
      if (ask) for (const key of freshBlocks) drop.add(key);
      else if (!apart(bot.slug)) ledger.blocks.push(...freshBlocks); // or it is the owner's (`takeBlocks`)
      changed = true;
    }
    // The person's lines go back where the bot's rewordings of them were; any other at the end.
    restore.forEach((entry, index) => {
      const where = rewords ? queued[index] : undefined;
      text = where ? replaceLine(text, where, entryLine(entry)) : appendLine(text, entry);
    });
    text = dropLines(text, drop);
    changed = changed || created.length > 0 || restore.length > 0 || drop.size > 0 || freshBlocks.length > 0;
    if (changed) await persist(bot, state, { file: text, ledgerFirst: true });
    return { changed, created, restored: restore.length };
  }

  function newEntry(
    text: string,
    label: string | null,
    group: MemoryGroup | null,
    evidence: Evidence,
    at: string,
    status: "active" | "pending",
  ): MemoryEntry {
    return {
      id: newId(),
      text,
      label,
      group,
      author: "bot",
      status,
      source: sourceFromEvidence(evidence, at),
      createdAt: at,
      updatedAt: at,
      runId: evidence.runId,
    };
  }

  async function readShared(file: string): Promise<SharedFile | null> {
    try {
      const parsed = JSON.parse(
        await fs.readFile(path.join(dir, `${sharedNameOf(file)}.json`), "utf8"),
      ) as Partial<SharedFile>;
      return {
        version: 1,
        known: Array.isArray(parsed.known) ? parsed.known.filter((key) => typeof key === "string") : [],
        blocks: Array.isArray(parsed.blocks) ? parsed.blocks.filter((key) => typeof key === "string") : [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      // Unreadable: nothing in the shared file is known, so nothing unjudged reaches a session.
      return { version: 1, known: [], blocks: [] };
    }
  }
  async function writeShared(file: string, shared: SharedFile) {
    beforeWrite();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(path.join(dir, `${sharedNameOf(file)}.json`), `${JSON.stringify(shared, null, 2)}\n`, 0o600);
  }
  /** Every bot's facts for every bot that are saved in that file (a bot's goes in its organization's). */
  async function sharedFromBots(file: string): Promise<Set<string>> {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const keys = new Set<string>();
    for (const name of names) {
      const slug = name.replace(/\.json$/u, "");
      if (!name.endsWith(".json") || !SLUG.test(slug)) continue;
      if ((await sharedOf(slug).catch(() => null)) !== file) continue;
      const ledger = await readLedger(slug).catch(() => null);
      for (const entry of ledger?.entries ?? [])
        if (entry.scope === "shared" && entry.status === "active") keys.add(lineKey(entry.text));
    }
    return keys;
  }

  /** The shared files whose leftovers (`readMemory`) were looked at since the start: nothing else reads one in its turn until it is written. */
  const sharedRead = new Set<string>();
  async function judgeSharedText(file: string | null = sharedFile): Promise<Judge> {
    if (!file) return file === sharedFile ? (text) => text : () => "";
    if (!sharedRead.has(file)) {
      sharedRead.add(file);
      await oneWriter(file, () => readMemory({ file })).catch(() => sharedRead.delete(file));
    }
    const name = sharedNameOf(file);
    const registry = await exclusive(name, async () => {
      const found = await readShared(file);
      if (found) return found;
      const first = startShared(file, await readIfExists(file));
      await writeShared(file, first);
      return first;
    });
    const known = new Set([...registry.known, ...(await sharedFromBots(file))]);
    const blocks = new Set(registry.blocks);
    return (text) =>
      judgedText(text, (segment) => (segment.kind === "line" ? known.has(segment.key) : blocks.has(segment.key)));
  }

  return {
    /** The tab's read. Brings the ledger in step with the file first, so a line the bot wrote itself is there with a source. */
    review: (bot: LedgerBot, settings: MemorySettings, evidence: () => Promise<Evidence>) =>
      open(bot, async (state) => {
        const result = await reconcileOpen(bot, state, { settings, evidence });
        if (result.changed)
          for (const entry of result.created)
            onChange({ slug: bot.slug, action: entry.status === "pending" ? "pending" : "saved", entry });
        return review(state.ledger, settings);
      }),

    /** The watcher's tick: the file and the ledger agree again. */
    reconcile: (bot: LedgerBot, settings: MemorySettings, evidence: () => Promise<Evidence>) =>
      open(bot, async (state) => {
        const result = await reconcileOpen(bot, state, { settings, evidence });
        for (const entry of result.created)
          onChange({ slug: bot.slug, action: entry.status === "pending" ? "pending" : "saved", entry });
        if (result.restored) onChange({ slug: bot.slug, action: "synced" });
        return result;
      }),

    /**
     * A save from the Memory tab's own editor, run by the caller inside the file's turn, right after the file was written (the
     * caller holds the turn: a tick waiting for it would otherwise judge the person's new line as the bot's). The new lines of `written`,
     * what they saved, are theirs; one that is only in the file came from the bot meanwhile, and waits for the next tick.
     */
    adoptLocked: async (bot: LedgerBot, settings: MemorySettings, written?: string) => {
      const state = await load(bot, written);
      const result = await reconcileOpen(bot, state, {
        settings,
        evidence: async () => UNREADABLE,
        lines: "owner",
      });
      for (const entry of result.created) onChange({ slug: bot.slug, action: "added", entry });
      return result;
    },

    /**
     * A save of the shared file from the Memory tab, inside the shared file's turn. Only what the person added or changed against
     * the text the editor loaded (`before`) becomes theirs; a line a bot wrote straight into the file and that the person left as it
     * was stays unjudged, so saving another line can't carry it into every bot's memory.
     */
    adoptSharedLocked: (text: string, before: string, file: string | null = sharedFile) =>
      exclusive(file ? sharedNameOf(file) : SHARED_NAME, async () => {
        if (!file) return;
        const registry = (await readShared(file)) ?? startShared(file, before);
        const had = {
          lines: new Set(memoryLines(before).map((line) => line.key)),
          blocks: new Set(memoryBlocks(before)),
        };
        const known = new Set(registry.known);
        const blocks = new Set(registry.blocks);
        await writeShared(file, {
          version: 1,
          known: unique(memoryLines(text).map((line) => line.key)).filter(
            (key) => known.has(key) || !had.lines.has(key),
          ),
          blocks: unique(memoryBlocks(text)).filter((key) => blocks.has(key) || !had.blocks.has(key)),
        });
      }),

    /** The lines of the shared file no one judged yet, for the editor's "not checked yet" marker. */
    sharedUnjudged: async (text: string, file: string | null = sharedFile): Promise<string[]> => {
      const judge = await judgeSharedText(file);
      const kept = new Set(memoryLines(judge(text)).map((line) => line.key));
      return unique(memoryLines(text).map((line) => line.key)).filter((key) => !kept.has(key));
    },

    /** What a bot's `memory_remember` does: the only way a bot adds to its memory that doesn't go around the gateway. */
    remember: (
      bot: LedgerBot,
      input: { text: unknown; label?: unknown; value?: unknown; group?: unknown; everyBot?: unknown },
      {
        settings,
        evidence,
        ask: askFirst = null,
        common = false,
      }: {
        settings: MemorySettings;
        evidence: () => Promise<Evidence>;
        /** Why it waits for a yes whatever the settings and the evidence say. */
        ask?: string | null;
        /** It is for everybody (`MemoryEntry.common`). */
        common?: boolean;
      },
    ): Promise<RememberResult> =>
      open(bot, async (state): Promise<RememberResult> => {
        const { ledger } = state;
        if (settings.mode === "off")
          return {
            result: "off",
            message: "Memory is turned off for you. Don't save anything new; keep using what you know.",
          };
        const text = cleanMemoryText(input.text);
        if (!text) return { result: "refused", message: "text is required: one short fact, in your own words." };
        if (text.length > MEMORY_TEXT_MAX)
          return { result: "refused", message: `Keep it under ${MEMORY_TEXT_MAX} characters: one fact per memory.` };
        const error = memoryTextError(text);
        if (error) return { result: "refused", message: `${error} Nothing was saved.` };
        const everyBot = input.everyBot === true;
        if (everyBot && !(await sharedOf(bot.slug)))
          return { result: "refused", message: "There is no shared memory here. Save it for yourself instead." };
        const same = byFact(ledger, text, ["active", "pending", "forgotten", "declined"]);
        if (same?.status === "active")
          return {
            result: "duplicate",
            entry: same,
            message: isLocked(same)
              ? "The user wrote this themselves. It is already remembered, and you can't change it."
              : "Already remembered.",
          };
        if (same?.status === "pending")
          return { result: "duplicate", entry: same, message: "Already waiting for the user's yes." };
        if (same)
          return {
            result: "refused",
            message: "The user removed this earlier. Don't save it again unless they ask you to.",
          };
        if (ledger.entries.filter((entry) => entry.status === "pending").length >= MAX_PENDING)
          return {
            result: "refused",
            message: "Too many memories are waiting for the user's yes. Wait for them to answer before proposing more.",
          };
        const label = cleanMemoryText(input.label).slice(0, MEMORY_LABEL_MAX) || null;
        const group = MEMORY_GROUPS.includes(input.group as MemoryGroup) ? (input.group as MemoryGroup) : null;
        // The source is never the bot's to say: the gateway reads the turns. A turn it can't read is asked about.
        const found = await judged(ledger, evidence);
        const outside = found.outside.length > 0;
        const ask = askFirst !== null || asks(settings, found);
        const entry = newEntry(text, label, group, found, stamp(), ask ? "pending" : "active");
        if (ask) entry.source.why ??= askFirst ?? askedWhy(settings);
        if (everyBot) entry.scope = "shared";
        if (common) entry.common = true;
        const value = label ? cleanMemoryText(input.value).slice(0, MEMORY_LABEL_MAX * 2) : "";
        if (value) entry.value = value;
        ledger.entries.push(entry);
        await persist(bot, state, ask ? {} : placed(entry, (before) => appendLine(before, entry), state.fileText));
        onChange({ slug: bot.slug, action: ask ? "pending" : "saved", entry });
        return ask
          ? {
              result: "pending",
              entry,
              message: outside
                ? "This came from outside content, so it waits for the user's yes before it is saved. Carry on; don't save it again."
                : "It waits for the user's yes before it is saved. Carry on; don't save it again.",
            }
          : { result: "saved", entry, message: "Saved." };
      }),

    /** The person adds a memory themselves: it is theirs, so it is locked. */
    add: (
      bot: LedgerBot,
      input: { text: unknown; label?: unknown; group?: unknown },
      { common = false }: { common?: boolean } = {},
    ): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const text = cleanMemoryText(input.text);
        if (!text) return fail("invalid", "Write something to remember.");
        if (text.length > MEMORY_TEXT_MAX) return fail("invalid", `Keep it under ${MEMORY_TEXT_MAX} characters.`);
        const refused = refusedText(text);
        if (refused) return refused;
        const key = lineKey(text);
        const same = byFact(state.ledger, text, ["active"]) ?? byFact(state.ledger, text, ["pending"]);
        if (same?.status === "active") return fail("state", "That is already remembered.", same);
        const at = stamp();
        // Something waiting, forgotten or taken out by the bot with the same words becomes theirs: they have just said it.
        const old = same ?? byFact(state.ledger, text, ["forgotten", "declined", "removed"]);
        const oldKey = old ? lineKey(old.text) : key;
        const heard = old?.heard;
        const entry: MemoryEntry = old ?? {
          id: newId(),
          text,
          label: null,
          group: null,
          author: "owner",
          status: "active",
          source: { kind: "owner", label: "You", quoteAt: at },
          createdAt: at,
          updatedAt: at,
        };
        makeOwner(entry, text, at);
        corrected(state.ledger, oldKey, key, at, heard);
        answered(state.ledger, entry, at);
        if (common) entry.common = true;
        const label = cleanMemoryText(input.label).slice(0, MEMORY_LABEL_MAX);
        if (label) entry.label = label;
        if (MEMORY_GROUPS.includes(input.group as MemoryGroup)) entry.group = input.group as MemoryGroup;
        if (!old) state.ledger.entries.push(entry);
        await persist(bot, state, { file: appendLine(dropLines(state.fileText, new Set([key, oldKey])), entry) });
        onChange({ slug: bot.slug, action: "added", entry });
        return { ok: true, entry };
      }),

    /** "Keep": a waiting memory is saved. It stays the bot's, with the outside source it came from. */
    keep: (bot: LedgerBot, id: string): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry) return fail("not-found", "That memory isn't here any more.");
        if (entry.status === "active") return { ok: true, entry };
        if (entry.status !== "pending") return fail("state", "That memory isn't waiting.", entry);
        const at = stamp();
        entry.status = "active";
        entry.createdAt = at;
        entry.updatedAt = at;
        const key = new Set([lineKey(entry.text)]);
        await persist(
          bot,
          state,
          placed(entry, (before) => appendLine(dropLines(before, key), entry), state.fileText),
        );
        onChange({ slug: bot.slug, action: "kept", entry });
        return { ok: true, entry };
      }),

    /** "Don't keep": the same words are not asked about again. */
    decline: (bot: LedgerBot, id: string): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry) return fail("not-found", "That memory isn't here any more.");
        if (entry.status === "declined") return { ok: true, entry };
        if (entry.status !== "pending") return fail("state", "That memory isn't waiting.", entry);
        entry.status = "declined";
        entry.forgottenAt = entry.updatedAt = stamp();
        await persist(bot, state);
        onChange({ slug: bot.slug, action: "declined", entry });
        return { ok: true, entry };
      }),

    /** "Undo" on a row: forgotten, gone from the file, and not saved again by the bot. The person's own lines too: it is their call. */
    forget: (bot: LedgerBot, id: string): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry) return fail("not-found", "That memory isn't here any more.");
        if (entry.status === "forgotten") return { ok: true, entry };
        if (entry.status !== "active") return fail("state", "That memory isn't saved.", entry);
        entry.status = "forgotten";
        entry.forgottenAt = entry.updatedAt = stamp();
        const key = new Set([lineKey(entry.text)]);
        await persist(
          bot,
          state,
          placed(entry, (before) => dropLines(before, key), state.fileText),
        );
        onChange({ slug: bot.slug, action: "forgotten", entry });
        return { ok: true, entry };
      }),

    /** "Redo": the line comes back as it was, with the same author. */
    restore: (bot: LedgerBot, id: string): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry) return fail("not-found", "That memory isn't here any more.");
        if (entry.status === "active") return { ok: true, entry };
        if (entry.status !== "forgotten") return fail("state", "That memory wasn't forgotten.", entry);
        const clash = byKey(state.ledger, lineKey(entry.text), ["active"]);
        if (clash) return fail("state", "That is already remembered.", clash);
        entry.status = "active";
        entry.forgottenAt = null;
        entry.updatedAt = stamp();
        await persist(
          bot,
          state,
          placed(entry, (before) => appendLine(before, entry), state.fileText),
        );
        onChange({ slug: bot.slug, action: "restored", entry });
        return { ok: true, entry };
      }),

    /** Edit in place: what comes out is the person's, so it is locked. A change made elsewhere since the tab loaded is not overwritten. */
    // (#180) `asStored` puts a secret the page was shown as a mark back as the value this memory holds, read in the same turn as the write.
    edit: (
      bot: LedgerBot,
      id: string,
      input: { text: unknown; expectedUpdatedAt?: unknown },
      { asStored = (text) => text }: { asStored?: (text: unknown, stored: string) => unknown } = {},
    ): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry || (entry.status !== "active" && entry.status !== "pending"))
          return fail("not-found", "That memory isn't here any more.");
        if (typeof input.expectedUpdatedAt === "string" && input.expectedUpdatedAt !== entry.updatedAt)
          return fail("changed", "This changed on another device.", entry);
        const text = cleanMemoryText(asStored(input.text, entry.text));
        if (!text) return fail("invalid", "Write something to remember.");
        if (text.length > MEMORY_TEXT_MAX) return fail("invalid", `Keep it under ${MEMORY_TEXT_MAX} characters.`);
        const refused = refusedText(text, entry.text);
        if (refused) return refused;
        const clash = byKey(state.ledger, lineKey(text), ["active"]);
        if (clash && clash.id !== entry.id) return fail("state", "That is already remembered.", clash);
        const oldKey = lineKey(entry.text);
        const at = stamp();
        const wasWaiting = entry.status === "pending";
        const shared = entry.scope === "shared";
        if (entry.author !== "owner") entry.from = entry.source;
        entry.text = text;
        entry.author = "owner";
        entry.status = "active";
        entry.source = { kind: "owner", label: "You", quoteAt: at };
        entry.updatedAt = at;
        if (wasWaiting) entry.createdAt = at;
        if (!shared) {
          corrected(state.ledger, oldKey, lineKey(text), at, entry.heard);
          answered(state.ledger, entry, at);
        }
        await persist(
          bot,
          state,
          shared
            ? { shared: (before) => replaceLine(before, oldKey, entryLine(entry)) }
            : { file: replaceLine(state.fileText, oldKey, entryLine(entry)) },
        );
        onChange({ slug: bot.slug, action: "edited", entry });
        return { ok: true, entry };
      }),

    /**
     * Another computer's memory of the bot (memory-sync-lines.mts): `theirs`, its file, and what it says of each line. The later word on a
     * line holds, with the hour it has. What was taken out there goes, but a line of the person's isn't the bot's to take out. What is saved
     * there and isn't here waits for a yes, without ever being in the file; a line that was saved here until another computer took it out
     * needs none. Whether anything changed; null when there is no ledger yet.
     */
    join: (bot: LedgerBot, theirs: string, said: MemoryMarks, { takes }: { takes: boolean }) =>
      open(bot, async (state): Promise<boolean | null> => {
        if (state.first) return null;
        const { ledger } = state;
        const { marks } = ledger;
        const own = new Map<string, MemoryEntry[]>();
        for (const entry of ledger.entries.filter(ownScope)) {
          const hash = markOf(lineKey(entry.text));
          own.set(hash, [...(own.get(hash) ?? []), entry]);
        }
        let changed = !state.existed;
        const mark = (hash: string, is: 1 | 0 | -1, at: number) => {
          marks[hash] = [is, at];
          changed = true;
        };
        const drop = new Set<string>();
        const without = new Set<MemoryEntry>();
        /** Saved there, later than anything known here. */
        const more = new Set<string>();
        for (const [hash, [is, at]] of Object.entries(said)) {
          const entries = own.get(hash) ?? [];
          const here = marks[hash]?.[1] ?? -1;
          const saved = entries.find(({ status }) => status === "active");
          const waits = entries.find(({ status }) => status === "pending");
          if (is === 1) {
            if (saved) {
              if (at > here) mark(hash, 1, at);
            } else if (waits) {
              if (at <= (waits.heard ?? -1)) continue;
              waits.heard = at;
              changed = true;
            } else if (at >= here) more.add(hash);
          } else if (at > here) {
            if (saved && is === 0 && isLocked(saved))
              mark(hash, 1, at); // of two at the same hour, saved holds
            else {
              // What a person said no to here stays that, though a bot took it out elsewhere since.
              const no = entries.some(({ status }) => status === "forgotten" || status === "declined");
              mark(hash, no ? -1 : is, at);
              if (saved) {
                const when = new Date(at).toISOString();
                Object.assign(saved, { status: is === 0 ? "removed" : "forgotten", updatedAt: when, takenOut: at });
                if (is === -1) saved.forgottenAt = when;
                drop.add(lineKey(saved.text));
              } else if (waits?.source.elsewhere && at > (waits.heard ?? -1)) without.add(waits);
            }
          }
        }
        ledger.entries = ledger.entries.filter((entry) => !without.has(entry));
        const created: MemoryEntry[] = [];
        const back: { entry: MemoryEntry; hash: string }[] = [];
        let room = MAX_PENDING - ledger.entries.filter(({ status }) => status === "pending").length;
        for (const { key } of more.size ? memoryLines(theirs) : []) {
          const hash = markOf(key);
          if (!more.delete(hash)) continue;
          const at = said[hash]![1];
          const was = own
            .get(hash)
            ?.find((entry) => entry.takenOut !== undefined && entry.takenOut === marks[hash]?.[1]);
          if (was) {
            back.push({ entry: was, hash });
            continue;
          }
          // The same fact in other words is known here already, or somebody said no to it since.
          if (byFact(ledger, key, ["active", "pending"])) continue;
          const no = byFact(ledger, key, ["forgotten", "declined"]);
          if (no && (marks[markOf(lineKey(no.text))]?.[1] ?? 0) > at) continue;
          if (!takes || room <= 0 || key.length > MEMORY_TEXT_MAX * 2) continue;
          room -= 1;
          ledger.entries = ledger.entries.filter((entry) =>
            entry.status !== "forgotten" && entry.status !== "declined" ? true : !own.get(hash)?.includes(entry),
          );
          const entry = newEntry(key, null, null, UNREADABLE, stamp(), "pending");
          entry.source = { ...entry.source, why: "It came from another of your computers.", elsewhere: true };
          entry.heard = at;
          ledger.entries.push(entry);
          created.push(entry);
          changed = true;
        }
        // The ledger first for what goes, and the file first for what comes back: stopped in between, no line that is saved is lost.
        if (changed) await persist(bot, state, { file: dropLines(state.fileText, drop), ledgerFirst: true });
        if (back.length) {
          const written = changed ? await load(bot) : state;
          let text = written.fileText;
          for (const { entry, hash } of back) {
            const one = find(written.ledger, entry.id);
            if (!one) continue;
            Object.assign(one, { status: "active", updatedAt: stamp(), forgottenAt: null });
            delete one.takenOut;
            written.ledger.marks[hash] = [1, said[hash]![1]];
            if (!memoryLines(text).some(({ key }) => key === lineKey(one.text))) text = appendLine(text, one);
          }
          await persist(bot, written, { file: text });
        }
        for (const entry of created) onChange({ slug: bot.slug, action: "pending", entry });
        if (drop.size || back.length || without.size) onChange({ slug: bot.slug, action: "synced" });
        return changed || back.length > 0;
      }),
    /**
     * The bot's file has just come whole from another computer. The first one is what the bot knows, with the hours its marks say. In any
     * other, a line that isn't known here waits for a yes, whichever conversation was open.
     */
    arrived: (bot: LedgerBot, said: MemoryMarks | null, settings: MemorySettings) =>
      open(bot, async (state) => {
        if (state.first) {
          if (!said) return; // from a Kinbot that says none: the first look takes it
          Object.assign(state.ledger.marks, said);
          await persist(bot, state);
          return;
        }
        const { created } = await reconcileOpen(bot, state, {
          settings,
          evidence: async () => UNREADABLE,
        });
        for (const entry of created) onChange({ slug: bot.slug, action: "pending", entry });
      }),

    /** Has a ledger for the bot from now on: what its file and its notes hold is taken as it is, as the first look at them does. */
    begin: (bot: LedgerBot) =>
      open(bot, async (state) => {
        if (!state.existed) await persist(bot, state);
      }),

    /**
     * Puts entries of the bot's other memory in this one as they are (`own-memory.mts`), with their lines, and the blocks said. What this
     * one holds already stays: the same entry, or the same words saved. The same words forgotten here give way to words that are saved.
     */
    give: (
      bot: LedgerBot,
      entries: readonly MemoryEntry[],
      { blocks = [], notes = [] }: { blocks?: readonly string[]; notes?: readonly string[] } = {},
    ) =>
      open(bot, async (state) => {
        const { ledger } = state;
        let text = state.fileText;
        let shared: string[] = [];
        for (const entry of entries) {
          if (find(ledger, entry.id)) continue;
          const key = lineKey(entry.text);
          if (byKey(ledger, key, entry.status === "active" ? ["active"] : ["active", entry.status])) continue;
          if (entry.status === "active")
            ledger.entries = ledger.entries.filter((one) => lineKey(one.text) !== key || one.scope === "shared");
          ledger.entries.push(structuredClone(entry));
          if (entry.status !== "active") continue;
          if (!ownScope(entry)) shared = [...shared, entryLine(entry)];
          else if (!memoryLines(text).some((line) => line.key === key)) text = appendLine(text, entry);
        }
        ledger.blocks.push(...blocks);
        ledger.notes.push(...notes);
        await persist(bot, state, {
          file: text,
          ...(shared.length
            ? { shared: (before) => shared.reduce((said, line) => `${withNewline(said)}${line}\n`, before) }
            : {}),
        });
      }),

    /** Takes entries out, with their lines, as if they had never been here: the other memory has them by now. */
    take: (bot: LedgerBot, ids: ReadonlySet<string>) =>
      open(bot, async (state) => {
        const gone = state.ledger.entries.filter((entry) => ids.has(entry.id));
        if (!gone.length) return;
        state.ledger.entries = state.ledger.entries.filter((entry) => !ids.has(entry.id));
        const kept = new Set(state.ledger.entries.filter(ownScope).map((entry) => lineKey(entry.text)));
        const lines = gone.filter(ownScope).map((entry) => lineKey(entry.text));
        await persist(bot, state, {
          file: dropLines(state.fileText, new Set(lines.filter((key) => !kept.has(key)))),
          soon: true,
        });
      }),

    /** The memory is one again: nothing of it is said to be for everybody, so the next split looks at each line anew. */
    unmark: (bot: LedgerBot) =>
      open(bot, async (state) => {
        const marked = state.ledger.entries.filter((entry) => entry.common);
        if (!marked.length) return;
        for (const entry of marked) delete entry.common;
        await persist(bot, state);
      }),

    /** The bot takes out a line of its own (`memory_remember` with `instead`), as when it edits its file. */
    drop: (bot: LedgerBot, id: string) =>
      open(bot, async (state) => {
        const entry = find(state.ledger, id);
        if (!entry || entry.status !== "active" || !ownScope(entry) || isLocked(entry)) return false;
        entry.status = "removed";
        entry.updatedAt = stamp();
        await persist(bot, state, { file: dropLines(state.fileText, new Set([lineKey(entry.text)])) });
        onChange({ slug: bot.slug, action: "synced" });
        return true;
      }),

    /** Takes out of the file the blocks nobody judged, once `keep` has their text. */
    takeBlocks: (bot: LedgerBot, keep: (text: string) => Promise<void>) =>
      open(bot, async (state) => {
        const known = new Set(state.ledger.blocks);
        const strange = memoryBlocks(state.fileText).filter((key) => !known.has(key));
        if (!strange.length) return;
        await keep(judgedText(state.fileText, ({ kind, key }) => kind === "block" && !known.has(key)).trim());
        await persist(bot, state, { file: dropLines(state.fileText, new Set(strange)), soon: true });
      }),
    /** Puts the blocks of `text` in the file, each once. */
    addBlocks: (bot: LedgerBot, text: string) =>
      open(bot, async (state) => {
        const had = new Set(memoryBlocks(state.fileText));
        const fresh = judgedText(text, ({ kind, key }) => kind === "block" && !had.has(key)).trim();
        if (!fresh) return;
        state.ledger.blocks.push(...memoryBlocks(fresh));
        await persist(bot, state, { file: `${withNewline(state.fileText)}\n${fresh}\n` });
      }),

    /**
     * The split of a bot's memory (`own-memory.mts`): `leave` go, with their lines and the `blocks` said, and `stay` are for everybody. What
     * came after the copy those are from is neither: it stays as it is, for `sweep` to find.
     */
    keepOnly: (
      bot: LedgerBot,
      { stay, leave, blocks }: { stay: ReadonlySet<string>; leave: ReadonlySet<string>; blocks: readonly string[] },
      heading: string | null,
    ) =>
      open(bot, async (state) => {
        const { ledger } = state;
        const leaves = ledger.entries.filter(
          (entry) => (ownScope(entry) || entry.status !== "active") && leave.has(entry.id),
        );
        ledger.entries = ledger.entries.filter((entry) => !leaves.includes(entry));
        for (const entry of ledger.entries) if (ownScope(entry) && stay.has(entry.id)) entry.common = true;
        const kept = new Set(ledger.entries.filter(ownScope).map((entry) => lineKey(entry.text)));
        // What nobody judged yet stays in the file, for the next tick to take: this knows nothing of it.
        const drop = new Set(leaves.map((entry) => lineKey(entry.text)).filter((key) => !kept.has(key)));
        for (const key of blocks) if (key !== heading) drop.add(key);
        ledger.blocks = ledger.blocks.filter((key) => key === heading);
        ledger.notes = [];
        await persist(bot, state, { file: dropLines(state.fileText, drop), soon: true });
      }),

    /** Writes a whole memory, over what was there. */
    fill: (
      bot: LedgerBot,
      {
        fileText,
        entries,
        blocks,
        notes,
        threads,
      }: { fileText: string } & Omit<LedgerFile, "version" | "revision" | "marks">,
    ) =>
      open(bot, async (state) => {
        Object.assign(state.ledger, structuredClone({ entries, blocks, notes, threads }));
        await persist(bot, state, { file: fileText });
      }),

    /** Whether an entry is a fact for every bot, kept in the organization's shared memory. */
    isShared: async (bot: LedgerBot, id: string): Promise<boolean> => {
      const ledger = await readLedger(bot.slug);
      return Boolean(ledger?.entries.find((entry) => entry.id === id)?.scope === "shared");
    },

    /** What a chat's turn saved and what it left waiting, for the chips under the answer. */
    forRun: async (bot: LedgerBot, threadId: string, runId: string | null): Promise<MemoryEntry[]> => {
      const ledger = await readLedger(bot.slug);
      if (!ledger) return [];
      return ledger.entries.filter(
        (entry) =>
          (entry.status === "active" || entry.status === "pending") &&
          entry.author === "bot" &&
          entry.source.threadId === threadId &&
          (runId === null || entry.runId === runId),
      );
    },

    /**
     * What a session (and the search copy) may read of the bot's files: `main` keeps the lines its ledger holds as saved and the
     * blocks it judged; `note` keeps what was ever saved, a line the bot moved into a note included. Null while there is no ledger
     * yet: the first tick takes the whole file as it is, so that is what may be read.
     */
    judge: async (
      bot: LedgerBot,
      /** `whole`: also what isn't said to be common, for the owner while the parts wait to be made. */
      { whole = false }: { whole?: boolean } = {},
    ): Promise<{ main: Judge; note: Judge } | null> => {
      const ledger = await readLedger(bot.slug);
      if (!ledger) return null;
      const two = !whole && apart(bot.slug);
      const entries = two ? ledger.entries.filter((entry) => entry.common) : ledger.entries;
      const blocks = new Set(ledger.blocks ?? memoryBlocks(await readIfExists(memoryFilePath(bot.botDir, "", "bot"))));
      const keys = (statuses: MemoryEntry["status"][]) =>
        new Set(
          entries
            .filter((entry) => ownScope(entry) && statuses.includes(entry.status))
            .map((entry) => lineKey(entry.text)),
        );
      const saved = keys(["active"]);
      const ever = keys(["active", "removed"]);
      const by =
        (lines: Set<string>, alsoKnown: ReadonlySet<string> = new Set()): Judge =>
        (text) =>
          judgedText(
            text,
            (segment) =>
              alsoKnown.has(segment.key) ||
              (segment.kind === "line" ? lines.has(segment.key) : blocks.has(segment.key)),
          );
      // A note is read as it was before reviews; past that, only what was a saved memory (a tidy-up moves lines word for word).
      const earlierNotes = new Set(two ? [] : (ledger.notes ?? (await notesAsTheyAre(bot.botDir))));
      return { main: by(saved), note: by(ever, earlierNotes) };
    },

    /**
     * What a session may read of the shared memory file: what was there before reviews, what the person saved in the Memory tab,
     * and the facts for every bot that a bot saved through `memory_remember` and its ledger holds. A line a bot wrote straight into
     * the file is not read until the person saves the file (or the bot saves it with the tool).
     */
    judgeShared: (file: string | null = sharedFile) => judgeSharedText(file),
    /** `judgeShared` for the file of a bot's organization (none: nothing of it is read). */
    judgeSharedFor: async (slug: string) => judgeSharedText(await sharedOf(slug).catch(() => null)),

    /**
     * The conversations each saved line came from, by its key; null for one that came from none the ledger can name (the person's own
     * words, what was there before reviews, a yes given in a private chat).
     */
    origins: async (bot: LedgerBot): Promise<Map<string, (string | null)[]>> => {
      const found = new Map<string, (string | null)[]>();
      for (const entry of (await readLedger(bot.slug))?.entries ?? []) {
        if (entry.status !== "active" && entry.status !== "removed") continue;
        const key = lineKey(entry.text);
        found.set(key, [...(found.get(key) ?? []), entry.source.threadId ?? null]);
      }
      return found;
    },

    /**
     * Where each line a bot can read came from (skill-offer-memory.mts): its own ledger's, those moved to a note included, and what any
     * bot saved for every bot. A line that isn't here has no origin anybody kept.
     */
    async sources(bot: LedgerBot) {
      const own = await readLedger(bot.slug);
      const names = (await fs.readdir(dir).catch(() => [] as string[]))
        .filter((name) => name.endsWith(".json") && !name.startsWith(SHARED_NAME))
        .map((name) => name.slice(0, -".json".length))
        .filter((slug) => slug !== bot.slug);
      const shared = await sharedOf(bot.slug).catch(() => null);
      const others = await Promise.all(
        names.map(async (slug) =>
          shared && (await sharedOf(slug).catch(() => null)) === shared ? readLedger(slug).catch(() => null) : null,
        ),
      );
      return {
        lines: [
          ...(own?.entries ?? []).filter(wasSaved),
          ...others.flatMap((ledger) => (ledger?.entries ?? []).filter((entry) => wasSaved(entry) && !ownScope(entry))),
        ].map(({ text, author, source, status }) => ({ text, author, source, active: status === "active" })),
        blocks: new Set(own?.blocks ?? []),
      };
    },

    /** Everything the ledger holds for a bot, for tests and the doctor. */
    snapshot: async (bot: LedgerBot) =>
      (await readLedger(bot.slug)) ?? {
        version: 1 as const,
        revision: 0,
        entries: [] as MemoryEntry[],
        blocks: [],
        notes: [],
        threads: {},
        marks: {},
      },

    forgetBot: async (slug: string) => {
      await exclusive(slug, async () => {
        beforeWrite();
        await fs.rm(fileOf(slug), { force: true });
      });
    },
  };
}

export type MemoryLedger = ReturnType<typeof createMemoryLedger>;
export type { MemorySource };
