// The work a person started that is still going when no message of theirs is being answered (organizations stage 4). A bot's
// tool servers can't tell which conversation a call comes from, so what the bot is doing anywhere counts: a routine's run
// (`routine-authors.mts`), a helper that outlived the turn, a member's run the room stopped waiting for, and a conversation that woke
// by itself (a background command, a watch). Read from T3 when a tool that needs a role is called, and only for a bot that has such work.
import type { GuestTurn } from "./guest-turn-tools.mts";
import { isGuest, readAuthor, spendRoomOf } from "./room-author.mts";
import type { RoutineAuthors } from "./routine-authors.mts";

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
  turns: ReadonlyArray<{ at?: string; status: string; author?: unknown; fromKey?: string; runs?: ReadonlyArray<Run> }>;
};
export type LateThread = {
  id: string;
  projectId?: string | null;
  status?: string;
  activityRunStatus?: string | null;
  activeRunId?: string | null;
  lineage?: { parentThreadId?: string | null } | null;
};
type Message = { id?: unknown; runId?: unknown; scheduledTaskId?: unknown; createdBy?: unknown };
export type LateProjection = {
  runs?: { id?: unknown; status?: unknown; userMessageId?: unknown; requestedAt?: unknown }[] | null;
  messages?: Message[] | null;
} | null;

const LIVE = new Set(["running", "waiting", "starting", "preparing"]);
/** How far back a conversation that woke by itself is taken to be going on with something. */
const WAKE_MS = 24 * 3_600_000;

const isLive = (thread: LateThread) => LIVE.has(thread.activityRunStatus ?? thread.status ?? "");

/** The runs going on in a thread; with none T3 names, the newest. */
function going(thread: LateThread, runs: NonNullable<NonNullable<LateProjection>["runs"]>) {
  const live = runs.filter((run) => run.id === thread.activeRunId || LIVE.has(String(run.status)));
  return live.length ? live : runs.slice(-1);
}
const scheduledIn = (messages: readonly Message[], run: { id?: unknown; userMessageId?: unknown }) =>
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
  now = Date.now,
}: {
  rooms: () => Promise<readonly LateRoom[]>;
  routines: Pick<RoutineAuthors, "concerns" | "whoseRun" | "asAuthor" | "authorOf">;
  /** The routines whose check is running now. */
  checking?: () => readonly string[];
  /** Every thread T3 has, helpers too, as they are now. */
  threads: () => Promise<readonly LateThread[]>;
  projectOf: (slug: string) => Promise<string | null>;
  projection: (threadId: string) => Promise<LateProjection>;
  now?: () => number;
}) {
  const recent = (at: unknown) => now() - Date.parse(String(at ?? "")) < WAKE_MS;

  /** Every person whose work this bot may be doing now, besides the rooms' running turns. Throws when it can't be told. */
  async function working(slug: string): Promise<GuestTurn[]> {
    const found: GuestTurn[] = [];
    /** What a run, a message or a helper's thread the rooms recorded was for; null, the owner's. */
    const recorded = new Map<string, GuestTurn | null>();
    /** The people who spoke lately in the room a member's thread belongs to. */
    const spoke = new Map<string, GuestTurn[]>();
    for (const room of await rooms()) {
      const own = [...room.members, ...(room.formerMembers ?? [])].filter((member) => member.slug === slug);
      if (!own.length) continue;
      const lately: GuestTurn[] = [];
      for (const turn of room.turns) {
        const author = turn.fromKey ? null : readAuthor(turn.author);
        const orgId = (room.privateChat as { orgId?: unknown } | undefined)?.orgId;
        const guest: GuestTurn | null = isGuest(author)
          ? room.privateChat
            ? { author, roomId: null, privateChat: true, orgId: typeof orgId === "string" && orgId ? orgId : null }
            : { author, roomId: spendRoomOf(room), privateChat: false, orgId: null }
          : null;
        const runs = (turn.runs ?? []).filter((run) => run.slug === slug);
        for (const run of runs)
          for (const id of [
            run.runId,
            run.messageId,
            run.replyRunId,
            ...(run.chainRunIds ?? []),
            ...(run.childThreadIds ?? []),
          ])
            if (id) recorded.set(id, guest);
        if (guest && runs.length && recent(turn.at)) lately.push(guest);
      }
      for (const { threadId } of own) if (threadId) spoke.set(threadId, lately);
    }
    for (const id of checking()) {
      const author = routines.authorOf(id);
      if (author?.bot === slug) found.push(ofRoutine(author));
    }
    if (!routines.concerns(slug) && ![...recorded.values()].some(Boolean)) return found;

    const [all, projectId] = await Promise.all([threads(), projectOf(slug)]);
    const byId = new Map(all.map((thread) => [thread.id, thread]));
    const chainOf = (thread: LateThread) => {
      const chain: string[] = [];
      for (let id: string | null | undefined = thread.id; id && !chain.includes(id);) {
        chain.push(id);
        id = byId.get(id)?.lineage?.parentThreadId;
      }
      return chain;
    };
    const scheduled = (message: Message) =>
      routines
        .whoseRun(message.scheduledTaskId as string, typeof message.id === "string" ? message.id : null, slug)
        .map(ofRoutine);

    /** Whoever a thread worked for lately: what it does on its own now may be any of theirs. */
    const lately = (threadId: string, seen: LateProjection) => {
      const people = [...(spoke.get(threadId) ?? [])];
      const runs = new Map((seen?.runs ?? []).map((run) => [run.id, run]));
      for (const message of seen?.messages ?? []) {
        if (typeof message?.scheduledTaskId !== "string" || !message.scheduledTaskId) continue;
        const run = runs.get(message.runId) ?? [...runs.values()].find((one) => one.userMessageId === message.id);
        if (!run || run.requestedAt === undefined || recent(run.requestedAt)) people.push(...scheduled(message));
      }
      return people;
    };

    await Promise.all(
      all.filter(isLive).map(async (thread) => {
        const chain = chainOf(thread);
        if (
          !chain.some((id) => spoke.has(id) || recorded.has(id) || (projectId && byId.get(id)?.projectId === projectId))
        )
          return;
        const helper = chain.find((id) => recorded.has(id));
        if (helper) {
          const who = recorded.get(helper);
          if (who) found.push(who);
          return;
        }
        const seen = await projection(thread.id);
        const messages = seen?.messages ?? [];
        // A helper nobody recorded: a routine's, or one the room had stopped waiting for.
        if (chain.length > 1) {
          for (const parent of chain.slice(1)) found.push(...lately(parent, await projection(parent)));
          return;
        }
        const runs = going(thread, seen?.runs ?? []);
        if (!runs.length) return void found.push(...lately(thread.id, seen));
        for (const run of runs) {
          const sent = scheduledIn(messages, run);
          const known = [run.id, run.userMessageId].find((id) => typeof id === "string" && recorded.has(id)) as string;
          const message = messages.find((one) => one?.id === run.userMessageId);
          if (sent.length) found.push(...sent.flatMap(scheduled));
          else if (known) {
            const who = recorded.get(known);
            if (who) found.push(who);
          }
          // Typed by the owner: the only one with T3's page. Anything else is the conversation going on by itself.
          else if (message?.createdBy !== "user") found.push(...lately(thread.id, seen));
        }
      }),
    );
    return found;
  }
  const ofRoutine = (author: Parameters<RoutineAuthors["asAuthor"]>[0]): GuestTurn => ({
    author: routines.asAuthor(author),
    roomId: null,
    privateChat: false,
    orgId: author.orgId,
  });

  /** The runs these routines have going now. */
  async function runsOf(ids: ReadonlySet<string>, projects: ReadonlySet<string>) {
    const found: { threadId: string; runId: string }[] = [];
    for (const thread of (await threads()).filter((one) => isLive(one) && projects.has(one.projectId ?? ""))) {
      const seen = await projection(thread.id);
      for (const run of going(thread, seen?.runs ?? []))
        if (
          typeof run.id === "string" &&
          scheduledIn(seen?.messages ?? [], run).some((message) => ids.has(message.scheduledTaskId as string))
        )
          found.push({ threadId: thread.id, runId: run.id });
    }
    return found;
  }
  return { working, runsOf };
}
