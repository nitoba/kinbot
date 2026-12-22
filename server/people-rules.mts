// Who may do what to whom inside an organization (organizations stage 2, proposal's "Cargos" and "Regras"; stage 4, custom
// roles). Pure: the store asks them inside the transaction that writes, and the routes ask them again before it (the gatekeeper
// asks once more).
//
// The ceiling: who may manage people gives and takes away only roles that ask for nothing they don't have themselves, and an
// admin's or owner's only when they may change admins. The four built-in roles follow from it as before: an admin moves and
// invites visitors and members, only an owner makes an admin.
import { INVITE_ROLES, ROLES, type InviteRole, type Role } from "../shared/people.mts";
import {
  effectivePermissions,
  isAdminLevel,
  permissionsWithin,
  type Held,
  type Permissions,
} from "../shared/permissions.mts";

export const isRole = (value: unknown): value is Role => (ROLES as readonly unknown[]).includes(value);
export const isInviteRole = (value: unknown): value is InviteRole =>
  (INVITE_ROLES as readonly unknown[]).includes(value);

const RANK: Record<Role, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role | null, least: Role) => role !== null && RANK[role] >= RANK[least];
/** Visitors and members open the rooms they were given; admins and owners open every room. */
export const seesEveryRoom = (role: Role) => RANK[role] >= RANK.admin;

/** What the rooms given to a member bring with them, which the role alone doesn't say. */
export type MemberReach = {
  /** The bots of these rooms: who a member given them talks alone with. Without it, they count as every bot. */
  botsIn?: (roomIds: readonly string[]) => string[];
  /** Of these rooms, the ones whose switch "Members approve" is on (a discussion is under its channel's). */
  approvesIn?: (roomIds: readonly string[]) => string[];
};

/**
 * What a membership asks for, as the ceiling compares it. A member talks alone only with the bots of the rooms given to them,
 * and approves in those that let Members approve.
 */
export function reachOf(held: Held, { botsIn, approvesIn }: MemberReach = {}): Permissions {
  const permissions = effectivePermissions(held);
  if (held.custom || held.role !== "member") return permissions;
  const rooms = held.rooms ?? [];
  return {
    ...permissions,
    rooms: { ...permissions.rooms, approve: approvesIn ? { only: approvesIn(rooms) } : null },
    bots: { ...permissions.bots, ...(botsIn ? { private: { only: botsIn(rooms) } } : {}) },
  };
}

/**
 * Whether `actor` may give this role to someone, or change or take away a role someone has: they manage people, the role asks
 * for nothing they lack, and an admin's or owner's takes the right to change admins too. Changing admins is never a way past
 * the ceiling: a role with it and one room gives no more than that room (an owner has everything, so gives anything).
 */
export function mayGive(actor: Held | null, target: Held, member?: MemberReach): boolean {
  if (!actor) return false;
  const mine = effectivePermissions(actor);
  if (!mine.org.people) return false;
  if (!permissionsWithin(reachOf(target, member), mine)) return false;
  return !isAdminLevel(target) || mine.org.manageAdmins;
}

const held = (role: Role): Held => ({ role, rooms: [] });
const builtIn = (role: Role | null) => (role ? held(role) : null);

/** Admins and owners see the people, invite, and give out password links. */
export const mayManage = (actor: Role | null) =>
  actor !== null && effectivePermissions(held(actor)).org.people === true;

/** An admin invites visitors and members; only an owner makes an admin. Nobody makes an owner by a link. */
export const mayInviteAs = (actor: Role | null, role: InviteRole) => mayGive(builtIn(actor), held(role));

/**
 * Changing someone else's role: an owner changes anyone's (and makes owners); an admin only moves a visitor or a member
 * between visitor and member. Nobody changes their own (the caller has refused that already).
 */
export const mayChangeRole = (actor: Role | null, target: Role, next: Role): boolean =>
  mayGive(builtIn(actor), held(target)) && mayGive(builtIn(actor), held(next));

/** Changing someone else's rooms, or removing them: an owner anyone; an admin only visitors and members. */
export const mayAct = (actor: Role | null, target: Role): boolean => mayGive(builtIn(actor), held(target));

/** What each action of the people's routes asks of a role at least (the gatekeeper reads this; the handlers check it again). */
export const PEOPLE_ACTIONS = {
  "people.read": "admin",
  "people.change": "admin",
  "people.remove": "admin",
  "people.reset": "admin",
  "invite.read": "admin",
  "invite.create": "admin",
  "invite.cancel": "admin",
  "invite.renew": "admin",
  "invite.reach": "admin",
  /** The organization's roles (stage 4): seen and changed by who manages people. */
  "roles.read": "admin",
  "roles.change": "admin",
  /** The organization's use this month, by room and person, and its limits (stage 3): admins and the owner, never content. */
  "usage.read": "admin",
  "usage.limits": "admin",
  /** The action log (stage 4): admins and the owner; `permission-check.mts` says who holds `org.log`. */
  "log.read": "admin",
  /** Any role leaves by itself. */
  "organization.leave": "visitor",
} as const satisfies Record<string, Role>;
export type PeopleAction = keyof typeof PEOPLE_ACTIONS;
