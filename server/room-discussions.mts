// Discussions inside rooms. A discussion is a child room (`Room.parentId`) in the rooms store,
// driven by the same turn engine. What the rooms store has no place for lives here: the title, the
// message it hangs from, who resolved it, how the user follows it, and the "You added X" joins. That state is
// `<botsRoot>/.botapp/room-discussions.json`, written atomically through safe-write by this file only.
//
// "Needs you" is never stored: it is derived from the participants' pending requests (`discussionGroup`).
import { runningWork, type RunningWork } from "../shared/long-work.mts";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { MAX_MEMBERS, MAX_NAME, RoomsError, type BotIdentity, type Room, type RoomsStore } from "./rooms.mts";
import { firstRead } from "./first-read.mts";
import { writeInside } from "./safe-write.mts";
import { lastAttentionAt } from "../shared/room-attention.mts";
import { channelHint, DISCUSSION_HINT } from "./room-preamble.mts";

/** Every active discussion costs a thread, and a model session, per participant. */
export const MAX_ACTIVE_DISCUSSIONS = 10;
export const MAX_SUMMARY = 500;
export const DISCUSSION_LIMIT_MESSAGE = `This room already has ${MAX_ACTIVE_DISCUSSIONS} open discussions; resolve one first.`;

export type Actor = { kind: "user" } | { kind: "bot"; slug: string };

/** A resolved discussion always says who, when and why; an active one never carries a summary. */
export type DiscussionState =
  { state: "active"; reopenedAt: string | null } | { state: "resolved"; by: Actor; at: string; summary: string };

export const FOLLOW_LEVELS = ["following", "mentions", "muted"] as const;
export type FollowLevel = (typeof FOLLOW_LEVELS)[number];

export type Discussion = {
  /** The id of the discussion's room. */
  id: string;
  parentRoomId: string;
  /** At most 60 characters; the room's own name is derived from it. */
  title: string;
  openedBy: Actor;
  openedAt: string;
  /** The reply, in the channel, the discussion hangs from. Null when the user opened it with "New discussion". */
  anchor: { turnId: string; slug: string } | null;
  state: DiscussionState;
  follow: FollowLevel;
};

/** "You added Pesquisa to #infra · Undo": a bot a message brought into the room from outside. */
export type Join = {
  id: string;
  roomId: string;
  slug: string;
  at: string;
  /** The user message that brought the bot. */
  turnId: string;
  undoneAt: string | null;
};

export type RoomDiscussionsFile = {
  version: 1;
  discussions: Record<string, Discussion>;
  joins: Join[];
  /** A discussion room kept because T3 refused to delete a thread of it: the thread ids already deleted. */
  cleanup: Record<string, string[]>;
};

export const emptyFile = (): RoomDiscussionsFile => ({ version: 1, discussions: {}, joins: [], cleanup: {} });

// --- Parsing at the read boundary: whatever the file holds, what comes out is legal. ---

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const word = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

export const parseActor = (value: unknown): Actor | null => {
  if (!record(value)) return null;
  if (value.kind === "user") return { kind: "user" };
  const slug = word(value.slug);
  return value.kind === "bot" && slug ? { kind: "bot", slug } : null;
};

export function parseState(value: unknown): DiscussionState | null {
  if (!record(value)) return null;
  if (value.state === "active") return { state: "active", reopenedAt: word(value.reopenedAt) };
  if (value.state !== "resolved") return null;
  const by = parseActor(value.by);
  const at = word(value.at);
  const summary = word(value.summary);
  // A resolved record missing any of these is damaged; it is dropped, so the room reads as active.
  return by && at && summary ? { state: "resolved", by, at, summary } : null;
}

export function parseDiscussion(id: string, value: unknown): Discussion | null {
  if (!record(value)) return null;
  const parentRoomId = word(value.parentRoomId);
  const title = word(value.title)?.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  const openedBy = parseActor(value.openedBy);
  const openedAt = word(value.openedAt);
  const state = parseState(value.state);
  if (!parentRoomId || !title || !openedBy || !openedAt || !state) return null;
  const anchor =
    record(value.anchor) && word(value.anchor.turnId) && word(value.anchor.slug)
      ? { turnId: value.anchor.turnId as string, slug: value.anchor.slug as string }
      : null;
  const follow = FOLLOW_LEVELS.find((level) => level === value.follow) ?? "following";
  return { id, parentRoomId, title, openedBy, openedAt, anchor, state, follow };
}

export function parseJoin(value: unknown): Join | null {
  if (!record(value)) return null;
  const [id, roomId, slug, at, turnId] = [value.id, value.roomId, value.slug, value.at, value.turnId].map(word);
  if (!id || !roomId || !slug || !at || !turnId) return null;
  return { id, roomId, slug, at, turnId, undoneAt: word(value.undoneAt) };
}

/** Anything unreadable becomes an empty file or a dropped entry; it never throws. */
export function parseDiscussionsFile(raw: unknown): RoomDiscussionsFile {
  if (!record(raw)) return emptyFile();
  const file = emptyFile();
  if (record(raw.discussions)) {
    for (const [id, value] of Object.entries(raw.discussions)) {
      const discussion = parseDiscussion(id, value);
      if (discussion) file.discussions[id] = discussion;
    }
  }
  if (Array.isArray(raw.joins)) {
    for (const value of raw.joins) {
      const join = parseJoin(value);
      if (join) file.joins.push(join);
    }
  }
  if (record(raw.cleanup)) {
    for (const [roomId, value] of Object.entries(raw.cleanup)) {
      if (Array.isArray(value)) file.cleanup[roomId] = value.filter((id): id is string => !!word(id));
    }
  }
  return file;
}

// --- Pure rules, one source of truth for the gateway and (through shared types) the app. ---

export const isResolved = (discussion: Discussion) => discussion.state.state === "resolved";

/** A discussion room with no record is active and followed: the missing state has a legal value. */
export function discussionFor(room: Room, saved: Discussion | undefined): Discussion {
  return (
    saved ?? {
      id: room.id,
      parentRoomId: room.parentId ?? "",
      title: room.name,
      openedBy: { kind: "user" },
      openedAt: room.createdAt,
      anchor: null,
      state: { state: "active", reopenedAt: null },
      follow: "following",
    }
  );
}

export type DiscussionGroup = "needs-you" | "active" | "resolved";
/** What T3's shell says about a participant's thread; a pending request is a question or an approval. */
export type ParticipantThread = { pendingRuntimeRequest?: unknown };

/** Panel order: Needs you, Active, Resolved. A pending request pulls a muted or resolved discussion up. */
export function discussionGroup(
  discussion: Discussion,
  participantThreads: readonly ParticipantThread[],
): DiscussionGroup {
  if (participantThreads.some((thread) => !!thread.pendingRuntimeRequest)) return "needs-you";
  return isResolved(discussion) ? "resolved" : "active";
}

/** The Undo of "You added X" lasts until the next user message in the channel after the join's turn. */
export function canUndo(join: Join, room: Room): boolean {
  if (join.undoneAt !== null) return false;
  if (!room.members.some((member) => member.slug === join.slug)) return false;
  return room.turns.at(-1)?.id === join.turnId;
}

/** Waiting for the user pierces every level, muted included; the rest only reaches a followed discussion. */
export function shouldNotify(follow: FollowLevel, kind: "waiting" | "finished" | "resolved" | "failed"): boolean {
  return follow === "following" || kind !== "finished"; // closing a notice is never held back, and neither is a request
}

export function normalizeTitle(value: unknown): string {
  const title = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!title) throw new RoomsError("a discussion needs a title");
  if (title.length > MAX_NAME) throw new RoomsError(`the title is longer than ${MAX_NAME} characters`);
  return title;
}

const fits = (name: string, suffix: string) => `${name.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;

/** What a topic takes from its channel as it opens. The model stays each bot's own, and a mention counts anywhere. */
function channelSettings({ settings }: Room) {
  const { mode, defaultResponder, allowCrossMentions, maxWaves } = settings;
  const { maxReplies, memberTimeoutMin, turnDeadlineMin, notifications } = settings;
  return {
    // "Everyone" and "only who is @mentioned" are for the channel's many subjects: a topic has one, and somebody leads it.
    defaultResponder: defaultResponder === "router" ? defaultResponder : ("lead" as const),
    // Only a roundtable has these, so a panel's screen doesn't show what is saved for them.
    ...(mode === "roundtable" ? { allowCrossMentions, maxWaves } : {}),
    maxReplies,
    memberTimeoutMin,
    turnDeadlineMin,
    notifications,
  };
}

/** `<channel> › <title>`, cut to the store's name limit, with a suffix when the name is taken. */
export function childRoomName(parentName: string, title: string, taken: ReadonlySet<string>): string {
  const base = `${parentName} › ${title}`.replace(/\s+/g, " ").trim();
  for (let attempt = 1; ; attempt += 1) {
    const candidate = fits(base, attempt === 1 ? "" : ` (${attempt})`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * A room notification, held back when the user does not follow the discussion it comes from. The
 * engine's own push is the only one rooms have, so this is where the follow level takes effect.
 */
export function followNotify<P extends { room: string; kind: "waiting" | "finished" | "resolved" | "failed" }>(
  discussions: Pick<RoomDiscussions, "followOf">,
  notify: (payload: P) => Promise<void> | void,
): (payload: P) => Promise<void> {
  return async (payload) => {
    // A level that cannot be read is the default one: the user is told rather than left out.
    const follow = await discussions.followOf(payload.room).catch((): FollowLevel => "following");
    if (shouldNotify(follow, payload.kind)) await notify(payload);
  };
}
/** The one line Kinbot adds to a room prompt: how a bot hands long work to a discussion, and how it closes one. */
export function discussionHint(room: Room): string {
  return room.parentId ? DISCUSSION_HINT : channelHint(room.name);
}

/** What the channel list carries about each discussion, so the app needs no second request per channel. */
export type DiscussionSummary = {
  id: string;
  title: string;
  state: DiscussionState;
  follow: FollowLevel;
  anchor: Discussion["anchor"];
  openedBy: Actor;
  openedAt: string;
  /** Their threads, so "Needs you" can watch them. */
  members: { slug: string; threadId: string | null }[];
  /** Replies the bots gave in the discussion. */
  replies: number;
  lastActivityAt: string | null;
  /** What was for the person: bots answering each other leaves it where it was. */
  lastAttentionAt: string | null;
  running: boolean;
  /** The commands its bots left running. */
  work: RunningWork[];
};
export type JoinSummary = Join & { canUndo: boolean };

export function summarizeDiscussion(room: Room, discussion: Discussion, running: boolean): DiscussionSummary {
  const activity =
    [room.turns.at(-1)?.at ?? null, ...room.members.map((member) => member.lastTurnAt)]
      .filter((at): at is string => !!at)
      .toSorted()
      .at(-1) ?? null;
  return {
    id: room.id,
    title: discussion.title,
    state: discussion.state,
    follow: discussion.follow,
    anchor: discussion.anchor,
    openedBy: discussion.openedBy,
    openedAt: discussion.openedAt,
    members: room.members.map(({ slug, threadId }) => ({ slug, threadId })),
    replies: room.turns.reduce((total, turn) => total + turn.runs.filter((run) => run.status === "replied").length, 0),
    lastActivityAt: activity,
    lastAttentionAt: lastAttentionAt(room.turns),
    running: running || room.turns.some((turn) => turn.status === "running"),
    work: runningWork(room.turns),
  };
}

/** A participant waits for the user: its run is waiting, or T3 shows a pending approval or question. */
export async function roomHasPending(
  rpc: { call(tag: string, payload: object): Promise<unknown> },
  room: Room,
): Promise<boolean> {
  const threadIds = room.members.flatMap((member) => (member.threadId ? [member.threadId] : []));
  const answers = await Promise.all(
    threadIds.map(async (threadId) => {
      const projection = (await rpc.call("orchestration.getThreadProjection", { threadId }).catch(() => null)) as {
        thread?: { pendingRuntimeRequest?: unknown } | null;
        runs?: { status?: string }[] | null;
      } | null;
      return !!projection?.thread?.pendingRuntimeRequest || !!projection?.runs?.some((run) => run.status === "waiting");
    }),
  );
  return answers.some(Boolean);
}

// --- The store and the transitions. ---

export type RoomDiscussionsDeps = {
  rooms: RoomsStore;
  /** The folder the file lives in (`<botsRoot>/.botapp`): every write checks it. */
  root: string;
  file: string;
  now?: () => string;
  newId?: () => string;
  /** Emitted after every write; the gateway turns it into the `rooms` event. */
  onChange?: () => void;
  log?: (line: string) => void;
  /** Whether a participant of this room waits for the user (an approval or a question). */
  hasPending?: (room: Room) => Promise<boolean>;
};

export type RemoveOps = {
  stop: (roomId: string) => Promise<unknown>;
  /** Deletes the threads of the room's members and former members; `failed` names the ones T3 refused. */
  deleteThreads: (room: Room) => Promise<{ failed: { threadId: string }[] }>;
  settleMs?: number;
};

export type OpenDiscussionInput = {
  parentRoomId: string;
  title: unknown;
  members: BotIdentity[];
  opener: Actor;
  /** Who answers when nobody is named; the member that opened it, or the first. */
  lead?: string;
  anchor?: Discussion["anchor"];
  /** What the opening bot plans to do; shown to every participant in the room's guidance. */
  plan?: string;
};

export function createRoomDiscussions({
  rooms,
  root,
  file,
  now = () => new Date().toISOString(),
  newId = () => randomUUID(),
  onChange,
  log = () => {},
  hasPending = async () => false,
}: RoomDiscussionsDeps) {
  let cache: RoomDiscussionsFile | null = null;
  /** The text of a file that was there and unreadable: the first write keeps a copy of it before replacing it. */
  let damaged: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  /** Opening a discussion and removing a channel's discussions run one at a time per channel. */
  const channelQueues = new Map<string, Promise<unknown>>();

  const load = firstRead(() => cache, readStore);
  async function readStore(): Promise<RoomDiscussionsFile> {
    let text: string | null = null;
    try {
      text = await fs.readFile(file, "utf8");
      cache = parseDiscussionsFile(JSON.parse(text));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        // A damaged file must not take the gateway down: discussions read as their defaults.
        damaged = text;
        log(`[rooms] ${file} is unreadable (${(err as Error).message}); discussions fall back to their defaults`);
      }
      cache = emptyFile();
    }
    return cache;
  }

  /** Every mutation runs after the previous one, on a copy, and replaces the cache only once written. */
  function mutate<T>(work: (draft: RoomDiscussionsFile) => T | Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const draft = structuredClone(await load());
      const result = await work(draft);
      if (damaged !== null) {
        // The copy is written like the file: a link planted at its name is refused, never followed.
        await writeInside(root, `${file}.damaged`, damaged, 0o600).catch((err) =>
          log(`[rooms] could not keep a copy of the unreadable ${file}: ${(err as Error).message}`),
        );
        damaged = null;
      }
      await writeInside(root, file, JSON.stringify(draft, null, 2) + "\n", 0o600);
      cache = draft;
      onChange?.();
      return result;
    });
    queue = run.catch(() => {});
    return run;
  }

  const read = <T,>(pick: (state: RoomDiscussionsFile) => T): Promise<T> => queue.then(async () => pick(await load()));

  function inChannel<T>(channelId: string, work: () => Promise<T>): Promise<T> {
    const run = (channelQueues.get(channelId) ?? Promise.resolve()).then(work);
    const settled = run.catch(() => {});
    channelQueues.set(channelId, settled);
    void settled.then(() => {
      if (channelQueues.get(channelId) === settled) channelQueues.delete(channelId);
    });
    return run;
  }

  const childrenOf = async (parentRoomId: string): Promise<Room[]> =>
    (await rooms.list()).filter((room) => room.parentId === parentRoomId);

  async function discussionOf(roomId: string): Promise<Discussion> {
    const room = await rooms.get(roomId);
    if (!room?.parentId) throw new RoomsError("no such discussion", 404);
    return discussionFor(room, await read((state) => state.discussions[roomId]));
  }

  /** Reads, checks and writes a discussion in one mutation; a room with no record starts from the default. */
  const transition = (roomId: string, change: (current: Discussion) => Discussion) =>
    mutate(async (draft) => {
      const room = await rooms.get(roomId);
      if (!room?.parentId) throw new RoomsError("no such discussion", 404);
      const next = change(discussionFor(room, draft.discussions[roomId]));
      draft.discussions[roomId] = next;
      return next;
    });

  async function discussions(parentRoomId: string): Promise<{ room: Room; discussion: Discussion }[]> {
    const [children, state] = await Promise.all([childrenOf(parentRoomId), read((current) => current.discussions)]);
    return children.map((room) => ({ room, discussion: discussionFor(room, state[room.id]) }));
  }

  /** The room is gone (or about to be): its record and its joins go with it. */
  async function forget(roomId: string): Promise<void> {
    const known = await read(
      (state) =>
        roomId in state.discussions || roomId in state.cleanup || state.joins.some((join) => join.roomId === roomId),
    );
    if (!known) return;
    await mutate((draft) => {
      delete draft.discussions[roomId];
      delete draft.cleanup[roomId];
      draft.joins = draft.joins.filter((join) => join.roomId !== roomId);
    });
  }

  /**
   * Deletes a discussion room's threads, then the room and its record. A thread T3 refuses keeps both, with
   * the threads already deleted written down, so the next cleanup asks only for the rest.
   */
  async function removeDiscussion(child: Room, deleteThreads: RemoveOps["deleteThreads"]): Promise<boolean> {
    const room = (await rooms.get(child.id)) ?? child;
    const gone = new Set(await read((state) => state.cleanup[room.id] ?? []));
    const left = (member: { threadId: string | null }) => !!member.threadId && !gone.has(member.threadId);
    const target = { ...room, members: room.members.filter(left), formerMembers: room.formerMembers.filter(left) };
    const asked = [...target.members, ...target.formerMembers].map((member) => member.threadId as string);
    const failed = await deleteThreads(target).then(
      (result) => new Set(result.failed.map((entry) => entry.threadId)),
      (err) => {
        log(`[rooms] could not delete the threads of ${room.name}: ${(err as Error).message}`);
        return new Set(asked);
      },
    );
    if (failed.size > 0) {
      await mutate((draft) => {
        draft.cleanup[room.id] = [...gone, ...asked.filter((id) => !failed.has(id))];
      });
      log(`[rooms] kept ${room.name}: ${failed.size} thread(s) could not be deleted; the next cleanup retries`);
      return false;
    }
    await rooms.remove(room.id).catch((err) => {
      if ((err as { status?: number }).status !== 404) throw err;
    });
    await forget(room.id);
    return true;
  }

  /**
   * The channel list: discussion rooms are not listed beside their channel but under it, with the
   * joins that can still be undone.
   */
  async function listing(all: Room[], isBusy: (roomId: string) => boolean = () => false) {
    const state = await read((current) => current);
    const channels = all.filter((room) => !room.parentId);
    return {
      channels,
      extras(channel: Room): { discussions: DiscussionSummary[]; joins: JoinSummary[] } {
        return {
          discussions: all
            .filter((room) => room.parentId === channel.id)
            .map((room) => summarizeDiscussion(room, discussionFor(room, state.discussions[room.id]), isBusy(room.id))),
          joins: state.joins
            .filter((join) => join.roomId === channel.id)
            .map((join) => ({ ...join, canUndo: canUndo(join, channel) })),
        };
      },
    };
  }

  return {
    file,
    listing,
    childrenOf,
    discussionOf,
    discussions,
    forget,

    /** How the user follows the discussion this room is; a top-level room is always followed. */
    async followOf(roomId: string): Promise<FollowLevel> {
      return (await read((state) => state.discussions[roomId]?.follow)) ?? "following";
    },

    /**
     * Opens a discussion: its room (named from the channel and the title), then its record, then `settle`
     * (the caller launches the member threads there). Opens and cleanups of one channel run one at a time,
     * so the limit counts every open and a reset or a delete sees every discussion. The store creates the
     * room only while its channel exists.
     */
    async open(
      input: OpenDiscussionInput,
      settle: (room: Room) => Promise<Room> = async (room) => room,
    ): Promise<{ room: Room; discussion: Discussion }> {
      return inChannel(input.parentRoomId, async () => {
        const parent = await rooms.get(input.parentRoomId);
        if (!parent) throw new RoomsError("no such room", 404);
        if (parent.parentId) throw new RoomsError("a discussion cannot open another discussion", 400);
        // A start over erases the turns while it holds this channel: an open that waited for it finds its message gone.
        if (input.anchor && !parent.turns.some((turn) => turn.id === input.anchor!.turnId))
          throw new RoomsError("the message this discussion hangs from is gone", 409);
        const title = normalizeTitle(input.title);
        const members = input.members;
        if (members.length < 1 || members.length > MAX_MEMBERS)
          throw new RoomsError(`a discussion holds 1 to ${MAX_MEMBERS} members`);
        const open = (await discussions(parent.id)).filter(({ discussion }) => !isResolved(discussion));
        if (open.length >= MAX_ACTIVE_DISCUSSIONS) throw new RoomsError(DISCUSSION_LIMIT_MESSAGE, 409);
        const taken = (await rooms.namesBeside(parent)).add(parent.name.toLowerCase());
        const opener = input.opener.kind === "bot" ? input.opener.slug : null;
        const lead =
          opener && members.some((member) => member.slug === opener)
            ? opener
            : (input.lead ??
              (!opener && members.some((member) => member.slug === parent.settings.lead)
                ? parent.settings.lead
                : members[0].slug));
        const plan = input.plan?.trim() ?? "";
        const guidance = opener
          ? `Opened by ${members.find((member) => member.slug === opener)?.name ?? opener} from #${parent.name}.${plan ? ` Plan: ${plan}` : ""}`
          : "";
        let room: Room | null = null;
        // A name taken in the meantime is a conflict; the next suffix is tried until one is free.
        for (let attempt = 0; !room; attempt += 1) {
          const name = childRoomName(parent.name, title, taken);
          try {
            room = await rooms.create({
              name,
              description: `A discussion from #${parent.name}`.slice(0, 200),
              guidance: guidance.slice(0, 2_000),
              members,
              settings: { ...channelSettings(parent), mode: "roundtable", lead },
              routing: parent.routing,
              parentId: parent.id,
            });
          } catch (err) {
            if ((err as { status?: number }).status !== 409 || attempt >= 20) throw err;
            taken.add(name.toLowerCase());
          }
        }
        const discussion: Discussion = {
          id: room.id,
          parentRoomId: parent.id,
          title,
          openedBy: input.opener,
          openedAt: now(),
          anchor: input.anchor ?? null,
          state: { state: "active", reopenedAt: null },
          follow: "following",
        };
        await mutate((draft) => {
          draft.discussions[discussion.id] = discussion;
        });
        return { room: await settle(room), discussion };
      });
    },

    /** Active → resolved, by the user or a bot. Refused while a participant waits for the user. */
    async resolve(roomId: string, by: Actor, summary: unknown): Promise<Discussion> {
      const text = typeof summary === "string" ? summary.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY) : "";
      if (!text) throw new RoomsError("a resolved discussion needs a summary");
      // T3 is asked first, outside the write queue; the state is checked again inside it.
      const room = await rooms.get(roomId);
      if (room?.parentId && (await hasPending(room)))
        throw new RoomsError("Someone in this discussion is waiting for you; answer them first.", 409);
      return transition(roomId, (current) => {
        if (isResolved(current)) throw new RoomsError("this discussion is already resolved", 409);
        return { ...current, state: { state: "resolved", by, at: now(), summary: text } };
      });
    },

    /** Resolved → active again. */
    async reopen(roomId: string): Promise<Discussion> {
      return transition(roomId, (current) => {
        if (!isResolved(current)) throw new RoomsError("this discussion is not resolved", 409);
        return { ...current, state: { state: "active", reopenedAt: now() } };
      });
    },

    /** A bot came back by itself: a topic that was resolved is open again, with what it says. */
    async reopenFor(roomId: string): Promise<void> {
      if (!(await rooms.get(roomId))?.parentId) return;
      if (isResolved(await discussionOf(roomId))) await this.reopen(roomId);
    },

    async setFollow(roomId: string, follow: unknown): Promise<Discussion> {
      const level = FOLLOW_LEVELS.find((candidate) => candidate === follow);
      if (!level) throw new RoomsError(`follow must be one of ${FOLLOW_LEVELS.join(", ")}`);
      return transition(roomId, (current) => ({ ...current, follow: level }));
    },

    async joinsOf(roomId: string): Promise<Join[]> {
      return (await read((state) => state.joins)).filter((join) => join.roomId === roomId).map((join) => ({ ...join }));
    },

    async join(id: string): Promise<Join | null> {
      const found = (await read((state) => state.joins)).find((join) => join.id === id);
      return found ? { ...found } : null;
    },

    async addJoin(roomId: string, slug: string, turnId: string): Promise<Join> {
      const added: Join = { id: newId(), roomId, slug, at: now(), turnId, undoneAt: null };
      return mutate((draft) => {
        draft.joins.push(added);
        return added;
      });
    },

    async markUndone(id: string): Promise<void> {
      await mutate((draft) => {
        for (const join of draft.joins) if (join.id === id) join.undoneAt = now();
      });
    },

    /**
     * Deletes every discussion of a channel: runs stopped, threads deleted, rooms and records removed. A
     * reset or a delete of the channel calls it, because its turns, which the discussions hang from, are gone.
     * A discussion kept by an earlier cleanup, its channel since deleted, is retried here too. Returns how
     * many were removed.
     */
    async removeAll(parentRoomId: string, ops: RemoveOps): Promise<number> {
      return inChannel(parentRoomId, () => removeChildren(parentRoomId, ops));
    },

    /**
     * Runs `work` holding the channel, as an open or a cleanup does, so a start over can clear the discussions
     * and the turns they hang from with no open in between. `work` gets the cleanup without the lock it holds.
     */
    withChannel<T>(
      parentRoomId: string,
      work: (removeAll: (ops: RemoveOps) => Promise<number>) => Promise<T>,
    ): Promise<T> {
      return inChannel(parentRoomId, () => work((ops) => removeChildren(parentRoomId, ops)));
    },
  };

  async function removeChildren(parentRoomId: string, ops: RemoveOps): Promise<number> {
    const all = await rooms.list();
    const ids = new Set(all.map((room) => room.id));
    const children = all.filter(
      (room) => room.parentId === parentRoomId || (!!room.parentId && !ids.has(room.parentId)),
    );
    await Promise.all(children.map((child) => ops.stop(child.id).catch(() => {})));
    // T3 settles a stop asynchronously; deleting a thread in the same tick can be refused.
    const settleMs = ops.settleMs ?? 300;
    if (children.length > 0 && settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
    let removed = 0;
    for (const child of children) if (await removeDiscussion(child, ops.deleteThreads)) removed += 1;
    return removed;
  }
}

export type RoomDiscussions = ReturnType<typeof createRoomDiscussions>;
