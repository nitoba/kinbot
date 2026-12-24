// (stage 2.11) What a bot's own tools may do while it answers a person of the organization in a room. A person's message can
// ask the bot for anything, and the bot's tools act as the bot, with what the server's owner gave it: its Vault items, its
// connectors, its settings, its routines, its memory. So in a turn a person wrote, a tool that changes the bot, makes a bot, or
// reaches what only an admin (or only the server's owner) may manage through the API runs only when that person's role may do
// it there. The bot is the one its bearer names, and which turn it answers is the rooms file's to say, never the bot's.
// (stage 4) A custom role is read as it stands when the tool is called: each admin's tool asks its own permission (the Vault,
// routines, connectors, managing this bot).
//
// (stage 4) What a person starts outlives their turn. A routine's run, a helper still going and a conversation that woke by itself are
// judged as that person's turn is, by what they hold at that moment (`late-work.mts`, `routine-authors.mts`). What would run where
// nobody can say whose it is (a message to another conversation, a watch on a pull request) only an admin may start.
//
// T3's tools say which conversation calls, and only whom that one works for counts. The bot's own server and Executor can't tell: there,
// a bot that answers a person in a room and, at the same moment, its owner elsewhere is held to the person's role for both, as the
// stricter answer is the safe one. A conversation that only waits for an answer isn't counted (`late-work.mts`).
import { isGuest, spendRoomOf, turnAuthor, type MessageAuthor } from "./room-author.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";
import { effectivePermissions, isAll, type Held, type Perm } from "../shared/permissions.mts";
import { LeftWork, type LeftState } from "./left-threads.mts";
import { can } from "./permission-check.mts";

type OrgRole = NonNullable<MessageAuthor["role"]>;
/**
 * `anyone`: whoever may talk to the bot. `admin`: an organization's admin or owner may, or a custom role with the tool's permission; `built-in-admin`: no custom role, as
 * what it starts can't be told to be the person's; `server-owner`: no person may (the API's route is the server owner's).
 * `unclassified`: a tool nobody gave a need, so no person may.
 */
export type GuestToolNeed = "anyone" | "admin" | "built-in-admin" | "server-owner" | "unclassified";

function anyones(names: readonly string[]): Record<string, GuestToolNeed> {
  return Object.fromEntries(names.map((name) => [name, "anyone"]));
}

/** The tool a bot offers to learn a skill with: nobody but the server's owner is told of it, not even that it was called. */
export const SKILL_OFFER = "skill_offer";

/**
 * What a person's role must allow, by the tool's name, on the bots' tool server ("bot") and T3's tools for bots ("t3-code"). They
 * mirror the API: what `route-classes.mts` gives admins (`vault.manage`, `bot.manage`, `memory.manage`, `routines.manage`,
 * `executor.manage`) needs an admin; what it keeps unscoped (the dashboard, the projects board, helper bots) is the server
 * owner's. What acts on GitHub with the owner's account needs what a connector does. An allowlist: every tool either server has is
 * here (guest-turn-tools.test.mts), and one that isn't is refused. Which conversations and routines a tool reaches is
 * `guest-reads.mts`'s to say, whatever the need.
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
  // A skill only comes from the server's owner, as the API has it (`skills.manage` is unscoped).
  self_change_skill: "server-owner",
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
  // Work that goes on elsewhere, or later, with nothing that says whose it is.
  t3_thread_send: "built-in-admin",
  t3_thread_launch: "built-in-admin",
  create_threads: "built-in-admin",
  t3_queue: "built-in-admin",
  watch_pull_request: "built-in-admin",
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
  // A routine's words: what it was asked, what it noted, what it checks.
  list_scheduled_tasks: "admin",
  routine_progress_read: "admin",
  routine_check_read: "admin",
  // GitHub, as the owner's account.
  pull_request_create: "admin",
  pull_request_update: "admin",
  pull_request_respond: "admin",
  pull_request_review: "admin",
  ci_rerun: "admin",
  create_issue: "admin",
  comment_on_issue: "admin",
  set_issue_state: "admin",
  ...anyones([
    // Answering: the reply, its cards, its questions.
    "ui_show",
    "location_ask",
    "app_connect",
    // It writes nothing, and only the server's owner sees it (skill-offer-mcp.mts).
    SKILL_OFFER,
    "chat_name_set",
    "room_discussion_open",
    "room_discussion_resolve",
    "send_to_user",
    "request_secret",
    "html_preview",
    "html_render",
    "t3_submit_output",
    // The bot's memory, which every conversation of its has.
    "memory_search",
    "memory_read",
    // Helpers: T3 gives a task only to the conversation that started it.
    "delegate_task",
    "task_status",
    "task_cancel",
    "orchestrator_capabilities",
    "t3_background_wait",
    // Conversations: the ones the person may read, and changes only in the call's own.
    "t3_thread_list",
    "t3_thread_search",
    "t3_thread_read",
    "t3_thread_wait",
    "t3_thread_update",
    "t3_thread_organize",
    "t3_thread_group",
    "t3_thread_interrupt",
    "t3_workflow_stop",
    "t3_pending_request",
    // The bot's own project and folder, where it works for them.
    "t3_project_list",
    "t3_project_read",
    "t3_worktree_status",
    "t3_worktree_list",
    // Its project's own repository: reading, and what a conversation shows as linked.
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "unwatch_pull_request",
    "list_thread_pull_requests",
    "pull_request_read",
    "pull_request_list",
    "ci_logs",
    "read_pull_request_guide",
    "list_issues",
    "read_issue",
    "link_issue",
    "unlink_issue",
    "list_thread_issues",
    // The preview browser: T3 gives a call only its own conversation's tabs.
    "t3_preview_list",
    "t3_preview_close",
    "preview_act",
    "preview_dialog",
    "preview_evaluate",
    "preview_navigate",
    "preview_open",
    "preview_recording_start",
    "preview_recording_stop",
    "preview_resize",
    "preview_set_appearance",
    "preview_snapshot",
    "preview_status",
    "preview_wait_for",
  ]),
};
/** What a tool needs in a person's turn, by its name. */
export const guestToolNeed = (name: string): GuestToolNeed =>
  Object.hasOwn(GUEST_TOOL_NEEDS, name) ? GUEST_TOOL_NEEDS[name]! : "unclassified";
/** Every tool of Executor's: each one acts with a connector's account. */
export const EXECUTOR_NEED: GuestToolNeed = "admin";
/** An MCP server of the owner's that the gateway neither serves nor sees. */
export const OUTSIDE_NEED: GuestToolNeed = "server-owner";

/**
 * (stage 4) The permission an admin's tool takes from a role: the one the API asks for the same thing. A tool not listed acts
 * with an account of the owner's (Executor's, GitHub's). A permission over bots is asked of the bot that is calling.
 */
export function guestToolPerm(tool: string | undefined): Perm {
  if (tool?.startsWith("vault_")) return "org.vault";
  if (tool?.startsWith("self_change_") || tool === "memory_remember") return "bots.manage";
  if (tool?.startsWith("routine_") || tool?.includes("scheduled_task") || tool === "schedule_task")
    return "org.routines";
  return "org.connectors";
}

const RANK: Record<OrgRole, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
/** A role that can't be told is the lowest. */
const rankOf = (author: MessageAuthor) => (author.role ? RANK[author.role] : -1);

type RoomsView = ReadonlyArray<{
  id: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  /** (stage 3) Set on a private chat's record (private-chats.mts). */
  privateChat?: unknown;
  turns: ReadonlyArray<{ status: string; author?: unknown; fromKey?: string }>;
}>;

/**
 * Whose a running turn is, for the spend gate: the person, and the room it counts for, or (a private chat) the organization of the
 * chat with no room. `threadId`: the conversation it goes on in, null when it is in none (a routine's check) or not known yet.
 */
export type GuestTurn = {
  author: MessageAuthor;
  roomId: string | null;
  privateChat: boolean;
  orgId: string | null;
  threadId: string | null;
};
/** Everyone in these turns, each once. */
export const peopleOf = (turns: readonly GuestTurn[]): MessageAuthor[] => [
  ...new Map(turns.map(({ author }) => [author.personId, author])).values(),
];
/** What goes on after a person's turn (`late-work.mts`). Both throw when it can't be told. */
export type LateWorkReader = {
  /** Whose work the bot is doing besides the rooms' running turns, and the conversations that only wait for an answer. */
  working: (slug: string) => Promise<{ turns: GuestTurn[]; parked: ReadonlySet<string> }>;
  /** Whose work this conversation is doing. */
  calling: (slug: string, threadId: string) => Promise<GuestTurn[]>;
};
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
export function guestTurn(rooms: RoomsView, slug: string, options: { ignorePrivate?: boolean } = {}): GuestTurn | null {
  let least: GuestTurn | null = null;
  for (const turn of guestTurns(rooms, slug, options))
    if (!least || rankOf(turn.author) < rankOf(least.author)) least = turn;
  return least;
}

/** Every running turn of the bot's rooms that a person wrote. */
export function guestTurns(
  rooms: RoomsView,
  slug: string,
  { ignorePrivate = false }: { ignorePrivate?: boolean } = {},
): GuestTurn[] {
  const found: GuestTurn[] = [];
  for (const room of rooms) {
    const member = room.members.find((one) => one.slug === slug);
    if (!member) continue;
    const threadId = member.threadId ?? null;
    if (ignorePrivate && room.privateChat) continue;
    for (const turn of room.turns) {
      if (turn.status !== "running") continue;
      const author = turnAuthor(room, turn);
      if (!isGuest(author)) continue;
      const chatOrg = privateChatOrg(room.privateChat);
      // A private chat counts for its organization and its person, never a room (an unreadable mark counts for no one: refused below).
      found.push(
        room.privateChat
          ? { author, roomId: null, privateChat: true, orgId: chatOrg, threadId }
          : { author, roomId: spendRoomOf(room), privateChat: false, orgId: null, threadId },
      );
    }
  }
  return found;
}

/**
 * What a person holds now in the bot's organization, for a tool that needs more than talking; null when they hold nothing
 * there any more.
 */
export type GuestRights = (personId: string, slug: string) => Held | null;

/** Whether a role manages every bot of the organization: what changing the memory they all read takes from a custom one. */
export const managesEveryBot = (held: Held) => isAll(effectivePermissions(held).bots.manage);

/**
 * Whether this author's turn may have an admin's tool run: the role the message was written with, and what they hold now
 * (`rights`). A custom role is judged by what it says now, for this tool and this bot; for what reaches every bot of the
 * organization (`everyBot`, its shared memory), it must manage them all.
 */
function mayRunTool(
  author: MessageAuthor,
  slug: string,
  perm: Perm,
  rights?: GuestRights,
  everyBot = false,
  builtIn = false,
): boolean {
  const written = rankOf(author) >= RANK.admin;
  if (!rights) return written;
  const now = rights(author.personId, slug);
  if (!now) return false;
  if (builtIn) return written && !now.custom && RANK[now.role] >= RANK.admin;
  const allowed = can(now, perm, perm === "bots.manage" ? slug : undefined);
  if (!now.custom) return written && allowed;
  return allowed && (!everyBot || managesEveryBot(now));
}

/** Why the tool can't run in this person's turn, as the bot reads it; null when it can (or the turn is nobody's but the owner's). */
export function guestToolRefusal(
  need: GuestToolNeed | undefined,
  author: MessageAuthor | null,
  may: (author: MessageAuthor) => boolean = (one) => rankOf(one) >= RANK.admin,
): string | null {
  if (!need || need === "anyone" || !author) return null;
  if (need === "unclassified")
    return "You are working for a person of the organization right now, and Kinbot doesn't know what this tool would give them, so it stays out. Carry on without it.";
  if (need !== "server-owner" && may(author)) return null;
  const who = need !== "server-owner" ? "an admin of the organization" : "the server's owner";
  return `You are working for a person of the organization right now, and only ${who} may have you do this. Tell them it needs someone who may, and carry on without it.`;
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
  let rights: GuestRights | undefined;
  let lateWork: LateWorkReader | undefined;
  /**
   * Every person whose work a call is for: what `caller`, the conversation it comes from, is doing, or with none known, what the bot is
   * doing anywhere. Asked once for each call, so everything decided in it is about the same people. Throws when it can't be told.
   */
  const working = async (slug: string, caller: string | null = null): Promise<GuestTurn[]> => {
    if (caller && lateWork) return lateWork.calling(slug, caller);
    const all = await rooms();
    const running = guestTurns(all, slug);
    const late = await lateWork?.working(slug).catch((error: unknown) => {
      // The name of a conversation is for the owner alone.
      if (!(error instanceof LeftWork)) throw error;
      if (running.length) throw new Error(error.message);
      // Asked in a room, the answer is read by whoever else is in it.
      const inRoom = all.some(
        (room) =>
          !room.privateChat &&
          room.members.some((member) => member.slug === slug) &&
          room.turns.some((turn) => turn.status === "running"),
      );
      throw inRoom ? new LeftWork(null, error.state) : error;
    });
    return [...running.filter(({ threadId }) => !(threadId && late?.parked.has(threadId))), ...(late?.turns ?? [])];
  };
  /**
   * `perm`: what an admin's tool takes, when it isn't told by the tool's own name (`guestToolPerm`). `asked`: whose work the call is for,
   * when that was asked for more than this check. `args`: the call's, to tell one that starts work from one that stops it.
   */
  const guard = async (
    slug: string,
    need: GuestToolNeed | undefined,
    tool?: string,
    perm: Perm = guestToolPerm(tool),
    everyBot = false,
    asked: () => Promise<readonly GuestTurn[]> = () => working(slug),
    args: Readonly<Record<string, unknown>> = {},
  ): Promise<string | null> => {
    const starts = tool !== undefined && STARTS_WORK.has(tool) && !startsNothing(tool, args) && spend !== undefined;
    if ((!need || need === "anyone") && !starts) return null;
    let turns: GuestTurn[];
    try {
      const held = tool !== undefined && PRIVATE_CHAT_OK.has(tool);
      turns = (await asked()).filter((turn) => !(held && turn.privateChat));
    } catch (error) {
      if (error instanceof LeftWork) return leftWords(error);
      return "Kinbot couldn't check whose message you are answering. Try again in a few seconds.";
    }
    // Every person the bot is answering must be allowed: the tool server can't tell which of them it is calling for.
    for (const each of turns) {
      const refused = guestToolRefusal(need, each.author, (author) =>
        mayRunTool(author, slug, perm, rights, everyBot, need === "built-in-admin"),
      );
      if (refused) return refused;
    }
    let turn: GuestTurn | null = null;
    for (const each of turns) if (!turn || rankOf(each.author) < rankOf(turn.author)) turn = each;
    if (!starts || !turn) return null;
    const orgId = turn.roomId ? spend.orgOf(turn.roomId) : turn.orgId;
    // A private chat whose organization can't be read is not checked: nothing starts. A room in no organization has no limits.
    if (!orgId && turn.privateChat) return `${LIMIT_WORDS["not-checked"]} Tell them, and carry on without starting it.`;
    if (!orgId) return null;
    const decision = await spend
      .check({ orgId, roomId: turn.roomId, personId: turn.author.personId, privateChat: turn.privateChat })
      .catch(() => SPEND_NOT_CHECKED);
    return decision.ok !== false
      ? null
      : `${LIMIT_WORDS[decision.reason]} Tell them, and carry on without starting it.`;
  };
  return Object.assign(guard, {
    working,
    /** (stage 4) Where what a person holds now is read from. */
    readsRights(read: GuestRights) {
      rights = read;
    },
    /** (stage 4) Where the work that outlived a person's turn is read from (`late-work.mts`). */
    readsLateWork(read: LateWorkReader) {
      lateWork = read;
    },
  });
}

const LEFT_WORDS: Record<LeftState, string> = {
  ending: "Kinbot is stopping and deleting it by itself. Tell the person to ask you again in a few minutes.",
  waiting: `Tell the person they can end it in Kinbot: Needs you shows it with "Stop and delete".`,
  kept: "Kinbot leaves it alone, because the person may have gone on with it. Tell them to ask you again once it has finished.",
};
/** What a bot is told while a deleted room's conversation is in the way. */
const leftWords = ({ title, state }: LeftWork) =>
  `Another conversation of yours${title ? `, "${title}",` : ""} belonged to a room or private chat that was deleted and is still working. Until it ends, this stays out. ${LEFT_WORDS[state]}`;

/**
 * The tools that start a bot's work, now or later: a routine, its run and its check, a delegated task, a message that wakes another thread. Past a limit
 * they don't, for the person whose turn it is. A delegated task's thread is the person's turn's (room-turn.mts records it).
 */
export const STARTS_WORK: ReadonlySet<string> = new Set([
  "schedule_task",
  "run_scheduled_task_now",
  "routine_check_set",
  "routine_check_clear", // without its check a routine runs every time
  "t3_queue",
  "watch_pull_request",
  "delegate_task",
  "t3_thread_send",
  "t3_thread_launch",
]);
/** A call of one of those that starts nothing (a routine turned off or renamed, a queue read or emptied): past a limit it still goes. */
const startsNothing = (tool: string, args: Readonly<Record<string, unknown>>) =>
  tool === "t3_queue"
    ? ["list", "read", "cancel"].includes(String(args.action))
    : tool === "schedule_task" &&
      typeof args.scheduledTaskId === "string" &&
      Object.keys(args).every(
        (key) =>
          ["scheduledTaskId", "title", "clientRequestId"].includes(key) || (key === "enabled" && args[key] === false),
      );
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
