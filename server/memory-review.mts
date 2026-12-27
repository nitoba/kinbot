// Reviewing what a bot remembers (issue #66): the per-bot settings, the bot's `memory_remember` tool, the Memory tab's routes and the
// watcher's tick, all over the ledger in memory-ledger.mts. gateway.mts only wires this (`// `).
//   GET   /api/bots/:slug/memory/review                 -> MemoryReview (settings, what is saved and what waits, the counts)
//   PUT   /api/bots/:slug/memory/settings               { mode?, showInChat? } -> { settings }
//   POST  /api/bots/:slug/memory/entries                { text, label?, group? } -> 201 { entry }       (the person adds one: locked)
//   PATCH /api/bots/:slug/memory/entries/:id            { text, expectedUpdatedAt? } -> { entry }        (an edit makes it theirs: locked)
//   POST  /api/bots/:slug/memory/entries/:id/keep|decline|forget|restore -> { entry }
//   GET   /api/bots/:slug/memory/turn?thread=&run=      -> MemoryTurnSummary + showInChat: the chips under a turn
// The settings live in the keys' folder, like the access levels and the approval rules: a bot is told to edit its own folder, and a
// setting kept there could be switched to "Save on its own" by the bot it limits.
import { unquiet } from "../shared/prompt-words.mts";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  DEFAULT_MEMORY_SETTINGS,
  MEMORY_MODES,
  parseMemorySettings,
  type MemoryEntry,
  memoryStats,
  type MemoryReview,
  type MemoryReviewEvent,
  type MemorySide,
  type MemorySplit,
  type MemorySource,
  cleanMemoryText,
  foldText,
  isLocked,
  lineKey,
  type MemorySettings,
  type MemoryTurnSummary,
} from "../shared/memory-review.mts";
import { UNREADABLE, type Evidence, type EvidenceProvider } from "./memory-evidence.mts";
import { createMemoryLedger, type Judge, type LedgerBot, type LedgerResult } from "./memory-ledger.mts";
import { judgedText } from "./memory-doc.mts";
import { saveMemoryFile, type MemorySaveResult } from "./memory.mts";
import type { OwnMemory } from "./own-memory.mts";
import { replaceFile } from "./safe-write.mts";
import type { ExtraTools, McpAuth } from "./vault-mcp.mts";

export function createMemorySettingsStore({
  file,
  beforeWrite = () => {},
}: {
  file: string;
  beforeWrite?: () => void;
}) {
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  /** A missing file is every bot at the default; one that can't be read is an error: "Off" must not quietly become "Save on its own". */
  async function read(): Promise<Map<string, MemorySettings>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw new Error(
        `Kinbot couldn't read ${file}, so it won't guess a bot's memory settings. Fix or remove that file.`,
        { cause: error },
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
    return new Map(Object.entries(parsed).map(([slug, value]) => [slug, parseMemorySettings(value)]));
  }
  return {
    get: async (slug: string): Promise<MemorySettings> => (await read()).get(slug) ?? { ...DEFAULT_MEMORY_SETTINGS },
    set: (slug: string, patch: Partial<MemorySettings>) =>
      exclusive(async () => {
        const all = await read();
        const next = parseMemorySettings({ ...(all.get(slug) ?? DEFAULT_MEMORY_SETTINGS), ...patch });
        if (next.mode === DEFAULT_MEMORY_SETTINGS.mode && next.showInChat === DEFAULT_MEMORY_SETTINGS.showInChat)
          all.delete(slug);
        else all.set(slug, next);
        beforeWrite();
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, 0o600);
        return next;
      }),
    forget: (slug: string) =>
      exclusive(async () => {
        const all = await read();
        if (!all.delete(slug)) return;
        beforeWrite();
        await replaceFile(file, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, 0o600);
      }),
  };
}
export type MemorySettingsStore = ReturnType<typeof createMemorySettingsStore>;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/**
 * (stage 4) What a request may see and change of a bot's memory, for a custom role; null for everyone else. `reads`: whether
 * the conversation is one the person reads (a room of theirs, their own private chat). `shared`: whether they may change the
 * memory every bot of the organization reads.
 */
export type MemoryLimits = { reads: (threadId: string) => boolean; shared: boolean };
const HIDDEN_SOURCE = "A conversation";
/** A source without what tells of a conversation the person doesn't read: only its kind is left. */
function shownSource(source: MemorySource, reads: MemoryLimits["reads"]): MemorySource {
  if (source.kind === "owner" || source.kind === "earlier" || (source.threadId && reads(source.threadId)))
    return source;
  return { kind: source.kind, ...(source.outside ? { outside: source.outside } : {}), label: HIDDEN_SOURCE };
}
export function shownEntry(entry: MemoryEntry, limits: MemoryLimits | null): MemoryEntry {
  if (!limits) return entry;
  // The run is the conversation it was saved in: an edited memory's is the one it had before.
  const saved = (entry.from ?? entry.source).threadId;
  return {
    ...entry,
    source: shownSource(entry.source, limits.reads),
    ...(entry.from ? { from: shownSource(entry.from, limits.reads) } : {}),
    ...(saved && limits.reads(saved) ? {} : { runId: null }),
  };
}

const refused = (message: string) => toolJson({ result: "refused", message });

export const MEMORY_REMEMBER_TOOL = {
  name: "memory_remember",
  title: "Remember something",
  description:
    "Save one lasting fact about the user, their work or the people in their life: a preference, a rule they gave you, a decision, a detail you will need again. One short sentence per call, in plain words. Say it as you would tell it to a colleague (\"Deploys only after 6 PM, São Paulo time\"). It is saved on its own, unless it came from outside the chat (a web page, an email, a file): then it waits for the user's yes, and the answer says so. The gateway works out where it came from; you can't say. Set everyBot for a fact every bot needs (the user's name, time zone, key people): it goes in the shared memory instead of yours. To correct a line of your own, give its exact words in instead; with text empty, that line is only taken out. Lines the user wrote are theirs, and you can't change them. Never save passwords, keys or numbers of documents: those belong in the Vault.",
  inputSchema: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "The fact, one sentence, at most 300 characters. Empty, with instead, only takes that line out.",
      },
      instead: {
        type: "string",
        description:
          "Optional: the exact words of a line of yours that text corrects and takes the place of. Never one the user wrote.",
      },
      label: {
        type: "string",
        description: 'Optional: a short name for the fact, such as "Time zone" or "Databases".',
      },
      value: {
        type: "string",
        description: 'Optional, with label: the short value shown beside it, such as "Only after 6 PM" for "Deploys".',
      },
      group: { type: "string", enum: ["you", "work", "people"], description: "Optional: whom or what it is about." },
      everyBot: {
        type: "boolean",
        description: "Optional: true for a fact every bot needs; it is kept in the shared memory every bot reads.",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
} as const;

const ALLOWED = ["text", "label", "value", "group", "everyBot", "instead"];

export type OwnSide = {
  memory: () => OwnMemory;
  /** Which memory a line saved in this conversation goes to; null when it can't be told. */
  place: (slug: string, threadId: string) => Promise<MemorySide | null>;
  /** Whether only the owner reads and writes in this conversation: only there does the bot change what it remembers. */
  alone: (slug: string, threadId: string) => Promise<boolean>;
  /** Whether other people's bots read what every bot of its organization does: a fact from the owner's conversation asks first. */
  sharedAsks: (slug: string) => Promise<boolean>;
  /** Whether the request is the server owner's: nobody else is told that there is another part. */
  asks: (req: IncomingMessage) => boolean;
  split: (slug: string) => Promise<MemorySplit | null>;
  /** The other computers, by name, that keep this bot's memory to themselves: nothing of it goes between them and this one. */
  elsewhere?: (slug: string) => Promise<string[]>;
  /** Whether this one keeps it to itself, was put together again, and has other computers linked. */
  onlyHere?: (slug: string) => Promise<boolean>;
};
/** Why a memory waits, for the owner alone to read: the bot is only told that it does. */
const WHY_SHARED = "It came from a conversation of yours, and every bot reads it.";
const WHY_FORGOTTEN = "You took this out before.";
const without = ({ common: _common, ...entry }: MemoryEntry): MemoryEntry => entry;
const sided = (entry: MemoryEntry, side: MemorySide): MemoryEntry => ({ ...without(entry), side });

/** Both parts as one list. The same words in both are shown once, as common. */
function together(shared: MemoryReview, mine: MemoryReview, split: MemorySplit | null): MemoryReview {
  const said = new Set(
    shared.entries.filter((entry) => entry.status === "active").map((entry) => foldText(lineKey(entry.text))),
  );
  const entries = [
    ...shared.entries.map((entry) => sided(entry, "common")),
    ...mine.entries.filter((entry) => !said.has(foldText(lineKey(entry.text)))).map((entry) => sided(entry, "mine")),
  ].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    ...shared,
    entries,
    stats: memoryStats(entries),
    revision: shared.revision + mine.revision,
    ...(split ? { split } : {}),
  };
}

const slugOf = (match: RegExpExecArray | null) => decodeURIComponent(match![1]!);
const pick = (entry: MemoryEntry) => ({ id: entry.id, text: entry.text });

export function createMemoryReview({
  keysDir,
  sharedFile = null,
  sharedFileFor = null,
  beforeWrite,
  botOf,
  evidence,
  emit = () => {},
  send,
  readBody,
  requireJson,
  checkOrigin,
  now,
  log = () => {},
  mask = (value) => value,
  restore = (value) => value,
  privateHold,
  guestCheck,
  limitsOf = async () => null,
  own = null,
}: {
  keysDir: string;
  /** `<botsRoot>/.botapp/shared-memory.md`, where a fact for every bot goes. */
  sharedFile?: string | null;
  /** (#306) A bot's organization's shared file (memory-ledger.mts); without it, `sharedFile`. */
  sharedFileFor?: ((slug: string) => Promise<string | null>) | null;
  beforeWrite?: () => void;
  /** The bot of that slug, with the folder its `memory/` is in; null when there is none. */
  botOf: (slug: string) => Promise<LedgerBot | null>;
  /** What the gateway can tell about the bot's turns right now (memory-evidence.mts). */
  evidence: EvidenceProvider;
  emit?: (event: MemoryReviewEvent) => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  now?: () => Date;
  log?: (line: string) => void;
  /** (#180) A secret a bot remembered reaches the page as a mark: in the review, a turn's chips, every answer and the live event. */
  mask?: <T>(value: T) => T;
  /** (#180) An edit sends back what the page was shown: each mark in it is put back as the value the memory holds there. */
  restore?: <T>(incoming: T, original: unknown) => T;
  /**
   * (stage 3) Asked before a `memory_remember` is judged: when the bot is answering a person in a private chat, the fact waits for
   * that person's yes (private-memory.mts) and never reaches the ledger an admin reads. `held: false`: the call goes on as before.
   */
  privateHold?: (
    slug: string,
    args: Record<string, unknown>,
  ) => Promise<{ held: true; message: string; refused?: true } | { held: false }>;
  /**
   * (stage 3, security) The tool guard let this call through because a private chat may ask to remember (guest-turn-tools.mts
   * `PRIVATE_CHAT_OK`). When the call was not held for a chat after all (its turn ended, it couldn't be told apart), the same guard is
   * asked again as for any other tool, private chats counted: a Member's turn anywhere still may not have the bot write its memory.
   * Says why not, or null. `everyBot`: it is for the shared memory, which a custom role changes only when it manages every bot.
   */
  guestCheck?: (slug: string, everyBot: boolean) => Promise<string | null>;
  /** (stage 4) What the one who asks may see and change of this bot's memory; null: all of it. */
  limitsOf?: (req: IncomingMessage, slug: string) => Promise<MemoryLimits | null>;
  /** A bot's memory in two parts (own-memory.mts): what is here is the common one, and the other is only the owner's. */
  own?: OwnSide | null;
}) {
  const settings = createMemorySettingsStore({ file: path.join(keysDir, "memory-settings.json"), beforeWrite });
  const ledger = createMemoryLedger({
    dir: path.join(keysDir, "memory-ledger"),
    sharedFile,
    sharedFileFor,
    beforeWrite,
    apart: (slug) => own?.memory().apart(slug) === true,
    ...(now ? { now } : {}),
    onChange: ({ slug, action, entry }) =>
      emit({ slug, action, id: entry?.id ?? null, text: mask(entry?.text ?? null) }),
  });
  const noStore = { "cache-control": "no-store" };
  /** A line the bot wrote straight into its file: judged on the threads that wrote it. */
  const fileEvidence = (slug: string) => () => evidence(slug, { file: "memory/MEMORY.md" });

  const tools: ExtraTools = {
    tools: [MEMORY_REMEMBER_TOOL],
    instructions:
      "Save lasting facts with memory_remember (everyBot for what every bot needs): it is saved on its own, and waits for the user when it came from a web page, an email or a file. Don't edit lines in your memory file that end with <!-- yours -->: the user wrote them.",
    async call(name, args = {}, context: { auth: McpAuth }) {
      if (name !== MEMORY_REMEMBER_TOOL.name) return toolError(`Unknown tool ${name}`);
      const auth = context?.auth;
      if (!auth?.botSlug)
        return toolError("memory_remember needs your own workspace credentials: they say which bot you are.");
      const extra = Object.keys(args).filter((key) => !ALLOWED.includes(key));
      if (extra.length)
        return toolError(
          `memory_remember doesn't take ${extra.join(", ")}. Where a memory came from is worked out by the gateway, never said by you.`,
        );
      try {
        const bot = await botOf(auth.botSlug);
        if (!bot) return toolError("No such bot.");
        await ready(bot.slug, async () => {}); // a key is one again once the parts are made
        const mine = await conversationOf(bot.slug, auth);
        if (typeof args.instead === "string" && args.instead.trim()) return await correct(bot, args, auth);
        // From a conversation known to be the owner's, it is no person's chat's.
        const held = mine ? null : await privateHold?.(bot.slug, args as Record<string, unknown>);
        if (held?.held) return toolJson({ result: held.refused ? "refused" : "pending", message: held.message });
        const refusal = await guestCheck?.(bot.slug, args.everyBot === true);
        if (refusal) return toolError(refusal);
        const current = await settings.get(bot.slug);
        // A bot may copy a line as its prompt had it (prompt-words.mts).
        const input = { ...args, text: typeof args.text === "string" ? unquiet(args.text) : args.text };
        // Judged on the thread T3 recorded this very call in, and nothing else.
        let read: Promise<Evidence> | null = null;
        const found = () =>
          (read ??= evidence(bot.slug, { remember: String(args.text ?? "") }).catch(() => UNREADABLE));
        if (apartOf(bot.slug)) await found(); // T3 is asked before the turn, not in it
        const how = { settings: current, evidence: found };
        const result = await ready(bot.slug, async () =>
          rememberIn(bot, input, how, apartOf(bot.slug), await conversationOf(bot.slug, auth)),
        );
        log(`memory: ${bot.slug} remembered (${result.result})`);
        return toolJson({ result: result.result, message: result.message });
      } catch (error) {
        log(`memory: remember failed for ${auth.botSlug}: ${(error as Error).message}`);
        return toolError("Couldn't save that right now. Carry on; try again later.");
      }
    },
  };

  const apartOf = (slug: string) => (own?.memory().apart(slug) ? own.memory() : null);
  /** Whatever is saved or changed waits for a split or a join that is on, and none begins before it is done: it would be on neither side. */
  const ready = <T,>(slug: string, work: () => Promise<T>) => (own ? own.memory().steady(slug, work) : work());
  /** The conversation of the owner's a call shows the key of. */
  const conversationOf = async (slug: string, auth: McpAuth) =>
    (await apartOf(slug)?.conversation(slug, auth.conversation)) ?? null;

  /** The bot changes a line of its own, or takes it out: in either part from a conversation of the owner's, in the common one from another. */
  async function correct(bot: LedgerBot, args: Record<string, unknown>, auth: McpAuth): Promise<ToolResult> {
    const refusal = await guestCheck?.(bot.slug, false);
    if (refusal) return toolError(refusal);
    if (args.everyBot === true) return refused("instead is for a line of your own memory, not for the shared one.");
    const text = typeof args.text === "string" ? unquiet(args.text) : "";
    let read: Promise<Evidence> | null = null;
    const found = () =>
      (read ??= evidence(bot.slug, { remember: String(args.text ?? ""), instead: String(args.instead) }).catch(
        () => UNREADABLE,
      ));
    const from = (await conversationOf(bot.slug, auth)) ?? (await found()).origin?.threadId ?? null;
    if (text.trim()) await found();
    const current = await settings.get(bot.slug);
    if (own && (!from || !(await own.alone(bot.slug, from).catch(() => false))))
      return refused("You can't change what you remember from this conversation. Carry on.");
    const words = foldText(lineKey(cleanMemoryText(unquiet(String(args.instead)))));
    return ready(bot.slug, async () => {
      const apart = apartOf(bot.slug);
      const mine = await conversationOf(bot.slug, auth);
      const places = [
        ...(apart && mine ? [[apart.mine, apart.ownBot(bot.slug)] as const] : []),
        [ledger, bot] as const,
      ];
      for (const [memory, at] of places) {
        const old = (await memory.snapshot(at)).entries.find(
          (entry) => entry.status === "active" && entry.scope !== "shared" && foldText(lineKey(entry.text)) === words,
        );
        if (!old) continue;
        if (isLocked(old))
          return refused(
            "The user wrote that line themselves, so you can't change it. Tell them what is wrong with it.",
          );
        if (text.trim()) {
          const how = { settings: current, evidence: found };
          const next = await rememberIn(bot, { ...args, text }, how, apart, mine);
          const there = next.entry?.id !== old.id && next.entry?.status === "active";
          if (!there) {
            const message = next.result === "pending" ? `${next.message} The old line stays until then.` : next.message;
            return toolJson({ result: next.result, message });
          }
        }
        await memory.drop(at, old.id);
        log(`memory: ${bot.slug} ${text.trim() ? "corrected" : "took out"} a line`);
        if (!text.trim()) return toolJson({ result: "saved", message: "Taken out." });
        const message =
          mine && memory === ledger
            ? "Corrected. Your other conversations knew the old line, and don't have the new one: it is only your owner's now. Tell them so, and that they can make it common in the Memory tab."
            : "Corrected.";
        return toolJson({ result: "saved", message });
      }
      return refused("No line of yours has those words. Search for it, and give it word for word.");
    });
  }

  type Remember = Parameters<typeof ledger.remember>;
  /**
   * Where the bot's own call saves. With the memory in two parts, by the conversation it is made in: one of the owner's saves in the
   * owner's, a room or a person's in the common one, and one nobody can place waits for the owner's yes in the owner's.
   */
  async function rememberIn(
    bot: LedgerBot,
    input: Remember[1],
    how: Remember[2],
    apart: OwnMemory | null,
    mine: string | null,
  ) {
    const thread = async () => mine ?? (await how.evidence()).origin?.threadId ?? null;
    if (input.everyBot === true && own && (await own.sharedAsks(bot.slug))) {
      const from = await thread();
      if (mine || !from || (await own.place(bot.slug, from)) !== "common")
        return (apart?.mine ?? ledger).remember(apart ? apart.ownBot(bot.slug) : bot, input, {
          ...how,
          ask: WHY_SHARED,
        });
    }
    if (!apart) return ledger.remember(bot, input, how);
    const from = await thread();
    const side = mine ? "mine" : from ? await own!.place(bot.slug, from) : null;
    if (side === "common") {
      // What the owner forgot in their own part isn't saved again here on the bot's word, and the bot isn't told why it waits.
      const gone = await apart.forgot(bot.slug, String(input.text ?? ""));
      return ledger.remember(bot, input, { ...how, common: true, ...(gone ? { ask: WHY_FORGOTTEN } : {}) });
    }
    const words = foldText(lineKey(cleanMemoryText(input.text)));
    const known = (await ledger.snapshot(bot)).entries.find((entry) => foldText(lineKey(entry.text)) === words);
    if (known?.status === "active" || known?.status === "pending") return ledger.remember(bot, input, how); // which says so
    if (known?.status === "forgotten" || known?.status === "declined") return ledger.remember(bot, input, how); // and refuses
    return apart.mine.remember(apart.ownBot(bot.slug), input, { ...how, ...(side ? {} : { ask: "" }) });
  }

  /** The other part, for a request of the server owner's about a bot that has one. */
  const ownFor = (req: IncomingMessage, slug: string) =>
    own?.memory().apart(slug) && own.asks(req) ? own.memory() : null;
  const BASE =
    /^\/api\/bots\/([^/]+)\/memory\/(review|settings|turn|entries)(?:\/([^/]+?)(?:\/(keep|decline|forget|restore))?)?$/u;

  const answer = (res: ServerResponse, result: LedgerResult, limits: MemoryLimits | null, status = 200) => {
    if (result.ok) return send(res, status, { entry: mask(shownEntry(without(result.entry), limits)) }, noStore);
    const http = result.code === "not-found" ? 404 : result.code === "invalid" || result.code === "secret" ? 400 : 409;
    return send(
      res,
      http,
      mask({
        error: result.message,
        code: result.code,
        ...(result.found ? { found: result.found } : {}),
        ...(result.entry ? { entry: shownEntry(without(result.entry), limits) } : {}),
      }),
      noStore,
    );
  };

  async function turn(
    bot: LedgerBot,
    thread: string,
    run: string | null,
    apart: OwnMemory | null,
  ): Promise<MemoryTurnSummary & { showInChat: boolean }> {
    const entries = [
      ...(await ledger.forRun(bot, thread, run)),
      ...(apart ? await apart.mine.forRun(apart.ownBot(bot.slug), thread, run) : []),
    ];
    return {
      showInChat: (await settings.get(bot.slug)).showInChat,
      saved: entries.filter((entry) => entry.status === "active").map(pick),
      pending: entries
        .filter((entry) => entry.status === "pending")
        .map((entry) => ({
          ...pick(entry),
          outside: entry.source.kind === "outside" ? (entry.source.outside ?? "other") : null,
        })),
    };
  }

  return {
    settings,
    ledger,
    tools,

    /**
     * (stage 3) A memory a person confirmed in a private chat: saved as the bot's own call would have been, judged as a plain chat
     * (the person said yes, which is the review), from a source that names them and says nothing of the conversation.
     */
    async rememberConfirmed(
      slug: string,
      args: Record<string, unknown>,
      by: { name: string },
    ): Promise<{ result: string; message: string }> {
      const bot = await botOf(slug);
      if (!bot) return { result: "refused", message: "No such bot." };
      const current = await settings.get(bot.slug);
      const save = () =>
        ledger.remember(bot, args as Parameters<typeof ledger.remember>[1], {
          settings: current,
          common: apartOf(bot.slug) !== null,
          evidence: async () => ({
            readable: true,
            origin: {
              kind: "chat",
              label: `Confirmed by ${by.name} in a private chat`,
              threadId: null,
              messageId: null,
              quote: null,
              quoteAt: null,
            },
            outside: [],
            runId: null,
          }),
        });
      const done = await ready(bot.slug, save);
      return { result: done.result, message: done.message };
    },

    /** The watcher's tick for one bot: the file and the ledger agree again (a locked line put back, a new line judged). */
    async reconcile(bot: LedgerBot) {
      const apart = own?.memory().apart(bot.slug) ? own.memory() : null;
      try {
        if (apart) await apart.settled(bot.slug);
        const result = await ledger.reconcile(bot, await settings.get(bot.slug), fileEvidence(bot.slug));
        if (result.restored) log(`memory: put back ${result.restored} line(s) of ${bot.slug}'s that the person wrote`);
        await apart?.sweep(bot.slug);
        return true;
      } catch (error) {
        log(`memory: reconcile failed for ${bot.slug}: ${(error as Error).message}`);
        return false;
      }
    },

    /**
     * A save from the Memory tab's own editor. The ledger takes its new lines as the person's inside the same turn as the write,
     * so a watcher tick waiting for that turn can't judge them as the bot's first. `bot` is null for the shared file.
     */
    async ownerSave(
      input: Parameters<typeof saveMemoryFile>[0],
      bot: LedgerBot | null,
      save: typeof saveMemoryFile = saveMemoryFile,
    ): Promise<MemorySaveResult> {
      const current = bot ? await settings.get(bot.slug) : null;
      const saving = () =>
        save({
          ...input,
          adopt: async (written, before) => {
            try {
              if (input.scope === "shared")
                await ledger.adoptSharedLocked(written, before, input.sharedFile); // (#306) that file's list
              else if (bot && current) await ledger.adoptLocked(bot, current, written);
            } catch (error) {
              log(`memory: adopting the person's save failed: ${(error as Error).message}`);
              throw error;
            }
          },
        });
      return bot ? ready(bot.slug, saving) : saving();
    },

    /** What a session and the search copy may read of a bot's files and of the shared one (memory-ledger.mts `judge`). */
    async judge(bot: LedgerBot): Promise<{ main: Judge | null; note: Judge | null; shared: Judge }> {
      const [judged, shared] = await Promise.all([ledger.judge(bot), ledger.judgeSharedFor(bot.slug)]); // (#306) its organization's
      return { main: judged?.main ?? null, note: judged?.note ?? null, shared };
    },
    judgeShared: () => ledger.judgeShared(),

    /**
     * What of a memory page a bot may be given while it works for a person: the lines on record as saved in a conversation they read, and
     * nothing whose origin isn't known or is a guess. Headings go too: nothing says where one came from. `reads`: the lines a conversation
     * is on record for having saved (memory-evidence.mts, `savedIn`); null when they don't read it.
     */
    async forPerson(slug: string, reads: (threadId: string) => Promise<ReadonlySet<string> | null>): Promise<Judge> {
      const bot = await botOf(slug);
      const origins = bot ? await ledger.origins(bot) : new Map<string, (string | null)[]>();
      const readable = new Map<string | null, ReadonlySet<string> | null>([[null, null]]);
      for (const threadId of new Set([...origins.values()].flat()))
        if (threadId !== null) readable.set(threadId, await reads(threadId));
      return (text) =>
        judgedText(
          text,
          ({ kind, key }) =>
            kind === "line" && origins.has(key) && origins.get(key)!.every((id) => readable.get(id)?.has(key)),
        );
    },

    async forget(slug: string) {
      await Promise.all([ledger.forgetBot(slug), settings.forget(slug)]).catch((error) =>
        log(`memory: couldn't forget ${slug}'s ledger: ${(error as Error).message}`),
      );
    },

    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = BASE.exec(url.pathname);
      if (!match) return false;
      const [, , part, id, action] = match;
      const method = req.method ?? "GET";
      const slug = slugOf(match);
      const reads = method === "GET" && (part === "review" || part === "turn") && !id;
      const writes =
        (method === "PUT" && part === "settings" && !id) ||
        (part === "entries" && ((method === "POST" && (!id || !!action)) || (method === "PATCH" && !!id && !action)));
      if (!reads && !writes) return false;
      if (writes && !checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      const bot = await botOf(slug);
      if (!bot) return (send(res, 404, { error: "No such bot." }, noStore), true);
      try {
        const limits = await limitsOf(req, slug);
        if (reads && part === "review") {
          const current = await settings.get(slug);
          const apart = ownFor(req, slug);
          // While the parts are being made, or can't be, only the owner hears of it, and nobody of what is in them.
          const held = own?.memory().apart(slug) === true && own.memory().phase(slug) !== "separate";
          if (held)
            await own!
              .memory()
              .settled(slug)
              .catch(() => {});
          if (own?.memory().apart(slug) && own.memory().phase(slug) !== "separate") {
            const split = apart ? await own.split(slug) : null;
            const none = { settings: current, entries: [], stats: memoryStats([]), revision: 0 };
            return (send(res, 200, { ...none, ...(split ? { split } : {}) }, noStore), true);
          }
          if (own?.memory().apart(slug)) {
            // What the bot wrote straight in its folder goes to its side before anybody is shown the common one.
            await ledger.reconcile(bot, current, fileEvidence(slug));
            await own.memory().sweep(slug);
          }
          const found = await ledger.review(bot, current, fileEvidence(slug));
          const away = own?.asks(req) ? ((await own.elsewhere?.(slug)) ?? []) : [];
          if (away.length) found.elsewhere = away;
          if (own?.asks(req) && (await own.onlyHere?.(slug))) found.onlyHere = true;
          if (apart) {
            const mine = await apart.mine.review(apart.ownBot(slug), current, async () => UNREADABLE);
            return (send(res, 200, mask(together(found, mine, await own!.split(slug))), noStore), true);
          }
          const entries = found.entries.map((entry) => shownEntry(without(entry), limits));
          return (send(res, 200, mask({ ...found, entries }), noStore), true);
        }
        if (reads) {
          const thread = url.searchParams.get("thread") ?? "";
          // A conversation the person doesn't read saved nothing, as far as they are told.
          const asked = limits && !limits.reads(thread) ? "" : thread;
          return (
            send(
              res,
              200,
              mask(await turn(bot, asked, url.searchParams.get("run") || null, ownFor(req, slug))),
              noStore,
            ),
            true
          );
        }
        requireJson(req);
        const body = (await readBody(req, 16 << 10)) ?? {};
        if (part === "settings") {
          if (body.mode !== undefined && !MEMORY_MODES.includes(body.mode))
            return (send(res, 400, { error: "mode is auto, ask-all or off." }, noStore), true);
          if (body.showInChat !== undefined && typeof body.showInChat !== "boolean")
            return (send(res, 400, { error: "showInChat is true or false." }, noStore), true);
          const next = await settings.set(slug, {
            ...(body.mode !== undefined ? { mode: body.mode } : {}),
            ...(body.showInChat !== undefined ? { showInChat: body.showInChat } : {}),
          });
          emit({ slug, action: "settings" });
          return (send(res, 200, { settings: next }, noStore), true);
        }
        await ready(slug, async () => {});
        // What the owner adds is theirs alone unless they say otherwise; what anybody else adds is for everybody.
        const add = () => {
          const apart = ownFor(req, slug);
          return apart && body.side !== "common"
            ? apart.mine.add(apart.ownBot(slug), body)
            : ledger.add(bot, body, { common: apartOf(slug) !== null });
        };
        if (!id) return (answer(res, await ready(slug, add), limits, 201), true);
        const apart = ownFor(req, slug);
        const at = decodeURIComponent(id);
        // A fact for every bot that waited in the owner's part: their yes, or their words, make it everybody's.
        if (apart && (action === "keep" || !action) && (await apart.entry(slug, at))?.scope === "shared")
          await apart.makeCommon(slug, new Set([at]));
        const act = async () => {
          const mine = await ownFor(req, slug)?.entry(slug, at);
          const [memory, of] = mine ? [apart!.mine, apart!.ownBot(slug)] : [ledger, bot];
          if (!mine && limits && !limits.shared && (await ledger.isShared(bot, at))) return null;
          return action
            ? await memory[action as "keep" | "decline" | "forget" | "restore"](of, at)
            : await memory.edit(of, at, body, { asStored: restore });
        };
        // Never while the line is changing sides: what was asked would be lost with the one it was asked of.
        const result = await ready(slug, act);
        if (!result)
          return (
            send(
              res,
              403,
              { error: "Only who manages every bot changes the memory they all read.", code: "shared-memory" },
              noStore,
            ),
            true
          );
        return (answer(res, result, limits), true);
      } catch (error) {
        const failed = error as { status?: number; message?: string };
        if (failed.status) return (send(res, failed.status, { error: failed.message }, noStore), true);
        log(`memory: ${method} ${url.pathname} failed: ${failed.message}`);
        return (send(res, 500, { error: "Memory couldn't do that right now." }, noStore), true);
      }
    },
  };
}

export type MemoryReviewWire = ReturnType<typeof createMemoryReview>;
