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
} from "../shared/people.mts";
import type { AccountStore, Ended } from "./account-store.mts";
import {
  atLeast,
  isInviteRole,
  isRole,
  mayAct,
  mayChangeRole,
  mayInviteAs,
  mayManage,
  seesEveryRoom,
} from "./people-rules.mts";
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
};

export class PeopleError extends Error {
  code: PeopleErrorCode;
  status: number;
  constructor(code: PeopleErrorCode) {
    super(code);
    this.name = "PeopleError";
    this.code = code;
    this.status = STATUS[code];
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
};

export type InviteRow = {
  id: string;
  orgId: string;
  role: InviteRole;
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
/** The role may hand out this invite, or 403 (an admin's own kind can't be made or cancelled by an admin). */
function mayHandle(mine: Role, invite: InviteRow) {
  if (!mayInviteAs(mine, invite.role)) throw new PeopleError("forbidden");
}
const toMembership = (row: Row): Membership => ({
  orgId: String(row.org_id),
  role: String(row.role) as Role,
  rooms: parseRooms(row.rooms),
});
const toInvite = (row: Row): InviteRow => ({
  id: String(row.id),
  orgId: String(row.org_id),
  role: String(row.role) as InviteRole,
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

export type PeopleStore = ReturnType<typeof createPeopleStore>;

export function createPeopleStore(
  account: AccountStore,
  facts: OrgFacts,
  { now = Date.now }: { now?: () => number } = {},
) {
  const { change, run, get, all, insertUser, pinOwner, dropDevices, writePassword, dropCodesPending } =
    account.internals;
  const implicit = (orgId: string) => facts.implicitOwner?.(orgId) ?? true;

  // ---------- reading ----------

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

  /** The role an actor has in an organization; null when they have none (or it doesn't exist). */
  function roleOf(actor: Actor, orgId: string): Role | null {
    if (!facts.exists(orgId)) return null;
    if (actor.kind === "server-owner" || actor.personId === serverOwnerId()) return "owner";
    return membership(actor.personId, orgId)?.role ?? null;
  }
  const personId = (actor: Actor) => (actor.kind === "server-owner" ? serverOwnerId() : actor.personId);

  /** The role the actor has here, or a refusal: 404 for someone with none (nothing says the organization exists). */
  function managing(actor: Actor, orgId: string): Role {
    const role = roleOf(actor, orgId);
    if (!role) throw new PeopleError("not-found");
    if (!mayManage(role)) throw new PeopleError("forbidden");
    return role;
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

  /** The people of an organization, as an admin sees them: the server's owner first, when it is theirs. */
  function people(actor: Actor, orgId: string): PersonView[] {
    managing(actor, orgId);
    const me = personId(actor);
    const view = (
      id: string,
      role: Role,
      rooms: string[],
      serverOwner: boolean,
      joined: number | null,
    ): PersonView | null => {
      const user = account.user(id);
      return user
        ? {
            id,
            name: user.name,
            email: user.email,
            color: user.color,
            role,
            rooms,
            serverOwner,
            you: id === me,
            twoSteps: user.twoSteps,
            joinedAt: joined === null ? null : iso(joined),
          }
        : null;
    };
    const first = serverOwnerId();
    const out: PersonView[] = [];
    if (first && implicit(orgId)) {
      const owner = view(first, "owner", [], true, Date.parse(account.owner()!.createdAt) || null);
      if (owner) out.push(owner);
    }
    for (const row of all<Row>(
      "SELECT * FROM kinbot_membership WHERE org_id = ? AND person_id IS NOT ? ORDER BY created_at, person_id",
      orgId,
      first,
    )) {
      const one = view(
        String(row.person_id),
        String(row.role) as Role,
        parseRooms(row.rooms),
        false,
        Number(row.created_at),
      );
      if (one) out.push(one);
    }
    return out;
  }

  /** A role and rooms for someone else. Nobody changes their own. */
  function changeRole(
    actor: Actor,
    orgId: string,
    target: string,
    patch: { role?: unknown; rooms?: unknown },
  ): Membership {
    return change(() => {
      const mine = managing(actor, orgId);
      if (target === serverOwnerId()) throw new PeopleError("protected");
      if (target === personId(actor)) throw new PeopleError("self");
      const row = memberRow(target, orgId);
      if (!row) throw new PeopleError("not-found");
      const current = toMembership(row);
      if (patch.role === undefined && patch.rooms === undefined) throw new PeopleError("bad-role");
      if (patch.role !== undefined && !isRole(patch.role)) throw new PeopleError("bad-role");
      const next: Role = (patch.role as Role | undefined) ?? current.role;
      if (next !== current.role && !mayChangeRole(mine, current.role, next)) throw new PeopleError("forbidden");
      if (patch.rooms !== undefined && !mayAct(mine, current.role)) throw new PeopleError("forbidden");
      if (current.role === "owner" && next !== "owner" && !keepsAnOwner(orgId, target))
        throw new PeopleError("last-owner");
      // Rooms of the new role: those asked for, else the ones it already had when it still needs them.
      const kept = seesEveryRoom(current.role) ? [] : current.rooms;
      const rooms = roomsFor(orgId, next, patch.rooms ?? kept);
      run(
        "UPDATE kinbot_membership SET role = ?, rooms = ? WHERE person_id = ? AND org_id = ?",
        next,
        JSON.stringify(rooms),
        target,
        orgId,
      );
      cancelLinksOf(target, orgId, next);
      return { orgId, role: next, rooms };
    });
  }

  /**
   * Takes a person out of an organization: an admin or owner removes someone (admins only visitors and members), and anyone
   * leaves by themselves. The last owner can't go. With no organization left, the person's devices end too (`ended`).
   */
  function remove(actor: Actor, orgId: string, target: string): { ended: Ended; left: boolean } {
    return change(() => {
      const mine = roleOf(actor, orgId);
      if (!mine) throw new PeopleError("not-found");
      if (target === serverOwnerId()) throw new PeopleError("protected");
      const row = memberRow(target, orgId);
      const leaving = target === personId(actor);
      if (!leaving && !mayManage(mine)) throw new PeopleError("forbidden");
      if (!row) throw new PeopleError("not-found");
      const role = toMembership(row).role;
      if (!leaving && !mayAct(mine, role)) throw new PeopleError("forbidden");
      if (role === "owner" && !keepsAnOwner(orgId, target)) throw new PeopleError("last-owner");
      run("DELETE FROM kinbot_membership WHERE person_id = ? AND org_id = ?", target, orgId);
      cancelLinksOf(target, orgId, null);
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
      const ended: Ended = [];
      for (const id of members)
        if (!get("SELECT 1 FROM kinbot_membership WHERE person_id = ?", id))
          ended.push(...dropDevices("user_id = ?", id));
      return ended;
    });
  }

  // ---------- invites ----------

  /**
   * Whether the one who made a link may still hand it out: the server's owner always; a person while their role here
   * allows it. A link whose maker was demoted or left is cancelled with it (`cancelLinksOf`); this is the same rule read
   * again, for anything that slipped past that.
   */
  const makerMay = (invite: InviteRow) =>
    invite.createdBy === "server-owner" ||
    mayInviteAs(roleOf({ kind: "person", personId: invite.createdBy }, invite.orgId), invite.role);
  /** The links someone made here that their role (null: they are gone) no longer hands out stop working, now. */
  function cancelLinksOf(maker: string, orgId: string, role: Role | null) {
    for (const row of all<Row>(
      "SELECT * FROM kinbot_invite WHERE org_id = ? AND created_by = ? AND cancelled_at IS NULL",
      orgId,
      maker,
    ))
      if (!mayInviteAs(role, toInvite(row).role))
        run("UPDATE kinbot_invite SET cancelled_at = ? WHERE id = ?", now(), String(row.id));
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
    input: { role?: unknown; rooms?: unknown; validityMs?: unknown; uses?: unknown },
  ): { invite: InviteRow; secret: string } {
    return change(() => {
      const mine = managing(actor, orgId);
      if (!isInviteRole(input.role)) throw new PeopleError("bad-role");
      if (!mayInviteAs(mine, input.role)) throw new PeopleError("forbidden");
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
      const rooms = roomsFor(orgId, input.role, input.rooms, { needOne: true });
      const secret = newSecret();
      const id = randomUUID();
      run(
        `INSERT INTO kinbot_invite (id, org_id, token_hash, role, rooms, created_by, created_at, expires_at, validity_ms, uses, used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        id,
        orgId,
        hashOf(secret),
        input.role,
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

  /** A new secret with the same settings: the old link stops working, the clock and the uses start again. */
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
        "UPDATE kinbot_invite SET token_hash = ?, expires_at = ?, used = 0 WHERE id = ?",
        hashOf(secret),
        now() + invite.validityMs,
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
      const rooms = invite.rooms.filter((room) => facts.roomOrg(room) === invite.orgId);
      run(
        "INSERT INTO kinbot_membership (person_id, org_id, role, rooms, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        person,
        invite.orgId,
        invite.role,
        JSON.stringify(seesEveryRoom(invite.role) ? [] : rooms),
        invite.createdBy,
        now(),
      );
      run("INSERT INTO kinbot_invite_use (invite_id, person_id, used_at) VALUES (?, ?, ?)", invite.id, person, now());
      return {
        personId: person,
        orgId: invite.orgId,
        role: invite.role,
        rooms: seesEveryRoom(invite.role) ? [] : rooms,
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
      if (!mayAct(mine, toMembership(row).role)) throw new PeopleError("forbidden");
      // The link opens the whole account, so it needs the same power over the person in every organization they are in:
      // an admin of one can't take over the owner of another. Otherwise the server's owner makes it at the terminal.
      for (const other of membershipsOf(target))
        if (!mayAct(roleOf(actor, other.orgId), other.role)) throw new PeopleError("forbidden");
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
  const resetRow = (secret: unknown) =>
    typeof secret === "string" && secret && secret.length <= 200
      ? get<{ person_id: string }>(
          "SELECT person_id FROM kinbot_reset WHERE token_hash = ? AND expires_at > ?",
          hashOf(secret),
          now(),
        )
      : undefined;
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

  return {
    membership,
    membershipsOf,
    inviterOf,
    /** (stage 2.9) Everyone with a row in the organization, with the role they have: who a bot's request may fall to. The server's owner has no row. */
    roster: (orgId: string): { personId: string; role: Role }[] =>
      all<Row>(
        "SELECT person_id, role FROM kinbot_membership WHERE org_id = ? ORDER BY created_at, person_id",
        orgId,
      ).map((row) => ({ personId: String(row.person_id), role: String(row.role) as Role })),
    roleOf,
    /** The role the actor has, when it lets them manage people; a refusal otherwise (404 for no role at all). */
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
    inviteView(invite: InviteRow, creator: string): InviteView {
      return {
        id: invite.id,
        role: invite.role,
        rooms: invite.rooms,
        createdBy: creator,
        createdAt: new Date(invite.createdAt).toISOString(),
        expiresAt: new Date(invite.expiresAt).toISOString(),
        validityMs: invite.validityMs,
        uses: invite.uses,
        usesLeft: Math.max(0, invite.uses - invite.used),
        state: stateOf(invite),
      };
    },
    /** A person's name for the list of invites. */
    nameOf: (id: string) => account.user(id)?.name ?? (id === "server-owner" ? (account.owner()?.name ?? "") : ""),
  };
}
