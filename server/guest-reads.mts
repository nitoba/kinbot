// Which conversations a bot may read, act on or name while it works for a person of an organization (T3's tools, `/mcp/t3`; a few of
// the bot's own). A bot's project holds the owner's chats, other people's private chats and every room's, and T3 serves them all to
// it. So each one a call names, and each one a list would show, is checked for everyone the call is for (`GuestTurn`, late work
// included), as they stand at that moment:
//   - the conversation the call comes from, whose words the session holds already;
//   - a room's or a discussion's, where the person's role reads that room (`rooms.read`);
//   - a private chat, only by the person it belongs to, while they may talk alone with that bot;
//   - a helper's, when that person's own turn or routine started it.
// Of a room or a private chat, only since the first message it still has: a start over leaves the older ones in its thread.
// Anything else is hidden, a built-in admin's and an organization owner's turn included: the bot's main conversation, the owner's
// chats, a routine's thread. The server owner's turns have no reader at all, so nothing changes for them.
import { peopleOf, type GuestTurn } from "./guest-turn-tools.mts";
import { can } from "./permission-check.mts";
import { mayOpenChat } from "./private-chats.mts";
import type { RoutineAuthors } from "./routine-authors.mts";
import { ROUTINE_THREAD_PREFIX } from "./model-guard.mts";
import { turnAuthor } from "./room-author.mts";
import type { Room } from "./rooms.mts";
import type { Held } from "../shared/permissions.mts";

type ReadRoom = Pick<Room, "id" | "parentId" | "members" | "formerMembers" | "privateChat" | "turns">;
export type ReadThread = {
  id: string;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null; sideChat?: boolean } | null;
};
export type ReadProjection = {
  runs?: { id?: unknown; ordinal?: number; userMessageId?: unknown; requestedAt?: unknown }[] | null;
  messages?: { id?: unknown; runId?: unknown; scheduledTaskId?: unknown; createdBy?: unknown }[] | null;
  turnItems?: { type?: unknown; runId?: unknown; childThreadId?: unknown }[] | null;
} | null;
/** `own`: the call's conversation, or a helper of its own work; `other`: another one these people may read; null: hidden. */
export type Reach = "own" | "other" | null;
export type GuestReader = {
  conversation: (threadId: string) => Promise<Reach>;
  /** From when on its messages are theirs to read (ms); null for all of them, `Infinity` for none. */
  since: (threadId: string) => number | null;
  /** Whether they may see a routine: its prompt was written in the conversation it posts to, when it posts to one. */
  routine: (routine: { id: string; threadId: string | null }) => Promise<boolean>;
};

/** When the first message a room or a private chat still has was written (ms); `Infinity` with none. A start over leaves the ones before in its thread. */
export const keptSince = (room: Pick<Room, "turns">) =>
  Math.min(...room.turns.map(({ at }) => Date.parse(at)).filter(Number.isFinite));

export function createGuestReads({
  rooms,
  roomOrg,
  botOrg,
  rights,
  chain,
  projection,
  routines,
}: {
  /** The rooms and the private chats. */
  rooms: () => Promise<readonly ReadRoom[]>;
  roomOrg: (roomId: string) => string | null;
  botOrg: (slug: string) => string | null;
  /** What a person holds now in the bot's organization. */
  rights: (personId: string, slug: string) => Held | null;
  /** A thread and those it was started from, up to the first; empty when T3 has none. */
  chain: (threadId: string) => Promise<readonly ReadThread[]>;
  /** All of a conversation (`readWhole`): T3's own answer leaves out the older runs, with gaps between them. */
  projection: (threadId: string) => Promise<ReadProjection>;
  routines: Pick<RoutineAuthors, "whoseRun" | "authorOf" | "aloneOf">;
}) {
  /**
   * What the bot may read now for these turns (`guestToolGuard.working`), called from `caller` (null: a tool server that isn't told); null
   * in the server owner's, who is in none.
   */
  return async function readerFor(
    slug: string,
    caller: string | null,
    turns: readonly GuestTurn[],
  ): Promise<GuestReader | null> {
    const people = peopleOf(turns).map(({ personId }) => personId);
    if (!people.length) return null;
    const all = await rooms();
    const org = botOrg(slug);
    const from = caller ? await chain(caller) : [];

    const roomOf = (threadId: string) =>
      all.find((room) =>
        [...room.members, ...(room.formerMembers ?? [])].some(
          (member) => member.slug === slug && member.threadId === threadId,
        ),
      );
    const mayRead = (personId: string, room: ReadRoom) => {
      const held = rights(personId, slug);
      if (!held || !org) return false;
      const chat = room.privateChat;
      if (chat)
        return (
          chat.personId === personId &&
          chat.orgId === org &&
          chat.slug === slug &&
          mayOpenChat(held, personId, room.id, chat)
        );
      return (
        roomOrg(room.id) === org &&
        (can(held, "rooms.read", room.id) || Boolean(room.parentId && can(held, "rooms.read", room.parentId)))
      );
    };
    const everyoneReads = (threadId: string) => {
      const room = roomOf(threadId);
      return room !== undefined && people.every((personId) => mayRead(personId, room));
    };
    const everyones = (authors: readonly string[]) =>
      authors.length > 0 && people.every((personId) => authors.every((author) => author === personId));

    /** Whether the helpers in `threads` were started for these people, in the conversation `root`. */
    async function theirHelper(root: string, threads: ReadonlySet<string>): Promise<boolean> {
      const recorded = new Map<string, string | null>();
      for (const turn of roomOf(root)?.turns ?? []) {
        const author = turnAuthor(roomOf(root)!, turn);
        const personId = author && !author.serverOwner ? author.personId : null;
        for (const run of turn.runs.filter((one) => one.slug === slug)) {
          for (const id of [run.runId, run.messageId, run.replyRunId, ...(run.chainRunIds ?? [])])
            if (id) recorded.set(id, personId);
          for (const id of run.childThreadIds ?? [])
            if (threads.has(id)) return personId !== null && everyones([personId]);
        }
      }
      // Not recorded yet, or a routine's: T3 says which run started it, and that run or the one that led to it says whose it is.
      const seen = await projection(root);
      const started = seen?.turnItems?.find(
        (item) => item?.type === "subagent" && threads.has(item.childThreadId as string),
      )?.runId;
      const runs = (seen?.runs ?? []).toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
      if (!started) return false;
      for (let at = runs.findIndex((run) => run.id === started); at >= 0; at--) {
        const run = runs[at]!;
        const sent = (seen?.messages ?? []).filter((one) => one.id === run.userMessageId || one.runId === run.id);
        const known = [run.id, run.userMessageId].find((id) => recorded.has(id as string));
        if (known !== undefined) {
          const personId = recorded.get(known as string);
          return Boolean(personId) && everyones([personId!]);
        }
        const routine = sent.find((one) => typeof one.scheduledTaskId === "string" && one.scheduledTaskId);
        if (routine)
          return everyones(
            routines
              .whoseRun(
                routine.scheduledTaskId as string,
                { messageId: String(routine.id ?? ""), requestedAt: run.requestedAt },
                slug,
              )
              .map(({ personId }) => personId),
          );
        if (sent.some((one) => one.createdBy === "user")) return false;
        // The conversation went on by itself: what woke it is the run before.
      }
      return false;
    }

    async function conversation(threadId: string): Promise<Reach> {
      const target = await chain(threadId);
      if (!target.length) return null;
      if (target[0]!.id === from[0]?.id) return "own";
      const root = target.at(-1)!.id;
      if (target.length === 1) return !target[0]!.lineage?.parentThreadId && everyoneReads(root) ? "other" : null;
      const helpers = target.slice(0, -1);
      // A side chat or a copy the owner opened is theirs, whatever it was opened from.
      if (helpers.some(({ lineage }) => lineage?.relationshipToParent !== "subagent" || lineage.sideChat)) return null;
      const same = root === from.at(-1)?.id;
      if (!same && !everyoneReads(root)) return null;
      if (!people.every((personId) => rights(personId, slug))) return null;
      if (!(await theirHelper(root, new Set(helpers.map(({ id }) => id))))) return null;
      return same ? "own" : "other";
    }

    return {
      conversation,
      since(threadId) {
        const room = roomOf(threadId);
        return room ? keptSince(room) : null;
      },
      async routine({ id, threadId }) {
        const alone = routines.aloneOf(id);
        if (alone !== null && !everyones([alone])) return false;
        if (threadId === null || (await conversation(threadId)) !== null) return true;
        const author = routines.authorOf(id);
        return threadId.startsWith(ROUTINE_THREAD_PREFIX) && author !== null && everyones([author.personId]);
      },
    };
  };
}
export type GuestReads = ReturnType<typeof createGuestReads>;
/** What a call that names a hidden conversation or routine is told: the same as for one that isn't there. */
export const NOT_FOUND = "There is no such conversation or routine for the person you are working for.";

/**
 * Why a call to the bot's own tool server may not reach the routine or the attachment it names, in a person's turn, or null. That
 * server isn't told which conversation calls. An attachment with no `threadId` is the main conversation's, the owner's.
 */
export async function guestReadRefusal(
  args: Record<string, unknown>,
  {
    reader,
    boundTo,
    main,
  }: {
    reader: () => Promise<GuestReader | null>;
    boundTo: (routineId: string) => Promise<string | null | undefined>;
    main: () => Promise<string>;
  },
): Promise<string | null> {
  if (args.routineId === undefined && !args.attachment) return null;
  try {
    const person = await reader();
    if (!person) return null;
    if (args.routineId !== undefined) {
      const id = String(args.routineId);
      const threadId = await boundTo(id);
      if (threadId === undefined || !(await person.routine({ id, threadId }))) return NOT_FOUND;
    }
    if (args.attachment && !(await person.conversation(String(args.threadId || (await main()))))) return NOT_FOUND;
    return null;
  } catch {
    return "Kinbot couldn't check what the person you are working for may read. Try again in a few seconds.";
  }
}
