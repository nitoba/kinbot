// What the people's screens decide, with no React (organizations stage 2, section 45 of the design): who a signed-in account
// is, what each role sees and may do in the app, how an invite's reach and validity read, and how the people's list is
// ordered, searched and summed up. Words come from the catalog (shared/i18n/en/people.mts), read when asked.
import type {
  InviteRole,
  PersonView,
  ReachBot,
  ReachRoom,
  Role,
  SessionMembership,
} from "../../../../../shared/people.mts";
import { HOUR_MS, DAY_MS } from "../../../../../shared/people.mts";
import { allows, builtInPermissions, parsePermissions, type Permissions } from "../../../../../shared/permissions.mts";
import { fmt, t } from "../../i18n.ts";
import { fold } from "../chatSearch.ts";

export type { InviteRole, PersonView, ReachBot, ReachRoom, Role, SessionMembership };

/** `/api/session`'s `person`: the server's owner, or someone invited, with the organizations they are in. */
export type PersonSession = {
  id: string;
  name: string;
  email: string;
  color: string | null;
  role: "owner" | "person";
  /** Only a person has them; the server's owner is in every organization. */
  memberships?: SessionMembership[];
};

const ROLES: readonly Role[] = ["visitor", "member", "admin", "owner"];
const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

/** `{ name }` of a session's named account (the owner, the inviter), or null for anything else. */
function nameOnly(value: unknown): { name: string } | null {
  const entry = value as Record<string, unknown> | null | undefined;
  return entry && typeof entry.name === "string" ? { name: entry.name } : null;
}

/** The session's person, or undefined when the gateway said none (an older one, or nobody). Never throws on a strange answer. */
export function personOfSession(value: unknown): PersonSession | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || (raw.role !== "owner" && raw.role !== "person")) return undefined;
  const memberships = Array.isArray(raw.memberships)
    ? raw.memberships.flatMap((entry): SessionMembership[] => {
        if (!entry || typeof entry !== "object") return [];
        const each = entry as Record<string, unknown>;
        if (typeof each.orgId !== "string" || typeof each.name !== "string" || !isRole(each.role)) return [];
        const roomIds = Array.isArray(each.roomIds)
          ? each.roomIds.filter((id): id is string => typeof id === "string")
          : [];
        // A gateway from before custom roles says only the role; what it allows is the built-in role's.
        const said = each.permissions === undefined ? null : parsePermissions(each.permissions);
        const custom = typeof each.roleName === "string";
        return [
          {
            orgId: each.orgId,
            name: each.name,
            color: typeof each.color === "string" ? each.color : "teal",
            logo: typeof each.logo === "string" ? each.logo : null,
            role: each.role,
            roleId: typeof each.roleId === "string" ? each.roleId : each.role,
            ...(custom ? { roleName: each.roleName as string } : {}),
            ...(typeof each.roleColor === "string" ? { roleColor: each.roleColor } : {}),
            permissions: said?.ok
              ? said.permissions
              : custom
                ? builtInPermissions("visitor")
                : builtInPermissions(each.role, roomIds),
            roomIds,
            owner: nameOnly(each.owner),
            invitedBy: nameOnly(each.invitedBy),
          },
        ];
      })
    : undefined;
  return {
    id: raw.id,
    name: typeof raw.name === "string" ? raw.name : "",
    email: typeof raw.email === "string" ? raw.email : "",
    color: typeof raw.color === "string" ? raw.color : null,
    role: raw.role,
    ...(memberships ? { memberships } : {}),
  };
}

/** Whether the session is someone invited: the app then runs as a person (only what the gatekeeper opens to them). */
export const isPerson = (
  person: PersonSession | null | undefined,
): person is PersonSession & { memberships: SessionMembership[] } => person?.role === "person";

// ---------- what a role may do ----------

const RANK: Record<Role, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role | null | undefined, least: Role) => !!role && RANK[role] >= RANK[least];

/** Talk in the rooms they were given (a visitor only reads). */
export const mayWrite = (role: Role | null | undefined) => atLeast(role, "member");
/** Answer an approval: the admins and the owner. A member is told who was asked. */
export const mayApprove = (role: Role | null | undefined) => atLeast(role, "admin");
/** Settings › People, and the invite sheet: admins and owners. Anyone else sees "Not found" at its address. */
export const mayManagePeople = (role: Role | null | undefined) => atLeast(role, "admin");

/** What a membership allows: the permissions the session said, or the built-in role's. */
export const permissionsOf = (membership: SessionMembership): Permissions =>
  membership.permissions ?? builtInPermissions(membership.role, membership.roomIds);

/** Whether they may write in this room (or in the channel a discussion came from). */
export function mayWriteRoom(membership: SessionMembership | null, roomId: string, parentId?: string | null) {
  if (!membership) return false;
  const permissions = permissionsOf(membership);
  return allows(permissions, "rooms.post", roomId) || (!!parentId && allows(permissions, "rooms.post", parentId));
}

export type PersonSection =
  | "account"
  | "appearance"
  | "people"
  | "roles"
  | "bots"
  | "connectors"
  | "vault"
  | "organization"
  | "team-usage"
  | "log";

/** The Settings sections a person has: their account and how the app looks, and what their role runs in the organization. */
export function personSettingsSections(of: Role | Permissions | null | undefined): readonly PersonSection[] {
  const permissions = typeof of === "string" ? builtInPermissions(of) : of;
  return [
    "account",
    "appearance",
    ...(permissions?.bots.manage ? (["bots"] as const) : []),
    ...(permissions?.org.connectors ? (["connectors"] as const) : []),
    ...(permissions?.org.vault ? (["vault"] as const) : []),
    ...(permissions?.org.settings ? (["organization"] as const) : []),
    ...(permissions?.org.people ? (["people", "roles"] as const) : []),
    ...(permissions?.org.usage ? (["team-usage"] as const) : []),
    ...(permissions?.org.log ? (["log"] as const) : []),
  ];
}

/** The pages a person's app has. Anything else, said at its address, is "Not found". */
export const PERSON_PAGES = ["home", "needs", "room", "settings", "routines"] as const;
export type PersonPage = (typeof PERSON_PAGES)[number];
export const isPersonPage = (page: string | null | undefined): page is PersonPage =>
  PERSON_PAGES.includes(page as PersonPage);

/** The pages a role opens, and the switch each takes. Without it the page is "Not found", as anything that isn't theirs. */
const PAGE_NEEDS: Partial<Record<PersonPage, keyof Permissions["org"]>> = { routines: "routines" };
export const mayOpenPage = (page: PersonPage, permissions: Permissions | null | undefined): boolean =>
  PAGE_NEEDS[page] === undefined || permissions?.org[PAGE_NEEDS[page]] === true;

/** The query parameters of the owner's app a person's address may carry: a room, and the page. Everything else is the owner's. */
export function personRouteOf(search: string): { page: PersonPage | null; room: string | null; known: boolean } {
  const params = new URLSearchParams(search);
  const room = /^[A-Za-z0-9_-]{1,64}$/.test(params.get("room")?.trim() ?? "") ? params.get("room")!.trim() : null;
  const asked = params.get("page");
  // A bot, a thread, a project, the vault, the map: nothing of these is theirs, and nothing says it exists.
  // The bot open in Settings › Bots is one the role manages, or the page says it isn't there.
  const ownBot = asked === "settings" && params.get("section") === "bots";
  const foreign = [...(ownBot ? [] : ["bot"]), "thread", "environment", "item", "exchange"].some((name) =>
    params.has(name),
  );
  const page = asked && isPersonPage(asked) ? asked : null;
  const known = !foreign && (asked === null || page !== null);
  return { page: room ? "room" : page, room, known };
}

/** The role in an organization, or null. */
export const roleIn = (memberships: readonly SessionMembership[], orgId: string | null | undefined): Role | null =>
  memberships.find((membership) => membership.orgId === orgId)?.role ?? null;

/** The same people and rooms, compared: what a session says now against what the page last knew. */
export function whatChanged(before: readonly SessionMembership[], now: readonly SessionMembership[]) {
  const had = new Map(before.map((membership) => [membership.orgId, membership]));
  const has = new Map(now.map((membership) => [membership.orgId, membership]));
  const goneOrgs = before.filter((membership) => !has.has(membership.orgId));
  const goneRooms = before.flatMap((membership) => {
    const still = has.get(membership.orgId);
    if (!still) return [];
    return membership.roomIds
      .filter((id) => !still.roomIds.includes(id))
      .map((id) => ({ orgId: membership.orgId, roomId: id }));
  });
  const newRooms = now.flatMap((membership) => {
    const was = had.get(membership.orgId);
    return membership.roomIds.filter((id) => !was?.roomIds.includes(id));
  });
  const roleChanged = now.some((membership) => {
    const was = had.get(membership.orgId);
    return (
      !!was &&
      (was.role !== membership.role ||
        was.roleId !== membership.roleId ||
        JSON.stringify(was.permissions) !== JSON.stringify(membership.permissions))
    );
  });
  return { goneOrgs, goneRooms, newRooms, roleChanged };
}

// ---------- the welcome ----------

const WELCOME = "kinbot.welcomed";
/** The first time a person opens an organization's Início: "Welcome to the Company, Ana". Kept on this device only. */
export function welcomed(personId: string, orgId: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(WELCOME) ?? "[]") as string[]).includes(`${personId}:${orgId}`);
  } catch {
    return false;
  }
}
export function markWelcomed(personId: string, orgId: string) {
  try {
    const list = JSON.parse(localStorage.getItem(WELCOME) ?? "[]") as string[];
    const key = `${personId}:${orgId}`;
    if (!list.includes(key)) localStorage.setItem(WELCOME, JSON.stringify([...list, key].slice(-100)));
  } catch {
    /* only means the welcome comes back */
  }
}

// ---------- an invite ----------

export const VALIDITIES = [HOUR_MS, DAY_MS, 3 * DAY_MS, 7 * DAY_MS, 14 * DAY_MS, 30 * DAY_MS] as const;
export const USES = [1, 2, 3, 5, 10, 25, 50] as const;
export const DEFAULT_VALIDITY = 7 * DAY_MS;
export const DEFAULT_USES = 3;

/** What a bot of an invited room can be asked to reach, in numbers (the gateway counts; the names are the owner's business). */
export function reachCounts(bot: Pick<ReachBot, "apps" | "vaultItems">) {
  return { apps: bot.apps, vault: bot.vaultItems, none: bot.apps === 0 && bot.vaultItems === 0 };
}

/** The bots of a room that can go in an invite, and those that can't (with why). */
export function splitReach(room: ReachRoom) {
  return { shareable: room.bots.filter((bot) => bot.shareable), blocked: room.bots.filter((bot) => !bot.shareable) };
}

/** A room can't be picked while it has no bot that can be shared and every bot of it is blocked. */
export const roomIsBlocked = (room: ReachRoom) => room.bots.length > 0 && room.bots.every((bot) => !bot.shareable);

/** The blockers' words, one key each; an unknown one reads as the general reason. */
export const BLOCKER_KEYS = ["codex", "windows", "macos", "not-isolated", "adopted-project", "other-machine"] as const;
export const blockerKey = (blockers: readonly string[]) =>
  (BLOCKER_KEYS as readonly string[]).includes(blockers[0] ?? "") ? blockers[0]! : "not-isolated";

/** What the invite lets the person do, by role (the words under the segmented control). */
export const ROLE_ORDER: readonly InviteRole[] = ["visitor", "member", "admin"];

/** Only an owner makes an admin by a link. */
export const invitableRoles = (actor: Role | null | undefined): readonly InviteRole[] =>
  actor === "owner" ? ROLE_ORDER : ["visitor", "member"];

/** The link's own shape: `<address>/#invite=<secret>`; the secret is what the page keeps. */
export const INVITE_HASH = /^#invite=([A-Za-z0-9_-]{16,256})$/;
export const inviteSecretOfHash = (hash: string): string | null => INVITE_HASH.exec(hash)?.[1] ?? null;

// ---------- the people's list ----------

/** The list as the page shows it: you first, then the owners, admins, members and visitors, each by name. */
const weight = (person: PersonView) => (person.you ? -1 : 3 - RANK[person.role]);
export function orderPeople(people: readonly PersonView[]): PersonView[] {
  return people.toSorted((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name));
}

export function searchPeople(people: readonly PersonView[], query: string): PersonView[] {
  const needle = fold(query.trim()).text;
  if (!needle) return [...people];
  return people.filter((person) => fold(`${person.name} ${person.email}`).text.includes(needle));
}

/** Why a role menu is switched off for a row, or null when it is open to the one looking. */
export function roleLock(actor: Role | null, target: PersonView): "you" | "server-owner" | "admin" | null {
  if (target.you) return "you";
  if (target.serverOwner) return "server-owner";
  if (actor !== "owner" && (target.role === "admin" || target.role === "owner")) return "admin";
  return null;
}

/** The roles a row's menu offers the one looking: an owner any; an admin moves visitors and members between those two. */
export function rolesOffered(actor: Role | null, target: PersonView): readonly Role[] {
  if (roleLock(actor, target)) return [];
  return actor === "owner" ? ROLES : ["visitor", "member"];
}

/** Removing a person: not yourself (leaving is another way out), not the server's owner, and only an owner removes an admin. */
export const mayRemove = (actor: Role | null, target: PersonView) => !target.you && roleLock(actor, target) === null;

/** Whether this person is the only owner left: their role can't be lowered or removed before another is made. */
export const lastOwner = (people: readonly PersonView[], target: PersonView) =>
  target.role === "owner" && !target.serverOwner && people.filter((person) => person.role === "owner").length === 1;

/** "Financeiro, Fechamento mensal", "Financeiro +3": the room names for a row, as many as fit and the number left. */
export function roomsSummary(ids: readonly string[], names: Readonly<Record<string, string>>, shown = 2) {
  const named = ids.map((id) => names[id]).filter((name): name is string => !!name);
  return { names: named.slice(0, shown), more: Math.max(0, named.length - shown), total: named.length };
}

/**
 * (stage 4) A message no bot got because whoever wrote it lost the right to write in the room while it waited, in words; null
 * when that isn't why these bots didn't get it.
 */
export function lostWriter(bots: readonly { name: string; reasons: readonly string[] }[]): string | null {
  const names = bots.filter((bot) => bot.reasons.includes("no-access")).map((bot) => bot.name);
  return names.length ? t("people.skipped.noAccess", { bot: fmt.list(names) }) : null;
}
