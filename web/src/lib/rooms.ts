import { apiRequest } from "./api";
import type { DiscussionSummary, JoinSummary } from "./kinbot/roomDiscussions";
import type { ModelSelection } from "./types";
import type { TurnAuthor } from "./kinbot/people/roomFeed.ts"; // what a room tells a person (organizations stage 2)
import type { LongWork, RunningWork, TurnCut } from "../../../shared/long-work.mts";
import type { RoomFolderFile, RoomFolderReason, RoomFolderView } from "../../../shared/room-folder.mts";
import type { SkippedBot, TurnReplyView } from "../../../shared/room-people.mts";

/** A room member as the API reports it: a Bot plus the thread created for this room. */
export type MemberView = {
  slug: string;
  name: string;
  label: string;
  color: string;
  shape: string;
  avatarImage: string | null;
  threadId: string | null;
  status: "pending" | "ready" | "unavailable";
  model: unknown;
  runtimeMode: string;
  lastTurnAt: string | null;
  /** A member that left the room: its thread is kept for history, never addressed. */
  removed?: boolean;
};

export type RoomTurnStatus = "queued" | "running" | "done" | "stopped" | "interrupted" | "failed";
export type RoomRun = {
  slug: string;
  runId: string | null;
  /** The wake-up run that produced the published answer. */
  replyRunId?: string;
  /** The exact assistant item published, even if a device has only seen earlier rows. */
  replyItemId?: string;
  delegationTimedOut?: boolean;
  late?: boolean;
  status?: "replied" | "passed" | "no-reply" | "failed" | "timeout" | "stopped";
  error?: string;
  at?: string;
  /** Brought in by another bot (a cross-mention wave): nobody waited for it. */
  viaBot?: boolean;
  /** a reply that still reaches the person: it @mentions them, or it closes a turn they asked for. */
  toUser?: boolean;
  /** The commands it left running. */
  work?: LongWork[];
};
/** A file the user sent with a room message: the room keeps this much, T3 keeps the bytes. */
export type RoomAttachment = {
  type: "image" | "file";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** For a person: the room's own address for the file (`GET /api/rooms/<id>/files/<key>`); the owner's files are T3's. */
  url?: string;
};
/** (#204) A card a member drew: its thread and the tool call that made it. */
export type RoomCardRef = { threadId: string; itemId: string };
export type RoomTurn = {
  id: string;
  at: string;
  text: string;
  mentions: string[];
  replyTo: string | null;
  status: RoomTurnStatus;
  runs: RoomRun[];
  attachments?: RoomAttachment[];
  /** (#204) The message answers a card; the first answer to a card wins. */
  answersCard?: RoomCardRef;
  /** One of the owner's programs sent it, with the access key of this name. */
  fromKey?: string;
  /** Nobody wrote it: a bot's routine answered here on its own; `fromKey` is the routine's name. */
  routine?: { taskId?: string };
  /** Nobody wrote it: a bot came back because what it had left running ended. */
  woke?: { turnId?: string; work?: string };
  /** It ended with somebody still to speak (`next`), and can go on from there. */
  cut?: TurnCut;
  next?: string[];
  /** Who wrote it (a person's or the server owner's message since accounts; none: the owner's from before, or a program's). */
  author?: TurnAuthor | null;
  /** The bots that didn't answer a person's message, and why (they can't be shared with people yet). */
  skipped?: SkippedBot[];
  /**
   * What the members answered, for a person who can't read a bot's conversation (the gateway reads their threads: shared/room-people.mts
   * `TurnReplyView`). Only in a person's view of the room, and kept up by the live channel (lib/kinbot/people/roomLive.ts).
   */
  replies?: TurnReplyView[];
};

export type RoomMode = "panel" | "roundtable";
export type RoomMentionPolicy = "anywhere" | "leading";
export type RoomDefaultResponder = "lead" | "everyone" | "mentions" | "router"; // (#125) "router" lets a decision model pick the bot

export type RoomSettings = {
  mode: RoomMode;
  defaultResponder: RoomDefaultResponder;
  lead: string;
  model: "inherit" | ModelSelection;
  mentionPolicy: RoomMentionPolicy;
  allowCrossMentions: boolean;
  maxWaves: number;
  maxReplies: number;
  memberTimeoutMin: number;
  turnDeadlineMin: number;
  notifications: boolean;
};

export type RoomSummary = {
  id: string;
  name: string;
  description: string;
  section: string | null;
  pinned: boolean;
  mode: RoomMode;
  members: MemberView[];
  lastTurnAt: string | null;
  /** The newest user message or member reply; used for ordering and the unread dot. */
  lastActivityAt: string | null;
  /** The last moment something was for the person; bots answering each other leaves it alone. Absent in a copy saved before it existed. */
  lastAttentionAt?: string | null;
  /** A one-line preview of the last user message (or the room's description). */
  lastText: string;
  queued: number;
  running: boolean;
  /** The commands its bots left running; absent in an older copy, and for people. */
  work?: RunningWork[];
  /** The channel's discussions and the joins that can still be undone; the list hides discussion rooms themselves. */
  discussions?: DiscussionSummary[];
  joins?: JoinSummary[];
  /** Every thread holding this room's prompts (former members and discussions too); absent in an older copy. */
  threadIds?: string[];
};

export type RoomView = {
  id: string;
  name: string;
  description: string;
  guidance: string;
  section: string | null;
  pinned: boolean;
  createdAt: string;
  /** Set on a discussion's room, the channel it belongs to. */
  parentId?: string | null;
  settings: RoomSettings;
  members: MemberView[];
  formerMembers: MemberView[];
  turns: RoomTurn[];
  /** (#125) What each member is good at, in the person's words; the room router reads these. */
  routing?: Record<string, string>;
  /** (beta) The project folder its bots work in (a topic's is its room's); only the server's owner is told. */
  folder?: RoomFolderView;
  /** (beta) It has none, and why it can't be given one now. */
  folderOff?: RoomFolderReason;
};

/** The same defaults as `server/rooms.mts`. `lead` is filled with the first member on create. */
export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  mode: "panel",
  defaultResponder: "lead",
  lead: "",
  model: "inherit",
  mentionPolicy: "anywhere",
  allowCrossMentions: true,
  maxWaves: 3,
  maxReplies: 10,
  memberTimeoutMin: 10,
  turnDeadlineMin: 20,
  notifications: true,
};

export type CreateRoomInput = {
  name: string;
  description?: string;
  guidance?: string;
  members: string[];
  settings?: Partial<RoomSettings>;
  /** Sidebar organization; both are accepted on create. */
  pinned?: boolean;
  section?: string | null;
};

export type UpdateRoomInput = {
  name?: string;
  description?: string;
  guidance?: string;
  section?: string | null;
  pinned?: boolean;
  members?: string[];
  settings?: Partial<RoomSettings>;
  /** (#125) The lines of "What each bot is good at". */
  routing?: Record<string, string>;
};

export type SendRoomMessageInput = {
  text: string;
  mentions?: string[];
  replyTo?: string | null;
  attachments?: RoomAttachment[];
  answersCard?: RoomCardRef;
};

export type DeleteRoomResult = {
  ok: true;
  /** `unlinked`: how many conversations stay on a machine that was taken out of Kinbot, with the routines bound to them. */
  threads: { deleted: number; failed: { threadId: string; error: string }[]; unlinked?: number };
};

const roomPath = (id: string) => `/api/rooms/${encodeURIComponent(id)}`;

export function fetchRooms(signal?: AbortSignal): Promise<RoomSummary[]> {
  return apiRequest<{ rooms: RoomSummary[] }>("/api/rooms", signal ? { signal } : {}).then((body) => body.rooms);
}

export function fetchRoom(id: string, signal?: AbortSignal): Promise<RoomView> {
  return apiRequest<{ room: RoomView }>(roomPath(id), signal ? { signal } : {}).then((body) => body.room);
}

export function createRoom(input: CreateRoomInput): Promise<RoomView> {
  return apiRequest<{ room: RoomView }>("/api/rooms", { method: "POST", body: JSON.stringify(input) }).then(
    (body) => body.room,
  );
}

export function updateRoom(id: string, input: UpdateRoomInput): Promise<RoomView> {
  return apiRequest<{ room: RoomView }>(roomPath(id), { method: "PATCH", body: JSON.stringify(input) }).then(
    (body) => body.room,
  );
}

export function deleteRoom(id: string): Promise<DeleteRoomResult> {
  return apiRequest<DeleteRoomResult>(roomPath(id), { method: "DELETE", body: "{}" });
}

export function resetRoom(id: string): Promise<RoomView> {
  return apiRequest<{ room: RoomView }>(`${roomPath(id)}/reset`, { method: "POST", body: "{}" }).then(
    (body) => body.room,
  );
}

export function sendRoomMessage(id: string, input: SendRoomMessageInput): Promise<RoomTurn> {
  return apiRequest<{ turn: RoomTurn }>(`${roomPath(id)}/messages`, {
    method: "POST",
    body: JSON.stringify(input),
  }).then((body) => body.turn);
}

/** Gives the room a project folder, or takes it away (null). */
export function putRoomFolder(id: string, path: string | null): Promise<RoomView> {
  return apiRequest<{ room: RoomView }>(`${roomPath(id)}/folder`, {
    method: path === null ? "DELETE" : "PUT",
    body: JSON.stringify(path === null ? {} : { path }),
  }).then((body) => body.room);
}

/** Which of these files are in the room's folder, each with an address to open it at. */
export function fetchFolderFiles(id: string, paths: readonly string[]): Promise<RoomFolderFile[]> {
  const asked = new URLSearchParams(paths.map((path) => ["path", path]));
  return apiRequest<{ files: RoomFolderFile[] }>(`${roomPath(id)}/folder/files?${asked}`).then((body) => body.files);
}

export function stopRoom(id: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(`${roomPath(id)}/stop`, { method: "POST", body: "{}" });
}
