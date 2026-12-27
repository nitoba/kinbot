// Rooms: a named conversation between the user and several Bots.
// The record holds what T3 does not keep for a group: membership, settings and a bounded index of
// the user's messages. Bot replies are never stored here; they live in each member's T3 thread.
import { promises as fs } from "node:fs";
import path from "node:path";
import { flushStoreSnapshot } from "./store-snapshot.mts";
import type { KinbotDb } from "./db.mts";
import { randomBytes } from "node:crypto";
import { firstRead } from "./first-read.mts";
import { tr } from "./owner-language.mts";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { isGuest, readAuthor, type MessageAuthor } from "./room-author.mts";
import type { LongWork, TurnCut } from "../shared/long-work.mts";
import { ROOM_LIMITS } from "../shared/room-limits.mts";

export const MIN_MEMBERS = 2;
export const MAX_MEMBERS = 8;
/** The turn index keeps this many user messages per room; the newest win. */
export const MAX_TURNS = 200;
/** And this many that programs sent (access keys), counted apart: theirs never push the person's out. */
export const MAX_KEY_TURNS = 100;
export const MAX_NAME = 60;
export const MAX_DESCRIPTION = 200;
export const MAX_GUIDANCE = 2_000;
/** A room message is relayed to every addressed member; cap what one paste can cost. */
export const MAX_MESSAGE = 20_000;
/** Every addressed member gets its own copy of a file in T3, so a room allows fewer and smaller. */
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;

export const ROOM_MODES = ["panel", "roundtable"] as const;
export const RESPONDERS = ["lead", "everyone", "mentions", "router"] as const; // (#125) "router" lets a decision model pick the bot when nobody is @mentioned
export const MENTION_POLICIES = ["anywhere", "leading"] as const;

export type RoomMode = (typeof ROOM_MODES)[number];
export type DefaultResponder = (typeof RESPONDERS)[number];
export type MentionPolicy = (typeof MENTION_POLICIES)[number];

export type RoomSettings = {
  mode: RoomMode;
  defaultResponder: DefaultResponder;
  /** Member slug that answers when nobody is mentioned and the responder is `lead`. */
  lead: string;
  /** `inherit` keeps each Bot's own model, or a T3 model selection applied to every member. */
  model: unknown;
  mentionPolicy: MentionPolicy;
  allowCrossMentions: boolean;
  maxWaves: number;
  maxReplies: number;
  memberTimeoutMin: number;
  turnDeadlineMin: number;
  notifications: boolean;
};

export const DEFAULT_SETTINGS: Omit<RoomSettings, "lead"> = {
  mode: "panel",
  defaultResponder: "lead",
  model: "inherit",
  mentionPolicy: "anywhere",
  allowCrossMentions: true,
  maxWaves: 3,
  maxReplies: 10,
  memberTimeoutMin: 10,
  turnDeadlineMin: 20,
  notifications: true,
};

export type RoomMemberStatus = "pending" | "ready" | "unavailable";
export type RoomMember = {
  slug: string;
  /** The Bot's display name when the member was added; the roster wins while it exists. */
  name?: string;
  /** Null until its room thread is launched. */
  threadId: string | null;
  status: RoomMemberStatus;
  /** Resolved from the room settings (or the Bot's own) when the thread was created. */
  model: unknown;
  runtimeMode: string;
  /** When the room last showed a reply from this member; the prompt shows lines after it. */
  lastTurnAt: string | null;
  /** Start over: the next dispatch to this member opens a new provider session, then the flag clears. */
  fresh?: boolean;
  /** The project folder this conversation has loaded (room-folder.mts); another conversation of the member's has none. */
  folder?: { threadId: string; path: string } | null;
  addedAt: string;
};

/** A member that left the room. Its thread is kept so the room's history stays readable. */
export type FormerMember = RoomMember & { removedAt: string };

/** What the room keeps of a file the user sent: T3 holds the bytes, one copy per member thread. */
export type RoomAttachment = { type: "image" | "file"; id: string; name: string; mimeType: string; sizeBytes: number };

export type RoomTurnStatus = "queued" | "running" | "done" | "stopped" | "interrupted" | "failed";
export type RoomRun = {
  slug: string;
  runId: string | null;
  /** The message the member was sent, so the room tools can tell its run from an older one on the thread. */
  messageId?: string;
  /** The wake-up run that produced the published answer. */
  replyRunId?: string;
  /** (stage 3) Every run of this member's chain (the dispatch and the wake-ups its delegations caused): whose spend they are. */
  chainRunIds?: string[];
  /** (stage 3) The threads this member's delegations opened: their spend is this turn's too. */
  childThreadIds?: string[];
  /** The exact assistant item published, even if a device has only seen earlier rows. */
  replyItemId?: string;
  delegationTimedOut?: boolean;
  /** The member passed `memberTimeoutMin`; its reply may still arrive, but it opens no wave. */
  late?: boolean;
  /** How this member's part of the turn ended; absent while the turn runs. */
  status?: "replied" | "passed" | "no-reply" | "failed" | "timeout" | "stopped";
  /** A short reason for `failed`, shown as a room line. */
  error?: string;
  /** When the outcome was recorded. */
  at?: string;
  /** It spoke because another bot brought it in (a cross-mention wave): nobody waits for it (shared/room-attention.mts). */
  viaBot?: boolean;
  /** a reply brought in by a bot is still for the person when it @mentions them, or when it closes a turn they asked for. */
  toUser?: boolean;
  /** The commands it left running (room-work.mts writes them, never the turn engine). */
  work?: LongWork[];
};
/** A card a member drew with `ui_show`: the member's thread and the tool call's item id. */
export type RoomCardRef = { threadId: string; itemId: string };

export function validateCardRef(value: unknown): RoomCardRef | undefined {
  if (value === undefined || value === null) return undefined;
  const ref = value as { threadId?: unknown; itemId?: unknown };
  const text = (entry: unknown) => typeof entry === "string" && entry.length > 0 && entry.length <= 200;
  if (typeof value !== "object" || !text(ref.threadId) || !text(ref.itemId))
    throw new RoomsError("answersCard must name a thread and a card");
  return { threadId: ref.threadId as string, itemId: ref.itemId as string };
}

export type RoomTurn = {
  id: string;
  at: string;
  text: string;
  mentions: string[];
  replyTo: string | null;
  status: RoomTurnStatus;
  runs: RoomRun[];
  /** The files sent with this message; `id` is the pending upload until a member claims its copy. */
  attachments?: RoomAttachment[];
  /** (#204) This message is the answer to a card a member drew (`ui_show`): which thread and which tool call. The first answer to a card wins. */
  answersCard?: RoomCardRef;
  /** A program of the owner's sent it, with the access key of this name (server/access-keys.mts): nobody typed it here. */
  fromKey?: string;
  /** Nobody wrote it: a bot's routine answered here on its own (routine-triggers.mts). `fromKey` has the routine's name. */
  routine?: { taskId: string };
  /** Nobody wrote it: a bot came back by itself because a command it had left running ended. The turn it left it in, and which. */
  woke?: { turnId: string; work: string };
  /** Who is still to speak in it, in order, kept while it runs so it can go on after a stop of the gateway. */
  next?: string[];
  /** It ended with somebody still to speak; `resume` goes on from there. */
  cut?: TurnCut;
  /** A person said to go on from it: the bots' coming back by themselves is counted from here again. */
  resumed?: true;
  /**
   * (stage 2.4) Who wrote it, when a person did: worked out by the gateway from who is signed in, never from the request.
   * A message with no author is one from before accounts, or a program's.
   */
  author?: MessageAuthor;
  /**
   * (stage 2.11) The bots of this room that did not answer because a person wrote it and they can't be shared with people
   * (Codex, Windows, macOS, not isolated, an adopted project, another machine). `reasons` are `shareBlockers` words.
   */
  skipped?: { slug: string; reasons: string[] }[];
};

/**
 * (stage 3) What makes a record a person's private chat instead of a room: it lives in its own file (`private-chats.json`, never in
 * the rooms' list), has one member, and names the organization and the one person it belongs to.
 */
export type PrivateChatMark = { orgId: string; personId: string; personName: string; slug: string };

export type Room = {
  id: string;
  name: string;
  description: string;
  guidance: string;
  section: string | null;
  pinned: boolean;
  createdAt: string;
  settings: RoomSettings;
  /** The project folder on this computer its bots work in together (beta, room-folder.mts). Never on a topic, which uses its channel's. */
  folder?: string;
  members: RoomMember[];
  /** Members that were removed; their threads are read-only history, never addressed. */
  formerMembers: FormerMember[];
  turns: RoomTurn[];
  /**
   * (custom roles) The people who wrote the messages the room no longer has (a start over, the oldest ones), each once: its threads may
   * still be at work for them (late-work.mts). Never shown. Missing in a room from before this, until its messages are next forgotten.
   */
  spokeBefore?: MessageAuthor[];
  /** Set on a discussion's room: the channel it was opened from. Top-level rooms have none. */
  parentId?: string | null;
  /**
   * (#125) What each member is good at, in a line the person wrote; the room router reads these. Only the room's own
   * routes write them (no bot tool does), but the rooms live in `.botapp/kinbot.db`, which a bot can write while bots are
   * isolated: moving room settings and these lines out of a bot's reach is a follow-up, not something this field enforces.
   */
  routing?: Record<string, string>;
  /** (stage 3) Set only on a private chat's record (private-chats.mts); a room never has it. */
  privateChat?: PrivateChatMark;
};

/** What a route needs to validate a member list: the slug and the name the user will type. */
export type BotIdentity = { slug: string; name: string };

export class RoomsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "RoomsError";
    this.status = status;
  }
}

type RoomsFile = { version: 1; rooms: Room[] };

/** The room keeps only these messages, and who wrote the others. */
function keepTurns(room: Room, kept: RoomTurn[]) {
  if (!room.turns.length) return;
  const still = new Set(kept);
  const people = new Map((room.spokeBefore ?? []).map((author) => [author.personId, author]));
  for (const turn of room.turns) {
    const author = still.has(turn) ? null : readAuthor(turn.author);
    if (isGuest(author)) people.set(author.personId, author);
  }
  room.spokeBefore = [...people.values()];
  room.turns = kept;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const int = (value: unknown, min: number, max: number): number => {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new RoomsError(`must be a whole number between ${min} and ${max}`);
  }
  return parsed;
};

/** Room name: required, trimmed, one line. */
export function normalizeName(value: unknown): string {
  const name = text(value).replace(/\s+/g, " ");
  if (!name) throw new RoomsError("a room needs a name");
  if (name.length > MAX_NAME) throw new RoomsError(`the name is longer than ${MAX_NAME} characters`);
  return name;
}

export function normalizeText(value: unknown, max: number, field: string): string {
  const body = typeof value === "string" ? value.trim() : "";
  if (body.length > max) throw new RoomsError(`${field} is longer than ${max} characters`);
  return body;
}

/** A room's project folder as it is kept: an absolute path in one line. Whether it can be used is asked each time (room-folder.mts). */
export function validateFolder(value: unknown): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.length > 4_096 || /\p{Cc}/u.test(value))
    throw Object.assign(new RoomsError(tr("roomFolder.why.path")), { code: "path" });
  return path.resolve(value);
}
/** What the file says, or none: a bot can write it while bots aren't isolated. */
function savedFolder(room: Room): Pick<Room, "folder"> {
  try {
    return room.folder && !room.parentId ? { folder: validateFolder(room.folder) } : {};
  } catch {
    return {};
  }
}

/**
 * Merges a settings patch over the current settings (or the defaults) and validates the result.
 * `lead` must be one of the member slugs given here.
 */
export function normalizeSettings(patch: unknown, members: string[], current?: RoomSettings): RoomSettings {
  const base: RoomSettings = current ?? { ...DEFAULT_SETTINGS, lead: members[0] ?? "" };
  const input = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const pick = <T,>(key: keyof RoomSettings, allowed: readonly T[], fallback: T): T => {
    const value = input[key];
    if (value === undefined) return current ? ((current[key] as T) ?? fallback) : fallback;
    if (!allowed.includes(value as T))
      throw new RoomsError(`settings.${String(key)} must be one of ${allowed.join(", ")}`);
    return value as T;
  };
  const settings: RoomSettings = {
    mode: pick("mode", ROOM_MODES, base.mode),
    defaultResponder: pick("defaultResponder", RESPONDERS, base.defaultResponder),
    lead: current && input.lead === undefined ? current.lead : String(input.lead ?? base.lead),
    model: input.model === undefined ? base.model : input.model,
    mentionPolicy: pick("mentionPolicy", MENTION_POLICIES, base.mentionPolicy),
    allowCrossMentions:
      input.allowCrossMentions === undefined ? base.allowCrossMentions : input.allowCrossMentions === true,
    maxWaves: input.maxWaves === undefined ? base.maxWaves : int(input.maxWaves, ...ROOM_LIMITS.maxWaves),
    maxReplies: input.maxReplies === undefined ? base.maxReplies : int(input.maxReplies, ...ROOM_LIMITS.maxReplies),
    memberTimeoutMin:
      input.memberTimeoutMin === undefined
        ? base.memberTimeoutMin
        : int(input.memberTimeoutMin, ...ROOM_LIMITS.memberTimeoutMin),
    turnDeadlineMin:
      input.turnDeadlineMin === undefined
        ? base.turnDeadlineMin
        : int(input.turnDeadlineMin, ...ROOM_LIMITS.turnDeadlineMin),
    notifications: input.notifications === undefined ? base.notifications : input.notifications === true,
  };
  // Removing the lead is a normal edit: the first remaining member takes over instead of
  // failing the whole patch with a rule the caller cannot see.
  if (members.length > 0 && !members.includes(settings.lead)) settings.lead = members[0];
  if (members.length === 0) settings.lead = "";
  return settings;
}

/** (#125) The router's lines about a room's current members: one short line of plain text each. */
export const MAX_ROUTING_LINE = 160;
export function routingLines(value: object, members: { slug: string }[]): Record<string, string> {
  const lines: Record<string, string> = {};
  for (const member of members) {
    const line = (value as Record<string, unknown>)[member.slug];
    if (typeof line === "string")
      lines[member.slug] = line
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim()
        .slice(0, MAX_ROUTING_LINE);
  }
  return lines;
}

/**
 * Members are Bots, 2 to 8 of them, and their names must be unique inside the room: an `@Name` in
 * the room has to resolve to exactly one member.
 */
export function validateMembers(slugs: unknown, bots: BotIdentity[]): BotIdentity[] {
  if (!Array.isArray(slugs)) throw new RoomsError("members must be a list of Bot slugs");
  const unique = [...new Set(slugs.map((slug) => text(slug)).filter(Boolean))];
  if (unique.length < MIN_MEMBERS) throw new RoomsError(`a room needs at least ${MIN_MEMBERS} members`);
  if (unique.length > MAX_MEMBERS) throw new RoomsError(`a room holds at most ${MAX_MEMBERS} members`);
  const bySlug = new Map(bots.map((bot) => [bot.slug, bot]));
  const resolved: BotIdentity[] = [];
  for (const slug of unique) {
    const bot = bySlug.get(slug);
    if (!bot) throw new RoomsError(`unknown Bot: ${slug}`);
    resolved.push(bot);
  }
  const seen = new Map<string, string>();
  for (const bot of resolved) {
    const key = bot.name.trim().toLowerCase();
    const other = seen.get(key);
    if (other) throw new RoomsError(`two members are called ${bot.name}; a room needs unique names`);
    seen.set(key, bot.slug);
  }
  return resolved;
}

/**
 * Files on a room message. The shapes and limits are T3's own (attachment ids, 255-char names,
 * 100-char mime types, 10 MB per image); the room is stricter about the count and the total because
 * every addressed member claims its own copy.
 */
export function validateAttachments(value: unknown): RoomAttachment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new RoomsError("attachments must be a list");
  if (value.length > MAX_ATTACHMENTS) throw new RoomsError(`a message holds at most ${MAX_ATTACHMENTS} files`);
  const attachments = value.map((item): RoomAttachment => {
    if (!item || typeof item !== "object") throw new RoomsError("an attachment is malformed");
    const { type, id, name, mimeType, sizeBytes } = item as Record<string, unknown>;
    if (type !== "image" && type !== "file") throw new RoomsError("an attachment is neither an image nor a file");
    if (typeof id !== "string" || !id.trim() || id.length > 256) throw new RoomsError("an attachment needs an id");
    if (typeof name !== "string" || !name.trim() || name.length > 255)
      throw new RoomsError("an attachment needs a name");
    if (typeof mimeType !== "string" || !mimeType.trim() || mimeType.length > 100)
      throw new RoomsError("an attachment needs a mime type");
    if (
      typeof sizeBytes !== "number" ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0 ||
      sizeBytes > MAX_ATTACHMENT_BYTES
    ) {
      throw new RoomsError("an attachment has a size the room cannot relay");
    }
    if (type === "image" && !/^image\//i.test(mimeType))
      throw new RoomsError("an image attachment needs an image mime type");
    return { type, id: id.trim(), name: name.trim(), mimeType: mimeType.trim(), sizeBytes };
  });
  if (attachments.reduce((total, attachment) => total + attachment.sizeBytes, 0) > MAX_ATTACHMENTS_BYTES) {
    throw new RoomsError("the files are larger than a room message allows");
  }
  return attachments;
}

/** The id T3 gives a file it just took, before any conversation has it: nothing else (another conversation's) is a key's to send. */
const PENDING_UPLOAD = /^pending-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:-[a-z0-9]{1,10})?$/;

/** The files of a message from an access key: new uploads only, each once, under names that are only names (the bots' prompt has them). */
export function keyAttachments(files: RoomAttachment[]): RoomAttachment[] {
  if (files.some((file) => !PENDING_UPLOAD.test(file.id)))
    throw new RoomsError("An access key sends only files it has just uploaded.", 403);
  if (new Set(files.map((file) => file.id)).size !== files.length)
    throw new RoomsError("The same file is in the message twice.");
  return files.map((file) => ({
    ...file,
    name:
      file.name
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]"]/gu, " ")
        .replace(/\s+/g, " ")
        .trim() || "file",
  }));
}

/** A member starts `pending`; the launcher fills in its thread and model. */
export function pendingMember(slug: string, name: string, at: string): RoomMember {
  return {
    slug,
    name,
    threadId: null,
    status: "pending",
    model: null,
    runtimeMode: "inherit",
    lastTurnAt: null,
    addedAt: at,
  };
}

export type CreateRoomInput = {
  name: unknown;
  description?: unknown;
  guidance?: unknown;
  section?: unknown;
  pinned?: unknown;
  members: BotIdentity[];
  settings?: unknown;
  /** (#125) The lines of "What each bot is good at", kept as the update route keeps them: one plain short line per member. */
  routing?: unknown;
  /** The channel a discussion room belongs to; the discussions module is the only caller that sets it. */
  parentId?: string | null;
  /** A room moved from a profile is made with the id its record chose before (so a move that was cut finds it again). */
  id?: string;
  /** (stage 3) A private chat's record: the store of private chats is the only caller that sets it. */
  privateChat?: PrivateChatMark;
};

/**
 * The rooms file: one writer, serialized, atomic (temp file + rename) and mode 0600.
 * Reads are cached in memory; every write replaces the cache.
 */
export function createRooms({
  file,
  now = () => new Date().toISOString(),
  newId = () => randomBytes(4).toString("hex"),
  onChange,
  db,
  checkMembers,
  homeOf = () => null,
}: {
  file: string;
  now?: () => string;
  newId?: () => string;
  onChange?: () => void;
  db?: KinbotDb;
  /** (#306) Why these members can't be in this room (they aren't all in its organization), or null. Asked on every save that changes them. */
  checkMembers?: (
    room: { id: string; parentId?: string | null },
    members: ReadonlyArray<{ slug: string }>,
  ) => string | null;
  /**
   * The organization a room is in, or would be made in. A name is taken inside it only: a refusal never tells that another
   * organization has a room of that name.
   */
  homeOf?: (room: { id: string; parentId?: string | null }) => string | null;
}) {
  type Placed = { id: string; parentId?: string | null };
  const beside = (state: RoomsFile, room: Placed) => {
    const home = homeOf(room);
    return state.rooms.filter((other) => other.id !== room.id && homeOf(other) === home);
  };
  const nameTaken = (state: RoomsFile, room: Placed, name: string) =>
    beside(state, room).some((other) => other.name.toLowerCase() === name.toLowerCase());
  let cache: RoomsFile | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function normalized(rooms: Room[]): RoomsFile {
    return {
      version: 1,
      rooms: rooms.map(({ folder: _folder, ...room }) => ({
        ...room,
        ...savedFolder({ ...room, folder: _folder }),
        members: Array.isArray(room.members) ? room.members : [],
        formerMembers: Array.isArray(room.formerMembers) ? room.formerMembers : [],
        turns: Array.isArray(room.turns) ? room.turns : [],
      })),
    };
  }

  function fromDatabase(db: KinbotDb): RoomsFile {
    const rows = db.raw.prepare("SELECT data FROM rooms").all() as Array<{ data: string }>;
    const rooms = rows
      .map((row) => JSON.parse(row.data) as Room)
      .filter((room) => !!room && typeof room.id === "string");
    return normalized(rooms);
  }

  const load = firstRead(() => cache, readStore);
  async function readStore(): Promise<RoomsFile> {
    if (db) {
      cache = fromDatabase(db);
      return cache;
    }
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as Partial<RoomsFile>;
      const rooms = Array.isArray(raw.rooms)
        ? raw.rooms.filter((room): room is Room => !!room && typeof room.id === "string")
        : [];
      cache = normalized(rooms);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      cache = { version: 1, rooms: [] };
    }
    return cache;
  }

  async function save(next: RoomsFile, incomingTime?: number): Promise<void> {
    if (db) {
      db.transaction(() => {
        db.recordSnapshotTime("rooms", incomingTime);
        db.raw.prepare("DELETE FROM rooms").run();
        const insert = db.raw.prepare("INSERT INTO rooms (id, name, pinned, data) VALUES (?, ?, ?, ?)");
        for (const room of next.rooms) {
          insert.run(room.id, room.name, room.pinned ? 1 : 0, JSON.stringify(room));
        }
      });
      cache = next;
      if (incomingTime === undefined) onChange?.();
      return;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    cache = next;
    onChange?.();
  }

  /** Every mutation runs after the previous one finished, so two writes cannot interleave. */
  function serialize<T>(work: (state: RoomsFile) => Promise<T> | T): Promise<T> {
    const run = queue.then(async () => {
      const state = await load();
      return work(state);
    });
    queue = run.catch(() => {});
    return run;
  }

  async function flushSnapshot() {
    if (!db) return;
    const committed = fromDatabase(db);
    await flushStoreSnapshot(db, "rooms", file, committed, !committed.rooms.length);
  }

  const clone = (room: Room): Room => JSON.parse(JSON.stringify(room)) as Room;

  return {
    file,
    flushSnapshot: () => serialize(flushSnapshot),
    reload(writeIncoming?: () => Promise<boolean>) {
      return serialize(async () => {
        if (writeIncoming) {
          await flushSnapshot();
          if (!(await writeIncoming())) return false;
        }
        const raw = JSON.parse(await fs.readFile(file, "utf8"));
        if (!Array.isArray(raw?.rooms)) throw new Error("Invalid rooms snapshot");
        const next = normalized(raw.rooms);
        if (db) await save(next, Math.round((await fs.stat(file)).mtimeMs));
        else cache = next;
        return true;
      });
    },
    async list(): Promise<Room[]> {
      const state = await load();
      return state.rooms.map(clone);
    },
    /** The names taken where a room is, in lower case; its own left out. */
    async namesBeside(room: Placed): Promise<Set<string>> {
      return new Set(beside(await load(), room).map((other) => other.name.toLowerCase()));
    },
    async get(id: string): Promise<Room | null> {
      const state = await load();
      const room = state.rooms.find((candidate) => candidate.id === id);
      return room ? clone(room) : null;
    },
    async find(predicate: (room: Room) => boolean): Promise<Room | null> {
      const state = await load();
      const room = state.rooms.find(predicate);
      return room ? clone(room) : null;
    },
    async create(input: CreateRoomInput): Promise<Room> {
      return serialize((state) => {
        const members = input.members.map((bot) => pendingMember(bot.slug, bot.name, now()));
        const settings = normalizeSettings(
          input.settings,
          members.map((member) => member.slug),
        );
        if (input.id !== undefined && (typeof input.id !== "string" || !/^[a-f0-9]{8}$/u.test(input.id)))
          throw new RoomsError("that isn't a room id");
        if (input.id && state.rooms.some((candidate) => candidate.id === input.id))
          throw new RoomsError("a room with that id already exists", 409);
        const room: Room = {
          id: input.id ?? newId(),
          name: normalizeName(input.name),
          description: normalizeText(input.description, MAX_DESCRIPTION, "the description"),
          guidance: normalizeText(input.guidance, MAX_GUIDANCE, "the guidance"),
          section: typeof input.section === "string" && input.section.trim() ? input.section.trim().slice(0, 60) : null,
          pinned: input.pinned === true,
          createdAt: now(),
          settings,
          members,
          formerMembers: [],
          turns: [],
          spokeBefore: [],
          ...(input.routing && typeof input.routing === "object"
            ? { routing: routingLines(input.routing, members) }
            : {}),
          ...(typeof input.parentId === "string" && input.parentId ? { parentId: input.parentId } : {}), // a discussion's room names its channel in the same write that creates it
          ...(input.privateChat ? { privateChat: input.privateChat } : {}),
        };
        if (nameTaken(state, room, room.name)) {
          throw new RoomsError("a room with that name already exists", 409);
        }
        if (room.parentId && !state.rooms.some((candidate) => candidate.id === room.parentId && !candidate.parentId))
          throw new RoomsError("no such room", 404); // a discussion is created only while its channel exists, in the same write
        const refused = checkMembers?.(room, room.members);
        if (refused) throw new RoomsError(refused, 409);
        state.rooms.push(room);
        return save(state).then(() => clone(room));
      });
    },
    /** Applies a partial update; `members` replaces the member list (threads are kept). */
    async update(id: string, patch: Record<string, unknown>): Promise<Room> {
      return serialize(async (state) => {
        const current = state.rooms.find((candidate) => candidate.id === id);
        if (!current) throw new RoomsError("no such room", 404);
        // Work on a copy: a patch that fails validation halfway must leave the cached room as it was.
        const room = clone(current);
        if (patch.name !== undefined) {
          const name = normalizeName(patch.name);
          if (nameTaken(state, room, name)) {
            throw new RoomsError("a room with that name already exists", 409);
          }
          room.name = name;
        }
        if (patch.description !== undefined)
          room.description = normalizeText(patch.description, MAX_DESCRIPTION, "the description");
        if (patch.guidance !== undefined) room.guidance = normalizeText(patch.guidance, MAX_GUIDANCE, "the guidance");
        if (patch.section !== undefined)
          room.section =
            typeof patch.section === "string" && patch.section.trim() ? patch.section.trim().slice(0, 60) : null;
        if (patch.pinned !== undefined) room.pinned = patch.pinned === true;
        if (Array.isArray(patch.members)) {
          // The route passes validated `{slug, name}` pairs; a direct store caller may pass slugs.
          const identities: BotIdentity[] = [];
          const seen = new Set<string>();
          for (const item of patch.members) {
            const candidate = item && typeof item === "object" ? (item as { slug?: unknown; name?: unknown }) : null;
            const slug = text(candidate ? candidate.slug : item);
            if (!slug || seen.has(slug)) continue;
            seen.add(slug);
            identities.push({ slug, name: text(candidate?.name) || slug });
          }
          const currentBySlug = new Map(room.members.map((member) => [member.slug, member]));
          const formerBySlug = new Map(room.formerMembers.map((member) => [member.slug, member]));
          const next: RoomMember[] = [];
          for (const bot of identities) {
            const current = currentBySlug.get(bot.slug);
            if (current) {
              next.push({ ...current, name: bot.name });
              continue;
            }
            const former = formerBySlug.get(bot.slug);
            if (former) {
              // Re-adding a removed member keeps its thread and history instead of launching a second one.
              const { removedAt: _removedAt, ...member } = former;
              next.push({ ...member, name: bot.name, status: member.threadId ? "ready" : "pending" });
              continue;
            }
            next.push(pendingMember(bot.slug, bot.name, now()));
          }
          const kept = new Set(identities.map((bot) => bot.slug));
          const removed = room.members
            .filter((member) => !kept.has(member.slug))
            .map((member) => ({ ...member, name: member.name ?? member.slug, removedAt: now() }));
          room.formerMembers = [...room.formerMembers.filter((member) => !kept.has(member.slug)), ...removed];
          room.members = next;
          const refused = checkMembers?.(room, next);
          if (refused) throw new RoomsError(refused, 409);
        }
        if (patch.routing && typeof patch.routing === "object")
          room.routing = routingLines(patch.routing, room.members);
        room.settings = normalizeSettings(
          patch.settings,
          room.members.map((member) => member.slug),
          room.settings,
        );
        await save({ ...state, rooms: state.rooms.map((candidate) => (candidate.id === id ? room : candidate)) });
        return clone(room);
      });
    },
    /** Only the folder's own route calls it: no patch of a room carries one. */
    async setFolder(id: string, folder: string | null): Promise<Room> {
      return serialize(async (state) => {
        const current = state.rooms.find((candidate) => candidate.id === id);
        if (!current) throw new RoomsError("no such room", 404);
        const { folder: _was, ...room } = clone(current);
        const next: Room = folder && !room.parentId ? { ...room, folder: validateFolder(folder) } : room;
        await save({ ...state, rooms: state.rooms.map((candidate) => (candidate.id === id ? next : candidate)) });
        return clone(next);
      });
    },
    async remove(id: string): Promise<void> {
      return serialize(async (state) => {
        const index = state.rooms.findIndex((room) => room.id === id);
        if (index < 0) throw new RoomsError("no such room", 404);
        state.rooms.splice(index, 1);
        await save(state);
      });
    },
    /** Stores one member's resolved launch (thread id, mode, model) and status. */
    async setMember(id: string, slug: string, patch: Partial<RoomMember>): Promise<Room> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        if (!room) throw new RoomsError("no such room", 404);
        const member = room.members.find((candidate) => candidate.slug === slug);
        if (!member) throw new RoomsError("no such member", 404);
        Object.assign(member, patch);
        await save(state);
        return clone(room);
      });
    },
    /** Appends a user message to the turn index, pruning the oldest. */
    async appendTurn(id: string, turn: RoomTurn): Promise<Room> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        if (!room) throw new RoomsError("no such room", 404);
        // Stored as a copy: the caller keeps its own snapshot of the turn it just started.
        room.turns.push(JSON.parse(JSON.stringify(turn)) as RoomTurn);
        const newest = (turns: RoomTurn[], max: number) => turns.slice(-max);
        const kept = new Set([
          ...newest(
            room.turns.filter((each) => !each.fromKey),
            MAX_TURNS,
          ),
          ...newest(
            room.turns.filter((each) => each.fromKey),
            MAX_KEY_TURNS,
          ),
        ]);
        const left = room.turns.filter((each) => kept.has(each));
        if (left.length < room.turns.length) keepTurns(room, left);
        await save(state);
        return clone(room);
      });
    },
    /** A fresh start: the room keeps its settings and members but forgets every message it showed. */
    async clearTurns(id: string): Promise<Room> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        if (!room) throw new RoomsError("no such room", 404);
        keepTurns(room, []);
        // Every member starts from zero: the next prompt carries the whole (new) index.
        for (const member of room.members) member.lastTurnAt = null;
        await save(state);
        return clone(room);
      });
    },
    /** Record the dispatch run as it starts, then persist its outcome as soon as it settles, in one write with who speaks `next`. */
    async setTurnRun(id: string, turnId: string, part: RoomRun, next?: string[]): Promise<void> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        const turn = room?.turns.find((candidate) => candidate.id === turnId);
        if (!turn) return;
        // Roundtables can dispatch the same member more than once.
        const entry = turn.runs.find(
          (candidate) =>
            candidate.slug === part.slug &&
            (candidate.runId === part.runId ||
              (candidate.runId === null && candidate.status === undefined) ||
              (!!part.messageId && candidate.messageId === part.messageId)),
        ); // a run recorded at dispatch, before T3 named it, is the one T3 now names, and so is one that went on in another
        if (entry) Object.assign(entry, part);
        else turn.runs.push({ ...part });
        if (next) turn.next = next;
        await save(state);
      });
    },
    async patchTurn(id: string, turnId: string, patch: Partial<RoomTurn>): Promise<Room | null> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        if (!room) return null;
        const turn = room.turns.find((candidate) => candidate.id === turnId);
        if (!turn) return null;
        const had = turn.runs;
        Object.assign(turn, patch);
        // The engine writes the runs whole, and what they left running isn't its to know.
        if (patch.runs)
          turn.runs = patch.runs.map((run) => {
            const work = had.find((one) => one.slug === run.slug && one.runId === run.runId)?.work;
            return work ? { ...run, work } : run;
          });
        await save(state);
        return clone(room);
      });
    },
    /** What a member's run left running, or what became of it. */
    async setWork(id: string, turnId: string, runId: string | null, work: LongWork): Promise<void> {
      return serialize(async (state) => {
        const turn = state.rooms.find((room) => room.id === id)?.turns.find((one) => one.id === turnId);
        const run = turn?.runs.find((one) => one.runId === runId);
        if (!run) return;
        run.work = [...(run.work ?? []).filter((one) => one.id !== work.id), work];
        await save(state);
      });
    },
    /** Queued messages that never started when the room was stopped. */
    async stopQueued(id: string): Promise<Room | null> {
      return serialize(async (state) => {
        const room = state.rooms.find((candidate) => candidate.id === id);
        if (!room) return null;
        let changed = false;
        for (const turn of room.turns) {
          if (turn.status !== "queued") continue;
          turn.status = "stopped";
          changed = true;
        }
        if (changed) await save(state);
        return changed ? clone(room) : null;
      });
    },
    /** A turn that was running or queued when the gateway stopped stays where it was, until somebody says to go on. */
    async interruptRunning(): Promise<string[]> {
      return serialize(async (state) => {
        const interrupted: string[] = [];
        let ended = false;
        for (const room of state.rooms) {
          for (const turn of room.turns) {
            // Everybody had spoken: only the last word on it was missing.
            if (
              turn.status === "running" &&
              turn.next?.length === 0 &&
              turn.runs.some((run) => run.status === "replied" || run.status === "passed") &&
              turn.runs.every((run) => run.status)
            ) {
              turn.status = "done";
              delete turn.next;
              ended = true;
            } else if (turn.status === "running" || turn.status === "queued") {
              turn.status = "interrupted";
              turn.cut = { why: "restart", at: now() };
              interrupted.push(`${room.id}/${turn.id}`);
            }
          }
        }
        if (ended || interrupted.length > 0) await save(state);
        return interrupted;
      });
    },
  };
}

export type RoomsStore = ReturnType<typeof createRooms>;
