// Who may do what to whom inside an organization (organizations stage 2, proposal's "Cargos" and "Regras"). Pure: the store
// asks them inside the transaction that writes, and the routes ask them again before it (the gatekeeper asks once more).
import { INVITE_ROLES, ROLES, type InviteRole, type Role } from "../shared/people.mts";

export const isRole = (value: unknown): value is Role => (ROLES as readonly unknown[]).includes(value);
export const isInviteRole = (value: unknown): value is InviteRole =>
  (INVITE_ROLES as readonly unknown[]).includes(value);

const RANK: Record<Role, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role | null, least: Role) => role !== null && RANK[role] >= RANK[least];
/** Visitors and members open the rooms they were given; admins and owners open every room. */
export const seesEveryRoom = (role: Role) => RANK[role] >= RANK.admin;

/** Admins and owners see the people, invite, and give out password links. */
export const mayManage = (actor: Role | null) => atLeast(actor, "admin");

/** An admin invites visitors and members; only an owner makes an admin. Nobody makes an owner by a link. */
export const mayInviteAs = (actor: Role | null, role: InviteRole) =>
  actor === "owner" || (actor === "admin" && (role === "visitor" || role === "member"));

/**
 * Changing someone else's role: an owner changes anyone's (and makes owners); an admin only moves a visitor or a member
 * between visitor and member. Nobody changes their own (the caller has refused that already).
 */
export function mayChangeRole(actor: Role | null, target: Role, next: Role): boolean {
  if (actor === "owner") return true;
  return (
    actor === "admin" && (target === "visitor" || target === "member") && (next === "visitor" || next === "member")
  );
}

/** Changing someone else's rooms, or removing them: an owner anyone; an admin only visitors and members. */
export function mayAct(actor: Role | null, target: Role): boolean {
  if (actor === "owner") return true;
  return actor === "admin" && (target === "visitor" || target === "member");
}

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
  /** The organization's use this month, by room and person, and its limits (stage 3): admins and the owner, never content. */
  "usage.read": "admin",
  "usage.limits": "admin",
  /** The action log (stage 4): admins and the owner; `permission-check.mts` says who holds `org.log`. */
  "log.read": "admin",
  /** Any role leaves by itself. */
  "organization.leave": "visitor",
} as const satisfies Record<string, Role>;
export type PeopleAction = keyof typeof PEOPLE_ACTIONS;
