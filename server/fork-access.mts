// fork: a bot's access level (delivery 4). The level is operator state, kept in `<appDir>/access-levels.json`,
// never in the bot's own `.bot/bot.json`: Threebot tells every bot to edit that file, so a level kept there could be
// raised by the bot itself. The mapping from level to T3's runtime mode is shared/access-level.mts.
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  effectiveRuntimeMode,
  globalRuntimeMode,
  parseAccessLevel,
  type AccessLevel,
} from "../shared/access-level.mts";
import { isTaggedBotChat, type BotChatThread } from "../shared/bot-chat.mts";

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
type RoomRef = { id: string; members: Array<{ slug: string; threadId: string | null }> };

const httpError = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/**
 * Makes T3's runtime mode on a bot's threads match its saved level, one bot at a time. Everything that changes
 * what a bot's mode should be goes through here, so the level the app shows and the mode T3 runs with can't drift.
 *
 * It only touches what Kinbot owns: the bot's main thread, its tagged chats and its room threads. An adopted bot's
 * project also holds the user's own T3 conversations, and those are never changed.
 */
export function createAccessReconciler({
  store,
  bots,
  settings,
  threads,
  rooms,
  dispatch,
  log = () => {},
}: {
  store: AccessLevelStore;
  bots: () => Promise<BotRef[]>;
  settings: () => Promise<{ autoReview?: boolean }>;
  /** T3's live threads (the shell snapshot). */
  threads: () => Promise<ThreadRef[]>;
  rooms: {
    list: () => Promise<RoomRef[]>;
    setMember: (roomId: string, slug: string, patch: { runtimeMode: string }) => Promise<unknown>;
  };
  dispatch: (command: object) => Promise<unknown>;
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

  async function reconcile(slug: string) {
    const bot = (await bots()).find((candidate) => candidate.slug === slug);
    if (!bot) return;
    const memberRooms = (await rooms.list()).filter((room) => room.members.some((member) => member.slug === slug));
    const roomThreads = new Set(
      memberRooms.flatMap((room) =>
        room.members.flatMap((member) => (member.slug === slug && member.threadId ? [member.threadId] : [])),
      ),
    );
    const owned = (thread: ThreadRef) =>
      thread.id === bot.mainThreadId || roomThreads.has(thread.id) || isTaggedBotChat(bot, thread);
    const live = (await threads()).filter((thread) => !thread.archivedAt && owned(thread));
    // Read after the awaits above: a newer change that was saved meanwhile is the level to apply.
    const level = await store.get(slug);
    const runtimeMode = effectiveRuntimeMode(level, globalRuntimeMode(await settings()));
    const results = await Promise.allSettled(
      live.map((thread) =>
        thread.runtimeMode === runtimeMode
          ? Promise.resolve()
          : dispatch({ type: "thread.runtime-mode.set", threadId: thread.id, runtimeMode }),
      ),
    );
    const switched = new Set(
      live.filter((_, index) => results[index].status === "fulfilled").map((thread) => thread.id),
    );
    for (const room of memberRooms) {
      for (const member of room.members) {
        if (member.slug === slug && member.threadId && switched.has(member.threadId)) {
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

  const exists = async (slug: string) => (await bots()).some((bot) => bot.slug === slug);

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
    /** Applies what is saved now, for a bot whose threads may have changed (not its level). Idempotent. */
    reconcileBot: (slug: string) => serial(slug, () => reconcile(slug)),
    /** Applies what is saved now, 404 when the bot is gone. The route behind "a thread was just created or reopened". */
    applyCurrent: (slug: string) =>
      serial(slug, async () => {
        if (!(await exists(slug))) throw httpError("Bot not found", 404);
        await reconcile(slug);
      }),
    /** Runs a change to the bot's existence (delete, release) in the bot's queue, then forgets its level. */
    removeBot: <T,>(slug: string, remove: () => Promise<T>) =>
      serial(slug, async () => {
        const result = await remove();
        await store.remove(slug);
        return result;
      }),
    /** Every bot, one queue each: startup, a T3 reconnect, a settings save. A failure is logged, the next run retries. */
    async reconcileAll() {
      const results = await Promise.allSettled(
        (await bots()).map((bot) => serial(bot.slug, () => reconcile(bot.slug))),
      );
      for (const result of results)
        if (result.status === "rejected") log(`[access] ${result.reason?.message ?? result.reason}`);
    },
    /** The global setting changed: every bot without its own level follows it, in every thread. */
    async reconcileDefaults() {
      const levels = await store.all();
      const followers = (await bots()).filter((bot) => !levels.has(bot.slug));
      const results = await Promise.allSettled(followers.map((bot) => serial(bot.slug, () => reconcile(bot.slug))));
      for (const result of results)
        if (result.status === "rejected") log(`[access] ${result.reason?.message ?? result.reason}`);
    },
  };
}
export type AccessReconciler = ReturnType<typeof createAccessReconciler>;

/**
 * Keeps trying `connect` until it works, and again whenever the connection drops (`soon`). One attempt at a time.
 * The gateway connects to T3 lazily; this makes the first connection happen at startup and a lost one come back
 * even when nobody asks for T3, so the access levels are reapplied without waiting for a request.
 */
export function createReconnector(connect: () => Promise<unknown>, retryMs = 5_000) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const attempt = () => {
    timer = null;
    connect().catch(() => soon());
  };
  function soon(delayMs = retryMs) {
    if (timer) return;
    timer = setTimeout(attempt, delayMs);
    timer.unref?.();
  }
  return { soon };
}
