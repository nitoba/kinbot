// The work a person started that is still going when no message of theirs is being answered (organizations stage 4): a routine's run
// (`routine-authors.mts`), a helper that outlived the turn, a member's run the room stopped waiting for, and a conversation that woke by
// itself (a background command, a watch). Read from T3 when a tool that needs a role is called, and only for a bot that has such work.
//
// - T3's tools say which conversation calls (`caller`): only what that one is doing counts.
// - The bot's own server and Executor can't tell, so what the bot is doing anywhere counts, but for a conversation that only waits for
//   an answer: it does nothing until then, and an unanswered question would hold the bot for everybody. Answered, it counts again.
// - A run says whose it is when a room, a routine or its writer is on record. One that isn't may be anybody's who ever used that
//   conversation, however long ago; in a room nobody is on record for, anybody's who may read it. That is `UNKNOWN` when it can't be
//   told, which refuses, and never the owner's.
import type { GuestTurn } from "./guest-turn-tools.mts";
import { isGuest, readAuthor, spendRoomOf, turnAuthor, type MessageAuthor } from "./room-author.mts";
import { LeftWork, type LeftThreads } from "./left-threads.mts";
import { CLOCKS_MS, type RoutineAuthors } from "./routine-authors.mts";
import { didNothing } from "../shared/turn.mts";
import { opens, type Written } from "./whole-thread.mts";

type Run = {
  slug: string;
  runId?: string | null;
  messageId?: string;
  replyRunId?: string;
  chainRunIds?: string[];
  childThreadIds?: string[];
};
export type LateRoom = {
  id: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  formerMembers?: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  privateChat?: unknown;
  /** Who wrote the messages the room no longer has (a start over, the oldest ones). Missing: a room from before this was kept. */
  spokeBefore?: readonly unknown[];
  turns: ReadonlyArray<{ at?: string; status: string; author?: unknown; fromKey?: string; runs?: ReadonlyArray<Run> }>;
};
type Lineage = { parentThreadId?: string | null; relationshipToParent?: string | null; sideChat?: boolean };
export type LateThread = {
  id: string;
  title?: string | null;
  projectId?: string | null;
  status?: string;
  activityRunStatus?: string | null;
  activeRunId?: string | null;
  lineage?: Lineage | null;
  /** What it waits on the person for. `blocking: false`: it goes on meanwhile. */
  pendingRuntimeRequest?: { kind?: unknown; blocking?: boolean } | null;
};
type Message = {
  id?: unknown;
  runId?: unknown;
  scheduledTaskId?: unknown;
  createdBy?: unknown;
  creationSource?: unknown;
};
type LateRun = { id?: unknown; status?: unknown; userMessageId?: unknown; requestedAt?: unknown };
/** What T3 gives of a conversation: the newest of it, and the runs still going with all their messages (`whole-thread.mts`). */
export type LateProjection = {
  runs?: LateRun[] | null;
  messages?: Message[] | null;
  turnItems?:
    | {
        type?: unknown;
        runId?: unknown;
        messageId?: unknown;
        childThreadId?: unknown;
        status?: unknown;
        toolName?: unknown;
      }[]
    | null;
} | null;

/** Whose a piece of work is: these people's, the server owner's, or nobody can say. */
type Whose = GuestTurn[] | "owner" | typeof UNKNOWN;
const UNKNOWN = "unknown";
/** Whose a conversation is (`whoseAre`). */
export type WhoseConversation = "owner" | "people" | typeof UNKNOWN;

const LIVE = new Set(["running", "waiting", "starting", "preparing"]);
export const isLive = (thread: LateThread) => LIVE.has(thread.activityRunStatus ?? thread.status ?? "");

/** A helper and those above it, up to the conversation it was started in. A side chat or a copy is a conversation of its own. */
export function chainOf(thread: LateThread, byId: ReadonlyMap<string, LateThread>): string[] {
  const chain = [thread.id];
  for (let at: LateThread | undefined = thread; at;) {
    const { parentThreadId: parent, relationshipToParent: how = "subagent", sideChat } = at.lineage ?? {};
    if (!parent || sideChat || how !== "subagent" || chain.includes(parent)) break;
    chain.push(parent);
    at = byId.get(parent);
  }
  return chain;
}

/** Throws when nobody can say. */
const peopleIn = (whose: Whose): GuestTurn[] => {
  if (whose === UNKNOWN) throw new Error("Kinbot can't tell whose this work is.");
  return whose === "owner" ? [] : whose;
};
const orOwner = (found: GuestTurn[]): Whose => (found.length ? found : "owner");
/** The runs going on in a thread; with none T3 names, the newest. */
function going(thread: LateThread, runs: readonly LateRun[]) {
  const live = runs.filter((run) => run.id === thread.activeRunId || LIVE.has(String(run.status)));
  return live.length ? live : runs.slice(-1);
}
const scheduledIn = (messages: readonly Message[], run: LateRun) =>
  messages.filter(
    (message) =>
      typeof message?.scheduledTaskId === "string" &&
      message.scheduledTaskId &&
      (message.id === run.userMessageId || (run.id !== undefined && message.runId === run.id)),
  );

export function createLateWork({
  rooms,
  routines,
  checking = () => [],
  threads,
  projectOf,
  projection,
  whole,
  writtenIn,
  readers = async () => null,
  roleOf = () => null,
  onlyOwner = () => false,
  left,
  mainOf = async () => null,
}: {
  rooms: () => Promise<readonly LateRoom[]>;
  routines: Pick<RoutineAuthors, "concerns" | "whoseRun" | "asAuthor" | "whoseCheck">;
  /** The routines whose check is running now. */
  checking?: () => readonly string[];
  /** Every thread T3 has, helpers too, as they are now. */
  threads: () => Promise<readonly LateThread[]>;
  projectOf: (slug: string) => Promise<string | null>;
  /** The newest of a conversation, enough for what goes on in it now. */
  projection: (threadId: string) => Promise<LateProjection>;
  /** All of it, for a tool that began before what `projection` gives. */
  whole: (threadId: string) => Promise<LateProjection>;
  /** Everyone who wrote in it, ever (`createWrittenIn`): whose a conversation is goes by all of it. Null, or a throw, when it can't be told. */
  writtenIn: (threadId: string) => Promise<Written | null>;
  /** The people who may read a room now, the server owner not among them; null when that can't be told. */
  readers?: (room: LateRoom) => Promise<readonly MessageAuthor[] | null>;
  /** The role a person has now where this bot is. */
  roleOf?: (personId: string, slug: string) => MessageAuthor["role"];
  /** Whether nobody but the server owner ever had an account here: then a room with nobody on record had nobody else. */
  onlyOwner?: () => boolean;
  /** The conversations T3 kept of rooms that are gone: nobody knows any more who they were for. */
  left?: Pick<LeftThreads, "has" | "of" | "lost" | "state">;
  /** The bot's main conversation: the owner's, whatever is on record of the others. */
  mainOf?: (slug: string) => Promise<string | null>;
}) {
  const ofRoutine = (author: Parameters<RoutineAuthors["asAuthor"]>[0], threadId: string | null): GuestTurn => ({
    author: routines.asAuthor(author),
    roomId: null,
    privateChat: false,
    orgId: author.orgId,
    threadId,
  });

  /**
   * Whether a thread only waits for the person's answer. A tool, a command or a script still running beside the question may call the
   * bot's server, so with one it doesn't. The one an approval is about is on T3's list as running too.
   */
  async function parked(thread: LateThread, newest: LateProjection): Promise<boolean> {
    const asks = thread.pendingRuntimeRequest;
    if (!asks || asks.blocking === false || !newest) return false;
    const runs = going(thread, newest.runs ?? []);
    // What is still running may be older than all T3 gave. When that can't be told, it doesn't only wait.
    const seen = runs.every((run) => opens(newest, run.userMessageId))
      ? newest
      : await whole(thread.id).catch(() => null);
    if (!seen) return false;
    const live = new Set(runs.map((run) => run.id));
    const busy = (seen.turnItems ?? []).filter(
      (item) =>
        live.has(item.runId) &&
        (item.status === "running" || item.status === "pending") &&
        item.type !== "subagent" && // Its own thread counts by itself
        !/^AskUserQuestion$|request_secret$/.test(String(item.toolName ?? "")) &&
        !didNothing(item.type),
    );
    return busy.length <= (asks.kind === "user_input" ? 0 : 1);
  }

  /** What the rooms and T3 say of this bot's conversations now; null when it never worked for a person. */
  async function lookUp(slug: string, whatever = false, ask = threads) {
    /** What a run, a message or a helper's thread the rooms recorded was for; null, the owner's. */
    const recorded = new Map<string, GuestTurn | null>();
    const roomOf = new Map<string, LateRoom>();
    let concerned = routines.concerns(slug);
    const alone = onlyOwner();
    const inRoom = (room: LateRoom, author: MessageAuthor, threadId: string | null): GuestTurn => {
      const orgId = (room.privateChat as { orgId?: unknown } | undefined)?.orgId;
      return room.privateChat
        ? {
            author,
            roomId: null,
            privateChat: true,
            orgId: typeof orgId === "string" && orgId ? orgId : null,
            threadId,
          }
        : { author, roomId: spendRoomOf(room), privateChat: false, orgId: null, threadId };
    };
    for (const room of await rooms()) {
      const own = [...room.members, ...(room.formerMembers ?? [])].filter((member) => member.slug === slug);
      if (!own.length) continue;
      for (const { threadId } of own) if (threadId) roomOf.set(threadId, room);
      if (room.privateChat || room.spokeBefore?.length || (!room.spokeBefore && !alone)) concerned = true;
      for (const turn of room.turns) {
        const author = turnAuthor(room, turn);
        const guest = isGuest(author) ? inRoom(room, author, own[0]!.threadId ?? null) : null;
        if (guest) concerned = true;
        for (const run of (turn.runs ?? []).filter((one) => one.slug === slug))
          for (const id of [
            run.runId,
            run.messageId,
            run.replyRunId,
            ...(run.chainRunIds ?? []),
            ...(run.childThreadIds ?? []),
          ])
            if (id) recorded.set(id, guest);
      }
    }
    const orphan = (id: string) => !alone && left?.has(id) === true && !roomOf.has(id);
    if (!alone && left?.of(slug)) concerned = true;
    if (!concerned && !whatever) return null;

    const [all, projectId] = await Promise.all([ask(), projectOf(slug)]);
    /**
     * With the list of the rooms' left conversations lost: whether this one, of no room there is, is known not to be one. The bot's main
     * one; or one the owner or a routine began, and Kinbot, who writes a room's messages, never wrote in.
     */
    const accounted = async (threadId: string) => {
      if (roomOf.has(threadId) || (await mainOf(slug)) === threadId) return true;
      const seen = await writtenOf(threadId);
      const began = (seen?.runs ?? [])
        .toSorted((a, b) => Date.parse(String(a.requestedAt ?? "")) - Date.parse(String(b.requestedAt ?? "")) || 0)
        .map((run) => (seen?.messages ?? []).find((one) => one?.id === run.userMessageId));
      const first = began[0];
      return (
        (first?.createdBy === "user" || Boolean(first?.scheduledTaskId)) &&
        !began.some((one) => one?.creationSource === "server" && !one.scheduledTaskId)
      );
    };
    const byId = new Map(all.map((thread) => [thread.id, thread]));
    const read = new Map<string, Promise<LateProjection>>();
    const seenOf = (threadId: string) => {
      if (!read.has(threadId)) read.set(threadId, projection(threadId));
      return read.get(threadId)!;
    };
    const written = new Map<string, Promise<Written | null>>();
    const writtenOf = (threadId: string) => {
      if (!written.has(threadId)) written.set(threadId, writtenIn(threadId));
      return written.get(threadId)!;
    };
    const scheduled = (messages: readonly Message[], runs: readonly LateRun[], threadId: string): GuestTurn[] =>
      messages.flatMap((message) => {
        const run = runs.find((one) => one.id === message.runId || one.userMessageId === message.id);
        return routines
          .whoseRun(
            message.scheduledTaskId as string,
            { messageId: typeof message.id === "string" ? message.id : null, requestedAt: run?.requestedAt },
            slug,
          )
          .map((author) => ofRoutine(author, threadId));
      });

    /** Everyone a conversation ever worked for: what it does on its own now may be any of theirs. */
    async function everyone(threadId: string): Promise<Whose> {
      const seen = await writtenOf(threadId);
      if (!seen) return UNKNOWN;
      const sent = seen.messages.filter((one) => typeof one?.scheduledTaskId === "string" && one.scheduledTaskId);
      const people = scheduled(sent, seen.runs, threadId);
      const room = roomOf.get(threadId);
      if (!room) return orOwner(people);
      const mark = room.privateChat as { personId?: unknown; personName?: unknown } | undefined;
      if (mark) {
        if (typeof mark.personId !== "string" || !mark.personId) return UNKNOWN;
        const name = typeof mark.personName === "string" ? mark.personName : "";
        const role = roleOf(mark.personId, slug);
        return [...people, inRoom(room, { personId: mark.personId, name, serverOwner: false, role }, threadId)];
      }
      const spoke = [
        ...room.turns
          // A run on its way isn't on record yet: it is one of the turns going on.
          .filter((turn) => turn.status === "running" || turn.runs?.some((run) => run.slug === slug))
          .map((turn) => turnAuthor(room, turn)),
        ...(room.spokeBefore ?? []).map(readAuthor),
      ];
      people.push(...spoke.filter(isGuest).map((author) => inRoom(room, author, threadId)));
      // A room from before `spokeBefore` was kept: a run older than its messages says it had others, by nobody knows whom.
      const first = Math.min(...room.turns.map(({ at }) => Date.parse(at ?? "")).filter(Number.isFinite));
      const older = seen.runs.some((run) => Date.parse(String(run.requestedAt ?? "")) < first - CLOCKS_MS);
      if (room.spokeBefore || (spoke.length && !older)) return orOwner(people);
      const may = await readers(room);
      return may?.length ? [...people, ...may.map((author) => inRoom(room, author, threadId))] : UNKNOWN;
    }

    async function ofRun(threadId: string, run: LateRun, seen: LateProjection): Promise<Whose> {
      const messages = seen?.messages ?? [];
      const sent = scheduledIn(messages, run);
      const asked = messages.find((one) => one?.id === run.userMessageId);
      // What came before all T3 gave may be anybody's, also a routine that went into this answer.
      if (!asked) return everyone(threadId);
      // T3 may put a routine into an answer already going: the answer is then also of whoever it was for.
      const people = scheduled(sent, seen?.runs ?? [], threadId);
      const known = [run.id, run.userMessageId].find((id) => typeof id === "string" && recorded.has(id)) as string;
      if (known) {
        const who = recorded.get(known);
        return orOwner(who ? [{ ...who, threadId }, ...people] : people);
      }
      if (asked.scheduledTaskId) return orOwner(people);
      // Typed by the owner, the only one with T3's page. In a room's thread Kinbot writes too, and what it wrote may be forgotten. T3 has
      // what Kinbot sends as the user's as well, from the "server": that is nobody's word.
      if (!roomOf.has(threadId) && asked.createdBy === "user" && asked.creationSource !== "server")
        return orOwner(people);
      return everyone(threadId);
    }

    /** Whose what a thread does now is. */
    async function ofThread(thread: LateThread): Promise<Whose> {
      const chain = chainOf(thread, byId);
      const helper = chain.find((id) => recorded.has(id));
      const who = helper && recorded.get(helper);
      if (who) return [{ ...who, threadId: thread.id }];
      if (!helper && chain.some(orphan)) return UNKNOWN;
      const root = chain.at(-1)!;
      const started = (item: { type?: unknown; childThreadId?: unknown } | null) =>
        item?.type === "subagent" && item.childThreadId === chain.at(-2);
      let seen = await seenOf(root);
      // One the owner's answer in a room opened: a person's routine may have gone into that answer, however long ago.
      if (helper && seen && !seen.turnItems?.some(started)) seen = await whole(root).catch(() => null);
      if (!seen) return UNKNOWN;
      if (!helper && !alone && left?.lost && !(await accounted(root))) return UNKNOWN;
      let runs: readonly LateRun[] = going(thread, seen?.runs ?? []);
      if (chain.length > 1) {
        // A helper no room recorded, a routine's or the owner's: T3 says which run started it.
        const from = seen.turnItems?.find(started);
        runs = (seen?.runs ?? []).filter((run) => from && run.id === from.runId);
      }
      if (!runs.length) return helper ? "owner" : everyone(root);
      const found: GuestTurn[] = [];
      for (const run of runs) {
        const whose = await ofRun(root, run, seen);
        if (whose === UNKNOWN) return UNKNOWN;
        if (whose !== "owner") found.push(...whose);
      }
      return found.length ? found : "owner";
    }
    const isBots = (thread: LateThread) =>
      chainOf(thread, byId).some(
        (id) => roomOf.has(id) || recorded.has(id) || (projectId && byId.get(id)?.projectId === projectId),
      );
    return {
      all,
      byId,
      seenOf,
      writtenOf,
      ofThread,
      isBots,
      roomOf,
      recorded,
      orphan,
      accounted,
      everyone,
      projectId,
      concerned,
    };
  }

  /**
   * Whose each of these conversations of a bot is. `people`: they read or write it, or did, or it comes from one of those (a helper, a
   * copy: it holds what was said there). By the conversation, never by who is being answered, since what went in one stays in it.
   * `unknown`: T3 or the list of people didn't answer, or T3 has no such conversation; what the rooms on this computer say is looked at
   * first, and is enough for `people`. Never thrown: whoever asks decides what an unknown one is to them.
   */
  async function whoseAre(slug: string, ids: readonly string[]): Promise<Map<string, WhoseConversation>> {
    if (onlyOwner()) return new Map(ids.map((id) => [id, "owner"]));
    let down = false;
    const unanswered = <T,>(instead: T) => {
      down = true;
      return instead;
    };
    const now = await lookUp(slug, true, () => threads().catch(() => unanswered([]))).catch(() => null);
    const main = await mainOf(slug).catch(() => unanswered(null));
    const whoseIs = async (id: string): Promise<WhoseConversation> => {
      if (!now) return UNKNOWN;
      let unsure = down;
      const line = [id];
      for (let up = now.byId.get(id)?.lineage?.parentThreadId; up && !line.includes(up);) {
        line.push(up);
        up = now.byId.get(up)?.lineage?.parentThreadId;
      }
      // All at once, so one that T3 is slow with isn't waited for after another.
      if (now.concerned) for (const one of line) void now.writtenOf(one).catch(() => null);
      for (const one of line) {
        if (now.orphan(one) || now.recorded.get(one)) return "people";
        const room = now.roomOf.get(one);
        if (!room) continue;
        if (room.privateChat) return "people";
        // What somebody who left wrote is still in it, also what this bot didn't answer: it is told of it later.
        const wrote = [
          ...room.turns.map((turn) => turnAuthor(room, turn)),
          ...(room.spokeBefore ?? []).map(readAuthor),
        ];
        if (wrote.some(isGuest)) return "people";
        const may = await readers(room).catch(() => null);
        if (may?.length) return "people";
        unsure ||= !may;
      }
      const thread = now.byId.get(id);
      if (id !== main && !now.roomOf.has(id) && !(now.projectId && thread?.projectId === now.projectId))
        return thread && now.projectId && !down ? "people" : UNKNOWN;
      if (now.concerned)
        for (const one of line) {
          const seen = await now.writtenOf(one).catch(() => null);
          if (!seen) {
            unsure = true;
            continue;
          }
          const whose = await now.everyone(one);
          // Nobody reads the room now, and somebody it has no name for spoke in it.
          if (whose === UNKNOWN && !unsure) return "people";
          if (whose !== UNKNOWN && whose !== "owner") return "people";
          if (left?.lost && one === line.at(-1) && !(await now.accounted(one))) return "people";
        }
      return unsure ? UNKNOWN : "owner";
    };
    return new Map(
      await Promise.all(
        ids.map(async (id) => [id, await whoseIs(id).catch(() => UNKNOWN)] as [string, WhoseConversation]),
      ),
    );
  }

  /**
   * Every person whose work this bot may be doing now, besides the rooms' running turns, and the conversations that only wait for an
   * answer. Throws when it can't be told: a `LeftWork`, with the conversation's name, when one a deleted room left is all that is in the way.
   */
  async function working(slug: string): Promise<{ turns: GuestTurn[]; parked: ReadonlySet<string> }> {
    const turns = checking().flatMap((id) =>
      routines
        .whoseCheck(id)
        .filter((author) => author.bot === slug)
        .map((author) => ofRoutine(author, null)),
    );
    const waiting = new Set<string>();
    const leftGoing: LeftWork[] = [];
    const now = await lookUp(slug);
    await Promise.all(
      (now?.all ?? [])
        .filter((thread) => isLive(thread) && now!.isBots(thread))
        .map(async (thread) => {
          if (thread.pendingRuntimeRequest && (await parked(thread, await now!.seenOf(thread.id))))
            waiting.add(thread.id);
          else {
            const whose = await now!.ofThread(thread);
            const from = whose === UNKNOWN && chainOf(thread, now!.byId).find(now!.orphan);
            if (from) leftGoing.push(new LeftWork(now!.byId.get(from)?.title ?? thread.title, left!.state(from)));
            else turns.push(...peopleIn(whose));
          }
        }),
    );
    // Its name is for the owner: with a person's work going on too, the bot may be answering them.
    if (leftGoing.length) throw turns.length ? new Error("Kinbot can't tell whose this work is.") : leftGoing[0]!;
    return { turns, parked: waiting };
  }

  /** Every person the conversation `caller` is working for now. Throws when it can't be told. */
  async function calling(slug: string, caller: string): Promise<GuestTurn[]> {
    const now = await lookUp(slug);
    if (!now) return [];
    const thread = now.byId.get(caller);
    return peopleIn(thread ? await now.ofThread(thread) : UNKNOWN);
  }

  /** The runs these routines have going now. A thread that can't be read is left for the next time. */
  async function runsOf(ids: ReadonlySet<string>, projects: ReadonlySet<string>) {
    const found: { threadId: string; runId: string }[] = [];
    for (const thread of (await threads()).filter((one) => isLive(one) && projects.has(one.projectId ?? ""))) {
      const seen = await projection(thread.id).catch(() => null);
      for (const run of going(thread, seen?.runs ?? []))
        if (
          typeof run.id === "string" &&
          scheduledIn(seen?.messages ?? [], run).some((message) => ids.has(message.scheduledTaskId as string))
        )
          found.push({ threadId: thread.id, runId: run.id });
    }
    return found;
  }
  return { working, calling, runsOf, whoseAre };
}
