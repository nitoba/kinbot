// a bot's access level (delivery 4). The level is operator state, kept in the keys' folder (`~/.config/kinbot/keys/<install>/access-levels.json`; before this it was `<appDir>/access-levels.json`, where a bot in the sandbox could write `full-access` for itself; `migrateAccessLevels` moves it),
// never in the bot's own `.bot/bot.json`: Kinbot tells every bot to edit that file, so a level kept there could be
// raised by the bot itself. The mapping from level to T3's runtime mode is shared/access-level.mts.
import { STILL_RUNS } from "../shared/long-work.mts";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  ACCESS_LEVELS,
  effectiveRuntimeMode,
  globalRuntimeMode,
  parseAccessLevel,
  type AccessLevel,
} from "../shared/access-level.mts";
import { hasNever, modeUnderRules, type ApprovalRule } from "../shared/approval-rules.mts";
import { CHAT_TAG, NEW_CHAT_TITLE, isTaggedBotChat, type BotChatThread } from "../shared/bot-chat.mts";
import { isT3Timeout } from "./t3rpc.mts";
import { replaceFile, openNoLink } from "./safe-write.mts";

/** A bot's own level by slug. A Map, so a slug like `constructor` is never read off the prototype. */
export type AccessLevels = ReadonlyMap<string, AccessLevel>;

/** The saved levels, one writer at a time and replaced atomically. A bot with no entry follows the global default. */
export function createAccessLevelStore({
  file,
  beforeWrite = () => {},
}: {
  file: string;
  /** Run before every write: it throws when the folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
}) {
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function read(): Promise<Map<string, AccessLevel>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw new Error(
        `Kinbot couldn't read ${file}, so it won't guess any bot's access level. Fix or remove that file.`,
        {
          cause: error,
        },
      );
    }
    const levels = new Map<string, AccessLevel>();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return levels;
    for (const [slug, value] of Object.entries(parsed)) {
      const level = parseAccessLevel(value);
      if (level) levels.set(slug, level);
    }
    return levels;
  }

  async function write(levels: ReadonlyMap<string, AccessLevel>) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(Object.fromEntries(levels), null, 2) + "\n");
  }

  return {
    all: () => exclusive(read),
    /** Replaces every level at once (the move out of `.botapp` writes them in one go). */
    setAll: (levels: ReadonlyMap<string, AccessLevel>) => exclusive(() => write(levels)),
    /** Whether the file is there at all. */
    exists: () =>
      fs.lstat(file).then(
        () => true,
        () => false,
      ),
    get: (slug: string) => exclusive(async () => (await read()).get(slug)),
    /** `null` clears the entry: the bot follows the global default again. */
    set: (slug: string, level: AccessLevel | null) =>
      exclusive(async () => {
        const levels = await read();
        if (level) levels.set(slug, level);
        else levels.delete(slug);
        await write(levels);
      }),
    remove: (slug: string) =>
      exclusive(async () => {
        const levels = await read();
        if (levels.delete(slug)) await write(levels);
      }),
  };
}
export type AccessLevelStore = ReturnType<typeof createAccessLevelStore>;

/**
 * Moves the access levels from `.botapp` (under the bots' folder, where a bot in the sandbox can write) to the keys' folder, where it
 * can't: a bot that could write `full-access` for itself would unlock everything. It never loses a person's levels:
 *  1. the new file exists: it is the truth, and the old copy is taken away without being read (a bot may have put it there);
 *  2. else the old file is read (the file itself, never a link at its name). A level is taken for a known bot, and also for any
 *     other slug when it is stricter than the default: a bot whose metadata is unreadable at this moment still has its directory, and
 *     a strict level must never be dropped;
 *  3. the levels are written to a temporary name beside the new file, read back and compared, then renamed into place; only after
 *     that is the old file removed. A write that doesn't read back leaves no new file at all and keeps the old, so the next start
 *     tries again;
 *  4. a file that can't be read or parsed is left where it is, the levels stay at the defaults, and a warning says so. Nothing is
 *     written, and the old file is read again at the next start.
 * Resolves what happened, for the log and the tests.
 */
export async function migrateAccessLevels({
  oldFile,
  newFile,
  beforeWrite = () => {},
  knownSlugs,
  defaultLevel = "auto-review",
  warn = () => {},
  beforeVerify = async () => {},
}: {
  oldFile: string;
  newFile: string;
  /** Run before every write: it throws when the keys' folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
  /** The bots that exist (their folders count, whatever their metadata): rejects when it can't be known (nothing is moved then). */
  knownSlugs: () => Promise<ReadonlySet<string>>;
  /** What a bot with no level of its own gets: a level stricter than this is never dropped, known bot or not. */
  defaultLevel?: AccessLevel;
  warn?: (message: string) => void;
  /** Runs between the write and the read back (the tests damage the file there). */
  beforeVerify?: (temporary: string) => Promise<void>;
}): Promise<"none" | "moved" | "already-moved" | "unreadable" | "unknown-bots"> {
  const temporary = `${newFile}.migrating`;
  const old = await fs.lstat(oldFile).catch(() => null);
  if (!old) return "none";
  if (
    await fs.lstat(newFile).then(
      () => true,
      () => false,
    )
  ) {
    await fs.rm(oldFile, { force: true });
    await fs.rm(temporary, { force: true });
    return "already-moved";
  }
  let parsed: unknown;
  try {
    const handle = await openNoLink(oldFile);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1 << 20) throw new Error("not a regular file of a sensible size");
      parsed = JSON.parse(await handle.readFile("utf8"));
    } finally {
      await handle.close();
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
  } catch (error) {
    warn(
      `[access] Couldn't read ${oldFile} (${(error as Error)?.message ?? error}), so the bots' access levels start at the default. The file is left where it is; fix or remove it.`,
    );
    return "unreadable";
  }
  let known: ReadonlySet<string>;
  try {
    known = await knownSlugs();
  } catch (error) {
    warn(
      `[access] Couldn't tell which bots exist (${(error as Error)?.message ?? error}), so ${oldFile} is left where it is.`,
    );
    return "unknown-bots";
  }
  const levels = new Map<string, AccessLevel>();
  let skipped = 0;
  for (const [slug, value] of Object.entries(parsed as Record<string, unknown>)) {
    const level = parseAccessLevel(value);
    const stricter = !!level && ACCESS_LEVELS.indexOf(level) < ACCESS_LEVELS.indexOf(defaultLevel);
    if (level && (known.has(slug) || stricter)) levels.set(slug, level);
    else skipped += 1;
  }
  const staging = createAccessLevelStore({ file: temporary, beforeWrite });
  try {
    await fs.rm(temporary, { force: true });
    await staging.setAll(levels);
    await beforeVerify(temporary);
    const written = await staging.all();
    if (written.size !== levels.size || [...levels].some(([slug, level]) => written.get(slug) !== level))
      throw new Error("they don't read back the same");
    beforeWrite();
    await fs.rename(temporary, newFile);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw new Error(
      `The access levels couldn't be written to the keys' folder (${(error as Error)?.message ?? error}); ${oldFile} was kept and nothing was put in its place.`,
      { cause: error },
    );
  }
  await fs.rm(oldFile, { force: true });
  warn(
    `[access] Moved ${levels.size} access level${levels.size === 1 ? "" : "s"} from ${oldFile} to the keys' folder${skipped ? ` (${skipped} entr${skipped === 1 ? "y" : "ies"} for no known bot, or a level that isn't one, left out)` : ""}.`,
  );
  return "moved";
}

/**
 * A bot as the API returns it: the saved level, whatever its bot.json says. A bot that wrote `accessLevel`
 * into its own bot.json gets nothing from it.
 */
export function withLevel<T extends { slug: string }>(
  bot: T,
  levels: AccessLevels,
  notApplied: ReadonlySet<string> = new Set(),
): T {
  const {
    accessLevel: _own,
    accessPending: _pending,
    ...rest
  } = bot as T & {
    accessLevel?: unknown;
    accessPending?: unknown;
  };
  const level = levels.get(bot.slug);
  return {
    ...rest,
    ...(level ? { accessLevel: level } : {}),
    // The saved level has not reached all of the bot's threads yet; the gateway keeps retrying.
    ...(notApplied.has(bot.slug) ? { accessPending: true } : {}),
  } as T;
}

export async function withLevels<T extends { slug: string }>(
  bots: T[],
  store: AccessLevelStore,
  notApplied?: ReadonlySet<string>,
): Promise<T[]> {
  const levels = await store.all();
  return bots.map((bot) => withLevel(bot, levels, notApplied));
}

export async function withSavedLevel<T extends { slug: string }>(
  bot: T | null,
  store: AccessLevelStore,
  notApplied?: ReadonlySet<string>,
): Promise<T | null> {
  return bot ? withLevel(bot, await store.all(), notApplied) : null;
}

/** A save through the API never carries a level: the level has its own route. */
export function withoutLevel<T extends object>(patch: T): T {
  if (!patch || typeof patch !== "object" || !("accessLevel" in patch || "accessPending" in patch)) return patch;
  const {
    accessLevel: _ignored,
    accessPending: _pending,
    ...rest
  } = patch as T & {
    accessLevel?: unknown;
    accessPending?: unknown;
  };
  return rest as T;
}

/** T3's runtime modes, the strictest first. One that isn't here is never taken for a looser one. */
const MODE_RANK: readonly string[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];

type ThreadRef = {
  id: string;
  projectId?: string | null;
  archivedAt?: string | null;
  runtimeMode?: string | null;
  tags?: readonly string[] | null;
  lineage?: (BotChatThread["lineage"] & { rootThreadId?: string | null }) | null;
};
type BotRef = {
  slug: string;
  projectId?: string | null;
  mainThreadId?: string | null;
  adopted?: boolean;
  /** Its conversation isn't known for sure (bot-homes.mts). */
  homeProblem?: string;
};
type ThreadLineage = {
  parentThreadId?: string | null;
  rootThreadId?: string | null;
  sideChat?: boolean;
  workflowStep?: boolean;
};

/**
 * Whether a thread is Kinbot's to put at a bot's mode (and, for a "Never" rule, to answer for). The bot's main thread, its
 * tagged chats and its room threads always are. Besides them, whatever one of them started (a subagent, a delegated task: it is the bot
 * acting) and, in a bot's own project (one Kinbot made), every other thread: a routine's, one the bot launched. Both only while the
 * bot has a "Never" rule (`underRules`): a thread that stayed at Full access would ask nothing and the rule couldn't hold. Without
 * a rule they are left as T3 gave them (the person may have made them). Never a side chat or a workflow step, and never the
 * person's own conversations in an adopted bot's project, which holds them besides.
 */
export function ownsThread(
  bot: BotRef,
  thread: { id: string; projectId?: string | null; tags?: readonly string[] | null; lineage?: ThreadLineage | null },
  {
    roomThreads,
    byId,
    underRules = false,
  }: { roomThreads: ReadonlySet<string>; byId: (id: string) => ThreadRef | undefined; underRules?: boolean },
): boolean {
  if (thread.lineage?.sideChat === true || thread.lineage?.workflowStep === true) return false;
  const direct = (candidate: {
    id: string;
    tags?: readonly string[] | null;
    projectId?: string | null;
    lineage?: ThreadLineage | null;
  }) =>
    candidate.id === bot.mainThreadId || roomThreads.has(candidate.id) || isTaggedBotChat(bot, candidate as ThreadRef);
  if (direct(thread)) return true;
  if (!bot.projectId || thread.projectId !== bot.projectId) return false;
  // Without a rule a helper or a routine keeps the mode T3 gave it: only a Never rule needs them where T3 asks.
  if (!underRules) return false;
  const seen = new Set([thread.id]);
  for (let next = thread.lineage?.parentThreadId ?? thread.lineage?.rootThreadId; next && !seen.has(next);) {
    seen.add(next);
    const parent = byId(next);
    if (!parent) break;
    if (direct(parent)) return true;
    next = parent.lineage?.parentThreadId ?? parent.lineage?.rootThreadId;
  }
  return !bot.adopted;
}
/** What T3's shell stream sends (`orchestration.subscribeShell`): a snapshot, then one event per changed thread. */
type ShellEvent = {
  kind: string;
  snapshot?: { threads?: ThreadRef[] } | null;
  thread?: ThreadRef | null;
  threadId?: string;
};
/** A shell read on one machine's T3 (this one's when no environment is named). */
type Snapshot = (environmentId?: string) => Promise<ThreadRef[]>;
type RoomRef = {
  id: string;
  members: Array<{ slug: string; threadId: string | null; runtimeMode?: string | null }>;
};

const httpError = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/** T3's answer for a thread id it has never seen: the class name (`name` or `_tag`) somewhere in the wire cause. */
export function threadNotFound(error: unknown): boolean {
  const seen = new Set<unknown>();
  const has = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);
    const { name, _tag } = value as { name?: unknown; _tag?: unknown };
    return (
      name === "ProjectionStoreThreadNotFoundError" ||
      _tag === "ProjectionStoreThreadNotFoundError" ||
      Object.values(value).some(has)
    );
  };
  return has(error);
}

/** An error that carries the id of the chat that was (or may have been) created, so a retry recovers that chat. */
const chatFailed = (error: unknown, threadId: string) =>
  Object.assign(
    httpError(
      `Couldn't finish creating the chat: ${(error as Error)?.message ?? error}. Try again to pick it up.`,
      (error as { status?: number })?.status ?? 502,
    ),
    { threadId, cause: error },
  );

/**
 * Puts a bot's saved access mode on one thread, then runs `send` in the bot's queue. Resolves with what `send` resolves
 * with; rejects, without running `send`, when T3 did not acknowledge the mode.
 * `send` has no deadline of its own: a slow send is a slow send, not a lost one (a room dispatch that outlasts a limit
 * would be recorded as failed and its reply lost). The queue waits for it as long as an access call may take; past that
 * the bot's other work goes on, its own thread included. A mode write that lands before T3 takes a late send is the
 * bot's level at that moment, so the send still runs at the bot's current level.
 * It must not call back into the reconciler for the same bot: it would wait for a turn that can't start until it ends.
 */
export type WithThreadAccess = <T>(
  slug: string,
  threadId: string,
  send: (runtimeMode: string) => Promise<T>,
) => Promise<T>;

/** How long one access call to T3 (the mode write, the thread lookup) may take; the client drops it after that. */
export const ACCESS_CALL_TIMEOUT_MS = 15_000;
/** How long opening the shared connection to T3 (the ticket request and the WebSocket) may take. */
export const T3_CONNECT_TIMEOUT_MS = 10_000;
/** A client's own thread id: what a chat creation retried after a lost answer is recognised by. */
const CLIENT_THREAD_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Rejects when `work` hasn't settled in `ms`. Not for RPCs: those use the client's own per-call deadline, which also drops the pending entry. */
export function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(httpError(`T3 did not answer ${what} in ${ms} ms`, 504), { name: "TimeoutError" })),
      ms,
    );
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/**
 * The one place a bot's access level is enforced. Every change goes through one queue per bot, and every run reads
 * the saved level and the global setting again inside that queue, so the last change wins.
 *
 * The level is enforced at the moment of use, not after:
 * - `withThreadAccess` sets one thread's mode, waits for T3's acknowledgement and runs a send in the same queue turn.
 *   A server send (a brief, a room message, an alert) goes through it, so nothing reaches a thread at a mode the bot's
 *   level doesn't allow, and a settings save can't land between the check and the send. A send T3 is slow to answer
 *   holds the queue for one access call's limit at most.
 * - `createChat` creates the thread at the resolved mode, and `reopenChat` sets the mode before it unarchives.
 *   `ensureChat` is the same write for a thread the app is about to send to.
 * - `reconcileAll` brings every thread Kinbot owns to the level: after a level change, a settings save,
 *   and at startup and every reconnect. They never touch what isn't Kinbot's: an adopted bot's project also holds the
 *   user's own T3 conversations.
 * - `noticeShell` watches T3's shell: a thread Kinbot owns whose mode is changed in T3 Code is put back at its bot's
 *   level, in the bot's queue.
 * - A bot whose level did not reach T3 is `pending` until a run does, and the gateway retries it with backoff.
 */
export function createAccessReconciler({
  store,
  bots,
  settings,
  threads,
  thread,
  rooms,
  dispatch,
  chatModel,
  newId = randomUUID,
  callTimeoutMs = ACCESS_CALL_TIMEOUT_MS,
  retryMs = 5_000,
  maxRetryMs = 60_000,
  pending = new Set<string>(),
  onPendingChange = () => {},
  log = () => {},
  environmentOf,
  rules = async () => [],
  beforeSend = async () => {},
  beforeWork = async () => {},
}: {
  store: AccessLevelStore;
  bots: () => Promise<BotRef[]>;
  settings: () => Promise<{ autoReview?: boolean }>;
  /** T3's live threads (the shell snapshot) on one machine's T3: this one's with no id. Only used to find which threads a bot owns. */
  threads: (environmentId?: string) => Promise<ThreadRef[]>;
  /** One thread, archived or not (null: T3 doesn't have it), on the machine `environmentId` names (this one's when it is left out). */
  thread: (threadId: string, options: { timeoutMs: number; environmentId?: string }) => Promise<ThreadRef | null>;
  rooms: {
    list: () => Promise<RoomRef[]>;
    setMember: (roomId: string, slug: string, patch: { runtimeMode: string }) => Promise<unknown>;
  };
  /**
   * `timeoutMs` is the transport's deadline: past it the call fails and the client forgets it (no pending entry is left).
   * `environmentId` is set for a bot on another machine: the command goes to that machine's T3 through the environment pool.
   */
  dispatch: (command: object, options: { timeoutMs: number; environmentId?: string }) => Promise<unknown>;
  /** (#71) The model a new chat of the bot starts on (its default), given what the caller asked for. Null leaves it to T3's project default. */
  chatModel?: (projectId: string, requested: unknown) => Promise<unknown>;
  newId?: () => string;
  /** Every access call to T3 made here gives up after this long. */
  callTimeoutMs?: number;
  /** Backoff of the retry of a level that did not reach T3. */
  retryMs?: number;
  maxRetryMs?: number;
  /** The bots whose level has not been applied yet. The caller may read it to show that. */
  pending?: Set<string>;
  onPendingChange?: (slug: string, pending: boolean) => void;
  log?: (line: string) => void;
  /**
   * The machine a bot's threads live on: the environment id of another machine's T3, or undefined for this one. Every
   * read and write for the bot's threads goes there, so a level travels with the bot. A machine that doesn't answer leaves the
   * bot `pending`, and the gateway retries it with backoff, as it does for this machine's T3.
   */
  environmentOf?: (slug: string) => Promise<string | undefined>;
  /**
   * The bot's approval rules (issue #62). A bot with a "Never" rule runs at T3's `approval-required` mode whatever its
   * level, because T3 asks nothing in Full access and the gateway can only decline what T3 asks about; the gateway then
   * answers for the level (approval-enforcer.mts). Read each time a mode is chosen, so a rule saved a moment ago counts.
   */
  rules?: (slug: string) => Promise<readonly ApprovalRule[]>;
  /** (#423) Before a message of the gateway's goes to a conversation, in the bot's queue. It fails when the message may not be sent. */
  beforeSend?: (threadId: string) => Promise<void>;
  /** (#423) The same, once the conversation has the bot's level. */
  beforeWork?: (threadId: string) => Promise<void>;
}) {
  const queues = new Map<string, Promise<unknown>>();
  /**
   * The chat ids this gateway process chose, or accepted after T3 said it had no such thread, before it created them.
   * Only a reserved id may be recovered after a failure (the thread is found, then finished): an id nobody reserved is
   * never adopted, so a thread that was already there (an untagged conversation in an adopted bot's project) is never
   * tagged and moved to a bot's mode by a chat request. The map is bounded; the oldest are forgotten first.
   */
  const reserved = new Map<string, { slug: string; projectId: string }>();
  const MAX_RESERVED = 256;
  const reserve = (threadId: string, slug: string, projectId: string) => {
    reserved.delete(threadId);
    reserved.set(threadId, { slug, projectId });
    if (reserved.size > MAX_RESERVED) reserved.delete(reserved.keys().next().value!);
  };
  const isReserved = (threadId: string, slug: string, projectId: string) => {
    const mine = reserved.get(threadId);
    return mine?.slug === slug && mine.projectId === projectId;
  };
  /** One run at a time per bot, in the order asked. A failed run doesn't stop the ones behind it. */
  function serial<T>(slug: string, operation: () => Promise<T>): Promise<T> {
    const run = (queues.get(slug) ?? Promise.resolve()).then(operation);
    const tail = run.catch(() => {});
    queues.set(slug, tail);
    void tail.then(() => {
      if (queues.get(slug) === tail) queues.delete(slug);
    });
    return run;
  }

  /** A call T3 never answers fails inside the client, which drops its pending entry: nothing is left behind. */
  const timedOut = (error: unknown, what: string) =>
    isT3Timeout(error)
      ? Object.assign(httpError(`T3 did not answer ${what} in ${callTimeoutMs} ms`, 504), { name: "TimeoutError" })
      : error;
  const send = (command: { type: string; [key: string]: unknown }, environmentId?: string) =>
    dispatch(command, { timeoutMs: callTimeoutMs, ...(environmentId ? { environmentId } : {}) }).catch((error) => {
      throw timedOut(error, command.type);
    });
  /** The thread under that id, or null when T3 has none (it answers an unknown id with a typed not-found error). */
  const lookupThread = (threadId: string, environmentId?: string) =>
    thread(threadId, { timeoutMs: callTimeoutMs, ...(environmentId ? { environmentId } : {}) }).catch((error) => {
      if (threadNotFound(error)) return null;
      throw timedOut(error, "the thread");
    });
  /** T3 refuses any mode, the one it already has too, while a command the bot left running goes on. Then it is asked which it has. */
  async function setMode(threadId: string, runtimeMode: string, environmentId?: string) {
    try {
      await send({ type: "thread.runtime-mode.set", threadId, runtimeMode }, environmentId);
    } catch (error) {
      if (!STILL_RUNS.test(String((error as Error)?.message))) throw error;
      if ((await lookupThread(threadId, environmentId))?.runtimeMode !== runtimeMode) throw error;
    }
  }
  /** Whether a conversation still has more access than its bot's level gives now, as it stays while a command runs in it. */
  async function looser(slug: string, threadId: string): Promise<boolean> {
    const has = (await lookupThread(threadId, await envOf(slug)))?.runtimeMode;
    return MODE_RANK.indexOf(has ?? "") > MODE_RANK.indexOf(await modeFor(slug));
  }
  /** Where the bot's threads live: another machine's environment id, or undefined for this one. */
  const envOf = async (slug: string): Promise<string | undefined> =>
    (await environmentOf?.(slug).catch(() => undefined)) || undefined;
  /** The mode the saved level (else the global default) gives this bot, read now. */
  const modeFor = async (slug: string) =>
    modeUnderRules(effectiveRuntimeMode(await store.get(slug), globalRuntimeMode(await settings())), await rules(slug));
  const exists = async (slug: string) => (await bots()).some((bot) => bot.slug === slug);
  const find = async (slug: string) => {
    const bot = (await bots()).find((candidate) => candidate.slug === slug);
    if (!bot) throw httpError("Bot not found", 404);
    return bot;
  };
  /** The bot's main thread, or one of its tagged chats. Archived or not. */
  async function ownedChat(slug: string, threadId: string) {
    const bot = await find(slug);
    const chat = await lookupThread(threadId, await envOf(slug));
    if (!chat || !(chat.id === bot.mainThreadId || isTaggedBotChat(bot, chat))) {
      throw httpError("That isn't one of this bot's chats.", 404);
    }
    return chat;
  }

  const retry = createReconnector(retryPending, retryMs, maxRetryMs);
  function markPending(slug: string) {
    if (!pending.has(slug)) {
      pending.add(slug);
      onPendingChange(slug, true);
    }
    retry.soon();
  }
  function clearPending(slug: string) {
    if (pending.delete(slug)) onPendingChange(slug, false);
  }

  /**
   * Brings what Kinbot owns of one bot to its level. `snapshot` only finds which threads the bot owns (one shell read
   * can serve a pass over many bots); it can be stale, so what a thread runs is never taken from it: every owned
   * live thread is written, in this bot's queue turn. The write is idempotent.
   */
  async function reconcile(slug: string, snapshot: Snapshot = threads) {
    try {
      await apply(slug, snapshot);
      clearPending(slug);
    } catch (error) {
      markPending(slug);
      throw error;
    }
  }
  async function apply(slug: string, snapshot: Snapshot) {
    const bot = (await bots()).find((candidate) => candidate.slug === slug);
    if (!bot) return;
    const environmentId = await envOf(slug);
    const memberRooms = (await rooms.list()).filter((room) => room.members.some((member) => member.slug === slug));
    const roomThreads = new Set(
      memberRooms.flatMap((room) =>
        room.members.flatMap((member) => (member.slug === slug && member.threadId ? [member.threadId] : [])),
      ),
    );
    const underRules = hasNever(await rules(slug));
    // Which conversation is the bot's isn't known: what is in its project may be it, so there the level tightens, never loosens, and
    // the bot stays pending until it is known.
    const unknown = !!bot.homeProblem && !bot.mainThreadId;
    const everything = await withDeadline(snapshot(environmentId), callTimeoutMs, "the thread list");
    const byId = new Map(everything.map((candidate) => [candidate.id, candidate]));
    const live = everything.filter(
      (candidate) =>
        !candidate.archivedAt && ownsThread(bot, candidate, { roomThreads, byId: (id) => byId.get(id), underRules }),
    );
    // Read after the awaits above: a newer change that was saved meanwhile is the level to apply.
    const runtimeMode = await modeFor(slug);
    if (unknown) {
      const known = new Set(live.map((candidate) => candidate.id));
      const rank = (mode?: string | null) => MODE_RANK.indexOf(mode ?? "");
      for (const candidate of everything) {
        if (candidate.archivedAt || known.has(candidate.id)) continue;
        if (!ownsThread(bot, candidate, { roomThreads, byId: (id) => byId.get(id), underRules: true })) continue;
        if (rank(candidate.runtimeMode) > rank(runtimeMode)) live.push(candidate);
      }
    }
    const results = await Promise.allSettled(
      live.map((candidate) => setMode(candidate.id, runtimeMode, environmentId)),
    );
    const switched = new Set(
      live.filter((_, index) => results[index].status === "fulfilled").map((candidate) => candidate.id),
    );
    for (const room of memberRooms) {
      for (const member of room.members) {
        // A room's stored mode is rewritten only when it differs: the write is a save of the whole rooms file.
        if (
          member.slug === slug &&
          member.threadId &&
          switched.has(member.threadId) &&
          member.runtimeMode !== runtimeMode
        ) {
          await rooms
            .setMember(room.id, slug, { runtimeMode })
            .catch((error) => log(`[access] room ${room.id}: ${error?.message ?? error}`));
        }
      }
    }
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed)
      throw httpError(`Saved, but ${failed} of ${live.length} chats didn't switch. Choose it again to retry.`, 502);
    if (unknown)
      throw httpError(
        "Saved, but Kinbot doesn't know yet which conversation is this bot's. Look in Needs you; it switches once that is settled.",
        502,
      );
  }

  /** One shell read per machine for a pass over many bots: a machine that fails fails only its own bots. */
  function sharedSnapshot(): Snapshot {
    const shells = new Map<string, Promise<ThreadRef[]>>();
    return (environmentId) => {
      const key = environmentId ?? "";
      let shell = shells.get(key);
      if (!shell) shells.set(key, (shell = threads(environmentId)));
      return shell;
    };
  }

  /** Every bot, one queue each, one shell snapshot per machine for the pass. Never throws: a failure is logged, the next run retries. */
  async function reconcileAll() {
    try {
      const snapshot = sharedSnapshot();
      const results = await Promise.allSettled(
        (await bots()).map((bot) => serial(bot.slug, () => reconcile(bot.slug, snapshot))),
      );
      for (const result of results)
        if (result.status === "rejected") log(`[access] ${result.reason?.message ?? result.reason}`);
    } catch (error) {
      log(`[access] reconciling every bot failed: ${(error as Error)?.message ?? error}`);
    }
  }

  /** The reconnector's attempt: reconcile the bots still pending, and fail while any is, so it backs off and tries again. */
  async function retryPending() {
    const slugs = [...pending];
    if (!slugs.length) return;
    const snapshot = sharedSnapshot();
    await Promise.allSettled(slugs.map((slug) => serial(slug, () => reconcile(slug, snapshot))));
    if (pending.size) throw new Error("access not applied yet");
  }

  /**
   * Inside the bot's queue: the mode, acknowledged by T3. A change to the global default is saved outside the queue, so
   * the level is read again after the acknowledgement; if it moved meanwhile the new mode is written and acknowledged
   * too, and the caller never sends at a mode that was already replaced.
   */
  async function applyMode(slug: string, threadId: string) {
    let runtimeMode = await modeFor(slug);
    const environmentId = await envOf(slug);
    for (let writes = 1; ; writes += 1) {
      try {
        await setMode(threadId, runtimeMode, environmentId);
      } catch (error) {
        markPending(slug);
        throw error;
      }
      const latest = await modeFor(slug);
      if (latest === runtimeMode) break;
      if (writes >= 3) throw httpError("The access level kept changing, so nothing was sent. Try again.", 409);
      runtimeMode = latest;
    }
    return runtimeMode;
  }
  /** Runs `send` once its thread is at the bot's mode. The queue waits for it at most `callTimeoutMs`. */
  const withThreadAccess: WithThreadAccess = <T,>(
    slug: string,
    threadId: string,
    work: (runtimeMode: string) => Promise<T>,
  ) => {
    let sending!: Promise<T>;
    return serial(slug, async () => {
      await beforeSend(threadId);
      const mode = await applyMode(slug, threadId);
      await beforeWork(threadId);
      sending = work(mode);
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        sending.catch(() => {}),
        new Promise((resolve) => (timer = setTimeout(resolve, callTimeoutMs))),
      ]);
      clearTimeout(timer);
    }).then(() => sending);
  };
  /**
   * The mode T3's shell last showed per thread. Only a change from it is looked at, so a write of the mode a thread
   * already shows (the gateway's own, seen again) never triggers another.
   */
  const shownModes = new Map<string, string>();
  const repairing = new Set<string>();
  /** The bot whose main thread, tagged chat or room thread this is. */
  async function ownerOf(drifted: ThreadRef) {
    const all = await bots();
    const bot = all.find((candidate) => candidate.mainThreadId === drifted.id || isTaggedBotChat(candidate, drifted));
    if (bot) return bot.slug;
    for (const room of await rooms.list()) {
      const member = room.members.find((candidate) => candidate.threadId === drifted.id);
      if (member) return member.slug;
    }
    return undefined;
  }
  /** A thread's mode changed in T3 away from its bot's: the bot's mode is written again, in the bot's queue. */
  async function repairDrift(drifted: ThreadRef) {
    if (repairing.has(drifted.id)) return;
    repairing.add(drifted.id);
    let slug: string | undefined;
    try {
      slug = await ownerOf(drifted);
      const owner = slug;
      if (!owner) return;
      await serial(owner, async () => {
        const runtimeMode = await modeFor(owner);
        // Read in the queue: a level change or a repair before this one may already have put it back, and a thread the
        // shell no longer shows (archived or removed meanwhile) gets its mode when it is reopened.
        const shown = shownModes.get(drifted.id);
        if (shown === undefined || shown === runtimeMode) return;
        await send({ type: "thread.runtime-mode.set", threadId: drifted.id, runtimeMode });
      });
    } catch (error) {
      if (slug) markPending(slug);
      log(`[access] couldn't put ${drifted.id} back at its bot's level: ${(error as Error)?.message ?? error}`);
    } finally {
      repairing.delete(drifted.id);
    }
  }
  function noticeShell(event: ShellEvent) {
    if (event.kind === "thread.removed" && event.threadId) {
      shownModes.delete(event.threadId);
      return;
    }
    const snapshot = event.kind === "snapshot";
    const changed = snapshot
      ? (event.snapshot?.threads ?? [])
      : event.kind === "thread.updated" && event.thread
        ? [event.thread]
        : [];
    // A full snapshot is every thread T3 has: one removed while the stream was down is forgotten here.
    if (snapshot) {
      const live = new Set(changed.map((candidate) => candidate.id));
      for (const id of shownModes.keys()) if (!live.has(id)) shownModes.delete(id);
    }
    for (const drifted of changed) {
      const mode = drifted.runtimeMode;
      if (!drifted.id || !mode) continue;
      const before = shownModes.get(drifted.id);
      shownModes.set(drifted.id, mode);
      // A first snapshot is the reconcile's to fix (it runs on every connection); after that only a change is looked at.
      if (before === mode || (snapshot && before === undefined) || drifted.archivedAt) continue;
      void repairDrift(drifted);
    }
  }
  const ensureChat = (slug: string, threadId: string) =>
    serial(slug, async () => {
      await ownedChat(slug, threadId);
      return applyMode(slug, threadId);
    });

  return {
    /**
     * Saves the level (`null`: follow the default) and applies it. The save is kept even when T3 refuses part of it.
     * Raising a bot to Full access needs `confirmFullAccess`: the gateway is where that is enforced, not the page.
     */
    setLevel: (slug: string, level: AccessLevel | null, { confirmFullAccess = false } = {}) =>
      serial(slug, async () => {
        // Inside the queue: a bot removed while this waited must not get an entry back.
        if (!(await exists(slug))) throw httpError("Bot not found", 404);
        const globalMode = globalRuntimeMode(await settings());
        const next = effectiveRuntimeMode(level, globalMode);
        if (
          next === "full-access" &&
          effectiveRuntimeMode(await store.get(slug), globalMode) !== "full-access" &&
          !confirmFullAccess
        ) {
          throw httpError(
            "Full access needs your confirmation. Send confirmFullAccess: true once you have confirmed it.",
            409,
            "confirm-full-access",
          );
        }
        await store.set(slug, level);
        await reconcile(slug);
      }),
    withThreadAccess,
    /** The bot's rules changed: its threads are brought to the mode the rules and its level give, in its queue. */
    reapply: (slug: string) => serial(slug, () => reconcile(slug)),
    /**
     * Puts a thread of the bot at its saved mode and resolves with that mode once T3 acknowledged it. The app calls
     * this before it sends to a thread whose mode it saw drift. Only the bot's main thread and chats qualify.
     */
    ensureChat,
    /**
     * `ensureChat` for a thread named by its id alone (the app replays a message to a chat it hasn't loaded): the bot
     * whose main thread or chat it is, else null when it is no bot's. Ownership is checked again in the bot's queue.
     */
    ensureThread: async (threadId: string): Promise<string | null> => {
      const all = await bots();
      let owner = all.find((bot) => bot.mainThreadId === threadId);
      if (!owner) {
        // The chat may live on this machine or on the one of a bot that runs elsewhere: each is asked, a silent one skipped.
        const places = new Set<string | undefined>([undefined]);
        for (const bot of all) places.add(await envOf(bot.slug));
        for (const place of places) {
          const found = place ? await lookupThread(threadId, place).catch(() => null) : await lookupThread(threadId);
          owner = found ? all.find((bot) => isTaggedBotChat(bot, found)) : undefined;
          if (owner) break;
        }
      }
      return owner ? ensureChat(owner.slug, threadId) : null;
    },
    /**
     * A new chat of the bot: created at the mode the saved level gives it now, tagged as a bot chat. `threadId`, when
     * the caller picked one, makes a retry safe: a chat T3 already has under that id is finished (mode, tag), never
     * created twice. A failure after the id was chosen carries it (`error.threadId`). Only an id this gateway reserved
     * before it created the thread is recovered; a thread that already exists under any other id is refused (409).
     */
    createChat: (
      slug: string,
      { modelSelection = null, threadId: requested }: { modelSelection?: unknown; threadId?: string } = {},
    ) =>
      serial(slug, async () => {
        const bot = await find(slug);
        if (!bot.projectId) throw httpError(`${slug} has no T3 project yet.`, 409, "no-project");
        if (requested !== undefined && !CLIENT_THREAD_ID.test(requested)) {
          throw httpError("threadId must be 8 to 64 letters, digits or dashes.", 400);
        }
        const threadId = requested ?? newId();
        const runtimeMode = await modeFor(slug);
        const environmentId = await envOf(slug);
        // (#71) The chat starts on the bot's default model and effort, not on whatever the main chat is using now.
        // (#306) A bot whose organization has no AI account of its own gets no chat, never one on another's account.
        const chosenModel =
          (await chatModel?.(bot.projectId, modelSelection).catch((error) => {
            if ((error as { code?: unknown })?.code === "org-no-account") throw error;
            return null;
          })) ?? modelSelection;
        const lookup = () => lookupThread(threadId, environmentId);
        let existing: ThreadRef | null = null;
        if (isReserved(threadId, slug, bot.projectId)) {
          // A retry of a creation whose answer was lost: T3 may already have the thread this gateway was making.
          existing = await lookup().catch(() => null);
        } else {
          // Not a chat this gateway is making: T3 must not have a thread under that id, whatever it is. After a gateway
          // restart the lost-answer recovery is gone, so a thread that exists under a client id is refused, never adopted.
          const found = requested
            ? await lookup().catch((error) => {
                throw httpError(`Couldn't check that chat id with T3: ${(error as Error)?.message ?? error}`, 502);
              })
            : null;
          if (found) {
            throw httpError(
              "T3 already has a thread under that chat id and this gateway didn't create it, so it was left alone. Start a new chat.",
              409,
              "chat-id-taken",
            );
          }
          reserve(threadId, slug, bot.projectId);
        }
        if (!existing) {
          try {
            await send(
              {
                type: "thread.create",
                createdBy: "user",
                creationSource: "web",
                threadId,
                projectId: bot.projectId,
                title: NEW_CHAT_TITLE,
                modelSelection: chosenModel,
                runtimeMode,
                interactionMode: "default",
                branch: null,
                worktreePath: null,
              },
              environmentId,
            );
          } catch (error) {
            // The answer may be the only thing that was lost: if T3 has the thread, finish it instead of failing.
            existing = await lookup().catch(() => null);
            if (!existing) throw chatFailed(error, threadId);
          }
        }
        try {
          if (existing) await send({ type: "thread.runtime-mode.set", threadId, runtimeMode }, environmentId);
          if (!existing?.tags?.includes(CHAT_TAG)) {
            await send({ type: "thread.tag.set", threadId, tag: CHAT_TAG, tagged: true }, environmentId);
          }
        } catch (error) {
          // The thread exists but isn't finished. It is kept, not deleted: retrying with this id finishes it.
          markPending(slug);
          throw chatFailed(error, threadId);
        }
        return { threadId };
      }),
    /** Reopens an archived chat of the bot: its mode is set first, and it stays archived when that fails. */
    reopenChat: (slug: string, threadId: string) =>
      serial(slug, async () => {
        const chat = await ownedChat(slug, threadId);
        await applyMode(slug, threadId);
        if (chat.archivedAt) await send({ type: "thread.unarchive", threadId }, await envOf(slug));
      }),
    /** Runs a change to the bot's existence (delete, release) in the bot's queue, then forgets its level. */
    removeBot: <T,>(slug: string, remove: () => Promise<T>) =>
      serial(slug, async () => {
        const result = await remove();
        await store.remove(slug);
        clearPending(slug);
        return result;
      }),
    /** Startup, a T3 reconnect, a settings save (explicit levels too): every bot, one shell snapshot. */
    reconcileAll,
    /** Every event of T3's shell stream: a Kinbot thread whose mode was changed in T3 Code is put back. */
    noticeShell,
    looser,
    /** The bots whose level has not reached all of their threads yet. */
    pending: () => pending as ReadonlySet<string>,
  };
}
export type AccessReconciler = ReturnType<typeof createAccessReconciler>;

/**
 * One connection to T3 at a time. Callers that arrive while it is opening share that attempt, so a start or a drop
 * ends in one new connection and one `onConnected`, not one per caller. A socket that closes after it was replaced
 * (or after it was dropped) is ignored: only the current connection's close is a loss.
 *
 * Opening is bounded (`openTimeoutMs`): an attempt that fails or times out clears the pending slot, so the next caller
 * starts a fresh one, and tells `onFailed` so a caller can back off and retry. A connection that finishes opening
 * after its deadline is handed to `close`, never kept.
 */
export function createSharedConnection<C>({
  open,
  watchClose,
  onConnected = () => {},
  onLost = () => {},
  onFailed = () => {},
  close = () => {},
  openTimeoutMs = T3_CONNECT_TIMEOUT_MS,
}: {
  open: () => Promise<C>;
  /** Calls `closed` once when `connection`'s socket closes. */
  watchClose: (connection: C, closed: () => void) => void;
  onConnected?: (connection: C) => void;
  onLost?: () => void;
  /** An attempt failed or timed out. */
  onFailed?: (error: unknown) => void;
  /** Closes a connection nobody will use (one that opened after its deadline). */
  close?: (connection: C) => void;
  openTimeoutMs?: number;
}) {
  let current: C | null = null;
  let pending: Promise<C> | null = null;
  function attempt(): Promise<C> {
    let late = false;
    const opening = open();
    opening.then(
      (connection) => {
        if (late) close(connection);
      },
      () => {},
    );
    return withDeadline(opening, openTimeoutMs, "the connection to T3").then(
      (connection) => {
        watchClose(connection, () => {
          if (current !== connection) return;
          current = null;
          onLost();
        });
        current = connection;
        onConnected(connection);
        return connection;
      },
      (error) => {
        late = true;
        onFailed(error);
        throw error;
      },
    );
  }
  function get(): Promise<C> {
    if (current) return Promise.resolve(current);
    const attempting = (pending ??= attempt());
    void attempting.then(
      () => {},
      () => {},
    );
    // Cleared once it settles, whichever way: the next caller after a failure starts a fresh attempt.
    return attempting.finally(() => {
      if (pending === attempting) pending = null;
    });
  }
  return { get };
}

/**
 * Keeps trying `connect` until it works, and again whenever the connection drops (`soon`). One attempt at a time,
 * and a failing T3 is asked less and less often (doubling from `retryMs`, never more than `maxRetryMs`), so a T3
 * that stays down isn't hammered. The gateway connects to T3 lazily; this makes the first connection happen at
 * startup and a lost one come back even when nobody asks for T3, so the access levels are reapplied without a request.
 */
export function createReconnector(
  connect: () => Promise<unknown>,
  retryMs = 5_000,
  maxRetryMs = 60_000,
  later: (job: () => void, ms: number) => void = (job, ms) => void setTimeout(job, ms).unref?.(),
) {
  let waiting = false;
  let running = false;
  let failures = 0;
  const attempt = () => {
    waiting = false;
    running = true;
    connect().then(
      () => {
        failures = 0;
        running = false;
      },
      () => {
        failures += 1;
        running = false;
        soon(Math.min(maxRetryMs, retryMs * 2 ** (failures - 1)));
      },
    );
  };
  function soon(delayMs = retryMs) {
    if (waiting || running) return;
    waiting = true;
    later(attempt, delayMs);
  }
  return { soon };
}
