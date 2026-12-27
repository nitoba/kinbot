// People of the organizations (stage 2): who is in which organization, as what, and the links that bring people in. It is
// kept in `account.db`'s own tables (people-schema.mts), next to the accounts, in the keys' folder bots can't read.
//
// Every rule is checked *inside* the transaction that writes, with the rows read there: two changes at once (two accepts of
// one link, two owners leaving) can't pass a check that the other already made false. The routes check the role again before
// they get here, and the gatekeeper checks it once more before the route.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  INVITE_MAX_MS,
  INVITE_MAX_USES,
  INVITE_MIN_MS,
  MAX_INVITE_ROOMS,
  PERSON_LINK_MS,
  type InviteRole,
  type InviteInfo,
  type InviteView,
  type PeopleErrorCode,
  type PersonView,
  type Role,
  type RoleInput,
  type RoleView,
} from "../shared/people.mts";
import {
  allows,
  BUILT_IN_ROLES,
  builtInPermissions,
  CUSTOM_ROLE_ID,
  effectivePermissions,
  isAdminLevel,
  isAll,
  MAX_ROLES,
  noPermissions,
  parsePermissions,
  pruneScopes,
  scopeHas,
  type Held,
  type Perm,
  type Permissions,
  type Scope,
} from "../shared/permissions.mts";
import type { AccountStore, Ended } from "./account-store.mts";
import { atLeast, isInviteRole, isRole, mayGive, seesEveryRoom, type MemberReach } from "./people-rules.mts";
import { createRoleRows, isRoleColor, roleName, type RoleRow } from "./people-roles.mts";
import type { Membership } from "./principal.mts";

const STATUS: Record<PeopleErrorCode, number> = {
  forbidden: 403,
  "not-found": 404,
  "last-owner": 409,
  protected: 409,
  self: 409,
  "bad-role": 400,
  "bad-rooms": 400,
  "bad-validity": 400,
  "bad-uses": 400,
  "invite-not-found": 404,
  "invite-expired": 410,
  "invite-used-up": 410,
  "invite-cancelled": 410,
  "already-member": 409,
  "signed-in-as-someone-else": 409,
  "sign-in-first": 409,
  "email-taken": 409,
  name: 400,
  "name-reserved": 409,
  email: 400,
  password: 400,
  "password-mismatch": 400,
  wrong: 401,
  wait: 429,
  "bad-link": 400,
  "signed-out": 401,
  unavailable: 503,
  "needs-account": 409,
  insecure: 409,
  "unlisted-address": 409,
  "bad-limit": 400,
  "role-name": 400,
  "role-taken": 409,
  "role-color": 400,
  "bad-permissions": 400,
  "never-grantable": 403,
  "above-role": 403,
  "built-in": 409,
  "role-changed": 409,
  "role-in-use": 409,
  "room-folder": 409,
  "invite-closed": 409,
  "bad-replacement": 400,
  "too-many-roles": 409,
};

export class PeopleError extends Error {
  code: PeopleErrorCode;
  status: number;
  /** What the refusal's answer also says (who saved a role first, how many have the one being deleted). */
  detail: Record<string, unknown>;
  constructor(code: PeopleErrorCode, detail: Record<string, unknown> = {}) {
    super(code);
    this.name = "PeopleError";
    this.code = code;
    this.status = STATUS[code];
    this.detail = detail;
  }
}

/** Who acts. The server's owner is owner of every organization; a person has the role their row says. */
export type Actor = { kind: "server-owner" } | { kind: "person"; personId: string };

/** What the store needs to know of the organizations, which live in another file. */
export type OrgFacts = {
  exists(orgId: string): boolean;
  /** The organization a room is in, or null when there is no such room. */
  roomOrg(roomId: string): string | null;
  /**
   * Whether the server's owner owns this organization without a row (every one that exists today: only they make them).
   * Without that, the last owner row can't be removed or changed.
   */
  implicitOwner?(orgId: string): boolean;
  /** The organization a bot is in, or null: what a role's scope may name. */
  botOrg?(slug: string): string | null;
  /** The bots of these rooms: who a member given them talks alone with. */
  botsInRooms?(roomIds: readonly string[]): string[];
  /** Of these rooms, the ones that let Members approve (an admin's switch on the room, or on a discussion's channel). */
  membersApproveIn?(roomIds: readonly string[]): string[];
  /** Every room of an organization. */
  orgRooms?(orgId: string): string[];
  /** Those that work in a folder of the server owner's computer (room-folder.mts): nobody else is let into one. */
  folderRooms?(orgId: string): string[];
};

export type InviteRow = {
  id: string;
  orgId: string;
  role: InviteRole;
  /** A custom role's id; null for a built-in one. */
  roleId: string | null;
  rooms: string[];
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  validityMs: number;
  uses: number;
  used: number;
  cancelledAt: number | null;
};
export type InviteState = InviteView["state"];

export type Accepted = {
  personId: string;
  orgId: string;
  role: InviteRole;
  roleId: string;
  rooms: string[];
  /** The account was made by this very invite. */
  created: boolean;
};
export type Inviter = InviteInfo["invitedBy"];
export type NewAccount = { name: string; email: string; color: string | null; passwordHash: string };

type Row = Record<string, string | number | null>;
const parseRooms = (json: unknown): string[] => {
  try {
    const rooms: unknown = JSON.parse(String(json));
    return Array.isArray(rooms) ? rooms.filter((room): room is string => typeof room === "string") : [];
  } catch {
    return [];
  }
};
const iso = (at: number) => new Date(at).toISOString();
/**
 * The custom role a row names, or null. This Kinbot writes a custom role's row as `visitor` with no rooms; one that says
 * anything else was changed by an older Kinbot, which knows nothing of `role_id`, and is that version's built-in role.
 */
const customRoleOf = (row: Row): string | null =>
  typeof row.role_id === "string" && row.role_id && row.role === "visitor" && parseRooms(row.rooms).length === 0
    ? row.role_id
    : null;
/** Rows of one custom role, in SQL: the same rule as `customRoleOf`. */
const OF_CUSTOM_ROLE = "role_id = ? AND role = 'visitor' AND rooms = '[]'";
const toInvite = (row: Row): InviteRow => ({
  id: String(row.id),
  orgId: String(row.org_id),
  role: String(row.role) as InviteRole,
  roleId: customRoleOf(row),
  rooms: parseRooms(row.rooms),
  createdBy: String(row.created_by),
  createdAt: Number(row.created_at),
  expiresAt: Number(row.expires_at),
  validityMs: Number(row.validity_ms),
  uses: Number(row.uses),
  used: Number(row.used),
  cancelledAt: row.cancelled_at === null ? null : Number(row.cancelled_at),
});
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");

/** What a membership of this role would hold, with these rooms. */
const heldAs = (to: { builtIn: Role | null; row: RoleRow | null }, rooms: string[]): Held =>
  to.builtIn ? { role: to.builtIn, rooms } : { role: "visitor", rooms: [], custom: to.row!.permissions };

/** The ids someone who manages people is shown: the rooms they read, the bots they talk alone with or manage. */
const reachedBy = (mine: Permissions) => ({
  room: (id: string) => scopeHas(mine.rooms.read, id),
  bot: (slug: string) => scopeHas(mine.bots.private, slug) || scopeHas(mine.bots.manage, slug),
});
/**
 * A role's permissions as `mine` is shown them: every room and bot they don't reach left out (a list may end up empty), and
 * whether anything was. What they were not shown can't be saved over: the ceiling refuses a role that names it.
 */
function shownTo(mine: Permissions, permissions: Permissions): { permissions: Permissions; partial: boolean } {
  const reached = reachedBy(mine);
  let partial = false;
  const cut = (scope: Scope | null, there: (id: string) => boolean): Scope | null => {
    if (scope === null || "all" in scope) return scope;
    const only = scope.only.filter(there);
    if (only.length < scope.only.length) partial = true;
    return { only };
  };
  const shown: Permissions = {
    rooms: {
      read: cut(permissions.rooms.read, reached.room),
      post: cut(permissions.rooms.post, reached.room),
      approve: cut(permissions.rooms.approve, reached.room),
    },
    bots: {
      private: cut(permissions.bots.private, reached.bot),
      manage: cut(permissions.bots.manage, reached.bot),
      delete: cut(permissions.bots.delete, reached.bot),
    },
    org: { ...permissions.org },
  };
  return { permissions: shown, partial };
}

/** A link never makes an owner, by the role's name or by what it may do. */
const linkable = (held: Held) => !(held.custom && (held.custom.org.manageAdmins || held.custom.org.deleteOrg));

function colorFor(value: unknown): string {
  if (!isRoleColor(value)) throw new PeopleError("role-color");
  return value;
}

/** Who saved a role, as its row keeps it. */
const savedBy = (actor: Actor) => (actor.kind === "server-owner" ? "server-owner" : actor.personId);

export type PeopleStore = ReturnType<typeof createPeopleStore>;

export function createPeopleStore(
  account: AccountStore,
  facts: OrgFacts,
  { now = Date.now }: { now?: () => number } = {},
) {
  const { change, run, get, all, insertUser, pinOwner, dropDevices, writePassword, dropCodesPending } =
    account.internals;
  const implicit = (orgId: string) => facts.implicitOwner?.(orgId) ?? true;
  const roleRows = createRoleRows({ run, get, all });

  // ---------- reading ----------

  const toMembership = (row: Row): Membership => {
    const orgId = String(row.org_id);
    const roleId = customRoleOf(row);
    if (!roleId) return { orgId, role: String(row.role) as Role, rooms: parseRooms(row.rooms) };
    // A custom role: `visitor` and no room for whatever only reads the built-in role; a role that is gone allows nothing.
    const found = roleRows.find(orgId, roleId);
    return {
      orgId,
      role: "visitor",
      rooms: [],
      roleId,
      roleName: found?.name ?? "",
      custom: found?.permissions ?? noPermissions(),
    };
  };
  /** The permissions of a custom role as they stand: without the rooms and bots that are gone. */
  const standing = (orgId: string, permissions: Permissions) =>
    pruneScopes(permissions, {
      room: (id) => facts.roomOrg(id) === orgId,
      bot: (slug) => !facts.botOrg || facts.botOrg(slug) === orgId,
    });
  const memberReach: MemberReach = { botsIn: facts.botsInRooms, approvesIn: facts.membersApproveIn };

  const memberRow = (personId: string, orgId: string) =>
    get<Row>("SELECT * FROM kinbot_membership WHERE person_id = ? AND org_id = ?", personId, orgId);
  const membership = (personId: string, orgId: string): Membership | null => {
    const row = memberRow(personId, orgId);
    return row ? toMembership(row) : null;
  };
  /** Every membership of a person, read now: a change of role is the next request's. */
  const membershipsOf = (personId: string): Membership[] =>
    all<Row>("SELECT * FROM kinbot_membership WHERE person_id = ? ORDER BY created_at, org_id", personId).map(
      toMembership,
    );
  /** Whose invite let a person into an organization, by account id: null for one who came in some other way. */
  const inviterOf = (personId: string, orgId: string): string | null => {
    const by = memberRow(personId, orgId)?.invited_by;
    return typeof by === "string" && by ? by : null;
  };
  const serverOwnerId = () => account.owner()?.id ?? null;
  const ownerRows = (orgId: string, except?: string) =>
    Number(
      get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM kinbot_membership WHERE org_id = ? AND role = 'owner' AND person_id IS NOT ?",
        orgId,
        except ?? null,
      )?.n ?? 0,
    );
  /** Whether the organization has an owner left when `except`'s row is gone. */
  const keepsAnOwner = (orgId: string, except: string) => implicit(orgId) || ownerRows(orgId, except) > 0;

  /** The actor's membership in an organization (the server's owner is an owner of each); null when they have none. */
  function heldBy(actor: Actor, orgId: string): Membership | null {
    if (!facts.exists(orgId)) return null;
    if (actor.kind === "server-owner" || actor.personId === serverOwnerId()) return { orgId, role: "owner", rooms: [] };
    return membership(actor.personId, orgId);
  }
  /** The built-in role an actor has here (`visitor` for a custom one); null when they have none. */
  const roleOf = (actor: Actor, orgId: string): Role | null => heldBy(actor, orgId)?.role ?? null;
  const personId = (actor: Actor) => (actor.kind === "server-owner" ? serverOwnerId() : actor.personId);

  /**
   * What the actor holds here, or a refusal: 404 for someone with no role (nothing says the organization exists), 403 when
   * their role lacks `perm`.
   */
  function managing(actor: Actor, orgId: string, perm: Perm = "org.people"): Membership {
    const mine = heldBy(actor, orgId);
    if (!mine) throw new PeopleError("not-found");
    if (!allows(effectivePermissions(mine), perm)) throw new PeopleError("forbidden");
    return mine;
  }
  /** Refused when `actor` may not give, change or take away `target` (people-rules.mts `mayGive`). */
  function ceiling(actor: Held, target: Held): void {
    if (mayGive(actor, target, memberReach)) return;
    const mine = effectivePermissions(actor);
    // An admin's or owner's place is the business of who may change admins; anything else asks for more than they have.
    throw new PeopleError(
      !mine.org.people || (isAdminLevel(target) && !mine.org.manageAdmins) ? "forbidden" : "above-role",
    );
  }

  /** Room ids as given, each in this organization. Admins and owners open every room, so they keep none. */
  function roomsFor(orgId: string, role: Role, given: unknown, { needOne = false } = {}): string[] {
    if (seesEveryRoom(role)) return [];
    if (!Array.isArray(given) || given.length > MAX_INVITE_ROOMS) throw new PeopleError("bad-rooms");
    const rooms = [...new Set(given)];
    if (!rooms.every((room): room is string => typeof room === "string" && facts.roomOrg(room) === orgId))
      throw new PeopleError("bad-rooms");
    if (needOne && rooms.length === 0) throw new PeopleError("bad-rooms");
    return rooms.toSorted();
  }

  // ---------- people ----------

  /** Refused when `after` opens a room that works in a folder of this computer, and what they had (`before`) didn't. */
  function keepsOut(orgId: string, before: Held | null, after: Held, code: PeopleErrorCode = "room-folder"): void {
    const closedTo = (held: Held | null) => {
      const { rooms, everyRoom } = held
        ? roomsOf({ orgId, ...held, rooms: [...(held.rooms ?? [])] })
        : { rooms: [], everyRoom: false };
      return (room: string) => !everyRoom && !rooms.includes(room);
    };
    const [was, is] = [closedTo(before), closedTo(after)];
    if (facts.folderRooms?.(orgId).some((room) => was(room) && !is(room))) throw new PeopleError(code);
  }

  /** The rooms a membership opens, as the people's list and an invite show them. */
  function roomsOf(held: Membership): { rooms: string[]; everyRoom: boolean } {
    if (!held.custom) return { rooms: seesEveryRoom(held.role) ? [] : held.rooms, everyRoom: seesEveryRoom(held.role) };
    const read = standing(held.orgId, held.custom).rooms.read;
    if (read === null) return { rooms: [], everyRoom: false };
    return isAll(read)
      ? { rooms: [], everyRoom: true }
      : { rooms: (read as { only: string[] }).only, everyRoom: false };
  }

  /** The people of an organization, as an admin sees them: the server's owner first, when it is theirs. */
  function people(actor: Actor, orgId: string): PersonView[] {
    const mine = managing(actor, orgId);
    const me = personId(actor);
    const reached = reachedBy(effectivePermissions(mine));
    /** Only the rooms the one asking reads are named to them. */
    const shown = ({ rooms, everyRoom }: { rooms: string[]; everyRoom: boolean }) => ({
      rooms: rooms.filter(reached.room),
      everyRoom,
    });
    const view = (id: string, held: Membership, serverOwner: boolean, joined: number | null): PersonView | null => {
      const user = account.user(id);
      return user
        ? {
            id,
            name: user.name,
            email: user.email,
            color: user.color,
            role: held.role,
            roleId: held.roleId ?? held.role,
            ...shown(roomsOf(held)),
            serverOwner,
            you: id === me,
            manageable: !serverOwner && id !== me && mayGive(mine, held, memberReach),
            twoSteps: user.twoSteps,
            joinedAt: joined === null ? null : iso(joined),
          }
        : null;
    };
    const first = serverOwnerId();
    const out: PersonView[] = [];
    if (first && implicit(orgId)) {
      const owner = view(
        first,
        { orgId, role: "owner", rooms: [] },
        true,
        Date.parse(account.owner()!.createdAt) || null,
      );
      if (owner) out.push(owner);
    }
    for (const row of all<Row>(
      "SELECT * FROM kinbot_membership WHERE org_id = ? AND person_id IS NOT ? ORDER BY created_at, person_id",
      orgId,
      first,
    )) {
      const one = view(String(row.person_id), toMembership(row), false, Number(row.created_at));
      if (one) out.push(one);
    }
    return out;
  }

  /** A built-in role's name or a custom role's id of this organization, as what it stands for; null for anything else. */
  function roleNamed(orgId: string, id: unknown): { id: string; builtIn: Role | null; row: RoleRow | null } | null {
    if (isRole(id)) return { id, builtIn: id, row: null };
    const row = typeof id === "string" && CUSTOM_ROLE_ID.test(id) ? roleRows.find(orgId, id) : null;
    return row ? { id: row.id, builtIn: null, row } : null;
  }
  /** The rooms a custom role reads, as a built-in role given in its place would keep them. */
  function readBy(orgId: string, permissions: Permissions): string[] {
    const read = standing(orgId, permissions).rooms.read;
    if (read === null) return [];
    return isAll(read) ? (facts.orgRooms?.(orgId) ?? []) : [...(read as { only: string[] }).only];
  }

  /**
   * A role and rooms for someone else. Nobody changes their own. `roleId` names a built-in or a custom role; a custom role's
   * rooms are its own, so none are given with it. From a custom role back to a visitor or member, they keep the rooms it read.
   */
  function changeRole(
    actor: Actor,
    orgId: string,
    target: string,
    patch: { role?: unknown; rooms?: unknown; roleId?: unknown },
  ): Membership {
    return change(() => {
      const mine = managing(actor, orgId);
      if (target === serverOwnerId()) throw new PeopleError("protected");
      if (target === personId(actor)) throw new PeopleError("self");
      const row = memberRow(target, orgId);
      if (!row) throw new PeopleError("not-found");
      const current = toMembership(row);
      if (patch.role === undefined && patch.rooms === undefined && patch.roleId === undefined)
        throw new PeopleError("bad-role");
      if (patch.role !== undefined && (!isRole(patch.role) || patch.roleId !== undefined))
        throw new PeopleError("bad-role");
      const currentId = current.roleId ?? current.role;
      const next = roleNamed(orgId, patch.roleId ?? patch.role ?? currentId);
      if (!next) throw new PeopleError("bad-role");
      const changes = next.id !== currentId;
      if (changes) {
        ceiling(mine, current);
        ceiling(mine, heldAs(next, []));
      }
      if (patch.rooms !== undefined) ceiling(mine, current);
      if (current.role === "owner" && !current.custom && next.id !== "owner" && !keepsAnOwner(orgId, target))
        throw new PeopleError("last-owner");
      let rooms: string[] = [];
      if (next.builtIn) {
        // Rooms of the new role: those asked for, else the ones it already had when it still needs them.
        const kept = current.custom ? readBy(orgId, current.custom) : seesEveryRoom(current.role) ? [] : current.rooms;
        rooms = roomsFor(orgId, next.builtIn, patch.rooms ?? kept);
        if (changes || patch.rooms !== undefined) ceiling(mine, heldAs(next, rooms));
      } else if (patch.rooms !== undefined && !(Array.isArray(patch.rooms) && patch.rooms.length === 0))
        throw new PeopleError("bad-rooms");
      run(
        "UPDATE kinbot_membership SET role = ?, role_id = ?, rooms = ? WHERE person_id = ? AND org_id = ?",
        next.builtIn ?? "visitor",
        next.builtIn ? null : next.id,
        JSON.stringify(rooms),
        target,
        orgId,
      );
      cancelLinksOf(target, orgId);
      const changed = toMembership(memberRow(target, orgId)!);
      keepsOut(orgId, current, changed);
      return changed;
    });
  }

  /**
   * Takes a person out of an organization: an admin or owner removes someone (admins only visitors and members), and anyone
   * leaves by themselves. The last owner can't go. With no organization left, the person's devices end too (`ended`).
   */
  function remove(actor: Actor, orgId: string, target: string): { ended: Ended; left: boolean } {
    return change(() => {
      const mine = heldBy(actor, orgId);
      if (!mine) throw new PeopleError("not-found");
      if (target === serverOwnerId()) throw new PeopleError("protected");
      const row = memberRow(target, orgId);
      const leaving = target === personId(actor);
      if (!leaving && !allows(effectivePermissions(mine), "org.people")) throw new PeopleError("forbidden");
      if (!row) throw new PeopleError("not-found");
      const current = toMembership(row);
      if (!leaving) ceiling(mine, current);
      if (current.role === "owner" && !keepsAnOwner(orgId, target)) throw new PeopleError("last-owner");
      run("DELETE FROM kinbot_membership WHERE person_id = ? AND org_id = ?", target, orgId);
      cancelLinksOf(target, orgId);
      const left =
        Number(get<{ n: number }>("SELECT COUNT(*) AS n FROM kinbot_membership WHERE person_id = ?", target)?.n) === 0;
      return { ended: left ? dropDevices("user_id = ?", target) : [], left };
    });
  }

  /** An organization was deleted: nobody is in it, and no link leads to it. Those with no organization left are signed out. */
  function forgetOrganization(orgId: string): Ended {
    return change(() => {
      const members = all<Row>("SELECT person_id FROM kinbot_membership WHERE org_id = ?", orgId).map((row) =>
        String(row.person_id),
      );
      run("DELETE FROM kinbot_membership WHERE org_id = ?", orgId);
      run("DELETE FROM kinbot_invite WHERE org_id = ?", orgId);
      run("DELETE FROM kinbot_reset WHERE org_id = ?", orgId);
      roleRows.removeOrganization(orgId);
      const ended: Ended = [];
      for (const id of members)
        if (!get("SELECT 1 FROM kinbot_membership WHERE person_id = ?", id))
          ended.push(...dropDevices("user_id = ?", id));
      return ended;
    });
  }

  // ---------- invites ----------

  /** What an invite gives; null when its custom role is gone. */
  function inviteHeld(invite: InviteRow): Held | null {
    if (!invite.roleId) return { role: invite.role, rooms: invite.rooms };
    const found = roleRows.find(invite.orgId, invite.roleId);
    return found ? { role: "visitor", rooms: [], custom: found.permissions } : null;
  }
  /**
   * Whether the one who made a link may still hand it out: the server's owner always; a person while their role here
   * allows it. A link whose maker was demoted or left is cancelled with it (`cancelLinksOf`); this is the same rule read
   * again, for anything that slipped past that.
   */
  const makerMay = (invite: InviteRow) => {
    const gives = inviteHeld(invite);
    if (!gives || !linkable(gives)) return false;
    if (invite.createdBy === "server-owner") return true;
    return mayGive(heldBy({ kind: "person", personId: invite.createdBy }, invite.orgId), gives, memberReach);
  };
  /** The links someone made here that they can't hand out any more (changed, or gone) stop working, now. */
  function cancelLinksOf(maker: string | null, orgId: string) {
    const rows = all<Row>("SELECT * FROM kinbot_invite WHERE org_id = ? AND cancelled_at IS NULL", orgId);
    for (const invite of rows.map(toInvite))
      if ((maker === null || invite.createdBy === maker) && !makerMay(invite))
        run("UPDATE kinbot_invite SET cancelled_at = ? WHERE id = ?", now(), invite.id);
  }
  /** The actor may hand out this invite, or 403 (an admin's own kind can't be made or cancelled by an admin). */
  function mayHandle(mine: Membership, invite: InviteRow) {
    ceiling(mine, inviteHeld(invite) ?? { role: invite.role, rooms: invite.rooms });
  }

  /** Cancelled before expired before used up: the reason a person would most want to be told. */
  const stateOf = (invite: InviteRow): InviteState =>
    invite.cancelledAt !== null || !makerMay(invite)
      ? "cancelled"
      : invite.expiresAt <= now()
        ? "expired"
        : invite.used >= invite.uses
          ? "used-up"
          : "pending";
  const inviteRow = (id: string, orgId: string) => {
    const row = get<Row>("SELECT * FROM kinbot_invite WHERE id = ? AND org_id = ?", id, orgId);
    return row ? toInvite(row) : null;
  };

  function createInvite(
    actor: Actor,
    orgId: string,
    input: { role?: unknown; roleId?: unknown; rooms?: unknown; validityMs?: unknown; uses?: unknown },
  ): { invite: InviteRow; secret: string } {
    return change(() => {
      const mine = managing(actor, orgId);
      if (input.role !== undefined && input.roleId !== undefined) throw new PeopleError("bad-role");
      const given = roleNamed(orgId, input.roleId ?? input.role);
      if (!given || (given.builtIn && !isInviteRole(given.builtIn)) || !linkable(heldAs(given, [])))
        throw new PeopleError("bad-role");
      ceiling(mine, heldAs(given, []));
      const { validityMs, uses } = input;
      if (
        typeof validityMs !== "number" ||
        !Number.isInteger(validityMs) ||
        validityMs < INVITE_MIN_MS ||
        validityMs > INVITE_MAX_MS
      )
        throw new PeopleError("bad-validity");
      if (typeof uses !== "number" || !Number.isInteger(uses) || uses < 1 || uses > INVITE_MAX_USES)
        throw new PeopleError("bad-uses");
      let rooms: string[] = [];
      if (given.builtIn) rooms = roomsFor(orgId, given.builtIn, input.rooms, { needOne: true });
      else if (input.rooms !== undefined && !(Array.isArray(input.rooms) && input.rooms.length === 0))
        throw new PeopleError("bad-rooms");
      ceiling(mine, heldAs(given, rooms));
      keepsOut(orgId, null, heldAs(given, rooms));
      const secret = newSecret();
      const id = randomUUID();
      run(
        `INSERT INTO kinbot_invite (id, org_id, token_hash, role, role_id, rooms, created_by, created_at, expires_at, validity_ms, uses, used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        id,
        orgId,
        hashOf(secret),
        given.builtIn ?? "visitor",
        given.builtIn ? null : given.id,
        JSON.stringify(rooms),
        personId(actor) ?? "server-owner",
        now(),
        now() + validityMs,
        validityMs,
        uses,
      );
      return { invite: inviteRow(id, orgId)!, secret };
    });
  }

  /** The invites that still work, newest first; with `all`, those that ended too. */
  function invites(actor: Actor, orgId: string, { all: every = false } = {}): InviteRow[] {
    managing(actor, orgId);
    return all<Row>("SELECT * FROM kinbot_invite WHERE org_id = ? ORDER BY created_at DESC, id", orgId)
      .map(toInvite)
      .filter((invite) => every || stateOf(invite) === "pending");
  }

  function cancelInvite(actor: Actor, orgId: string, id: string): InviteRow {
    return change(() => {
      const mine = managing(actor, orgId);
      const invite = inviteRow(id, orgId);
      if (!invite) throw new PeopleError("not-found");
      mayHandle(mine, invite);
      if (stateOf(invite) === "pending") run("UPDATE kinbot_invite SET cancelled_at = ? WHERE id = ?", now(), id);
      return inviteRow(id, orgId)!;
    });
  }

  /**
   * A new secret with the same settings: the old link stops working, the clock and the uses start again. Whoever renews it is
   * the one who hands it out from now on: the link stands on their role, and goes with it (`cancelLinksOf`).
   */
  function renewInvite(actor: Actor, orgId: string, id: string): { invite: InviteRow; secret: string } {
    return change(() => {
      const mine = managing(actor, orgId);
      const invite = inviteRow(id, orgId);
      if (!invite) throw new PeopleError("not-found");
      mayHandle(mine, invite);
      // A cancelled link stays cancelled: renewing brings back an expired or used-up one, never one someone stopped.
      if (stateOf(invite) === "cancelled") throw new PeopleError("invite-cancelled");
      const secret = newSecret();
      run(
        "UPDATE kinbot_invite SET token_hash = ?, expires_at = ?, used = 0, created_by = ? WHERE id = ?",
        hashOf(secret),
        now() + invite.validityMs,
        personId(actor) ?? "server-owner",
        id,
      );
      return { invite: inviteRow(id, orgId)!, secret };
    });
  }

  /** The invite a secret opens, whatever its state; null for a secret nobody made. Never reads the secret back. */
  function inviteBySecret(secret: unknown): { invite: InviteRow; state: InviteState; inviter: Inviter | null } | null {
    if (typeof secret !== "string" || !secret || secret.length > 200) return null;
    const row = get<Row>("SELECT * FROM kinbot_invite WHERE token_hash = ?", hashOf(secret));
    if (!row) return null;
    const invite = toInvite(row);
    const user = invite.createdBy === "server-owner" ? account.owner() : account.user(invite.createdBy);
    // The e-mail and whether it is the server's owner go with the name: a name alone can be anybody's.
    const inviter = user && { name: user.name, email: user.email, serverOwner: user.id === serverOwnerId() };
    return { invite, state: stateOf(invite), inviter };
  }

  const REFUSED: Record<Exclude<InviteState, "pending">, PeopleErrorCode> = {
    expired: "invite-expired",
    "used-up": "invite-used-up",
    cancelled: "invite-cancelled",
  };

  /**
   * Spends one use of an invite and puts the person in the organization, in one transaction: two accepts at once can't use
   * it more often than it allows. A new person's account is made in the same one. Nothing is changed when it refuses.
   */
  function accept(secret: unknown, who: { account: NewAccount } | { personId: string }): Accepted {
    return change(() => {
      const found =
        typeof secret === "string" && secret && secret.length <= 200
          ? get<Row>("SELECT * FROM kinbot_invite WHERE token_hash = ?", hashOf(secret))
          : undefined;
      if (!found) throw new PeopleError("invite-not-found");
      const invite = toInvite(found);
      const state = stateOf(invite);
      if (state !== "pending") throw new PeopleError(REFUSED[state]);
      if (!facts.exists(invite.orgId)) throw new PeopleError("invite-not-found");
      let person: string;
      let created = false;
      if ("personId" in who) {
        person = who.personId;
        if (person === serverOwnerId() || memberRow(person, invite.orgId)) throw new PeopleError("already-member");
      } else {
        if (get('SELECT 1 FROM "user" WHERE email = ?', who.account.email)) throw new PeopleError("email-taken");
        // A second account only once the first is written down as the server's owner: no date ever decides it.
        if (!pinOwner()) throw new PeopleError("unavailable");
        person = insertUser(who.account);
        created = true;
      }
      // The use is counted by the row itself: only one of two accepts can find a use left.
      const spent = run(
        "UPDATE kinbot_invite SET used = used + 1 WHERE id = ? AND used < uses AND cancelled_at IS NULL AND expires_at > ?",
        invite.id,
        now(),
      );
      if (spent.changes !== 1) throw new PeopleError("invite-used-up");
      // A room deleted since the link was made is not given.
      const rooms =
        invite.roleId || seesEveryRoom(invite.role)
          ? []
          : invite.rooms.filter((room) => facts.roomOrg(room) === invite.orgId);
      run(
        "INSERT INTO kinbot_membership (person_id, org_id, role, role_id, rooms, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        person,
        invite.orgId,
        invite.role,
        invite.roleId,
        JSON.stringify(rooms),
        invite.createdBy,
        now(),
      );
      // They are nobody here yet, so they aren't told of the owner's folder.
      keepsOut(invite.orgId, null, toMembership(memberRow(person, invite.orgId)!), "invite-closed");
      run("INSERT INTO kinbot_invite_use (invite_id, person_id, used_at) VALUES (?, ?, ?)", invite.id, person, now());
      return {
        personId: person,
        orgId: invite.orgId,
        role: invite.role,
        roleId: invite.roleId ?? invite.role,
        rooms: roomsOf(toMembership(memberRow(person, invite.orgId)!)).rooms,
        created,
      };
    });
  }

  // ---------- password links ----------

  /** A one-use link for a person to choose a new password: valid a day, replacing the one they had. */
  function createReset(actor: Actor, orgId: string, target: string): { secret: string; expiresAt: number } {
    return change(() => {
      const mine = managing(actor, orgId);
      if (target === serverOwnerId()) throw new PeopleError("protected");
      const row = memberRow(target, orgId);
      if (!row) throw new PeopleError("not-found");
      ceiling(mine, toMembership(row));
      // The link opens the whole account, so it needs the same power over the person in every organization they are in:
      // an admin of one can't take over the owner of another. Otherwise the server's owner makes it at the terminal.
      for (const other of membershipsOf(target))
        if (!mayGive(heldBy(actor, other.orgId), other, memberReach)) throw new PeopleError("forbidden");
      const secret = newSecret();
      const expiresAt = now() + PERSON_LINK_MS;
      run(
        "INSERT OR REPLACE INTO kinbot_reset (person_id, token_hash, org_id, created_by, expires_at) VALUES (?, ?, ?, ?, ?)",
        target,
        hashOf(secret),
        orgId,
        personId(actor) ?? "server-owner",
        expiresAt,
      );
      return { secret, expiresAt };
    });
  }
  /** The same, for the person at the terminal (`kinbot password --person`): no organization is asked. */
  function createResetFor(target: string): { secret: string; expiresAt: number } | null {
    return change(() => {
      if (!account.user(target) || target === serverOwnerId()) return null;
      const secret = newSecret();
      const expiresAt = now() + PERSON_LINK_MS;
      run(
        "INSERT OR REPLACE INTO kinbot_reset (person_id, token_hash, org_id, created_by, expires_at) VALUES (?, ?, '', 'terminal', ?)",
        target,
        hashOf(secret),
        expiresAt,
      );
      return { secret, expiresAt };
    });
  }
  type ResetRow = { person_id: string; org_id: string; created_by: string };
  /**
   * Whether the one who made a password link still has the power over the person that making it took: over what the person
   * holds now, in every organization they are in, the one it was made in still among them. The server owner's links and the
   * terminal's always stand.
   */
  function resetStands({ person_id: target, org_id: orgId, created_by: maker }: ResetRow): boolean {
    if (maker === "terminal" || maker === "server-owner" || maker === serverOwnerId()) return true;
    const held = membershipsOf(target);
    return (
      held.some((one) => one.orgId === orgId) &&
      held.every((one) => mayGive(heldBy({ kind: "person", personId: maker }, one.orgId), one, memberReach))
    );
  }
  const resetRow = (secret: unknown) => {
    if (typeof secret !== "string" || !secret || secret.length > 200) return undefined;
    const row = get<ResetRow>(
      "SELECT person_id, org_id, created_by FROM kinbot_reset WHERE token_hash = ? AND expires_at > ?",
      hashOf(secret),
      now(),
    );
    return row && resetStands(row) ? row : undefined;
  };
  const resetValid = (secret: unknown) => resetRow(secret) !== undefined;

  /** Spends the link: the new password, every device of that person signed out. Never twice. */
  function useReset(secret: unknown, passwordHash: string): Ended | "bad-link" {
    return change(() => {
      const row = resetRow(secret);
      if (!row) return "bad-link";
      run("DELETE FROM kinbot_reset WHERE person_id = ?", row.person_id);
      writePassword(row.person_id, passwordHash);
      dropCodesPending(row.person_id);
      return dropDevices("user_id = ?", row.person_id);
    });
  }

  // ---------- roles (stage 4) ----------

  const BUILT_IN_COLOR = "gray";
  /** How many have each role, the server's owner counted as an owner, and the invites that still give it. */
  function counts(orgId: string) {
    const tally = new Map<string, number>();
    const first = serverOwnerId();
    if (first && implicit(orgId)) tally.set("owner", 1);
    for (const row of all<Row>(
      "SELECT role, role_id, rooms FROM kinbot_membership WHERE org_id = ? AND person_id IS NOT ?",
      orgId,
      first,
    )) {
      const id = customRoleOf(row) ?? String(row.role);
      tally.set(id, (tally.get(id) ?? 0) + 1);
    }
    const links = new Map<string, number>();
    for (const invite of all<Row>("SELECT * FROM kinbot_invite WHERE org_id = ?", orgId).map(toInvite)) {
      if (stateOf(invite) !== "pending") continue;
      const id = invite.roleId ?? invite.role;
      links.set(id, (links.get(id) ?? 0) + 1);
    }
    return { people: tally, links };
  }

  function roleViews(mine: Membership, orgId: string): RoleView[] {
    const { people: held, links } = counts(orgId);
    const reach = effectivePermissions(mine);
    const view = (
      role: Pick<RoleView, "id" | "name" | "color" | "builtIn" | "permissions" | "version">,
      gives: Held,
    ): RoleView => {
      // A custom role names its rooms and bots: only those the one asking reaches are told.
      const shown = role.builtIn === null ? shownTo(reach, role.permissions) : { ...role, partial: false };
      return {
        ...role,
        permissions: shown.permissions,
        ...(shown.partial ? { partial: true as const } : {}),
        orgId,
        people: held.get(role.id) ?? 0,
        invites: links.get(role.id) ?? 0,
        editable: role.builtIn === null && mayGive(mine, gives, memberReach),
        // A built-in visitor or member is as much as its rooms: with none it can always be given by who manages people.
        assignable: mayGive(mine, gives, memberReach),
      };
    };
    return [
      ...roleRows.list(orgId).map((row) =>
        view(
          {
            id: row.id,
            name: row.name,
            color: row.color,
            builtIn: null,
            permissions: standing(orgId, row.permissions),
            version: row.version,
          },
          { role: "visitor", custom: standing(orgId, row.permissions) },
        ),
      ),
      ...BUILT_IN_ROLES.map((role) =>
        view(
          {
            id: role,
            name: role,
            color: BUILT_IN_COLOR,
            builtIn: role,
            permissions: builtInPermissions(role),
            version: 0,
          },
          { role, rooms: [] },
        ),
      ),
    ];
  }

  /** The organization's roles, for who manages people: the custom ones first, then the four built-in ones. */
  function roles(actor: Actor, orgId: string): { roles: RoleView[]; mine: Permissions } {
    const mine = managing(actor, orgId);
    return { roles: roleViews(mine, orgId), mine: effectivePermissions(mine) };
  }
  const roleView = (actor: Actor, orgId: string, id: string) =>
    roles(actor, orgId).roles.find((role) => role.id === id)!;

  /** A role's permissions as a request asked for them, naming only rooms and bots of this organization. */
  function permissionsFor(orgId: string, given: unknown): Permissions {
    const parsed = parsePermissions(given);
    if (!parsed.ok) throw new PeopleError(parsed.code);
    const { rooms, bots } = parsed.permissions;
    for (const scope of [rooms.read, rooms.post, rooms.approve])
      if (scope && "only" in scope && !scope.only.every((id) => facts.roomOrg(id) === orgId))
        throw new PeopleError("bad-rooms");
    for (const scope of [bots.private, bots.manage, bots.delete])
      if (scope && "only" in scope && !scope.only.every((slug) => facts.botOrg?.(slug) === orgId))
        throw new PeopleError("bad-permissions");
    return parsed.permissions;
  }
  function nameFor(orgId: string, value: unknown, except: string | null): string {
    const found = roleName(value);
    if ("error" in found) throw new PeopleError(found.error);
    if (roleRows.named(orgId, found.name, except)) throw new PeopleError("role-taken");
    return found.name;
  }
  const holdersOf = (orgId: string, roleId: string): string[] =>
    all<Row>(`SELECT person_id FROM kinbot_membership WHERE org_id = ? AND ${OF_CUSTOM_ROLE}`, orgId, roleId).map(
      (row) => String(row.person_id),
    );

  function createRole(actor: Actor, orgId: string, input: Partial<Record<keyof RoleInput, unknown>>): RoleRow {
    return change(() => {
      const mine = managing(actor, orgId);
      const name = nameFor(orgId, input.name, null);
      const color = colorFor(input.color);
      const permissions = permissionsFor(orgId, input.permissions);
      ceiling(mine, { role: "visitor", custom: permissions });
      if (roleRows.list(orgId).length >= MAX_ROLES) throw new PeopleError("too-many-roles");
      return roleRows.insert(orgId, { name, color, permissions }, savedBy(actor), now());
    });
  }

  /** `version` is the one the editor loaded: a role saved since then is not overwritten. */
  function updateRole(
    actor: Actor,
    orgId: string,
    id: string,
    input: Partial<Record<keyof RoleInput | "version", unknown>>,
  ): { role: RoleRow; holders: string[] } {
    return change(() => {
      const mine = managing(actor, orgId);
      if (isRole(id)) throw new PeopleError("built-in");
      const row = roleRows.find(orgId, id);
      if (!row) throw new PeopleError("not-found");
      // As kept, not pruned: a scope naming something unknown counts as more, never as less.
      ceiling(mine, { role: "visitor", custom: row.permissions });
      if (input.version !== row.version) {
        const who = row.updatedBy === "server-owner" ? account.owner()?.name : account.user(row.updatedBy ?? "")?.name;
        throw new PeopleError("role-changed", { by: who ?? "" });
      }
      const next: RoleRow = {
        ...row,
        name: input.name === undefined ? row.name : nameFor(orgId, input.name, id),
        color: input.color === undefined ? row.color : colorFor(input.color),
        permissions: input.permissions === undefined ? row.permissions : permissionsFor(orgId, input.permissions),
        version: row.version + 1,
      };
      ceiling(mine, { role: "visitor", custom: next.permissions });
      roleRows.save(next, savedBy(actor), now());
      cancelLinksOf(null, orgId);
      const holders = holdersOf(orgId, id);
      if (holders.length) keepsOut(orgId, heldAs({ builtIn: null, row }, []), heldAs({ builtIn: null, row: next }, []));
      return { role: next, holders };
    });
  }

  /**
   * Deletes a custom role. While people or invites have it, `replacement` says which role they get instead, and they all move
   * with it in the same transaction. Nobody deletes the role they have themselves.
   */
  function deleteRole(
    actor: Actor,
    orgId: string,
    id: string,
    replacement: unknown,
  ): { name: string; moved: string[]; invites: number; to: string | null } {
    return change(() => {
      const mine = managing(actor, orgId);
      if (isRole(id)) throw new PeopleError("built-in");
      const row = roleRows.find(orgId, id);
      if (!row) throw new PeopleError("not-found");
      ceiling(mine, { role: "visitor", custom: row.permissions });
      if (mine.roleId === id) throw new PeopleError("self");
      const holders = holdersOf(orgId, id);
      const links = all<Row>(
        `SELECT * FROM kinbot_invite WHERE org_id = ? AND ${OF_CUSTOM_ROLE} AND cancelled_at IS NULL`,
        orgId,
        id,
      ).map(toInvite);
      // An expired or used-up link moves too (renewing brings it back); the count says the ones that still work.
      const working = links.filter((invite) => stateOf(invite) === "pending").length;
      const inUse = holders.length > 0 || links.length > 0;
      if (inUse && replacement === undefined)
        throw new PeopleError("role-in-use", { people: holders.length, invites: working });
      let to: string | null = null;
      if (replacement !== undefined) {
        const next = roleNamed(orgId, replacement);
        if (!next || next.id === id) throw new PeopleError("bad-replacement");
        const rooms = next.builtIn && !seesEveryRoom(next.builtIn) ? readBy(orgId, row.permissions) : [];
        const gives = heldAs(next, rooms);
        ceiling(mine, gives);
        if (holders.length) keepsOut(orgId, heldAs({ builtIn: null, row }, []), gives);
        if (links.length && (next.builtIn === "owner" || !linkable(gives))) throw new PeopleError("bad-replacement");
        const values = [next.builtIn ?? "visitor", next.builtIn ? null : next.id, JSON.stringify(rooms)] as const;
        run(
          `UPDATE kinbot_membership SET role = ?, role_id = ?, rooms = ? WHERE org_id = ? AND ${OF_CUSTOM_ROLE}`,
          ...values,
          orgId,
          id,
        );
        run(
          `UPDATE kinbot_invite SET role = ?, role_id = ?, rooms = ? WHERE org_id = ? AND ${OF_CUSTOM_ROLE} AND cancelled_at IS NULL`,
          ...values,
          orgId,
          id,
        );
        to = next.id;
      }
      roleRows.remove(id);
      cancelLinksOf(null, orgId);
      return { name: row.name, moved: holders, invites: working, to };
    });
  }

  /** A room or a bot was deleted: no role keeps naming it, so one made later with that name is not given by accident. */
  function forgetScoped(gone: { room?: string; bot?: string }): void {
    change(() => {
      for (const role of roleRows.everywhere()) {
        const pruned = pruneScopes(role.permissions, {
          room: (id) => id !== gone.room,
          bot: (slug) => slug !== gone.bot,
        });
        if (JSON.stringify(pruned) !== JSON.stringify(role.permissions))
          roleRows.save({ ...role, permissions: pruned, version: role.version + 1 }, role.updatedBy, now());
      }
    });
  }

  return {
    membership,
    membershipsOf,
    /** The membership of a person here, the server's owner counted as an owner: what the rest of Kinbot asks `can` of. */
    rights: (id: string, orgId: string): Membership | null => heldBy({ kind: "person", personId: id }, orgId),
    roles,
    roleView,
    /** A custom role's name, or null: where a deleted role's people went, for the action log. */
    roleNameOf: (orgId: string, roleId: string) => roleRows.find(orgId, roleId)?.name ?? null,
    /** A custom role's colour, or null. */
    roleColorOf: (orgId: string, roleId: string) => roleRows.find(orgId, roleId)?.color ?? null,
    createRole,
    updateRole,
    deleteRole,
    forgetScoped,
    inviterOf,
    /** (stage 2.9) Everyone with a row in the organization, with what they have: who a bot's request may fall to. The server's owner has no row. */
    roster: (orgId: string): (Membership & { personId: string })[] =>
      all<Row>("SELECT * FROM kinbot_membership WHERE org_id = ? ORDER BY created_at, person_id", orgId).map((row) => ({
        ...toMembership(row),
        personId: String(row.person_id),
      })),
    roleOf,
    /** Whether the actor may give, change or take away this person's role here (the ceiling); false for no such person. */
    mayGiveTo(actor: Actor, orgId: string, target: string): boolean {
      const row = memberRow(target, orgId);
      return Boolean(row) && mayGive(heldBy(actor, orgId), toMembership(row!), memberReach);
    },
    /** What the actor has, when it lets them do `perm` (managing people by default); a refusal otherwise (404 for no role at all). */
    managing,
    people,
    changeMember: changeRole,
    remove,
    forgetOrganization,
    createInvite,
    invites,
    cancelInvite,
    renewInvite,
    inviteBySecret,
    accept,
    createReset,
    createResetFor,
    resetValid,
    useReset,
    atLeast,
    /** The members' count of an organization, rows only. */
    count: (orgId: string) =>
      Number(get<{ n: number }>("SELECT COUNT(*) AS n FROM kinbot_membership WHERE org_id = ?", orgId)?.n ?? 0),
    /** An invite as a list shows it; with `viewer`, whether they may renew or cancel it (the ceiling). */
    inviteView(invite: InviteRow, creator: string, viewer?: Actor): InviteView {
      const gives = inviteHeld(invite);
      const mine = viewer ? heldBy(viewer, invite.orgId) : null;
      const opens = gives
        ? roomsOf({ orgId: invite.orgId, ...gives, rooms: [...(gives.rooms ?? [])] })
        : { rooms: [], everyRoom: false };
      // Only the rooms the one asking reads are named to them.
      const reached = mine ? reachedBy(effectivePermissions(mine)) : null;
      return {
        id: invite.id,
        role: invite.role,
        roleId: invite.roleId ?? invite.role,
        ...opens,
        ...(reached ? { rooms: opens.rooms.filter(reached.room) } : {}),
        createdBy: creator,
        createdAt: new Date(invite.createdAt).toISOString(),
        expiresAt: new Date(invite.expiresAt).toISOString(),
        validityMs: invite.validityMs,
        uses: invite.uses,
        usesLeft: Math.max(0, invite.uses - invite.used),
        state: stateOf(invite),
        ...(viewer
          ? { manageable: mayGive(mine, gives ?? { role: invite.role, rooms: invite.rooms }, memberReach) }
          : {}),
      };
    },
    /** A person's name for the list of invites. */
    nameOf: (id: string) => account.user(id)?.name ?? (id === "server-owner" ? (account.owner()?.name ?? "") : ""),
    /** What an invite gives (null: its role is gone), and whether it lets the person write anywhere. */
    inviteGives(invite: InviteRow): { roleName?: string; writes?: boolean; rooms: string[] } {
      const gives = inviteHeld(invite);
      if (!gives) return { writes: false, rooms: [] };
      const permissions = gives.custom ? standing(invite.orgId, gives.custom) : effectivePermissions(gives);
      const read = permissions.rooms.read;
      return {
        ...(invite.roleId
          ? {
              roleName: roleRows.find(invite.orgId, invite.roleId)?.name ?? "",
              writes: permissions.rooms.post !== null,
            }
          : {}),
        rooms:
          !invite.roleId && seesEveryRoom(invite.role)
            ? (facts.orgRooms?.(invite.orgId) ?? [])
            : !invite.roleId
              ? invite.rooms
              : read === null
                ? []
                : isAll(read)
                  ? (facts.orgRooms?.(invite.orgId) ?? [])
                  : (read as { only: string[] }).only,
      };
    },
  };
}
