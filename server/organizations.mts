// Whose each thing is, and who may do what with it (#306). The registry (organizations-store.mts) keeps the rows: a bot's
// organization and a room's. Everything else is worked out here from them, in small pure functions the gateway calls,
// following the survey's table: a routine is its bot's, a thread is its bot's or its lineage's, a room is one organization
// with every member in it. When the answer isn't sure the thing belongs to nobody: only the server's owner reaches it.
//
// `can()` is the one place that says yes or no. Stage 1 has one actor, the server's owner, who may do everything in the
// organizations they own (all of them, for now). Stage 2 adds people with a role per organization as another kind of actor:
// the call sites stay as they are.
import { isTaggedBotChat } from "../shared/bot-chat.mts";

/** Null: no organization is sure. Only the server's owner reaches such a thing. */
export type OrgId = string | null;

// ---------- ownership ----------

export type OrgBot = {
  slug: string;
  projectId?: string | null;
  mainThreadId?: string | null;
  adopted?: boolean;
  /** "local" for this machine. */
  environmentId?: string | null;
};

/** Why a bot can't be in an organization that has guests (stage 2 refuses it there). Empty: nothing stops it. */
export type GuestBlocker = "adopted-project" | "other-machine";

/**
 * An adopted bot lives in one of the owner's own T3 projects, next to their personal conversations; a bot on another machine
 * runs where this Kinbot's isolation and gatekeeping don't reach. Both are fine for the owner and kept from guests.
 */
export function guestBlockers(bot: OrgBot): GuestBlocker[] {
  return [
    ...(bot.adopted ? (["adopted-project"] as const) : []),
    ...(bot.environmentId && bot.environmentId !== "local" ? (["other-machine"] as const) : []),
  ];
}

/**
 * Why a room's members can't be together, or null. Every member is in the room's organization: a bot with none, or with
 * another, is refused (on save and again on run, since a bot's row can't change but a room written by an older version
 * might hold anyone).
 */
export function roomMembersProblem(
  roomOrg: OrgId,
  members: ReadonlyArray<{ slug: string }>,
  botOrg: (slug: string) => OrgId,
): string | null {
  if (!roomOrg) return "This room isn't in an organization.";
  if (members.some((member) => botOrg(member.slug) !== roomOrg))
    return "Every bot in a room must be in the room's organization.";
  return null;
}

/** A routine is its bot's (`routineOwner`, routine-alerts.mts). No bot, or more than one that could be: nobody's. */
export function routineOrg(owner: { slug: string } | "ambiguous" | null, botOrg: (slug: string) => OrgId): OrgId {
  return owner && owner !== "ambiguous" ? botOrg(owner.slug) : null;
}

export type OrgThread = {
  id: string;
  projectId?: string | null;
  tags?: readonly string[] | null;
  lineage?: {
    parentThreadId?: string | null;
    rootThreadId?: string | null;
    sideChat?: boolean;
    workflowStep?: boolean;
  } | null;
};

/**
 * How a thread's organization was found. `bot`: it is a bot's main thread, chat or room thread. `lineage`: something one of
 * those started, in a bot's project. `project`: a thread with no parent in a bot's own (not adopted) project, such as one
 * `t3_thread_launch` opened; T3 keeps no parent for those, so stage 2 shows them only to the organization's admins.
 *
 * `slug` is always the bot the thread is in: the one whose main thread, chat or room thread it is, else the one whose
 * project it is in. For `lineage`, `startedBy` is the bot whose thread the lineage starts at: the same bot for its own
 * helper, another one of the same organization when one bot's thread started work in another's project.
 */
export type ThreadPlace =
  | { org: string; slug: string; via: "bot" | "project" }
  | { org: string; slug: string; via: "lineage"; startedBy: string };

/**
 * The organization a thread is in, or null. A child (a helper, a delegated task, a side chat) counts only when its lineage's
 * root and its own project both lead to the same organization: either one alone could be a thread the bot didn't start
 * (`botThreadOwner` accepts either, so it can't be the gatekeeper). In an adopted bot's project only the bot's main thread and
 * its tagged chats are its: the rest are the owner's own conversations.
 */
export function threadPlace(
  thread: OrgThread,
  {
    bots,
    roomThreads,
    byId,
    botOrg,
  }: {
    bots: ReadonlyArray<OrgBot>;
    /** Each room member's thread, and the bot it is. */
    roomThreads: ReadonlyMap<string, string>;
    /** Another thread on the same machine, to follow a lineage. */
    byId: (id: string) => OrgThread | undefined;
    botOrg: (slug: string) => OrgId;
  },
): ThreadPlace | null {
  const place = (slug: string, via: "bot" | "project"): ThreadPlace | null => {
    const org = botOrg(slug);
    return org ? { org, slug, via } : null;
  };
  const direct = (candidate: OrgThread): ThreadPlace | null => {
    const main = bots.find((bot) => !!bot.mainThreadId && bot.mainThreadId === candidate.id);
    if (main) return place(main.slug, "bot");
    const room = roomThreads.get(candidate.id);
    if (room) return place(room, "bot");
    const chat = bots.find((bot) => isTaggedBotChat(bot, candidate));
    return chat ? place(chat.slug, "bot") : null;
  };
  const found = direct(thread);
  if (found) return found;
  const inProject = thread.projectId ? bots.filter((bot) => bot.projectId === thread.projectId) : [];
  // Two bots in one project (adopted ones may share it): the project says nothing.
  const projectBot = inProject.length === 1 ? inProject[0] : null;
  const parent = thread.lineage?.rootThreadId ?? thread.lineage?.parentThreadId;
  if (parent) {
    if (!projectBot) return null;
    const seen = new Set([thread.id]);
    let root: ThreadPlace | null = null;
    for (let next: string | null | undefined = parent; next && !seen.has(next);) {
      seen.add(next);
      const above = byId(next);
      if (!above) return null;
      root = direct(above);
      if (root) break;
      next = above.lineage?.rootThreadId ?? above.lineage?.parentThreadId;
    }
    if (!root) return null;
    const projectOrg = botOrg(projectBot.slug);
    return projectOrg && projectOrg === root.org
      ? { org: root.org, slug: projectBot.slug, via: "lineage", startedBy: root.slug }
      : null;
  }
  if (!projectBot || projectBot.adopted) return null;
  return place(projectBot.slug, "project");
}

// ---------- can() ----------

/** Who asks. Stage 2 adds `{ kind: "person", id, roles }`; nothing that calls `can()` changes for it. */
export type Actor = { kind: "server-owner"; organizations: ReadonlySet<string> };

/** What a thing is, and the organization it is in (null: none is sure). */
export type Resource =
  | { kind: "server" }
  | { kind: "organization"; org: string }
  | { kind: "bot" | "room" | "thread" | "routine" | "project"; org: OrgId };

/**
 * Every action, and the resource it is about. `server`: the machine and the install (updates, access, machines, other
 * people's organizations); only the server's owner. The rest are inside one organization.
 */
export const ACTIONS = {
  "server.manage": "server",
  "organization.list": "server",
  "organization.create": "server",
  "profile.move": "server", // a profile (beta) moved into a new organization: the server's owner, on this computer
  "organization.rename": "organization",
  "organization.switch": "organization",
  "organization.delete": "organization",
  "bot.read": "bot",
  "bot.create": "organization",
  "bot.change": "bot",
  "bot.delete": "bot",
  "bot.chat": "bot",
  "room.read": "room",
  "room.create": "organization",
  "room.change": "room",
  "room.send": "room",
  "thread.read": "thread",
  "thread.send": "thread",
  "routine.read": "routine",
  "routine.change": "routine",
} as const satisfies Record<string, "server" | "organization" | Exclude<Resource["kind"], "server" | "organization">>;

export type Action = keyof typeof ACTIONS;

/** The one function that decides. A combination it doesn't know is a no. */
export function can(actor: Actor, action: Action, resource: Resource): boolean {
  const about = (ACTIONS as Record<string, string>)[action];
  if (!about || about !== resource.kind) return false;
  if (actor.kind !== "server-owner") return false;
  if (resource.kind === "server") return true;
  // A thing no organization is sure of is the server owner's alone; an organization they don't own is nobody's here.
  if (resource.org === null) return true;
  return actor.organizations.has(resource.org);
}
