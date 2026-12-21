// The organization's action log, "Registro" (organizations stage 4): who did what, and when. What each kind of entry is, what it may
// carry, and what `GET /api/organizations/<org>/log` answers, for the server (server/action-log.mts) and the app. The rules are in
// docs/internals.md, "Action log". An entry never holds what was said in a room or a private chat, a conversation's title, the time
// of a message, a command, a file's path or a secret: only the fields listed here are ever written.
import type { SpendDisplay } from "./spend.mts";

/** The filter "kind" of the screen, and the icon of a line. */
export const LOG_CATEGORIES = [
  "people",
  "invites",
  "roles",
  "approvals",
  "limits",
  "privacy",
  "vault",
  "connections",
  "routines",
  "organization",
] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

/** What a detail of an entry may be: a name or a word (`text`), a list of names, a number, a yes or no. */
export type LogDetails = {
  /** A role: a built-in id (`visitor`, `member`, `admin`, `owner`) or a custom role's name. */
  role?: string;
  /** Before and after: roles (names), or limits in dollars (`null`: no limit). */
  from?: string | number | null;
  to?: string | number | null;
  /** Rooms, by name. */
  rooms?: string[];
  room?: string;
  /** A bot, by name. */
  bot?: string;
  /** An approval's kind (`LOG_WHAT`), never what it asked to run or read. */
  what?: LogWhat;
  /** An approval accepted for longer than this once. */
  always?: boolean;
  /** A switch: on or off. */
  on?: boolean;
  uses?: number;
  count?: number;
  /** A limit's: the organization, a room or a person. A vault grant's: every item. */
  scope?: "org" | "room" | "person";
  all?: boolean;
  /** What of the organization changed. */
  field?: "name" | "color" | "logo";
  /** What was connected. */
  connection?: "ai" | "mcp" | "executor" | "app";
};
export type LogDetailKey = keyof LogDetails;

export const LOG_WHAT = ["command", "file-change", "file-read", "permission", "mcp-elicitation", "other"] as const;
export type LogWhat = (typeof LOG_WHAT)[number];

/** Every kind of entry, its category, and the only details it keeps. Anything else handed to the log is dropped. */
export const LOG_KINDS = {
  "invite.created": { category: "invites", details: ["role", "rooms", "uses"] },
  "invite.cancelled": { category: "invites", details: ["role", "rooms"] },
  "invite.renewed": { category: "invites", details: ["role", "rooms"] },
  "invite.accepted": { category: "invites", details: ["role", "rooms"] },
  "person.removed": { category: "people", details: [] },
  "person.left": { category: "people", details: [] },
  "person.rooms": { category: "people", details: ["rooms"] },
  "person.password-link": { category: "people", details: [] },
  // A person's role changed (subject: the person). The custom roles' routes write this same kind, with the new role alone.
  "role.assigned": { category: "roles", details: ["from", "to", "role"] },
  "role.created": { category: "roles", details: [] },
  "role.changed": { category: "roles", details: [] },
  "role.deleted": { category: "roles", details: ["to"] },
  "approval.approved": { category: "approvals", details: ["what", "bot", "room", "always"] },
  "approval.denied": { category: "approvals", details: ["what", "bot", "room"] },
  "limit.set": { category: "limits", details: ["scope", "from", "to"] },
  "privacy.bot": { category: "privacy", details: ["on"] },
  "privacy.room": { category: "privacy", details: ["on"] },
  "privacy.members-approve": { category: "privacy", details: ["on"] },
  "privacy.chat-opened": { category: "privacy", details: [] },
  "vault.added": { category: "vault", details: [] },
  "vault.changed": { category: "vault", details: [] },
  "vault.removed": { category: "vault", details: [] },
  "vault.imported": { category: "vault", details: ["count"] },
  "vault.exported": { category: "vault", details: [] },
  "vault.granted": { category: "vault", details: ["count", "all"] },
  "connection.connected": { category: "connections", details: ["connection"] },
  "connection.disconnected": { category: "connections", details: ["connection"] },
  "routine.created": { category: "routines", details: ["bot"] },
  "routine.changed": { category: "routines", details: ["bot", "on"] },
  "routine.deleted": { category: "routines", details: ["bot"] },
  "org.created": { category: "organization", details: [] },
  "org.changed": { category: "organization", details: ["field"] },
} as const satisfies Record<string, { category: LogCategory; details: readonly LogDetailKey[] }>;

export type LogKind = keyof typeof LOG_KINDS;
export const isLogKind = (value: unknown): value is LogKind =>
  typeof value === "string" && Object.hasOwn(LOG_KINDS, value);
export const isLogCategory = (value: unknown): value is LogCategory =>
  (LOG_CATEGORIES as readonly unknown[]).includes(value);

/** Who or what an entry is about: a person, a role, a bot, a room, a vault item or an app, as it was named then. */
export type LogSubject = { id?: string; name?: string };

export type LogActorView = {
  /** The person's account id; null for a bot. */
  id: string | null;
  name: string;
  color: string | null;
  serverOwner: boolean;
  bot: boolean;
};

export type LogEntryView = {
  id: number;
  at: string;
  actor: LogActorView;
  kind: LogKind;
  subject: LogSubject | null;
  details: LogDetails;
};

/** `GET /api/organizations/<org>/log?person=&kind=&from=&to=&cursor=`: newest first. */
export type LogPage = {
  entries: LogEntryView[];
  /** Send it back as `cursor` for the entries before these; null when there are none. */
  next: string | null;
  /** Who appears in the log, for the person filter. */
  people: { id: string; name: string }[];
  /** How long the log keeps an entry. */
  retentionDays: number;
  /** How the asker counts money (Settings › Usage and limits), for a limit's amounts. */
  display?: SpendDisplay | null;
};
