// fork: the review ledger behind "What Atlas knows about you" (issue #66, step 2 of #112). One JSON file per bot in the keys' folder
// (`<keys>/memory-ledger/<slug>.json`): what the bot remembers, where each memory came from, who wrote it and whether it waits for
// a yes. That folder is the one place no bot writes (the isolation wrapper hides it whole), so a bot can't unlock a line, change a
// source or approve its own memory. The bot's Markdown file (`memory/MEMORY.md`) stays what a fresh session reads: the ledger keeps
// it in step, one line per active memory, and is the only thing that decides what a line is.
//
// Three rules live here, in code and not in the bot's instructions:
//   1. What the person wrote is locked. A save, a cleanup or a hand-edit of the file that drops or rewords such a line is undone on the
//      next reconcile, and `remember` has no way to change a line at all.
//   2. Outside content, an unreadable turn and "Ask me first" put a memory in the queue instead of the file; "Off" saves nothing.
//   3. Every memory has a source the gateway worked out itself (fork-memory-evidence.mts); the bot's words about it are not read.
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
} from "../shared/fork-memory-review.mts";
import { replaceFile, writeInside } from "./fork-safe-write.mts";
import { type Evidence, sourceFromEvidence } from "./fork-memory-evidence.mts";
import { memoryFilePath, memoryTextError, oneWriter, readIfExists, readTombstones } from "./memory.mts";

export type LedgerBot = { slug: string; botDir: string };

type LedgerFile = { version: 1; revision: number; entries: MemoryEntry[] };

/** What `remember` answers the bot with: always one plain sentence it can pass on. */
export type RememberResult =
  | { result: "saved"; entry: MemoryEntry; message: string }
  | { result: "pending"; entry: MemoryEntry; message: string }
  | { result: "duplicate" | "off" | "refused"; entry?: MemoryEntry; message: string };

export type LedgerFailure = {
  ok: false;
  code: "not-found" | "changed" | "invalid" | "state";
  message: string;
  entry?: MemoryEntry;
};
export type LedgerOk = { ok: true; entry: MemoryEntry };
export type LedgerResult = LedgerOk | LedgerFailure;

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;
const KEEP_GONE = 200;

const isCandidate = (line: string) => {
  const trimmed = line.trim();
  return (
    trimmed !== "" &&
    !trimmed.startsWith("#") &&
    !/^<!--.*-->$/u.test(trimmed) &&
    !/^(?:-{3,}|\*{3,}|_{3,})$/u.test(trimmed)
  );
};

/** Indexes of the lines of a memory file that are memories: not headings, comments, rules or the inside of a code fence. */
export function memoryLines(file: string): { at: number; key: string }[] {
  const lines = file.replace(/\r\n?/gu, "\n").split("\n");
  const found: { at: number; key: string }[] = [];
  let fenced = false;
  lines.forEach((line, at) => {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced || !isCandidate(line)) return;
    const key = lineKey(line);
    if (key) found.push({ at, key });
  });
  return found;
}

const withNewline = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

/** `file` with these lines (by key) gone. */
export function dropLines(file: string, keys: ReadonlySet<string>): string {
  if (!keys.size) return file;
  const lines = file.replace(/\r\n?/gu, "\n").split("\n");
  const drop = new Set(
    memoryLines(file)
      .filter((line) => keys.has(line.key))
      .map((line) => line.at),
  );
  return lines.filter((_, at) => !drop.has(at)).join("\n");
}

/** `file` with `entry`'s line added at the end. */
export const appendLine = (file: string, entry: Pick<MemoryEntry, "text" | "author">) =>
  `${withNewline(file)}${entryLine(entry)}\n`;

/** `file` with the line of `key` replaced by `next`, or `next` at the end when no line has that key. */
export function replaceLine(file: string, key: string, next: string): string {
  const lines = file.replace(/\r\n?/gu, "\n").split("\n");
  const at = memoryLines(file).find((line) => line.key === key)?.at;
  if (at === undefined) return `${withNewline(file)}${next}\n`;
  lines[at] = next;
  return lines.join("\n");
}

const clean = (entries: MemoryEntry[]): MemoryEntry[] => {
  const live = entries.filter((entry) => entry.status === "active" || entry.status === "pending");
  const gone = entries
    .filter((entry) => entry.status !== "active" && entry.status !== "pending")
    .sort((a, b) => (b.forgottenAt ?? b.updatedAt).localeCompare(a.forgottenAt ?? a.updatedAt))
    .slice(0, KEEP_GONE);
  return [...live, ...gone];
};

export function createMemoryLedger({
  dir,
  now = () => new Date(),
  newId = () => `mem_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
  beforeWrite = () => {},
  onChange = () => {},
}: {
  dir: string;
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
}) {
  const chains = new Map<string, Promise<unknown>>();
  /** One job at a time per bot, so two saves never read the same ledger and drop each other's change. */
  const exclusive = <T,>(slug: string, job: () => Promise<T>): Promise<T> => {
    const next = (chains.get(slug) ?? Promise.resolve()).then(job);
    const settled = next.catch(() => {});
    chains.set(slug, settled);
    void settled.then(() => {
      if (chains.get(slug) === settled) chains.delete(slug);
    });
    return next;
  };
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw new Error("That isn't a bot's name.");
    return path.join(dir, `${slug}.json`);
  };
  const stamp = () => now().toISOString();

  async function readLedger(slug: string): Promise<LedgerFile | null> {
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
    const found = parsed as Partial<LedgerFile> | null;
    if (!found || found.version !== 1 || !Array.isArray(found.entries))
      throw new Error(`Kinbot couldn't read ${slug}'s memory ledger: it isn't one.`);
    return {
      version: 1,
      revision: Number(found.revision) || 0,
      entries: found.entries.filter(
        (entry): entry is MemoryEntry => !!entry && typeof entry.id === "string" && typeof entry.text === "string",
      ),
    };
  }
  async function writeLedger(slug: string, ledger: LedgerFile) {
    beforeWrite();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    ledger.revision += 1;
    ledger.entries = clean(ledger.entries);
    await replaceFile(fileOf(slug), `${JSON.stringify(ledger, null, 2)}\n`, 0o600);
  }
  /** The ledger and the bot's file, read together under the file's own turn. */
  async function open<T>(
    bot: LedgerBot,
    work: (state: { ledger: LedgerFile; file: string; fileText: string; existed: boolean }) => Promise<T>,
  ): Promise<T> {
    const file = memoryFilePath(bot.botDir, "", "bot");
    return exclusive(bot.slug, () =>
      oneWriter(file, async () => {
        const existing = await readLedger(bot.slug);
        const fileText = await readIfExists(file);
        const ledger = existing ?? {
          version: 1 as const,
          revision: 0,
          entries: importFile(fileText, stamp(), await modified(file)),
        };
        return work({ ledger, file, fileText, existed: Boolean(existing) });
      }),
    );
  }
  const modified = async (file: string) =>
    await fs
      .stat(file)
      .then((stat) => stat.mtime.toISOString())
      .catch(() => stamp());
  const saveFile = async (bot: LedgerBot, file: string, before: string, after: string) => {
    if (after === before) return;
    await writeInside(bot.botDir, file, withNewline(after));
  };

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

  const byKey = (ledger: LedgerFile, key: string, statuses?: MemoryEntry["status"][]) =>
    ledger.entries.find((entry) => lineKey(entry.text) === key && (!statuses || statuses.includes(entry.status)));
  /** The same fact in other capitals, accents or spacing: what "already remembered" means. */
  const byFact = (ledger: LedgerFile, text: string, statuses: MemoryEntry["status"][]) => {
    const wanted = foldText(lineKey(text));
    return ledger.entries.find((entry) => statuses.includes(entry.status) && foldText(lineKey(entry.text)) === wanted);
  };
  const find = (ledger: LedgerFile, id: string) => ledger.entries.find((entry) => entry.id === id);

  /**
   * Makes the file say what the ledger says, and the ledger learn what the file now says:
   *  - a line of the person's that is gone is put back;
   *  - a line the person forgot or declined is removed again;
   *  - a bot's own line that is gone is the bot's tidy-up: it stops being an entry;
   *  - a line nobody knows is new: kept, queued or dropped by the settings and the evidence.
   * `lines: "owner"` is for a save from the Memory tab's own editor, whose new lines are the person's and so are locked.
   */
  async function reconcileOpen(
    bot: LedgerBot,
    state: { ledger: LedgerFile; file: string; fileText: string; existed: boolean },
    {
      settings,
      evidence,
      lines = "bot",
    }: { settings: MemorySettings; evidence: () => Promise<Evidence>; lines?: "bot" | "owner" },
  ) {
    const { ledger } = state;
    let text = state.fileText;
    let changed = !state.existed;
    const created: MemoryEntry[] = [];
    const at = stamp();
    const legacy = new Set(
      (await readTombstones(path.join(bot.botDir, "memory", "tombstones.json")).catch(() => [])).map(lineKey),
    );
    const present = new Set(memoryLines(text).map((line) => line.key));

    // 1. The ledger's side: what is missing from the file.
    const restore: MemoryEntry[] = [];
    for (const entry of ledger.entries) {
      if (entry.status !== "active" || present.has(lineKey(entry.text))) continue;
      if (lines === "bot" && isLocked(entry)) restore.push(entry);
      else {
        // The person took it out in their own editor: that is a "forget". The bot took out its own line: a tidy-up.
        entry.status = lines === "owner" ? "forgotten" : "removed";
        if (lines === "owner") entry.forgottenAt = at;
        entry.updatedAt = at;
        changed = true;
      }
    }
    for (const entry of restore) text = appendLine(text, entry);

    // 2. The file's side: lines no active entry has.
    const drop = new Set<string>();
    const fresh: string[] = [];
    const seen = new Set<string>();
    for (const line of memoryLines(state.fileText)) {
      if (seen.has(line.key)) continue;
      seen.add(line.key);
      const known = byKey(ledger, line.key, ["active"]);
      if (known) continue;
      const waiting = byKey(ledger, line.key, ["pending", "forgotten", "declined"]);
      if (waiting || legacy.has(line.key)) {
        drop.add(line.key);
        continue;
      }
      const gone = byKey(ledger, line.key, ["removed"]);
      if (gone && lines === "bot") {
        gone.status = "active";
        gone.updatedAt = at;
        changed = true;
        continue;
      }
      fresh.push(line.key);
    }
    if (fresh.length) {
      if (lines === "owner") {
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
          };
          ledger.entries.push(entry);
          created.push(entry);
          text = replaceLine(text, key, entryLine(entry));
        }
      } else if (settings.mode === "off") {
        for (const key of fresh) drop.add(key);
      } else {
        // The bot wrote the file itself, without the tool: the same judgement as the tool's, on the gateway's own evidence.
        const found = await evidence().catch(
          () => ({ readable: false, origin: null, outside: [], runId: null }) as Evidence,
        );
        const ask = settings.mode === "ask-all" || !found.readable || !found.origin || found.outside.length > 0;
        for (const key of fresh) {
          const entry = newEntry(key, null, null, "bot", found, at, ask ? "pending" : "active");
          if (ask && ledger.entries.filter((candidate) => candidate.status === "pending").length >= MAX_PENDING) {
            drop.add(key);
            continue;
          }
          ledger.entries.push(entry);
          created.push(entry);
          if (ask) drop.add(key);
        }
      }
    }
    text = dropLines(text, drop);
    changed = changed || created.length > 0 || restore.length > 0 || drop.size > 0;
    if (changed) {
      await writeLedger(bot.slug, ledger);
      await saveFile(bot, state.file, state.fileText, text);
    }
    return { changed, created, restored: restore.length };
  }

  function newEntry(
    text: string,
    label: string | null,
    group: MemoryGroup | null,
    author: "bot",
    evidence: Evidence,
    at: string,
    status: "active" | "pending",
  ): MemoryEntry {
    return {
      id: newId(),
      text,
      label,
      group,
      author,
      status,
      source: sourceFromEvidence(evidence, at),
      createdAt: at,
      updatedAt: at,
      runId: evidence.runId,
    };
  }

  /** What the Memory tab draws. Forgotten and declined entries stay in the ledger only so a line isn't saved or asked again. */
  const review = (ledger: LedgerFile, settings: MemorySettings): MemoryReview => {
    const entries = ledger.entries
      .filter((entry) => entry.status === "active" || entry.status === "pending")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { settings, entries, stats: memoryStats(entries), revision: ledger.revision };
  };

  const fail = (code: LedgerFailure["code"], message: string, entry?: MemoryEntry): LedgerFailure => ({
    ok: false,
    code,
    message,
    ...(entry ? { entry } : {}),
  });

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

    /** The watcher's tick (and every save from the Memory tab): the file and the ledger agree again. */
    reconcile: (
      bot: LedgerBot,
      settings: MemorySettings,
      evidence: () => Promise<Evidence>,
      lines: "bot" | "owner" = "bot",
    ) =>
      open(bot, async (state) => {
        const result = await reconcileOpen(bot, state, { settings, evidence, lines });
        for (const entry of result.created)
          onChange({
            slug: bot.slug,
            action: entry.status === "pending" ? "pending" : lines === "owner" ? "added" : "saved",
            entry,
          });
        if (result.restored) onChange({ slug: bot.slug, action: "synced" });
        return result;
      }),

    /** What a bot's `memory_remember` does: the only way a bot adds to its memory that doesn't go around the gateway. */
    remember: (
      bot: LedgerBot,
      input: { text: unknown; label?: unknown; group?: unknown },
      { settings, evidence }: { settings: MemorySettings; evidence: () => Promise<Evidence> },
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
        const found = await evidence().catch(
          () => ({ readable: false, origin: null, outside: [], runId: null }) as Evidence,
        );
        const outside = found.outside.length > 0;
        const ask = settings.mode === "ask-all" || outside || !found.readable || !found.origin;
        const at = stamp();
        const entry = newEntry(text, label, group, "bot", found, at, ask ? "pending" : "active");
        ledger.entries.push(entry);
        await writeLedger(bot.slug, ledger);
        if (!ask) await saveFile(bot, state.file, state.fileText, appendLine(state.fileText, entry));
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
    add: (bot: LedgerBot, input: { text: unknown; label?: unknown; group?: unknown }): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const text = cleanMemoryText(input.text);
        if (!text) return fail("invalid", "Write something to remember.");
        if (text.length > MEMORY_TEXT_MAX) return fail("invalid", `Keep it under ${MEMORY_TEXT_MAX} characters.`);
        const error = memoryTextError(text);
        if (error) return fail("invalid", error);
        const key = lineKey(text);
        const same = byFact(state.ledger, text, ["active", "pending"]);
        if (same?.status === "active") return fail("state", "That is already remembered.", same);
        const at = stamp();
        // Something waiting or forgotten with the same words becomes theirs: they have just said it.
        const old = same ?? byFact(state.ledger, text, ["forgotten", "declined"]);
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
        const oldKey = lineKey(entry.text);
        entry.text = text;
        entry.author = "owner";
        entry.status = "active";
        entry.source = { kind: "owner", label: "You", quoteAt: at };
        entry.createdAt = at;
        entry.updatedAt = at;
        entry.forgottenAt = null;
        const label = cleanMemoryText(input.label).slice(0, MEMORY_LABEL_MAX);
        if (label) entry.label = label;
        if (MEMORY_GROUPS.includes(input.group as MemoryGroup)) entry.group = input.group as MemoryGroup;
        if (!old) state.ledger.entries.push(entry);
        await writeLedger(bot.slug, state.ledger);
        await saveFile(
          bot,
          state.file,
          state.fileText,
          appendLine(dropLines(state.fileText, new Set([key, oldKey])), entry),
        );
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
        await writeLedger(bot.slug, state.ledger);
        await saveFile(
          bot,
          state.file,
          state.fileText,
          appendLine(dropLines(state.fileText, new Set([lineKey(entry.text)])), entry),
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
        await writeLedger(bot.slug, state.ledger);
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
        await writeLedger(bot.slug, state.ledger);
        await saveFile(bot, state.file, state.fileText, dropLines(state.fileText, new Set([lineKey(entry.text)])));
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
        await writeLedger(bot.slug, state.ledger);
        await saveFile(bot, state.file, state.fileText, appendLine(state.fileText, entry));
        onChange({ slug: bot.slug, action: "restored", entry });
        return { ok: true, entry };
      }),

    /** Edit in place: what comes out is the person's, so it is locked. A change made elsewhere since the tab loaded is not overwritten. */
    edit: (bot: LedgerBot, id: string, input: { text: unknown; expectedUpdatedAt?: unknown }): Promise<LedgerResult> =>
      open(bot, async (state): Promise<LedgerResult> => {
        const entry = find(state.ledger, id);
        if (!entry || (entry.status !== "active" && entry.status !== "pending"))
          return fail("not-found", "That memory isn't here any more.");
        if (typeof input.expectedUpdatedAt === "string" && input.expectedUpdatedAt !== entry.updatedAt)
          return fail("changed", "This changed on another device.", entry);
        const text = cleanMemoryText(input.text);
        if (!text) return fail("invalid", "Write something to remember.");
        if (text.length > MEMORY_TEXT_MAX) return fail("invalid", `Keep it under ${MEMORY_TEXT_MAX} characters.`);
        const error = memoryTextError(text);
        if (error) return fail("invalid", error);
        const clash = byKey(state.ledger, lineKey(text), ["active"]);
        if (clash && clash.id !== entry.id) return fail("state", "That is already remembered.", clash);
        const oldKey = lineKey(entry.text);
        const at = stamp();
        const wasWaiting = entry.status === "pending";
        if (entry.author !== "owner") entry.from = entry.source;
        entry.text = text;
        entry.author = "owner";
        entry.status = "active";
        entry.source = { kind: "owner", label: "You", quoteAt: at };
        entry.updatedAt = at;
        if (wasWaiting) entry.createdAt = at;
        await writeLedger(bot.slug, state.ledger);
        await saveFile(bot, state.file, state.fileText, replaceLine(state.fileText, oldKey, entryLine(entry)));
        onChange({ slug: bot.slug, action: "edited", entry });
        return { ok: true, entry };
      }),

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

    /** Everything the ledger holds for a bot, for tests and the doctor. */
    snapshot: async (bot: LedgerBot) =>
      (await readLedger(bot.slug)) ?? { version: 1 as const, revision: 0, entries: [] as MemoryEntry[] },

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
