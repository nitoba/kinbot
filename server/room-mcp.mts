// The Bot tools of rooms with discussions, served beside the Vault's on /mcp/bot.
//   room_discussion_open     hand work that takes more than one message to a discussion
//   room_discussion_resolve  close the discussion the Bot is working in
// The Bot is the one its workspace bearer names; the shared legacy bearer is refused. A Bot may only act in
// a room where it is answering right now: the store says so (a running turn with a run of its own that
// has no outcome yet), and T3 says no older run of its is still active on its thread, not the Bot.
import { RoomsError, type Room, type RoomTurn, type RoomsStore } from "./rooms.mts";
import type { RoomBotView } from "./rooms-routes.mts";
import type { RoomDiscussionFlow } from "./room-routes.mts";
import { isResolved, type RoomDiscussions } from "./room-discussions.mts";
import { ROOM_RUN_OVER, type ChainRun } from "./room-lines.mts";
import type { ExtraTools, McpAuth } from "./vault-mcp.mts";
import { isGuest, turnAuthor, type MessageAuthor } from "./room-author.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export const ROOM_TOOLS = [
  {
    name: "room_discussion_open",
    title: "Open a room discussion",
    description:
      "In a room, when answering takes more than one message (a job, a long investigation, work with a teammate), open a discussion instead of working in the channel. The user's message becomes its first message and you carry on there. Afterwards, reply in the channel with one short line. Only works while you are answering a message in that room.",
    inputSchema: {
      type: "object",
      properties: {
        room: {
          type: "string",
          description:
            "The room you are answering in, as in its header, without the #. Optional when you are answering in only one room.",
        },
        title: { type: "string", description: "A short title for the discussion (60 characters at most)." },
        with: {
          type: "array",
          items: { type: "string" },
          description: "Teammates to bring in, by name or slug. You are always in it.",
        },
        plan: { type: "string", description: "What you will do, in a sentence or two. Every participant reads it." },
      },
      required: ["title"],
    },
  },
  {
    name: "room_discussion_resolve",
    title: "Resolve a room discussion",
    description:
      "When the work of the discussion you are answering in is done, mark it resolved with a one-line summary. The user can reopen it. Only works while you are answering a message in a discussion.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "One line: what was done or decided." },
        discussion: {
          type: "string",
          description: "Its title. Only needed when you are answering in several discussions at once.",
        },
      },
      required: ["summary"],
    },
  },
] as const;

const same = (left: string, right: string) =>
  left.replace(/^#/, "").trim().toLowerCase() === right.replace(/^#/, "").trim().toLowerCase();

/** The running turn in which this bot is answering: it has a run recorded and no outcome for it yet. */
export function answeringTurn(room: Room, slug: string): RoomTurn | null {
  return (
    room.turns.find(
      (turn) => turn.status === "running" && turn.runs.some((run) => run.slug === slug && run.status === undefined),
    ) ?? null
  );
}

/**
 * The turn in which this bot's run on its room thread is the one answering. A member's message waits in
 * T3's queue behind the thread's active run, which must not act for it: any run still active there that
 * began before the bot's own (or before its message, while T3 has no run for it yet) means it is not.
 */
async function answeringNow(
  room: Room,
  slug: string,
  projection: (threadId: string) => Promise<unknown>,
): Promise<RoomTurn | null> {
  const turn = answeringTurn(room, slug);
  const threadId = room.members.find((member) => member.slug === slug)?.threadId;
  if (!turn || !threadId) return turn;
  const part = turn.runs.find((run) => run.slug === slug && run.status === undefined)!;
  const runs = ((await projection(threadId)) as { runs?: ChainRun[] | null } | null)?.runs ?? [];
  const order = (index: number) => runs[index].ordinal ?? index;
  const mine = runs.findIndex(
    (run) =>
      (part.messageId !== undefined && run.userMessageId === part.messageId) ||
      (part.runId !== null && run.id === part.runId),
  );
  // T3 already ended the run answering this message; the room may not have recorded it yet.
  if (mine >= 0 && ROOM_RUN_OVER.has(runs[mine].status ?? "")) return null;
  const older = runs.some(
    (run, index) => index !== mine && !ROOM_RUN_OVER.has(run.status ?? "") && (mine < 0 || order(index) < order(mine)),
  );
  return older ? null : turn;
}

const botOf = (auth: McpAuth): string | ToolResult =>
  auth.botSlug || toolError("Room tools need your own workspace credentials: they say which Bot you are.");

/** The person whose message this bot is answering in the room; null for the owner's, a program's, or none. */
const writerOf = (room: Room, slug: string) => {
  const turn = answeringTurn(room, slug);
  return turn ? (turnAuthor(room, turn)?.personId ?? null) : null;
};

export function createRoomMcpTools({
  rooms,
  discussions,
  flow,
  roster,
  projection,
  guestBlockers,
  guestMayAdd = () => true,
  privateRunning,
  workingFor = async () => [],
  log = () => {},
}: {
  rooms: RoomsStore;
  discussions: RoomDiscussions;
  flow: RoomDiscussionFlow;
  roster: () => Promise<RoomBotView[]>;
  /** T3's projection of a thread: which runs are active on a member's room thread. */
  projection: (threadId: string) => Promise<unknown>;
  /**
   * (stage 2.11) Why a bot can't run for a person (room-turn.mts `guestBlockers`). A discussion opened in a person's turn
   * brings in only bots that can be shared with people; without it, a person's turn opens none.
   */
  guestBlockers?: (slug: string) => Promise<string[]>;
  /**
   * (stage 4) Whether the person whose turn it is may bring this bot into a discussion of the channel: a custom role only one
   * it talks alone with or manages. One it may not is answered as one that isn't there.
   */
  guestMayAdd?: (author: MessageAuthor, slug: string, channel: Room) => boolean;
  /**
   * (stage 3, security) Whether a private chat of this bot is running (private-chats.mts). The tool server isn't told which thread
   * called, so while one is, no discussion opens: a person's private words would be carried into a room others read.
   */
  privateRunning?: (slug: string) => Promise<boolean>;
  /**
   * (custom roles) Everyone this bot may be working for now, a routine's author included. The call can't be told apart from what it does
   * for them, so a discussion is opened, or resolved, only when each of them is who wrote the message.
   */
  workingFor?: (auth: McpAuth) => Promise<readonly MessageAuthor[]>;
  log?: (line: string) => void;
}): ExtraTools {
  const answeringIn = async (candidates: Room[], slug: string) =>
    (
      await Promise.all(candidates.map(async (room) => ((await answeringNow(room, slug, projection)) ? room : null)))
    ).filter((room) => room !== null);

  async function open(slug: string, args: Record<string, unknown>, auth: McpAuth): Promise<ToolResult> {
    if (privateRunning && (await privateRunning(slug).catch(() => true)))
      return toolError(
        "You are answering a private conversation right now: a discussion can't be opened while it runs. Carry on without one.",
      );
    const all = await rooms.list();
    const mine = all.filter((room) => room.members.some((member) => member.slug === slug));
    const wanted = typeof args.room === "string" && args.room.trim() ? args.room : null;
    const people = await workingFor(auth);
    if (wanted && people.length) {
      // In a person's turn, a room that isn't the one they wrote in is answered the same whether it is there or not.
      const theirs = mine.filter(
        (room) =>
          !room.parentId &&
          same(room.name, wanted) &&
          people.every(({ personId }) => personId === writerOf(room, slug)),
      );
      if (!(await answeringIn(theirs, slug)).length)
        return toolError(`You are not answering the person you are working for in a room called ${wanted}.`);
    } else if (wanted) {
      const named = mine.find((room) => same(room.name, wanted));
      if (!named) return toolError(`You are not a member of a room called ${wanted}.`);
      if (named.parentId) return toolError("A discussion can't open another discussion; keep the work in this one.");
    }
    const answering = await answeringIn(
      mine.filter((room) => !room.parentId && (!wanted || same(room.name, wanted))),
      slug,
    );
    if (answering.length === 0)
      return toolError(
        "You are not answering a message in a room right now; only the Bot that is answering can open a discussion.",
      );
    // Not their names in a person's turn: they may not read all of them.
    if (answering.length > 1 && people.length > 0)
      return toolError("You are answering in more than one room; pass room, the name of this one.");
    if (answering.length > 1)
      return toolError(
        `You are answering in ${answering.length} rooms (${answering.map((room) => room.name).join(", ")}); pass room.`,
      );
    const [channel] = answering;
    const turn = answeringTurn(channel, slug)!;

    const author = turnAuthor(channel, turn);
    if (author && !author.personId) return toolError("Kinbot can't tell whose message you are answering.");
    if (people.some((other) => other.personId !== author?.personId))
      return toolError(
        "You are also working for someone else right now, so a discussion can't be opened for this message. Carry on without one.",
      );
    const inChannel = new Set(channel.members.map((member) => member.slug));
    const bots = (await roster()).filter(
      (bot) => !isGuest(author) || inChannel.has(bot.slug) || guestMayAdd(author, bot.slug, channel),
    );
    const teammates: string[] = [];
    for (const wantedBot of Array.isArray(args.with) ? args.with : []) {
      const label = String(wantedBot ?? "").trim();
      const bot = bots.find((candidate) => candidate.slug === label || same(candidate.name, label));
      if (!bot) return toolError(`There is no Bot called ${label}.`);
      teammates.push(bot.slug);
    }
    // The same call again (a retry) finds the discussion it opened.
    const title = typeof args.title === "string" ? args.title.replace(/\s+/g, " ").trim() : "";
    const earlier = (await discussions.discussions(channel.id)).find(
      ({ discussion }) =>
        !isResolved(discussion) &&
        discussion.anchor?.turnId === turn.id &&
        discussion.anchor.slug === slug &&
        discussion.title === title,
    );
    // (stage 2.11) The person's words go on in the discussion as theirs: every bot in it must be one that can run for them,
    // or the discussion would be a way round the lock the channel keeps (a teammate the person could not reach there).
    if (isGuest(author)) {
      const blocked: string[] = [];
      for (const bot of [slug, ...teammates]) {
        const reasons = guestBlockers ? await guestBlockers(bot).catch(() => ["not-checked"]) : ["not-checked"];
        if (reasons.length > 0) blocked.push(bot);
      }
      if (blocked.length > 0)
        return toolError(
          `This message is from a person in the room, and ${blocked.join(", ")} can't work for people in rooms; open the discussion without ${blocked.length > 1 ? "them" : "it"}, or keep the work in the channel.`,
        );
    }
    if (earlier)
      return toolJson({
        discussion: earlier.discussion.title,
        id: earlier.room.id,
        room: earlier.room.name,
        note: "It is already open.",
      });

    try {
      const { room, discussion } = await flow.start({
        parentRoomId: channel.id,
        title: args.title,
        members: teammates,
        opener: { kind: "bot", slug },
        anchor: { turnId: turn.id, slug },
        plan: typeof args.plan === "string" ? args.plan : undefined,
        text: turn.text.trim() || fallbackText(args),
        fromKey: turn.fromKey,
        ...(author ? { author } : {}),
      });
      log(`${slug}: room_discussion_open ${channel.name} › ${discussion.title}`);
      return toolJson({
        discussion: discussion.title,
        id: room.id,
        room: room.name,
        with: room.members.map((member) => member.slug),
        note: "Opened. The work continues there; reply in the channel with one short line.",
      });
    } catch (err) {
      if (err instanceof RoomsError) return toolError(err.message);
      throw err;
    }
  }

  async function resolve(slug: string, args: Record<string, unknown>, auth: McpAuth): Promise<ToolResult> {
    const people = await workingFor(auth);
    const wanted = typeof args.discussion === "string" && args.discussion.trim() ? args.discussion : null;
    const mine = await answeringIn(
      (await rooms.list()).filter(
        (room) =>
          room.parentId &&
          room.members.some((member) => member.slug === slug) &&
          people.every(({ personId }) => personId === writerOf(room, slug)),
      ),
      slug,
    );
    if (mine.length === 0)
      return toolError(
        "You are not answering in a discussion right now; only the Bot working in a discussion can resolve it.",
      );
    const found = await Promise.all(
      mine.map(async (room) => ({ room, discussion: await discussions.discussionOf(room.id) })),
    );
    const candidates = wanted
      ? found.filter(({ room, discussion }) => same(discussion.title, wanted) || same(room.name, wanted))
      : found;
    if (candidates.length === 0) return toolError(`You are not answering in a discussion called ${wanted}.`);
    if (candidates.length > 1 && people.length > 0)
      return toolError("You are answering in more than one discussion; pass discussion, the title of this one.");
    if (candidates.length > 1)
      return toolError(
        `You are answering in ${candidates.length} discussions (${candidates.map(({ discussion }) => discussion.title).join(", ")}); pass discussion.`,
      );
    const [{ room, discussion }] = candidates;
    try {
      const resolved = await discussions.resolve(room.id, { kind: "bot", slug }, args.summary);
      log(`${slug}: room_discussion_resolve ${room.name}`);
      return toolJson({
        resolved: discussion.title,
        summary: resolved.state.state === "resolved" ? resolved.state.summary : "",
      });
    } catch (err) {
      if (err instanceof RoomsError) return toolError(err.message);
      throw err;
    }
  }

  return {
    tools: ROOM_TOOLS,
    instructions:
      "Also rooms (room_discussion_* tools): in a room, hand work that takes more than one message to a discussion with room_discussion_open, and close it with room_discussion_resolve when it is done.",
    async call(name, args, { auth }) {
      const slug = botOf(auth);
      if (typeof slug !== "string") return slug;
      try {
        if (name === "room_discussion_open") return await open(slug, args, auth);
        if (name === "room_discussion_resolve") return await resolve(slug, args, auth);
        return toolError(`Unknown tool ${name}`);
      } catch (err) {
        return toolError(String((err as Error)?.message ?? err));
      }
    },
  };
}

/** A message with no text (files only) still starts the discussion with something to read. */
function fallbackText(args: Record<string, unknown>): string {
  return typeof args.plan === "string" && args.plan.trim() ? args.plan.trim() : String(args.title ?? "").trim();
}
