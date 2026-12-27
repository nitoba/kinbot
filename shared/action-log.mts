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
  "bots",
  "routines",
  "organization",
] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

export const BUILT_IN_ROLES = ["visitor", "member", "admin", "owner"] as const;
/**
 * A role as an entry keeps it: a built-in one by its id (the app says it in its language), a custom one by its name (shown as
 * it is, never translated: a custom role called "admin" is not the built-in admin).
 */
export type LogRole = { builtIn: (typeof BUILT_IN_ROLES)[number] } | { name: string };

/** What a detail of an entry may be: a name or a word (`text`), a list of names, a number, a yes or no. */
export type LogDetails = {
  role?: LogRole;
  /** Before and after: roles, or limits in dollars (`null`: no limit; absent: a room's the asker doesn't read). */
  from?: LogRole | number | null;
  to?: LogRole | number | null;
  /** Rooms, by name. `""`: one (or more) the asker doesn't read. */
  rooms?: string[];
  room?: string;
  /** A bot, by name. `""`: one the asker doesn't reach. */
  bot?: string;
  /** An approval's kind (`LOG_WHAT`), never what it asked to run or read. */
  what?: LogWhat;
  /** An approval accepted for longer than this once. */
  always?: boolean;
  /** An approval in a private chat: approved (true) or refused. */
  approved?: boolean;
  /** A Vault item that is a contact: it is never named, its title is someone's name. */
  item?: "contact";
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
  /** ("Acesso fino") An app, one of its tools and the level it was given; a Vault login's site. */
  app?: string;
  tool?: string;
  level?: "none" | "read" | "write" | "custom" | "no" | "ask" | "yes" | "before";
  site?: string;
  /** A bot's access level as it was set; `default`: it follows the one of every bot. */
  access?: LogAccess;
};
export type LogDetailKey = keyof LogDetails;

export const LOG_ACCESS = ["ask-first", "auto-review", "full-access", "default"] as const;
export type LogAccess = (typeof LOG_ACCESS)[number];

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
  // `to`: where its people went. feat/org-roles sends it as `replacement` (a role's id), which the store reads the same.
  "role.deleted": { category: "roles", details: ["to"] },
  "approval.approved": { category: "approvals", details: ["what", "bot", "room", "always"] },
  "approval.denied": { category: "approvals", details: ["what", "bot", "room"] },
  // (owner's decision) An approval answered in someone's private chat: the fact alone, never whose chat, what or when it asked.
  "approval.private": { category: "approvals", details: ["what", "bot", "approved"] },
  // ("Acesso fino") One exact call answered, and a level changed. Never the arguments.
  "tool.approved": { category: "approvals", details: ["bot", "app", "tool", "always"] },
  "tool.denied": { category: "approvals", details: ["bot", "app", "tool"] },
  // Kinbot undid something a bot had done by itself, because this person pressed.
  "tool.undone": { category: "approvals", details: ["bot", "app", "tool"] },
  "tool.level": { category: "approvals", details: ["bot", "app", "tool", "level"] },
  "tool.always-removed": { category: "approvals", details: ["bot", "app", "tool"] },
  // "No limits" turned on or off for a bot.
  "tool.no-limits": { category: "approvals", details: ["bot", "on"] },
  "tool.reset": { category: "approvals", details: [] },
  "limit.set": { category: "limits", details: ["scope", "from", "to"] },
  "privacy.bot": { category: "privacy", details: ["on"] },
  "privacy.room": { category: "privacy", details: ["on"] },
  "privacy.members-approve": { category: "privacy", details: ["on"] },
  // A room made, changed (its name, words, bots or how they answer) or deleted.
  "room.created": { category: "privacy", details: [] },
  "room.changed": { category: "privacy", details: [] },
  "room.deleted": { category: "privacy", details: [] },
  "privacy.chat-opened": { category: "privacy", details: [] },
  "vault.added": { category: "vault", details: ["item"] },
  "vault.changed": { category: "vault", details: ["item"] },
  "vault.removed": { category: "vault", details: ["item"] },
  "vault.imported": { category: "vault", details: ["count"] },
  "vault.exported": { category: "vault", details: [] },
  "vault.granted": { category: "vault", details: ["count", "all"] },
  // ("Acesso fino") One use of a login by a bot, answered. Never a value.
  "vault.use-approved": { category: "vault", details: ["bot", "site"] },
  "vault.use-denied": { category: "vault", details: ["bot", "site"] },
  // Whether a login asks before each use, and every login asking again after its settings were started over.
  "vault.ask": { category: "vault", details: ["on"] },
  "vault.asks-reset": { category: "vault", details: [] },
  "connection.connected": { category: "connections", details: ["connection"] },
  "connection.disconnected": { category: "connections", details: ["connection"] },
  // A bot's name, face or label; its level; its "Always" and "Never" rules; the bot itself.
  "bot.changed": { category: "bots", details: ["bot", "field"] },
  "bot.level": { category: "bots", details: ["bot", "access"] },
  "bot.rules": { category: "bots", details: ["bot"] },
  "bot.deleted": { category: "bots", details: ["bot"] },
  "routine.created": { category: "routines", details: ["bot"] },
  "routine.changed": { category: "routines", details: ["bot", "on"] },
  "routine.taken-over": { category: "routines", details: ["bot"] },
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
  /** The same thing done again by the same person within a minute: one entry, done this many times (absent: once). */
  count?: number;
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
  /** When the log's file was damaged and a new one started, if it was: what was before isn't here. */
  brokenAt?: string | null;
  /** How the asker counts money (Settings › Usage and limits), for a limit's amounts. */
  display?: SpendDisplay | null;
};
