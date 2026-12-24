// What the server tells the app about private chats (organizations stage 3, front 1), for the server and the web app. The rules are
// in docs/internals.md, "Private chats". Plain data only: nothing here decides who may do what.
//
// A private chat is a conversation between ONE person of an organization and ONE of its bots. Nobody else sees it in the app: not the
// organization's admins, not the server's owner through the person routes. It is served the way a room is (the same reduced replies,
// live events and files), under `/api/dm`. Only approval requests reach the admins, and without the conversation.
import type { PersonRoomView, RoomFileView } from "./room-people.mts";

/** Who turned private chats off, and where: for one bot (`bot`) or for one room's bots (`room`), as the admin's switch says. */
export type PrivateOff = {
  scope: "bot" | "room";
  /** The admin's name when they turned it off (cleaned); null when it can't be told. */
  by: string | null;
  at: string;
};

/**
 * Why a chat can't take a new message: an admin turned the talk off (`off`), the person has no room left with this bot
 * (`no-room`), the bot can no longer be shared with people (`not-shareable`) or the person lost their role (`no-access`).
 */
export type PrivateClosed = { why: "off"; off: PrivateOff } | { why: "no-room" | "not-shareable" | "no-access" };

/** A bot the person may talk to alone, as the list shows it. */
export type PrivateBotView = {
  slug: string;
  name: string;
  label: string;
  color: string;
  shape: string;
  avatarImage: string | null;
  /** The person's conversations with it, newest first (ids). */
  chats: string[];
};

/** One conversation, as a list line: never a message. */
export type PrivateChatSummary = {
  id: string;
  orgId: string;
  slug: string;
  title: string;
  createdAt: string;
  /** The newest message or reply. */
  lastAt: string;
  running: boolean;
  /** Set when the chat can't take a new message. */
  closed: PrivateClosed | null;
};

/** `GET /api/dm`: the person's side of the organizations they may talk privately in. */
export type PrivateHome = {
  organizations: {
    orgId: string;
    /** Bots a new chat can start with now (shared, not switched off, in one of the person's rooms; an admin's: any of the organization). */
    bots: PrivateBotView[];
    /** The person's conversations here, bots no longer listed included (read-only when closed). */
    chats: PrivateChatSummary[];
  }[];
};

/** `GET /api/dm/:id` (and what a post answers with): the same reduced view a person has of a room, with the chat's own state. */
export type PrivateChatView = Omit<PersonRoomView, "section" | "pinned" | "settings" | "parentId"> & {
  orgId: string;
  /** The bot of the chat (also `members[0]`). */
  slug: string;
  closed: PrivateClosed | null;
  /** A memory the bot wants to save, waiting for the person's yes or no. */
  memory: PendingMemoryView[];
};

/** "Guardar isto para a Empresa?": a fact the bot asked to save, kept only if the person says yes. */
export type PendingMemoryView = {
  id: string;
  text: string;
  /** For every bot of the organization (the shared memory) or for this bot alone. */
  everyBot: boolean;
  at: string;
};

/** The refusals of a private chat's routes: `code`. */
export type PrivateRefusal =
  | "off" // 409: the chat is closed (see `closed`)
  | "spend-limit" // 429: with `reason` and `resetsAt`
  | "not-shareable" // 409
  | "unknown-memory" // 404
  | "too-many-chats"; // 429

/** `POST /api/dm`: `{ chat: PrivateChatSummary }`, 201. Naming a bot the person may not talk to alone is a 404. */
export type PrivateChatCreated = { chat: PrivateChatSummary };

/** `GET`/`PUT /api/organizations/:id/private-chats`: the switches, with the names of what they name. */
export type PrivateRulesView = {
  rules: PrivateRules;
  bots: { slug: string; name: string }[];
  rooms: { id: string; name: string }[];
  /** How many rooms and bots the one who asks doesn't reach. */
  more?: number;
};

/** The admin's switches (`GET`/`PUT /api/organizations/:id/private-chats`): what is turned off, and which rooms let Members approve. */
export type PrivateRules = {
  /** Bots whose private chats are off, by slug. */
  bots: Record<string, PrivateOff>;
  /** Rooms whose bots' private chats are off, by room id. */
  rooms: Record<string, PrivateOff>;
  /** Rooms where Members approve the requests of the room's bots, by room id. */
  membersApprove: string[];
};

export type { RoomFileView };
