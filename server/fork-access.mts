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

export type AccessLevels = Record<string, AccessLevel>;

/** The saved levels, one writer at a time and replaced atomically. A bot with no entry follows the global default. */
export function createAccessLevelStore({ file }: { file: string }) {
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function read(): Promise<AccessLevels> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(
        `Kinbot couldn't read ${file}, so it won't guess any bot's access level. Fix or remove that file.`,
        {
          cause: error,
        },
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const levels: AccessLevels = {};
    for (const [slug, value] of Object.entries(parsed)) {
      const level = parseAccessLevel(value);
      if (level) levels[slug] = level;
    }
    return levels;
  }

  async function write(levels: AccessLevels) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(levels, null, 2) + "\n");
    await fs.rename(`${file}.tmp`, file);
  }

  return {
    all: () => exclusive(read),
    get: (slug: string) => exclusive(async () => (await read())[slug]),
    /** `null` clears the entry: the bot follows the global default again. */
    set: (slug: string, level: AccessLevel | null) =>
      exclusive(async () => {
        const { [slug]: _previous, ...rest } = await read();
        await write(level ? { ...rest, [slug]: level } : rest);
      }),
    remove: (slug: string) =>
      exclusive(async () => {
        const levels = await read();
        if (!(slug in levels)) return;
        const { [slug]: _removed, ...rest } = levels;
        await write(rest);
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
  const level = levels[bot.slug];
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

type ThreadRef = { id: string; projectId?: string | null; archivedAt?: string | null };
type BotRef = { slug: string; projectId?: string | null; mainThreadId?: string | null };
type RoomRef = { id: string; members: Array<{ slug: string; threadId: string | null }> };

/**
 * Makes T3's runtime mode on a bot's threads match its saved level, one bot at a time. Everything that changes
 * what a bot's mode should be goes through here, so the level the app shows and the mode T3 runs with can't drift.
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
    const live = (await threads()).filter(
      (thread) =>
        !thread.archivedAt && ((bot.projectId && thread.projectId === bot.projectId) || roomThreads.has(thread.id)),
    );
    // Read after the awaits above: a newer change that was saved meanwhile is the level to apply.
    const level = await store.get(slug);
    const runtimeMode = effectiveRuntimeMode(level, globalRuntimeMode(await settings()));
    const results = await Promise.allSettled(
      live.map((thread) => dispatch({ type: "thread.runtime-mode.set", threadId: thread.id, runtimeMode })),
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
      throw Object.assign(
        new Error(`Saved, but ${failed} of ${live.length} chats didn't switch. Choose it again to retry.`),
        { status: 502 },
      );
  }

  return {
    /** Saves the level (`null`: follow the default) and applies it. The save is kept even when T3 refuses part of it. */
    setLevel: (slug: string, level: AccessLevel | null) =>
      serial(slug, async () => {
        await store.set(slug, level);
        await reconcile(slug);
      }),
    /** Applies what is saved now, for a bot whose threads may have changed (not its level). */
    reconcileBot: (slug: string) => serial(slug, () => reconcile(slug)),
    /** The global setting changed: every bot without its own level follows it, in every thread. */
    async reconcileDefaults() {
      const levels = await store.all();
      const followers = (await bots()).filter((bot) => !levels[bot.slug]);
      const results = await Promise.allSettled(followers.map((bot) => serial(bot.slug, () => reconcile(bot.slug))));
      for (const result of results)
        if (result.status === "rejected") log(`[access] ${result.reason?.message ?? result.reason}`);
    },
  };
}
export type AccessReconciler = ReturnType<typeof createAccessReconciler>;
