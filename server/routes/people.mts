// People, roles and invites of an organization (organizations stage 2). What each route takes and answers is in
// docs/internals.md, "People, roles and invites"; the types, in shared/people.mts. Every refusal is { error, code } with a
// code of PeopleErrorCode. Who asks comes from the gatekeeper's `PrincipalResolver`, and each handler checks the role again
// before it changes anything (the gatekeeper checks it once more before the route: people-route-classes.mts).
//   GET    /api/organizations/<org>/people                          { people }                    admin, owner
//   PATCH  /api/organizations/<org>/people/<person>                 { role? | roleId?, rooms? } -> { person }
//   DELETE /api/organizations/<org>/people/<person>                 -> { ok, left }: their access ends now
//   POST   /api/organizations/<org>/people/<person>/password-link   -> { link, expiresAt }, shown once, one use, a day
//   POST   /api/organizations/<org>/leave                           -> { ok, left }: any role, for oneself
//   GET    /api/organizations/<org>/invites                         { invites }: those that still work
//   POST   /api/organizations/<org>/invites                         { role | roleId, rooms, validityMs, uses } -> { invite, link }: shown once
//   DELETE /api/organizations/<org>/invites/<invite>                -> { invite }
//   POST   /api/organizations/<org>/invites/<invite>/renew          -> { invite, link }: a new secret, the same settings
//   GET    /api/organizations/<org>/invite-reach?rooms=a,b          -> InviteReach: what the bots of those rooms reach
//   GET    /api/organizations/<org>/usage?month=YYYY-MM             -> OrgUsageView: the month's use by room and person (stage 3)
//   PUT    /api/organizations/<org>/usage/limits                    { scope, id?, limitUsd } -> OrgUsageView: a limit set or removed
//   GET    /api/account/usage                                       -> OwnUsageView: the signed-in person's own use and limits
//   GET    /api/organizations/<org>/roles                           -> RolesView (stage 4): the roles, and what a scope may name
//   POST   /api/organizations/<org>/roles                           { name, color, permissions } -> 201 { role }
//   PATCH  /api/organizations/<org>/roles/<role>                    { name?, color?, permissions?, version } -> { role }
//   DELETE /api/organizations/<org>/roles/<role>                    { replacement? } -> { ok, moved, invites }
//   GET    /api/organizations/<org>/log?person=&kind=&from=&to=&cursor= -> LogPage: the action log (stage 4), whoever holds `org.log`
// "admin, owner" above is who has the `org.people` permission; the usage routes ask `org.usage` and `org.usageLimits`.
// Every change these routes make is written to that log (action-log.mts).
import type { IncomingMessage } from "node:http";
import type { InviteReach, InviteView, PersonView, PeopleErrorCode, RolesView } from "../../shared/people.mts";
import { effectivePermissions, isAll, scopeHas } from "../../shared/permissions.mts";
import { can } from "../permission-check.mts";
import type { LimitInput, LimitScope } from "../../shared/org-spend.mts";
import { usageSeenBy, type OrgSpend } from "../org-spend.mts";
import { isLogCategory, type LogRole } from "../../shared/action-log.mts";
import {
  actorRef,
  logEvent,
  withoutBots,
  withoutRooms,
  withoutVault,
  type ActionLog,
  type LogEvent,
} from "../action-log.mts";
import type { People } from "../people.mts";
import { PeopleError, type Actor } from "../people-store.mts";
import type { InviteRow } from "../people-store.mts";
import type { Membership, Principal, PrincipalResolver } from "../principal.mts";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";

const NO_STORE = { "cache-control": "no-store" };

export const PEOPLE_MESSAGES: Record<PeopleErrorCode, string> = {
  forbidden: "You can't do that here.",
  "not-found": "Not found.",
  "last-owner": "An organization keeps at least one owner. Make someone else an owner first.",
  protected: "This is the server's owner. Nobody changes them here.",
  self: "You can't change your own role. You can leave the organization instead.",
  "bad-role": "Pick one of the roles.",
  "bad-rooms": "Pick rooms of this organization (at least one for a visitor or a member).",
  "bad-validity": "A link lasts from 1 hour to 30 days.",
  "bad-uses": "A link can be used 1 to 50 times.",
  "invite-not-found": "This link doesn't lead anywhere.",
  "invite-expired": "This link expired. Ask for a new one.",
  "invite-used-up": "This link was used as many times as it allowed. Ask for a new one.",
  "invite-cancelled": "This link was cancelled. Ask for a new one.",
  "already-member": "You are already in this organization.",
  "signed-in-as-someone-else": "This browser is signed in as someone else. Sign out first.",
  "sign-in-first": "This account asks for a second step. Sign in the usual way, then open the link again.",
  "email-taken": "There is an account with that e-mail already, or it can't be used. Sign in with it to accept.",
  name: "Write your name.",
  "name-reserved": "That is the server owner's name. Pick another one.",
  email: "Write a valid e-mail.",
  password: "The password needs 8 to 128 characters.",
  "password-mismatch": "The two passwords are not the same.",
  wrong: "That isn't right. Check it and try again.",
  wait: "Too many tries. Wait a little and try again.",
  "bad-link": "This link expired or was already used.",
  "signed-out": "Sign in first.",
  unavailable: "The organizations can't be read right now.",
  "needs-account": "Create your account before inviting people.",
  insecure:
    "Open Kinbot over HTTPS (or on this computer) before making a link: this address would send it in the open.",
  "unlisted-address":
    "Open Kinbot by an address it is set up on (Tailscale, Cloudflare or this computer) to make a link.",
  "bad-limit": "A limit is an amount above zero, for a room or a person of this organization.",
  "role-name": "Give the role a name of up to 40 characters.",
  "role-taken": "There is a role with that name already. Capitals don't make it different.",
  "role-color": "Pick a colour.",
  "bad-permissions": "Those permissions don't make sense together, or name something this organization doesn't have.",
  "never-grantable": "Only the server's owner has that. No role can.",
  "above-role": "You can only give what you can do yourself.",
  "built-in": "The four ready-made roles can't be changed or deleted. Copy one into a role of your own.",
  "role-changed": "Someone else saved this role. Look at their changes before saving yours.",
  "role-in-use": "People or invites have this role. Pick the role they get instead.",
  "room-folder":
    "A room this would open works in a folder on this computer, so nobody else can be let into it yet. Take the folder off the room first.",
  "invite-closed": "This invitation can't be used now. Talk to whoever invited you.",
  "bad-replacement": "Pick another role for them.",
  "too-many-roles": "That is as many roles as an organization keeps. Delete one first.",
};
export const peopleRefusal = (code: PeopleErrorCode) => ({ error: PEOPLE_MESSAGES[code], code });

/** The person's side of a principal: who acts, or why nobody does. */
export function actorOf(principal: Principal): Actor {
  if (principal.kind === "server-owner") return { kind: "server-owner" };
  if (principal.kind === "person") return { kind: "person", personId: principal.personId };
  throw new PeopleError(principal.kind === "bot" ? "forbidden" : "signed-out");
}

const asId = (value: string | undefined) => value!;
/** What the server owner's plans cost is theirs: an admin or an organization's owner sees money as in their own use. */
const ownerOf = (actor: Actor) => ({ serverOwner: actor.kind === "server-owner" });

/** A membership's role as the log keeps it: a ready-made one by its id, a custom one by its name. */
const logRole = (held: Membership): LogRole => (held.custom ? { name: held.roleName ?? "" } : { builtIn: held.role });

/** (stage 4) One entry of the action log, for what `actor` did in `orgId`. */
const note = (actor: Actor, orgId: string, event: Omit<LogEvent, "orgId" | "actor">) =>
  logEvent({ orgId, actor: actorRef(actor), ...event });

export function createPeopleRoutes({
  people,
  principal,
  reach,
  creatorName = (id) => people.store.nameOf(id),
  insecure = () => false,
  ready = () => true,
  readBody,
  requireJson,
  send,
  origin = defaultOrigin,
  usage,
  named,
  actionLog,
}: {
  people: People;
  principal: PrincipalResolver;
  /** What the bots of these rooms reach, and whether the AI account is a personal subscription. */
  reach: (orgId: string, rooms: string[]) => Promise<InviteReach>;
  creatorName?: (id: string) => string;
  /** The request comes over a network with no HTTPS: no link is made (it would travel in the open). */
  insecure?: (req: IncomingMessage) => boolean;
  /** There is an account to invite people to (the install's owner made theirs). */
  ready?: () => boolean;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  send: SendFn;
  /**
   * The address links begin with, or null when the request came in on an address this Kinbot was not set up on. It is never the
   * request's own `Host` or `X-Forwarded-Proto` unchecked: a link carries a secret, and a forged host would send it elsewhere.
   */
  origin?: (req: IncomingMessage) => string | null | Promise<string | null>;
  /** The organization's rooms and bots by name, for what a role's scope may name (stage 4). */
  named?: (orgId: string) => Promise<{ rooms: RolesView["rooms"]; bots: RolesView["bots"] }>;
  /** Team usage and limits (stage 3). Without it the usage routes answer as if there were none. */
  usage?: {
    spend: OrgSpend;
    /** An organization's name, or null when there is none. */
    orgName: (orgId: string) => string | null;
  };
  /** The organizations' action log (stage 4), for its page. */
  actionLog?: ActionLog;
}) {
  const router = createRouter();

  /** A link is made only for an install with an account, and over HTTPS or on this machine. */
  function linkAllowed(req: IncomingMessage) {
    if (!ready()) throw new PeopleError("needs-account");
    if (insecure(req)) throw new PeopleError("insecure");
  }
  /** What an invite's entry says of it: its role and rooms, never its link. */
  const invited = (invite: InviteRow) => {
    const gives = people.store.inviteGives(invite);
    return gives.roleName === undefined
      ? { role: invite.role, rooms: people.roomNames(invite.rooms) }
      : { role: { name: gives.roleName }, rooms: people.roomNames(gives.rooms) };
  };
  const viewOf = (invite: InviteRow, actor: Actor): InviteView =>
    people.store.inviteView(invite, creatorName(invite.createdBy), actor);
  const linkTo = async (req: IncomingMessage, name: "invite" | "password", secret: string) => {
    const base = await origin(req);
    if (!base) throw new PeopleError("unlisted-address");
    return `${base.replace(/\/+$/, "")}/#${name}=${secret}`;
  };

  type Handler = (ctx: RouteContext & { actor: Actor; org: string; body: Record<string, unknown> }) => Promise<unknown>;
  /** A route: who asks, the organization it is about, the JSON body, and a refusal answered with its code. */
  const route = (handler: Handler) => async (ctx: RouteContext) => {
    try {
      const actor = actorOf(await principal(ctx.req));
      let body: Record<string, unknown> = {};
      if (!["GET", "HEAD"].includes(ctx.req.method ?? "GET")) {
        const empty = ctx.req.headers["content-length"] === undefined || ctx.req.headers["content-length"] === "0";
        if (!empty || ctx.req.headers["transfer-encoding"]) requireJson(ctx.req);
        const read: unknown = await readBody(ctx.req, 8192);
        if (read && typeof read === "object" && !Array.isArray(read)) body = read as Record<string, unknown>;
      }
      // Every rule reads where the rooms and their bots are now.
      await people.refreshRooms();
      return await handler({ ...ctx, actor, org: ctx.match![1]!, body });
    } catch (error) {
      if (!(error instanceof PeopleError)) throw error;
      return send(ctx.res, error.status, { ...peopleRefusal(error.code), ...error.detail }, NO_STORE);
    }
  };

  router.get(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/people$/,
    route(async ({ res, actor, org }) => send(res, 200, { people: people.store.people(actor, org) }, NO_STORE)),
  );

  router.patch(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/people\/([0-9a-f-]{36})$/,
    route(async ({ res, actor, org, match, body }) => {
      const target = asId(match![2]);
      const before = people.store.membership(target, org);
      const after = people.store.changeMember(actor, org, target, {
        role: body.role,
        roleId: body.roleId,
        rooms: body.rooms,
      });
      people.changed(target); // what they have open starts over, and is checked again with the new role
      if (before && (before.roleId ?? before.role) !== (after.roleId ?? after.role))
        note(actor, org, {
          kind: "role.assigned",
          subject: { id: target },
          details: { from: logRole(before), to: logRole(after) },
        });
      else if (before && before.rooms.toSorted().join() !== after.rooms.toSorted().join())
        note(actor, org, {
          kind: "person.rooms",
          subject: { id: target },
          details: { rooms: people.roomNames(after.rooms) },
        });
      const person = people.store.people(actor, org).find((one) => one.id === target) as PersonView;
      return send(res, 200, { person }, NO_STORE);
    }),
  );

  router.delete(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/people\/([0-9a-f-]{36})$/,
    route(async ({ res, actor, org, match }) => {
      const target = asId(match![2]);
      const result = people.remove(actor, org, target);
      const leaving = actor.kind === "person" && actor.personId === target;
      note(actor, org, { kind: leaving ? "person.left" : "person.removed", subject: { id: target } });
      return send(res, 200, { ok: true, left: result.left }, NO_STORE);
    }),
  );

  router.post(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/people\/([0-9a-f-]{36})\/password-link$/,
    route(async ({ req, res, actor, org, match }) => {
      linkAllowed(req);
      const made = people.store.createReset(actor, org, asId(match![2]));
      note(actor, org, { kind: "person.password-link", subject: { id: asId(match![2]) } });
      return send(
        res,
        201,
        { link: await linkTo(req, "password", made.secret), expiresAt: new Date(made.expiresAt).toISOString() },
        NO_STORE,
      );
    }),
  );

  router.post(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/leave$/,
    route(async ({ res, actor, org }) => {
      if (actor.kind === "server-owner") throw new PeopleError("protected");
      const result = people.remove(actor, org, actor.personId);
      note(actor, org, { kind: "person.left", subject: { id: actor.personId } });
      return send(res, 200, { ok: true, left: result.left }, NO_STORE);
    }),
  );

  router.get(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites$/,
    route(async ({ res, actor, org }) =>
      send(res, 200, { invites: people.store.invites(actor, org).map((invite) => viewOf(invite, actor)) }, NO_STORE),
    ),
  );

  router.post(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites$/,
    route(async ({ req, res, actor, org, body }) => {
      linkAllowed(req);
      const made = people.store.createInvite(actor, org, {
        role: body.role,
        roleId: body.roleId,
        rooms: body.rooms,
        validityMs: body.validityMs,
        uses: body.uses,
      });
      note(actor, org, { kind: "invite.created", details: { ...invited(made.invite), uses: made.invite.uses } });
      return send(
        res,
        201,
        { invite: viewOf(made.invite, actor), link: await linkTo(req, "invite", made.secret) },
        NO_STORE,
      );
    }),
  );

  router.delete(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites\/([0-9a-f-]{36})$/,
    route(async ({ res, actor, org, match }) => {
      const id = asId(match![2]);
      const pending = people.store.invites(actor, org).some((one) => one.id === id);
      const invite = people.store.cancelInvite(actor, org, id);
      if (pending) note(actor, org, { kind: "invite.cancelled", details: invited(invite) });
      return send(res, 200, { invite: viewOf(invite, actor) }, NO_STORE);
    }),
  );

  router.post(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites\/([0-9a-f-]{36})\/renew$/,
    route(async ({ req, res, actor, org, match }) => {
      linkAllowed(req);
      const made = people.store.renewInvite(actor, org, asId(match![2]));
      note(actor, org, { kind: "invite.renewed", details: invited(made.invite) });
      return send(
        res,
        200,
        { invite: viewOf(made.invite, actor), link: await linkTo(req, "invite", made.secret) },
        NO_STORE,
      );
    }),
  );

  router.get(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/invite-reach$/,
    route(async ({ res, actor, org, url }) => {
      const mine = people.store.managing(actor, org);
      // Only rooms they could give: what a bot there reaches is not told to someone who doesn't read the room.
      const inOrg = new Set(people.roomIds(org).filter((room) => can(mine, "rooms.read", room)));
      const asked = (url.searchParams.get("rooms") ?? "").split(",").filter(Boolean);
      if (asked.length > 200 || !asked.every((room) => inOrg.has(room))) throw new PeopleError("bad-rooms");
      return send(res, 200, await reach(org, [...new Set(asked)]), NO_STORE);
    }),
  );

  // ---------- roles (stage 4) ----------

  /** The rooms and bots a role of the one asking may name: those they read, talk alone with or manage. */
  async function scopeChoices(org: string, mine: RolesView["mine"]) {
    const all = named ? await named(org) : { rooms: [], bots: [] };
    return {
      rooms: all.rooms.filter((room) => scopeHas(mine.rooms.read, room.id)),
      bots: all.bots.filter((bot) => scopeHas(mine.bots.private, bot.slug) || scopeHas(mine.bots.manage, bot.slug)),
    };
  }

  router.get(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles$/,
    route(async ({ res, actor, org }) => {
      const { roles, mine } = people.store.roles(actor, org);
      return send(res, 200, { roles, mine, ...(await scopeChoices(org, mine)) } satisfies RolesView, NO_STORE);
    }),
  );

  router.post(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles$/,
    route(async ({ res, actor, org, body }) => {
      const made = people.store.createRole(actor, org, body);
      note(actor, org, { kind: "role.created", subject: { id: made.id, name: made.name } });
      return send(res, 201, { role: people.store.roleView(actor, org, made.id) }, NO_STORE);
    }),
  );

  router.patch(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles\/([0-9a-f-]{36})$/,
    route(async ({ res, actor, org, match, body }) => {
      const id = asId(match![2]);
      try {
        const { role, holders } = people.store.updateRole(actor, org, id, body);
        for (const holder of holders) people.changed(holder);
        note(actor, org, { kind: "role.changed", subject: { id, name: role.name } });
      } catch (error) {
        // Someone else saved it first: the answer says who, and what it is now.
        if (error instanceof PeopleError && error.code === "role-changed")
          error.detail = { ...error.detail, role: people.store.roleView(actor, org, id) };
        throw error;
      }
      return send(res, 200, { role: people.store.roleView(actor, org, id) }, NO_STORE);
    }),
  );

  router.delete(
    /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles\/([0-9a-f-]{36})$/,
    route(async ({ res, actor, org, match, body }) => {
      const id = asId(match![2]);
      const gone = people.store.deleteRole(actor, org, id, body.replacement);
      for (const holder of gone.moved) people.changed(holder);
      note(actor, org, {
        kind: "role.deleted",
        subject: { id, name: gone.name },
        details: gone.to ? { replacement: gone.to } : {},
      });
      return send(res, 200, { ok: true, moved: gone.moved.length, invites: gone.invites }, NO_STORE);
    }),
  );

  // ---------- Team usage and limits (stage 3) ----------

  if (usage) {
    const { spend, orgName } = usage;
    const LIMIT_SCOPES: readonly LimitScope[] = ["org", "room", "person"];

    /**
     * (stage 4) What a custom role may limit: rooms it reads, people it could give their role to, the organization only when it
     * reads every room. A built-in role (an admin, the owner) as before: everything.
     */
    const limitsOf = (actor: Actor, org: string, mine: Membership, rooms: readonly { roomId: string }[]) => {
      const sets = can(mine, "org.usageLimits");
      const reads = (id: string) => can(mine, "rooms.read", id);
      return {
        room: (id: string) => sets && reads(id),
        org: sets && (isAll(mine.custom?.rooms.read ?? null) || rooms.every((room) => reads(room.roomId))),
        person: (id: string) => sets && people.store.mayGiveTo(actor, org, id),
      };
    };
    /** The month as the one asking may see it: a custom role, only the rooms it reads by name (org-spend.mts `usageSeenBy`). */
    const monthFor = async (actor: Actor, org: string, mine: Membership, month: string | null) => {
      const view = await spend.view(org, month, ownerOf(actor));
      if (!mine.custom) return view;
      const may = limitsOf(actor, org, mine, view.rooms);
      return usageSeenBy(view, { room: (id) => can(mine, "rooms.read", id), limits: may });
    };

    router.get(
      /^\/api\/organizations\/(org_[a-f0-9]{12})\/usage$/,
      route(async ({ res, actor, org, url }) => {
        const mine = people.store.managing(actor, org, "org.usage");
        return send(res, 200, await monthFor(actor, org, mine, url.searchParams.get("month")), NO_STORE);
      }),
    );

    router.put(
      /^\/api\/organizations\/(org_[a-f0-9]{12})\/usage\/limits$/,
      route(async ({ res, actor, org, body }) => {
        const mine = people.store.managing(actor, org, "org.usageLimits");
        const scope = body.scope as LimitScope;
        const limitUsd = body.limitUsd;
        const id = typeof body.id === "string" ? body.id : undefined;
        if (!LIMIT_SCOPES.includes(scope) || (limitUsd !== null && typeof limitUsd !== "number"))
          throw new PeopleError("bad-limit");
        // The room is the organization's and the person has a row in it: a limit never names anything outside it. The
        // server's owner has no row (their own turns are nobody's here), so no limit names them.
        if (scope === "room" && !(id && people.roomIds(org).includes(id))) throw new PeopleError("bad-limit");
        if (scope === "person" && !(id && people.store.roster(org).some((one) => one.personId === id)))
          throw new PeopleError("bad-limit");
        if (scope === "org" && id !== undefined) throw new PeopleError("bad-limit");
        if (mine.custom) {
          // A room it doesn't read is not there for it; a person or the whole organization beyond it is refused.
          const may = limitsOf(actor, org, mine, (await spend.view(org, null, ownerOf(actor))).rooms);
          if (scope === "room" && !may.room(id!)) throw new PeopleError("bad-limit");
          if (scope === "person" && !may.person(id!)) throw new PeopleError("above-role");
          if (scope === "org" && !may.org) throw new PeopleError("forbidden");
        }
        const input: LimitInput = { scope, ...(id ? { id } : {}), limitUsd };
        let before: number | null;
        try {
          before = await spend.setLimit(org, input);
        } catch (error) {
          if (error instanceof RangeError) throw new PeopleError("bad-limit");
          throw error;
        }
        if (before !== limitUsd)
          note(actor, org, {
            kind: "limit.set",
            subject: id ? { id, ...(scope === "room" ? { name: people.roomNames([id])[0] } : {}) } : null,
            details: { scope, from: before, to: limitUsd },
          });
        return send(res, 200, await monthFor(actor, org, mine, null), NO_STORE);
      }),
    );

    // The signed-in person's own use: theirs alone, by what the session says, never by an id in the request.
    router.get("/api/account/usage", async ({ req, res }) => {
      try {
        const who = await principal(req);
        if (who.kind === "anonymous") throw new PeopleError("signed-out");
        if (who.kind === "bot") throw new PeopleError("forbidden");
        // The server's owner has no organization limit; their own limits are the bot caps (Settings › Usage and limits).
        const orgs =
          who.kind === "person"
            ? who.memberships.flatMap(({ orgId }) => {
                const name = orgName(orgId);
                return name === null ? [] : [{ orgId, name }];
              })
            : [];
        return send(res, 200, await spend.ownView(who.personId, orgs), NO_STORE);
      } catch (error) {
        if (!(error instanceof PeopleError)) throw error;
        return send(res, error.status, peopleRefusal(error.code), NO_STORE);
      }
    });
  }

  // ---------- the action log (stage 4) ----------

  if (actionLog)
    router.get(
      /^\/api\/organizations\/(org_[a-f0-9]{12})\/log$/,
      route(async ({ res, actor, org, url }) => {
        // Someone with no role here (or an organization that isn't there) is told nothing exists; a role without `org.log` is
        // told no. The gatekeeper has refused both with a 404 before this.
        const mine = people.store.managing(actor, org, "org.log");
        const filters = logFilters(url.searchParams);
        if (!filters)
          return send(res, 400, { error: "That filter isn't one the log has.", code: "bad-filter" }, NO_STORE);
        const display = (await usage?.spend.display(actor.kind === "server-owner")) ?? null;
        const page = actionLog.page(org, filters);
        // A role that doesn't read every room is told of the others only that there was one.
        if (!isAll(effectivePermissions(mine).rooms.read)) {
          const reads = (room: string) => can(mine, "rooms.read", room);
          const names = new Set(people.roomNames(people.roomIds(org).filter(reads)));
          page.entries = page.entries.map((entry) => withoutRooms(entry, { reads, names }));
        }
        // Nor of a bot it can't talk alone with or manage, nor of what is in a Vault it doesn't open.
        const held = effectivePermissions(mine);
        if (!isAll(held.bots.private) && !isAll(held.bots.manage)) {
          const reaches = (slug: string) => can(mine, "bots.private", slug) || can(mine, "bots.manage", slug);
          const names = new Set((await scopeChoices(org, held)).bots.map((bot) => bot.name));
          page.entries = page.entries.map((entry) => withoutBots(entry, { reaches, names }));
        }
        if (!held.org.vault) page.entries = page.entries.map(withoutVault);
        return send(res, 200, { ...page, display }, NO_STORE);
      }),
    );

  return { handle: router.handle };
}

/** `?person=&kind=&from=&to=&cursor=`, or null when one of them isn't a filter. An empty one is no filter. */
export function logFilters(query: URLSearchParams) {
  const person = query.get("person") || null;
  const category = query.get("kind") || null;
  const cursor = query.get("cursor") || null;
  const time = (name: string) => {
    const value = query.get(name);
    return value ? Date.parse(value) : null;
  };
  const from = time("from");
  const to = time("to");
  if (person && !/^[\w-]{1,100}$/.test(person)) return null;
  if (category && !isLogCategory(category)) return null;
  if (cursor && !/^\d{1,15}$/.test(cursor)) return null;
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return {
    person,
    category: category && isLogCategory(category) ? category : null,
    cursor: cursor ? Number(cursor) : null,
    from,
    to,
  };
}

/** Without a configured way in (tests, a bare install), links point at this computer only. */
function defaultOrigin(): string | null {
  return null;
}
