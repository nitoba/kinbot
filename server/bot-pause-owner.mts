// Whose work something would be, for a bot's pause: a conversation, a new one in a project, or a routine. Null when it is no bot's (the
// person's own). An answer that didn't come is not "nobody's": it throws, and what asked doesn't start.
import { promises as fs } from "node:fs";
import { isTaggedBotChat } from "../shared/bot-chat.mts";
import { adoptedRegistryFile } from "./adopted-bots.mts";
import { botThreadOwner, type BotThread } from "./auto-update.mts";
import type { Start } from "./bot-pause-gate.mts";
import type { PauseTask, PauseThread } from "./bot-pause-types.mts";
import { withRoomThreads } from "./bot-talk.mts";
import type { Bot } from "./main-bot.mts";
import { threadNotFound } from "./t3rpc.mts";

type OwnedBot = Pick<Bot, "slug" | "name" | "projectId" | "mainThreadId"> & { adopted?: boolean };
type Members = { slug: string; threadId?: string | null }[];
type PauseRoom = {
  id: string;
  name: string;
  privateChat?: unknown;
  members: Members;
  formerMembers: Members;
  turns: {
    id: string;
    text: string;
    author?: { name: string; serverOwner?: boolean } | null;
    runs: { slug: string; messageId?: string }[];
  }[];
};
type Thread = Pick<BotThread, "id" | "projectId" | "lineage"> & { tags?: string[] | null };

const FRESH_MS = 60_000;

/** Whether a bot's folder is gone, or its project let go: a file that can't be read now, or a disk that isn't there, is no answer. */
export async function botGone(botsRoot: string, slug: string): Promise<boolean> {
  const adopted = await fs.readFile(adoptedRegistryFile(botsRoot), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (adopted !== null) {
    const list = JSON.parse(adopted)?.bots;
    if (!Array.isArray(list)) throw new Error("the adopted bots can't be read");
    if (list.some((one: { slug?: unknown } | null) => one?.slug === slug)) return false;
  }
  return !(await fs.readdir(botsRoot)).includes(slug);
}

export function createPauseOwner<B extends OwnedBot, T extends PauseTask>({
  bots,
  rooms,
  thread,
  threadsOn,
  tasksOn,
  taskOwner,
  environmentOf,
  now = Date.now,
}: {
  bots: () => Promise<B[]>;
  /** Rooms and private chats. */
  rooms: () => Promise<PauseRoom[]>;
  /** A conversation as T3 has it on record; throws when it doesn't answer or has none. */
  thread: (environmentId: string | null, threadId: string) => Promise<Thread | null | undefined>;
  threadsOn: (environmentId: string | null) => Promise<(PauseThread & Thread)[]>;
  tasksOn: (environmentId: string | null) => Promise<T[]>;
  taskOwner: (task: T, bots: B[]) => Promise<{ slug: string } | "ambiguous" | null>;
  environmentOf: (slug: string) => Promise<string | null>;
  now?: () => number;
}) {
  const known = new Map<string, { slug: string | null; at: number }>();
  const finder = async () => {
    const [all, talks] = await Promise.all([bots(), rooms()]);
    const owned = withRoomThreads(all, talks);
    const direct = botThreadOwner(owned);
    return (one: Thread) => (direct(one) ?? all.find((bot) => isTaggedBotChat(bot, one)))?.slug ?? null;
  };

  async function ownerOfTask(environmentId: string | null, id: string): Promise<string | null> {
    const key = `task:${id}`;
    const found = known.get(key);
    if (found && now() - found.at < FRESH_MS) return found.slug;
    const task = (await tasksOn(environmentId)).find((one) => one.id === id);
    if (!task) return null; // T3 has no such routine: it says so itself
    const owner = await taskOwner(task, await bots());
    if (owner === "ambiguous") throw new Error("whose routine that is can't be told");
    known.set(key, { slug: owner?.slug ?? null, at: now() });
    return owner?.slug ?? null;
  }

  return {
    async ownerOf(environmentId: string | null, { threadId, projectId, taskId }: Start): Promise<string | null> {
      if (taskId) return ownerOfTask(environmentId, taskId);
      if (!threadId) {
        const bot = projectId ? (await bots()).find((one) => one.projectId === projectId) : undefined;
        return bot && !bot.adopted ? bot.slug : null; // an adopted project is also where the person works by themselves
      }
      const main = (await bots()).find((one) => one.mainThreadId === threadId);
      if (main) return main.slug;
      const found = known.get(threadId);
      if (found && now() - found.at < FRESH_MS) return found.slug;
      const owner = await finder();
      let slug = owner({ id: threadId });
      if (!slug) {
        let one: Thread | null | undefined;
        try {
          one = await thread(environmentId, threadId);
        } catch (error) {
          if (threadNotFound(error)) return null;
          throw error;
        }
        if (!one) throw new Error("whose conversation that is can't be told");
        slug = owner({ ...one, id: threadId });
      }
      known.set(threadId, { slug, at: now() });
      if (known.size > 2_000) known.delete(known.keys().next().value!);
      return slug;
    },
    async threads(slug: string): Promise<PauseThread[]> {
      const machine = await environmentOf(slug);
      const [list, owner] = await Promise.all([threadsOn(machine), finder()]);
      return list.filter((one) => owner(one) === slug);
    },
    async tasks(slug: string): Promise<T[]> {
      const machine = await environmentOf(slug);
      const [list, all] = await Promise.all([tasksOn(machine), bots()]);
      const mine: T[] = [];
      for (const task of list) {
        const owner = await taskOwner(task, all);
        if (owner && owner !== "ambiguous" && owner.slug === slug) mine.push(task);
      }
      return mine;
    },
    /** The room's turn a message in a member's conversation belongs to. Throws rather than take a room's for anybody's own. */
    async roomTurn({ id, lineage }: Pick<PauseThread, "id" | "lineage">, messageId: string) {
      const above = [lineage?.parentThreadId, lineage?.rootThreadId].filter(Boolean);
      for (const room of await rooms()) {
        const threads = [...room.members, ...room.formerMembers].map((member) => member.threadId).filter(Boolean);
        if (!threads.includes(id)) {
          if (above.some((one) => threads.includes(one))) return "helper" as const;
          continue;
        }
        const turn = room.turns.find((one) => one.runs.some((run) => run.messageId === messageId));
        if (!turn) throw new Error("the room's turn of a message isn't there");
        return {
          id: room.id,
          name: room.name,
          turnId: turn.id,
          text: turn.text,
          ...(turn.author?.name && !turn.author.serverOwner ? { who: turn.author.name } : {}),
          ...(room.privateChat ? { private: true } : {}),
        };
      }
      return null;
    },
  };
}
