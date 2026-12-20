// (stage 2.11) What a bot's own tools may do while it answers a person of the organization in a room. A person's message can
// ask the bot for anything, and the bot's tools act as the bot, with what the server's owner gave it: its Vault items, its
// connectors, its settings, its routines, its memory. So in a turn a person wrote, a tool that changes the bot, makes a bot, or
// reaches what only an admin (or only the server's owner) may manage through the API runs only when that person's role may do
// it there. The bot is the one its bearer names, and which turn it answers is the rooms file's to say, never the bot's.
//
// A bot that answers a person in a room and, at the same moment, its owner elsewhere is held to the person's role for both:
// the tool server can't tell which conversation a call comes from, and the stricter answer is the safe one.
import { isGuest, readAuthor, spendRoomOf, type MessageAuthor } from "./room-author.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";

type OrgRole = NonNullable<MessageAuthor["role"]>;
/** `admin`: an organization's admin or owner may; `server-owner`: no person may (the API's route is the server owner's). */
export type GuestToolNeed = "admin" | "server-owner";

/**
 * The tools a person's role must allow, by name, on the bots' tool server ("bot") and T3's tools for bots ("t3-code"). They
 * mirror the API: what `route-classes.mts` gives admins (`vault.manage`, `bot.manage`, `memory.manage`, `routines.manage`,
 * `executor.manage`) needs an admin; what it keeps unscoped (the dashboard, the projects board, helper bots) is the server
 * owner's. Every other tool (answering, reading the room, memory search, ui cards) is any member's.
 */
export const GUEST_TOOL_NEEDS: Readonly<Record<string, GuestToolNeed>> = {
  // The Vault: the owner's logins, tokens and contacts.
  vault_list: "admin",
  vault_fill_password: "admin",
  vault_fill_username: "admin",
  vault_save_login: "admin",
  vault_save_contact: "admin",
  vault_secret_file: "admin",
  // The bot changing itself: what it is told, its skills, its name and colour.
  self_change_instructions: "admin",
  self_change_skill: "admin",
  self_change_setting: "admin",
  // Its memory, which its other conversations read.
  memory_remember: "admin",
  // Its routines and what they keep between runs.
  routine_progress_save: "admin",
  routine_check_set: "admin",
  routine_check_clear: "admin",
  schedule_task: "admin",
  delete_scheduled_task: "admin",
  run_scheduled_task_now: "admin",
  // A connector's account (Executor).
  executor_send_file: "admin",
  executor_send_file_resume: "admin",
  // The server owner's alone.
  bot_create: "server-owner",
  dashboard_card_read: "server-owner",
  dashboard_card_update: "server-owner",
  dashboard_pin: "server-owner",
  dashboard_suggest: "server-owner",
  projects_overview: "server-owner",
  projects_find: "server-owner",
  projects_get: "server-owner",
  projects_save: "server-owner",
  projects_delete: "server-owner",
};
/** What a tool needs in a person's turn, by its name; undefined for any member's. */
export const guestToolNeed = (name: string): GuestToolNeed | undefined =>
  Object.hasOwn(GUEST_TOOL_NEEDS, name) ? GUEST_TOOL_NEEDS[name] : undefined;
/** Every tool of Executor's: each one acts with a connector's account. */
export const EXECUTOR_NEED: GuestToolNeed = "admin";

const RANK: Record<OrgRole, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
/** A role that can't be told is the lowest. */
const rankOf = (author: MessageAuthor) => (author.role ? RANK[author.role] : -1);

type RoomsView = ReadonlyArray<{
  id: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string }>;
  /** (stage 3) Set on a private chat's record (private-chats.mts). */
  privateChat?: unknown;
  turns: ReadonlyArray<{ status: string; author?: unknown; fromKey?: string }>;
}>;

/**
 * Whose a running turn is, for the spend gate: the person, and the room it counts for, or (a private chat) the organization of the
 * chat with no room.
 */
export type GuestTurn = { author: MessageAuthor; roomId: string | null; privateChat: boolean; orgId: string | null };
const privateChatOrg = (mark: unknown): string | null => {
  const orgId = (mark as { orgId?: unknown } | null | undefined)?.orgId;
  return typeof orgId === "string" && orgId ? orgId : null;
};

/**
 * The person whose message the bot may be answering right now: a running turn they wrote in a room the bot is a member of
 * (a bot another brings in joins the turn later, so being in the room is enough). Of several, the one whose role allows least.
 * Null when every running turn of the bot's rooms is the server owner's or a program's.
 */
export function guestAnswering(
  rooms: RoomsView,
  slug: string,
  options: { ignorePrivate?: boolean } = {},
): MessageAuthor | null {
  return guestTurn(rooms, slug, options)?.author ?? null;
}

/**
 * `guestAnswering`, with what the least trusted person's running turn counts for (stage 3's spend): a room's (a discussion's
 * channel), or a private chat's organization with no room. `ignorePrivate` leaves private chats out (`PRIVATE_CHAT_OK`).
 */
export function guestTurn(
  rooms: RoomsView,
  slug: string,
  { ignorePrivate = false }: { ignorePrivate?: boolean } = {},
): GuestTurn | null {
  let least: GuestTurn | null = null;
  for (const room of rooms) {
    if (!room.members.some((member) => member.slug === slug)) continue;
    if (ignorePrivate && room.privateChat) continue;
    for (const turn of room.turns) {
      if (turn.status !== "running" || turn.fromKey) continue;
      const author = readAuthor(turn.author);
      if (!isGuest(author) || (least && rankOf(author) >= rankOf(least.author))) continue;
      const chatOrg = privateChatOrg(room.privateChat);
      // A private chat counts for its organization and its person, never a room (an unreadable mark counts for no one: refused below).
      least = room.privateChat
        ? { author, roomId: null, privateChat: true, orgId: chatOrg }
        : { author, roomId: spendRoomOf(room), privateChat: false, orgId: null };
    }
  }
  return least;
}

/** Why the tool can't run in this person's turn, as the bot reads it; null when it can (or the turn is nobody's but the owner's). */
export function guestToolRefusal(need: GuestToolNeed | undefined, author: MessageAuthor | null): string | null {
  if (!need || !author) return null;
  if (need === "admin" && rankOf(author) >= RANK.admin) return null;
  const who = need === "admin" ? "an admin of the organization" : "the server's owner";
  return `You are answering a person in a room right now, and only ${who} may have you do this. Tell them it needs someone who may, and carry on without it.`;
}

/**
 * (stage 3) What a bot may do for a person in a private chat that it may not in a room: ask to remember something. The call is held for
 * that person's yes (private-memory.mts), so a Member's private chat may make it, while a room turn of a Member still may not. A call
 * that isn't held for a chat after all is asked again without this exception (memory-review.mts `guestCheck`).
 */
export const PRIVATE_CHAT_OK: ReadonlySet<string> = new Set(["memory_remember"]);

/**
 * The check the tool servers ask before a call: the bot's least trusted person right now, and what the tool needs. `rooms` is
 * read fresh each call; a rooms file that can't be read refuses what needs a role (what can't be checked is not allowed).
 */
export function createGuestToolGuard(
  rooms: () => Promise<RoomsView>,
  /**
   * (stage 3) The team's spend limits: a routine, a delegated task or a message to another thread that a person's turn has a
   * bot start is work that person started. What can't be checked doesn't start (`not-checked`).
   */
  spend?: { check: (attribution: TurnAttribution) => Promise<SpendDecision>; orgOf: (roomId: string) => string | null },
) {
  return async (slug: string, need: GuestToolNeed | undefined, tool?: string): Promise<string | null> => {
    const starts = tool !== undefined && STARTS_WORK.has(tool) && spend !== undefined;
    if (!need && !starts) return null;
    let turn: ReturnType<typeof guestTurn>;
    try {
      turn = guestTurn(await rooms(), slug, { ignorePrivate: tool !== undefined && PRIVATE_CHAT_OK.has(tool) });
    } catch {
      return "Kinbot couldn't check whose message you are answering. Try again in a few seconds.";
    }
    const refused = guestToolRefusal(need, turn?.author ?? null);
    if (refused || !starts || !turn) return refused;
    const orgId = turn.privateChat ? turn.orgId : turn.roomId ? spend.orgOf(turn.roomId) : null;
    // A private chat whose organization can't be read is not checked: nothing starts. A room in no organization has no limits.
    if (!orgId && turn.privateChat) return `${LIMIT_WORDS["not-checked"]} Tell them, and carry on without starting it.`;
    if (!orgId) return null;
    const decision = await spend
      .check({ orgId, roomId: turn.roomId, personId: turn.author.personId, privateChat: turn.privateChat })
      .catch(() => SPEND_NOT_CHECKED);
    return decision.ok ? null : `${LIMIT_WORDS[decision.reason]} Tell them, and carry on without starting it.`;
  };
}

/**
 * The tools that start a bot's work now: a routine's run, a delegated task, a message that wakes another thread. Past a limit
 * they don't, for the person whose turn it is. A delegated task's thread is the person's turn's (room-turn.mts records it).
 */
export const STARTS_WORK: ReadonlySet<string> = new Set([
  "run_scheduled_task_now",
  "delegate_task",
  "t3_thread_send",
  "t3_thread_launch",
]);
const LIMIT_WORDS = {
  "person-limit":
    "You are answering a person who has reached their limit for this month, so no new work (a routine, a task, another thread) starts for them.",
  "room-limit":
    "You are answering in a room that has reached its limit for this month, so no new work (a routine, a task, another thread) starts from it.",
  "org-limit":
    "The organization has reached its limit for this month, so no new work (a routine, a task, another thread) starts for a person.",
  "not-checked":
    "Kinbot couldn't check the spend limits of the person you are answering just now, so no new work (a routine, a task, another thread) starts for them.",
} as const;
export type GuestToolGuard = ReturnType<typeof createGuestToolGuard>;
