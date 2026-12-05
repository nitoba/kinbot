// fork: a bot's access level (delivery 4). The level is operator state, kept in `<appDir>/access-levels.json`,
// never in the bot's own `.bot/bot.json`: Threebot tells every bot to edit that file, so a level kept there could be
// raised by the bot itself. The mapping from level to T3's runtime mode is shared/access-level.mts.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  effectiveRuntimeMode,
  globalRuntimeMode,
  parseAccessLevel,
  type AccessLevel,
} from "../shared/access-level.mts";
import { CHAT_TAG, NEW_CHAT_TITLE, isTaggedBotChat, type BotChatThread } from "../shared/bot-chat.mts";

/** A bot's own level by slug. A Map, so a slug like `constructor` is never read off the prototype. */
export type AccessLevels = ReadonlyMap<string, AccessLevel>;

/** The saved levels, one writer at a time and replaced atomically. A bot with no entry follows the global default. */
export function createAccessLevelStore({ file }: { file: string }) {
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
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(Object.fromEntries(levels), null, 2) + "\n");
    await fs.rename(`${file}.tmp`, file);
  }

  return {
    all: () => exclusive(read),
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
 * A bot as the API returns it: the saved level, whatever its bot.json says. A bot that wrote `accessLevel`
 * into its own bot.json gets nothing from it.
 */
export function withLevel<T extends { slug: string }>(bot: T, levels: AccessLevels): T {
  const { accessLevel: _own, ...rest } = bot as T & { accessLevel?: unknown };
  const level = levels.get(bot.slug);
  return (level ? { ...rest, accessLevel: level } : rest) as T;
}

export async function withLevels<T extends { slug: string }>(bots: T[], store: AccessLevelStore): Promise<T[]> {
  const levels = await store.all();
  return bots.map((bot) => withLevel(bot, levels));
}

export async function withSavedLevel<T extends { slug: string }>(
  bot: T | null,
  store: AccessLevelStore,
): Promise<T | null> {
  return bot ? withLevel(bot, await store.all()) : null;
}

/** A save through the API never carries a level: the level has its own route. */
export function withoutLevel<T extends object>(patch: T): T {
  if (!patch || typeof patch !== "object" || !("accessLevel" in patch)) return patch;
  const { accessLevel: _ignored, ...rest } = patch as T & { accessLevel?: unknown };
  return rest as T;
}

type ThreadRef = {
  id: string;
  projectId?: string | null;
  archivedAt?: string | null;
  runtimeMode?: string | null;
  tags?: readonly string[] | null;
  lineage?: BotChatThread["lineage"];
};
type BotRef = { slug: string; projectId?: string | null; mainThreadId?: string | null };
type RoomRef = {
  id: string;
  members: Array<{ slug: string; threadId: string | null; runtimeMode?: string | null }>;
};

const httpError = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/** Puts a bot's saved access mode on one thread; resolves with that mode once T3 acknowledged it, else rejects. */
export type EnsureThreadAccess = (slug: string, threadId: string) => Promise<string>;

/** How long one call to T3 may take before the queue behind it is freed. */
export const ACCESS_CALL_TIMEOUT_MS = 15_000;

/** Rejects when `work` hasn't settled in `ms`: a call T3 never answers can't hold a bot's queue forever. */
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
 * - `ensureThreadAccess` sets one thread's mode and resolves only once T3 acknowledged it. A server send (a brief, a
 *   room message) awaits it before it dispatches, so nothing reaches a thread at a mode the bot's level doesn't allow.
 * - `createChat` creates the thread at the resolved mode, and `reopenChat` sets the mode before it unarchives.
 * - `reconcileAll`/`reconcileBot` bring every thread Kinbot owns to the level: after a level change, a settings save,
 *   and at startup and every reconnect. They never touch what isn't Kinbot's: an adopted bot's project also holds the
 *   user's own T3 conversations.
 */
export function createAccessReconciler({
  store,
  bots,
  settings,
  threads,
  thread,
  rooms,
  dispatch,
  newId = randomUUID,
  callTimeoutMs = ACCESS_CALL_TIMEOUT_MS,
  log = () => {},
}: {
  store: AccessLevelStore;
  bots: () => Promise<BotRef[]>;
  settings: () => Promise<{ autoReview?: boolean }>;
  /** T3's live threads (the shell snapshot). */
  threads: () => Promise<ThreadRef[]>;
  /** One thread, archived or not (null: T3 doesn't have it). */
  thread: (threadId: string) => Promise<ThreadRef | null>;
  rooms: {
    list: () => Promise<RoomRef[]>;
    setMember: (roomId: string, slug: string, patch: { runtimeMode: string }) => Promise<unknown>;
  };
  dispatch: (command: object) => Promise<unknown>;
  newId?: () => string;
  /** Every call to T3 made here gives up after this long. */
  callTimeoutMs?: number;
  log?: (line: string) => void;
}) {
  const queues = new Map<string, Promise<unknown>>();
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

  const send = (command: { type: string; [key: string]: unknown }) =>
    withDeadline(dispatch(command), callTimeoutMs, command.type);
  /** The mode the saved level (else the global default) gives this bot, read now. */
  const modeFor = async (slug: string) =>
    effectiveRuntimeMode(await store.get(slug), globalRuntimeMode(await settings()));
  const exists = async (slug: string) => (await bots()).some((bot) => bot.slug === slug);
  const find = async (slug: string) => {
    const bot = (await bots()).find((candidate) => candidate.slug === slug);
    if (!bot) throw httpError("Bot not found", 404);
    return bot;
  };

  /** Brings what Kinbot owns of one bot to its level. `snapshot` lets a pass over many bots read the shell once. */
  async function reconcile(slug: string, snapshot: () => Promise<ThreadRef[]> = threads) {
    const bot = (await bots()).find((candidate) => candidate.slug === slug);
    if (!bot) return;
    const memberRooms = (await rooms.list()).filter((room) => room.members.some((member) => member.slug === slug));
    const roomThreads = new Set(
      memberRooms.flatMap((room) =>
        room.members.flatMap((member) => (member.slug === slug && member.threadId ? [member.threadId] : [])),
      ),
    );
    const owned = (candidate: ThreadRef) =>
      candidate.id === bot.mainThreadId || roomThreads.has(candidate.id) || isTaggedBotChat(bot, candidate);
    const live = (await withDeadline(snapshot(), callTimeoutMs, "the thread list")).filter(
      (candidate) => !candidate.archivedAt && owned(candidate),
    );
    // Read after the awaits above: a newer change that was saved meanwhile is the level to apply.
    const runtimeMode = await modeFor(slug);
    const results = await Promise.allSettled(
      live.map((candidate) =>
        candidate.runtimeMode === runtimeMode
          ? Promise.resolve()
          : send({ type: "thread.runtime-mode.set", threadId: candidate.id, runtimeMode }),
      ),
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
  }

  /** Every bot, one queue each, one shell snapshot for the pass. Never throws: a failure is logged, the next run retries. */
  async function reconcileAll() {
    try {
      let shell: Promise<ThreadRef[]> | null = null;
      const snapshot = () => (shell ??= threads());
      const results = await Promise.allSettled(
        (await bots()).map((bot) => serial(bot.slug, () => reconcile(bot.slug, snapshot))),
      );
      for (const result of results)
        if (result.status === "rejected") log(`[access] ${result.reason?.message ?? result.reason}`);
    } catch (error) {
      log(`[access] reconciling every bot failed: ${(error as Error)?.message ?? error}`);
    }
  }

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
    /**
     * Puts one thread of the bot at its saved mode and resolves only when T3 acknowledged it; rejects otherwise.
     * A server send awaits this before it dispatches, and doesn't dispatch when this rejects.
     */
    ensureThreadAccess: (slug: string, threadId: string) =>
      serial(slug, async () => {
        const runtimeMode = await modeFor(slug);
        await send({ type: "thread.runtime-mode.set", threadId, runtimeMode });
        return runtimeMode;
      }),
    /** A new chat of the bot: created at the mode the saved level gives it now, tagged as a bot chat. */
    createChat: (slug: string, { modelSelection = null }: { modelSelection?: unknown } = {}) =>
      serial(slug, async () => {
        const bot = await find(slug);
        if (!bot.projectId) throw httpError(`${slug} has no T3 project yet.`, 409, "no-project");
        const runtimeMode = await modeFor(slug);
        const threadId = newId();
        await send({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          threadId,
          projectId: bot.projectId,
          title: NEW_CHAT_TITLE,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        try {
          await send({ type: "thread.tag.set", threadId, tag: CHAT_TAG, tagged: true });
        } catch (error) {
          // An untagged thread would sit in the bot's project as nobody's chat.
          await send({ type: "thread.delete", threadId }).catch(() => {});
          throw error;
        }
        return { threadId };
      }),
    /** Reopens an archived chat of the bot: its mode is set first, and it stays archived when that fails. */
    reopenChat: (slug: string, threadId: string) =>
      serial(slug, async () => {
        const bot = await find(slug);
        const chat = await withDeadline(thread(threadId), callTimeoutMs, "the thread");
        if (!chat || !(chat.id === bot.mainThreadId || isTaggedBotChat(bot, chat))) {
          throw httpError("That isn't one of this bot's chats.", 404);
        }
        await send({ type: "thread.runtime-mode.set", threadId, runtimeMode: await modeFor(slug) });
        if (chat.archivedAt) await send({ type: "thread.unarchive", threadId });
      }),
    /** Runs a change to the bot's existence (delete, release) in the bot's queue, then forgets its level. */
    removeBot: <T,>(slug: string, remove: () => Promise<T>) =>
      serial(slug, async () => {
        const result = await remove();
        await store.remove(slug);
        return result;
      }),
    /** Startup, a T3 reconnect, a settings save (explicit levels too): every bot, one shell snapshot. */
    reconcileAll,
  };
}
export type AccessReconciler = ReturnType<typeof createAccessReconciler>;

/**
 * One connection to T3 at a time. Callers that arrive while it is opening share that attempt, so a start or a drop
 * ends in one new connection and one `onConnected`, not one per caller. A socket that closes after it was replaced
 * (or after it was dropped) is ignored: only the current connection's close is a loss.
 */
export function createSharedConnection<C>({
  open,
  watchClose,
  onConnected = () => {},
  onLost = () => {},
}: {
  open: () => Promise<C>;
  /** Calls `closed` once when `connection`'s socket closes. */
  watchClose: (connection: C, closed: () => void) => void;
  onConnected?: (connection: C) => void;
  onLost?: () => void;
}) {
  let current: C | null = null;
  let pending: Promise<C> | null = null;
  function get(): Promise<C> {
    if (current) return Promise.resolve(current);
    pending ??= open()
      .then((connection) => {
        watchClose(connection, () => {
          if (current !== connection) return;
          current = null;
          onLost();
        });
        current = connection;
        onConnected(connection);
        return connection;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }
  return { get };
}

/**
 * Keeps trying `connect` until it works, and again whenever the connection drops (`soon`). One attempt at a time,
 * and a failing T3 is asked less and less often (doubling from `retryMs`, never more than `maxRetryMs`), so a T3
 * that stays down isn't hammered. The gateway connects to T3 lazily; this makes the first connection happen at
 * startup and a lost one come back even when nobody asks for T3, so the access levels are reapplied without a request.
 */
export function createReconnector(connect: () => Promise<unknown>, retryMs = 5_000, maxRetryMs = 60_000) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let failures = 0;
  const attempt = () => {
    timer = null;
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
    if (timer || running) return;
    timer = setTimeout(attempt, delayMs);
    timer.unref?.();
  }
  return { soon };
}
