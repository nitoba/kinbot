// People, roles and invites (organizations stage 2): what the routes under /api/organizations/<id>/people and /api/invites
// answer, for the server and the app. The rules are in docs/internals.md, "People, roles and invites" and "Custom roles".
import type { Permissions, RoleDef } from "./permissions.mts";

export const ROLES = ["visitor", "member", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];
/** A link never makes an owner: that is a person the owner picks from the list. */
export const INVITE_ROLES = ["visitor", "member", "admin"] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const HOUR_MS = 3600_000;
export const DAY_MS = 24 * HOUR_MS;
export const INVITE_MIN_MS = HOUR_MS;
export const INVITE_MAX_MS = 30 * DAY_MS;
export const INVITE_MAX_USES = 50;
export const MAX_INVITE_ROOMS = 200;
/** A password link is good for a day. */
export const PERSON_LINK_MS = DAY_MS;

/** `code` in every refusal of these routes; the app has the words. */
export type PeopleErrorCode =
  | "forbidden" // the role can't do this here
  | "not-found" // no such organization, person or invite; also what a person is told of what they may not see
  | "last-owner" // the organization would have no owner
  | "protected" // the server's owner: nobody changes them here
  | "self" // nobody changes their own role (leaving is the way out)
  | "bad-role"
  | "bad-rooms" // a room that isn't in this organization, or none for a visitor or member
  | "bad-validity" // 1 hour to 30 days
  | "bad-uses" // 1 to 50
  | "invite-not-found"
  | "invite-expired"
  | "invite-used-up"
  | "invite-cancelled"
  | "already-member"
  | "signed-in-as-someone-else"
  | "sign-in-first" // the account asks for a second step: sign in the usual way, then accept
  | "email-taken" // that e-mail already has an account, or can't be used: one answer for both
  | "name"
  | "name-reserved" // the server owner's name: nobody else takes it
  | "email"
  | "password"
  | "password-mismatch"
  | "wrong" // e-mail or password, never which
  | "wait"
  | "bad-link"
  | "signed-out"
  | "unavailable" // the organizations can't be read right now
  | "needs-account" // the owner makes their own account before inviting anyone
  | "insecure" // this address has no HTTPS: a link made here would travel in the open
  | "unlisted-address" // the page was opened on an address this Kinbot was not set up on: a link made from it could point anywhere
  | "role-name" // a role's name that is empty or too long
  | "role-taken" // another role of the organization has that name
  | "role-color"
  | "bad-permissions"
  | "never-grantable" // something no role can have: full access, T3, machines, updates, the server owner's
  | "above-role" // more than the one asking can do themselves
  | "built-in" // the four built-in roles are never changed or deleted
  | "role-changed" // someone else saved this role since it was loaded
  | "role-in-use" // people or invites have it: say which role they get instead
  | "room-folder" // a room they would read works in a folder of the server owner's computer
  | "invite-closed" // the same, told to who opens an invite made before: only that it can't be used now
  | "bad-replacement"
  | "too-many-roles"
  | "bad-limit"; // a usage limit that is not a number of dollars above 0, or that names a room or person the organization does not have

/** One person of an organization, as an admin sees them. */
export type PersonView = {
  id: string;
  name: string;
  email: string;
  color: string | null;
  /** The built-in role; `visitor` for a custom one (`roleId` says which). */
  role: Role;
  /** A built-in role's name, or a custom role's id. Absent from a gateway before custom roles. */
  roleId?: string;
  /** Room ids the person may open; empty for an admin or owner, or a custom role that reads every room. */
  rooms: string[];
  /** The role opens every room of the organization, also ones made later. */
  everyRoom?: boolean;
  /** The install's owner: owner of every organization, with no row of their own. Nobody changes them here. */
  serverOwner: boolean;
  /** This is the person asking. */
  you: boolean;
  /** Whether the one asking may change their role or rooms, remove them or give them a password link (the ceiling). */
  manageable?: boolean;
  twoSteps: boolean;
  joinedAt: string | null;
};

export type InviteView = {
  id: string;
  /** The built-in role; `visitor` for a custom one (`roleId` says which). */
  role: InviteRole;
  roleId?: string;
  rooms: string[];
  /** The link opens every room of the organization. */
  everyRoom?: boolean;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  validityMs: number;
  uses: number;
  usesLeft: number;
  /** `pending` works; the others say why not. */
  state: "pending" | "expired" | "used-up" | "cancelled";
  /** Whether the one asking may renew or cancel it (the ceiling). */
  manageable?: boolean;
};

/** What reaches a person through one bot of a room: how many connected apps and Vault items it may use. */
export type ReachBot = {
  slug: string;
  name: string;
  /** False: the bot isn't isolated (Codex, Windows, macOS, an adopted project, another machine) and stays out of an invite. */
  shareable: boolean;
  /** Why not, when it can't be shared (`codex`, `windows`, `macos`, `not-isolated`, `adopted-project`, `other-machine`). */
  blockers: string[];
  apps: number;
  vaultItems: number;
};
export type ReachRoom = { id: string; name: string; bots: ReachBot[] };

/** What the invite sheet shows before the link is made, and the invite page before the account is. */
export type InviteReach = {
  rooms: ReachRoom[];
  /** The organization's AI account is somebody's own subscription, which its terms don't let others use. A warning, never a stop. */
  subscriptionWarning: boolean;
};

/** GET /api/invites/info: nothing but what the person needs to decide. */
export type InviteInfo = {
  organization: { name: string; color: string; logo: string | null };
  /**
   * The person who made the link: their e-mail and whether they are the server's owner too, since anybody may pick a name;
   * null when that account is gone.
   */
  invitedBy: { name: string; email: string; serverOwner: boolean } | null;
  role: InviteRole;
  /** A custom role's name, and whether it lets them write in at least one room; absent for a built-in one. */
  roleName?: string;
  writes?: boolean;
  reach: InviteReach;
  expiresAt: string;
  usesLeft: number;
  /** Who this browser is signed in as, when it is: the page offers "not you?". */
  signedInAs: { name: string } | null;
};

/** One organization a person is in, as the app's `/api/session` tells it: enough to draw the switcher, the rooms and the welcome. */
export type SessionMembership = {
  orgId: string;
  name: string;
  color: string;
  logo: string | null;
  role: Role;
  /** A built-in role's name, or a custom role's id, name and colour. The gateway before custom roles says none of these. */
  roleId?: string;
  roleName?: string;
  roleColor?: string;
  /** What the role allows here, with the rooms and bots that exist now. */
  permissions?: Permissions;
  /** The rooms of this organization the person may open, by id: an admin's or owner's are all of them. */
  roomIds: string[];
  /** The install's owner, the one who is told of what only the admins can answer: their name only. */
  owner: { name: string } | null;
  /** Whose invite let this person in, when that account is still here: the welcome names them. */
  invitedBy: { name: string } | null;
};

export const MIN_PASSWORD = 8;

/** The header an invite's secret travels in, for the page that shows it: never a path or a query, which logs keep. */
export const INVITE_HEADER = "x-kinbot-invite";

/** A role as the roles' page lists it (stage 4). */
export type RoleView = RoleDef & {
  /** How many people have it, the server's owner counted as an owner. */
  people: number;
  /** Invites that still work and give it. */
  invites: number;
  /** A custom role the one asking may change and delete. */
  editable: boolean;
  /** One the one asking may give to someone else. */
  assignable: boolean;
  /** A custom role that names rooms or bots the one asking doesn't reach: those are left out of `permissions`. */
  partial?: true;
  /** Goes up with each save: a save from an older one is refused (`role-changed`). 0 for a built-in role. */
  version: number;
};

export type RolesView = {
  roles: RoleView[];
  /** The rooms and bots a scope may name: those the one asking may give. */
  rooms: { id: string; name: string }[];
  bots: { slug: string; name: string }[];
  /** What the one asking can do, so the editor locks what they can't give. */
  mine: Permissions;
};

export type RoleInput = { name: string; color: string; permissions: Permissions };
