// When a bot's memory is put in two parts, and what the owner does with them (`own-memory.mts` keeps them). gateway.mts gives it what it
// knows of people, rooms, sessions and routines. Only the server's owner reaches these routes (route-classes.mts):
//   POST /api/own-memory/:slug/sides   { ids, to: "mine" | "common" } -> { moved, already }   already: another device moved those first
//   POST /api/own-memory/:slug/split   { do: "seen" | "keep" | "join" | "again" } -> { split }
//   GET  /api/own-memory-hints/:room -> { hint: { slug, turnId, entry, readers } | null }   what a bot knows only with the owner (own-memory-hint.mts)
//   POST /api/own-memory-hints/:room { slug, id } -> { ok }           not now
//   GET  /api/own-memory/:slug/start?thread= -> { missed }            a conversation of the owner's that started without their part
//   POST /api/own-memory/:slug/start   { thread } -> { ok }           it starts again at the next message
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MemoryEntry, MemoryReader, MemorySide, MemorySplit } from "../shared/memory-review.mts";
import type { WhoseConversation } from "./late-work.mts";
import { hintFor } from "./own-memory-hint.mts";
import type { OwnMemory } from "./own-memory.mts";
import { routineSave, type BoundTask } from "./room-routines.mts";
import type { Written } from "./whole-thread.mts";

const ROUTE = /^\/api\/own-memory\/([^/]+)\/(sides|split|start)$/u;
const HINTS = /^\/api\/own-memory-hints\/([^/]+)$/u;
const MAX_NOT_NOW = 500;
const MAX_MOVED = 1000;

/**
 * Which part of a bot's memory a conversation hears and saves to, by the conversation alone: the owner's only where nobody else reads or
 * writes, or ever did, and outside every room, whoever is in it now. A helper is of the conversation it was started in, and the memory's
 * tidy-up is common: it works on the files of the bot's folder. Null when it can't be told, which is never the owner's.
 */
export function createMemorySide({
  threads,
  rooms,
  whose,
  mainOf,
  tidies,
  writtenIn,
}: {
  threads: () => Promise<readonly { id: string; lineage?: { parentThreadId?: string | null } | null }[]>;
  /** Every conversation that is or was a bot's place in a room or a private chat. */
  rooms: () => Promise<readonly string[]>;
  whose: (slug: string, threadId: string) => Promise<WhoseConversation | undefined>;
  mainOf: (slug: string) => Promise<string | null>;
  /** The routines that tidy the bot's memory. */
  tidies: (slug: string) => Promise<readonly string[]>;
  /** Everyone who wrote in a conversation, ever (whole-thread.mts): T3's own answer leaves out the older ones. */
  writtenIn: (threadId: string) => Promise<Written | null>;
}) {
  return async (slug: string, threadId: string): Promise<MemorySide | null> => {
    const all = new Map((await threads()).map((one) => [one.id, one]));
    const inRooms = new Set(await rooms());
    const line = [threadId];
    for (let up = all.get(threadId)?.lineage?.parentThreadId; up && !line.includes(up);) {
      line.push(up);
      up = all.get(up)?.lineage?.parentThreadId;
    }
    if (line.some((id) => inRooms.has(id))) return "common";
    const answer = await whose(slug, threadId);
    if (answer !== "owner") return answer === "people" ? "common" : null;
    const tidy = new Set(await tidies(slug));
    if (!tidy.size || threadId === (await mainOf(slug))) return "mine";
    const seen = await writtenIn(threadId);
    if (!seen) return null;
    return seen.messages.some(({ scheduledTaskId: id }) => typeof id === "string" && tidy.has(id)) ? "common" : "mine";
  };
}

type ListedRoutine = { id: string; projectId?: string | null; threadId?: string | null };
/**
 * T3's routines that post to a conversation, of one project. `listed`: the list as T3 last sent it, null while it hasn't yet, which isn't
 * having none: then T3 is asked, and this fails when it doesn't answer.
 */
export function routinesFrom(
  listed: () => readonly ListedRoutine[] | null,
  ask: () => Promise<readonly ListedRoutine[]>,
) {
  return async (projectId: string | null): Promise<{ id: string; threadId: string }[]> =>
    (listed() ?? (await ask())).flatMap((task) =>
      task.projectId === projectId && task.threadId ? [{ id: task.id, threadId: task.threadId }] : [],
    );
}

export type OwnMemoryWorld = {
  /** Every bot in the bots' folder on this computer. */
  bots: () => Promise<{ slug: string; projectId?: string | null }[]>;
  /** Who besides the owner reaches a bot now; null when that can't be told. */
  readers: (slug: string) => Promise<MemoryReader[] | null>;
  /** Whether the bot can work for people at all (`shareBlockers`): one that can't has its memory in one part. */
  serves: (slug: string) => Promise<boolean>;
  /** Which side a conversation of the bot's hears and saves to; null when it can't be told. */
  place: (slug: string, threadId: string) => Promise<MemorySide | null>;
  sessions: {
    open: (slug: string) => Promise<string[]>;
    /** Ends a conversation's session while it does nothing. Whether it has none now. */
    rest: (slug: string, threadId: string) => Promise<boolean>;
  };
  tasks: (slug: string) => Promise<readonly BoundTask[]>;
  upsert: (slug: string, task: Record<string, unknown>) => Promise<unknown>;
};

export function createOwnMemoryWire({
  own,
  world,
  exchange = async () => null,
  commonOf = async () => [],
  mask = (value) => value,
  changed = () => {},
  send,
  readBody,
  requireJson,
  checkOrigin,
  log = () => {},
}: {
  own: OwnMemory;
  world: OwnMemoryWorld;
  /** The last message of a room and what the bots said to it. */
  exchange?: (roomId: string) => Promise<{
    room: { members: readonly { slug: string; name?: string }[] };
    turnId: string;
    message: string;
    replies: readonly { slug: string; text: string }[];
  } | null>;
  /** The common part of a bot's memory. */
  commonOf?: (slug: string) => Promise<readonly MemoryEntry[]>;
  mask?: <T>(value: T) => T;
  /** The bot's memory changed sides: its instructions are written again soon. */
  changed?: (slug: string) => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  log?: (line: string) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  const failed = new Set<string>();

  async function part(slug: string, who: readonly string[], again = false) {
    try {
      await own.separate(slug, who, { again });
      failed.delete(slug);
    } catch (error) {
      failed.add(slug);
      throw error;
    }
  }

  /** Puts the two parts together, or brings that to its end. */
  async function whole(slug: string, how: "join" | "finish" = "finish") {
    try {
      await own[how](slug);
      failed.delete(slug);
    } catch (error) {
      failed.add(slug);
      throw error;
    }
  }
  /** The owner is putting it together and nobody came meanwhile: it isn't to be split again. Throws when nobody can say who came. */
  const isJoining = async (slug: string) => {
    if (own.phase(slug) !== "joining") return false;
    const readers = await world.readers(slug);
    if (!readers) throw new Error("Kinbot can't tell now who talks to the bot.");
    return readers.length === 0;
  };

  /**
   * Before anybody but the owner is let near what the bot remembers: its memory is in two parts, or this throws. A bot nobody else reaches
   * never comes here; one that can't work for people has nothing kept apart.
   */
  async function ensure(slug: string): Promise<void> {
    if (own.phase(slug) === "separate") return;
    if (!own.apart(slug) && !(await world.serves(slug))) return;
    await part(slug, own.apart(slug) ? [] : ((await world.readers(slug)) ?? []).map(({ name }) => name));
  }

  /** The bots somebody reached since the last look. A bot already in two parts costs nothing here. */
  async function look() {
    for (const { slug } of await world.bots()) {
      try {
        if (own.phase(slug) === "separate") continue;
        if (!own.apart(slug)) {
          const readers = await world.readers(slug);
          if (!readers?.length || !(await world.serves(slug))) continue;
          await part(
            slug,
            readers.map(({ name }) => name),
          );
        } else if (await isJoining(slug)) await whole(slug);
        else await part(slug, []);
      } catch (error) {
        log(`memory: ${slug}'s couldn't be put in two parts: ${(error as Error).message}`);
      }
    }
  }

  /**
   * The conversations from before the split. The owner's get a new session, with a key; the ones with people start over at their next
   * message (`startsOver`), and a routine that would run in one first opens a new context by itself.
   */
  async function sweep() {
    for (const slug of own.slugs()) {
      const state = own.state(slug);
      if (state?.phase !== "separate") continue;
      try {
        const left: string[] = [];
        for (const threadId of state.stale)
          if (!(await world.sessions.rest(slug, threadId).catch(() => false))) left.push(threadId);
        if (left.length !== state.stale.length) await own.patch(slug, { stale: left });
        // One of the owner's that is a person's now has the owner's part in what it loaded.
        const turned: string[] = [];
        for (const threadId of await own.keyed(slug))
          if (!state.renew.includes(threadId) && (await world.place(slug, threadId)) === "common")
            turned.push(threadId);
        if (turned.length) await own.patch(slug, { renew: [...state.renew, ...turned] });
        await freshenRoutines(slug);
      } catch (error) {
        log(`memory: ${slug}'s conversations from before weren't all looked at: ${(error as Error).message}`);
      }
    }
  }
  async function freshenRoutines(slug: string) {
    const renew = new Set(own.state(slug)?.renew ?? []);
    if (!renew.size) return;
    for (const task of await world.tasks(slug))
      if (task.threadId && renew.has(task.threadId) && task.threadMode !== "fresh_session")
        await world.upsert(slug, routineSave(task, { threadMode: "fresh_session" }));
  }

  const startsOver = {
    needs: async (slug: string, threadId: string) => own.state(slug)?.renew.includes(threadId) ?? false,
    done: (slug: string, threadId: string) =>
      own.patch(slug, { renew: (own.state(slug)?.renew ?? []).filter((id) => id !== threadId) }),
  };

  async function split(slug: string): Promise<MemorySplit | null> {
    const phase = own.phase(slug);
    if (phase === null) return null;
    const state = own.state(slug);
    const readers = (await world.readers(slug)) ?? null;
    return {
      phase: phase === "unreadable" || (phase !== "separate" && failed.has(slug)) ? "failed" : phase,
      ...(phase === "joining" ? { joining: true } : {}),
      at: state?.at ?? "",
      who: state?.who ?? [],
      readers: readers ?? [],
      card: state?.card ?? false,
      counts: state?.counts ?? { mine: 0, common: 0 },
      alone: readers !== null && readers.length === 0 && state?.keep !== true,
    };
  }

  /** For the owner's page alone: a line of their part that a bot was missing in the last thing said in the room. */
  async function hint(roomId: string) {
    const last = own.slugs().length ? await exchange(roomId) : null;
    for (const { slug, text } of last?.replies.toReversed() ?? []) {
      const state = own.state(slug);
      if (state?.phase !== "separate") continue;
      const { entries } = await own.mine.snapshot(own.ownBot(slug));
      const left = entries.filter((entry) => !state.notNow?.includes(`${roomId}/${entry.id}`));
      const readers = (await world.readers(slug)) ?? [];
      const names = [
        ...last!.room.members.map((member) => member.name ?? member.slug),
        ...readers.map((one) => one.name),
      ];
      const found = hintFor({ message: last!.message, reply: text, names }, left, await commonOf(slug));
      if (!found) continue;
      const entry = { id: found.id, text: found.text };
      return { slug, turnId: last!.turnId, entry, readers };
    }
    return null;
  }
  async function handleHints(req: IncomingMessage, res: ServerResponse, roomId: string) {
    if (req.method === "GET") {
      const found = await hint(roomId).catch((error: Error) => (log(`memory: a room's line: ${error.message}`), null));
      return send(res, 200, mask({ hint: found }), noStore);
    }
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
    if (!checkOrigin(req)) return send(res, 403, { error: "forbidden origin" });
    requireJson(req);
    const { slug, id } = (await readBody(req, 4 << 10)) ?? {};
    if (typeof slug !== "string" || typeof id !== "string" || !own.apart(slug))
      return send(res, 400, { error: "slug and id are required." }, noStore);
    const said = [...(own.state(slug)?.notNow ?? []), `${roomId}/${id}`].slice(-MAX_NOT_NOW);
    await own.patch(slug, { notNow: said });
    return send(res, 200, { ok: true }, noStore);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const room = HINTS.exec(url.pathname)?.[1];
    if (room) return (await handleHints(req, res, decodeURIComponent(room)), true);
    const match = ROUTE.exec(url.pathname);
    if (!match) return false;
    const slug = decodeURIComponent(match[1]!);
    const [, , what] = match;
    const reads = req.method === "GET" && what === "start";
    if (!reads && req.method !== "POST") return (send(res, 405, { error: "Method not allowed" }), true);
    if (!reads && !checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
    if (reads) {
      const thread = url.searchParams.get("thread") ?? "";
      return (send(res, 200, { missed: own.apart(slug) && own.missed(thread) }, noStore), true);
    }
    requireJson(req);
    const body = (await readBody(req, 128 << 10)) ?? {};
    try {
      if (what === "start") {
        if (typeof body.thread !== "string") return (send(res, 400, { error: "thread is required." }, noStore), true);
        if (!(await world.sessions.rest(slug, body.thread)))
          return (
            send(res, 409, { error: "The bot is working in this chat. Try again when it's done." }, noStore),
            true
          );
        own.again(body.thread);
        return (send(res, 200, { ok: true }, noStore), true);
      }
      if (!own.apart(slug)) return (send(res, 409, { error: "This bot's memory is one.", code: "one" }, noStore), true);
      if (what === "split") {
        if (body.do === "seen") await own.patch(slug, { card: false });
        else if (body.do === "keep") await own.patch(slug, { keep: true });
        else if (body.do === "again") await ((await isJoining(slug)) ? whole(slug) : part(slug, [], true));
        else if (body.do === "join") {
          const readers = await world.readers(slug);
          // Put together, everything the bot knows is in every conversation it has.
          if (!readers || readers.length)
            return (send(res, 409, { error: "Other people still talk to this bot.", code: "readers" }, noStore), true);
          await whole(slug, "join");
        } else return (send(res, 400, { error: "do is seen, keep, again or join." }, noStore), true);
        changed(slug);
        return (send(res, 200, { split: await split(slug) }, noStore), true);
      }
      const ids: unknown = body.ids;
      const to = body.to as MemorySide;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > MAX_MOVED ||
        !ids.every((id) => typeof id === "string") ||
        (to !== "mine" && to !== "common")
      )
        return (send(res, 400, { error: "ids and to are required." }, noStore), true);
      await own.settled(slug);
      const at = await own.sides(slug, ids);
      const moving = ids.filter((id) => at.get(id) && at.get(id) !== to);
      if (moving.length) await (to === "common" ? own.makeCommon : own.makeMine)(slug, new Set(moving));
      const now = await own.sides(slug, moving);
      // The same words may have been there already: then the line is only out of where it was.
      if (moving.some((id) => (now.get(id) ?? to) !== to)) throw new Error("not every line moved");
      if (moving.length) changed(slug);
      if (moving.length && to === "mine")
        await freshenRoutines(slug).catch((error: Error) => log(`memory: ${error.message}`));
      const already = ids.filter((id) => at.get(id) === to);
      return (send(res, 200, { moved: moving, already }, noStore), true);
    } catch (error) {
      log(`memory: ${req.method} ${url.pathname} failed: ${(error as Error).message}`);
      return (send(res, 500, { error: "Memory couldn't do that right now." }, noStore), true);
    }
  }

  return { ensure, look, sweep, startsOver, split, handle };
}
export type OwnMemoryWire = ReturnType<typeof createOwnMemoryWire>;
