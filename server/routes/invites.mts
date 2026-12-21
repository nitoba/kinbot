// What a person does with an invite link (organizations stage 2), before they have an account or any role. Both routes are
// guarded by the invite's secret and by nothing else, so they answer as little as they can: the page only learns what the
// person needs to decide, and an unknown secret counts as a try (too many and that client waits).
//   GET  /api/invites/info     header `x-kinbot-invite: <secret>` -> InviteInfo. Never the secret in a path or a query: logs keep those.
//   POST /api/invites/accept   { secret, name, email, password, password2, color?, remember? }  a new account
//                              { secret, email, password, remember? }                           an account that exists
//                              { secret, current: true }                                        the account this browser is in
//                              -> { signedIn, needs, organization, role, rooms, created }; the browser is signed in.
// An invite that ran out says so (`invite-expired`, `invite-used-up`, `invite-cancelled`), apart from one that never was
// (`invite-not-found`); `already-member` and `signed-in-as-someone-else` are told only to someone who proved who they are.
import type { IncomingMessage } from "node:http";
import {
  INVITE_HEADER,
  MIN_PASSWORD,
  type InviteInfo,
  type InviteReach,
  type PeopleErrorCode,
} from "../../shared/people.mts";
import type { Account } from "../account.mts";
import { actorRef, logEvent } from "../action-log.mts";
import type { People } from "../people.mts";
import { PeopleError, type Accepted } from "../people-store.mts";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";
import { peopleRefusal } from "./people.mts";
import { Refusal, type createAccountRoutes } from "./account.mts";

const NO_STORE = { "cache-control": "no-store" };
const REFUSED: Record<string, PeopleErrorCode> = {
  expired: "invite-expired",
  "used-up": "invite-used-up",
  cancelled: "invite-cancelled",
};

type Shared = NonNullable<ReturnType<typeof createAccountRoutes>>["shared"];

export function createInviteRoutes({
  account,
  people,
  shared,
  organization,
  reach,
  readBody,
  requireJson,
  send,
}: {
  account: Account;
  people: People;
  shared: Shared;
  /** The organization's name, colour and logo for the page of the link; null when it is gone. */
  organization: (orgId: string) => Promise<{ name: string; color: string; logo: string | null } | null>;
  reach: (orgId: string, rooms: string[]) => Promise<InviteReach>;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  send: SendFn;
}) {
  const { store } = account;
  const {
    tried,
    enter,
    inviteAttempts,
    reservedName,
    refuse,
    cleanName,
    cleanEmail,
    cleanPassword,
    cleanColor,
    typed,
  } = shared;
  const router = createRouter();

  /** The log's entry of a link used: who came in, as what. */
  const joined = (accepted: Accepted) => {
    const custom = people.store.roleNameOf(accepted.orgId, accepted.roleId);
    logEvent({
      orgId: accepted.orgId,
      actor: actorRef({ kind: "person", personId: accepted.personId }),
      kind: "invite.accepted",
      details: {
        role: custom === null ? accepted.role : { name: custom },
        rooms: people.roomNames(accepted.rooms),
      },
    });
    return accepted;
  };

  const peopleRefuse = (res: RouteContext["res"], code: PeopleErrorCode) =>
    send(res, new PeopleError(code).status, peopleRefusal(code), NO_STORE);

  /** The invite a secret opens, while it works. Unknown secrets count as tries; the others say why not. */
  function open(req: IncomingMessage, secret: unknown) {
    const wait = inviteAttempts.waitMs(req, null);
    if (wait) throw new Refusal("wait", { retryAfterMs: wait });
    const found = people.store.inviteBySecret(secret);
    if (!found) {
      inviteAttempts.begin(req, null); // counted, and never taken back
      throw new PeopleError("invite-not-found");
    }
    if (found.state !== "pending") throw new PeopleError(REFUSED[found.state]!);
    return found;
  }

  const guard =
    (handler: (ctx: RouteContext & { body: Record<string, unknown> }) => Promise<unknown>) =>
    async (ctx: RouteContext) => {
      try {
        if (account.status() !== "ready") return peopleRefuse(ctx.res, "unavailable");
        let body: Record<string, unknown> = {};
        if (!["GET", "HEAD"].includes(ctx.req.method ?? "GET")) {
          requireJson(ctx.req);
          const read: unknown = await readBody(ctx.req, 8192);
          if (read && typeof read === "object" && !Array.isArray(read)) body = read as Record<string, unknown>;
        }
        return await handler({ ...ctx, body });
      } catch (error) {
        if (error instanceof PeopleError) return peopleRefuse(ctx.res, error.code);
        if (error instanceof Refusal) {
          // The account's words for what the sign-in refuses; the rest are the people's.
          if (error.code === "wait" || error.code === "wrong") return refuse(ctx.res, error);
          return peopleRefuse(ctx.res, error.code as PeopleErrorCode);
        }
        throw error;
      }
    };

  router.get(
    "/api/invites/info",
    guard(async ({ req, res }) => {
      const header = req.headers[INVITE_HEADER];
      const { invite, inviter } = open(req, Array.isArray(header) ? header[0] : header);
      const card = await organization(invite.orgId);
      if (!card) throw new PeopleError("invite-not-found");
      await people.refreshRooms();
      // An admin's link opens every room of the organization; a custom role's, those it reads.
      const { rooms, ...gives } = people.store.inviteGives(invite);
      const info: InviteInfo = {
        organization: card,
        invitedBy: inviter,
        role: invite.role,
        ...gives,
        reach: await reach(invite.orgId, rooms),
        expiresAt: new Date(invite.expiresAt).toISOString(),
        usesLeft: Math.max(0, invite.uses - invite.used),
        signedInAs: ((who) => (who ? { name: who.user.name } : null))(account.signedIn(req)),
      };
      return send(res, 200, info, NO_STORE);
    }),
  );

  router.post(
    "/api/invites/accept",
    guard(async ({ req, res, body }) => {
      const secret = typed(body.secret);
      open(req, secret);
      await people.refreshRooms();
      const here = account.signedIn(req);

      // The account this browser is in.
      if (body.current === true) {
        if (!here) throw new PeopleError("signed-out");
        const accepted = joined(people.store.accept(secret, { personId: here.user.id }));
        return send(res, 200, answer(accepted, true), NO_STORE);
      }

      const auth = await account.auth();
      const remember = body.remember !== false;
      // A new account.
      if (body.name !== undefined) {
        if (here) throw new PeopleError("signed-in-as-someone-else");
        const name = asPeople(() => cleanName(body.name), "name");
        if (reservedName(name)) throw new PeopleError("name-reserved");
        const email = asPeople(() => cleanEmail(body.email), "email");
        const password = asPeople(() => cleanPassword(body.password), "password");
        if (typed(body.password2) !== typed(body.password)) throw new PeopleError("password-mismatch");
        if (password.length < MIN_PASSWORD) throw new PeopleError("password");
        const color =
          body.color === undefined || body.color === null ? null : asPeople(() => cleanColor(body.color), "name");
        // An e-mail that has an account counts as a try, before any hashing: a link is no way to test e-mails at will.
        const attempt = inviteAttempts.begin(req, null);
        if (store.userByEmail(email)) throw new PeopleError("email-taken");
        attempt.undo();
        const passwordHash = await auth.hash(password);
        const accepted = joined(people.store.accept(secret, { account: { name, email, color, passwordHash } }));
        const reply = await auth.signIn({ email, password, remember, jar: {} });
        return enter(req, res, reply, remember, 201, answer(accepted, true));
      }

      // An account that exists: its password is checked as a sign-in is, and says nothing of which half was wrong.
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
      if (here && here.user.email !== email) throw new PeopleError("signed-in-as-someone-else");
      const password = typed(body.password);
      const reply = await tried(
        req,
        async () => {
          const result = await auth.signIn({ email, password, remember, jar: account.jar(req) });
          return result.result === "wrong" ? null : result;
        },
        (result) => result.result !== "in",
      );
      if (reply.result !== "in") throw new PeopleError("sign-in-first");
      const user = store.userByEmail(email);
      if (!user) throw new PeopleError("wrong");
      const accepted = joined(people.store.accept(secret, { personId: user.id }));
      return enter(req, res, reply, remember, 200, answer(accepted, true));
    }),
  );

  return { handle: router.handle };
}

/** What the browser is told once it is in: where, as what. */
const answer = (accepted: { orgId: string; role: string; rooms: string[]; created: boolean }, signedIn: boolean) => ({
  signedIn,
  needs: null,
  organization: accepted.orgId,
  role: accepted.role,
  rooms: accepted.rooms,
  created: accepted.created,
});

/** A check of the account's (a name, an e-mail, a password) that refuses with the people's code instead. */
function asPeople<T>(check: () => T, code: PeopleErrorCode): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof Refusal) throw new PeopleError(code);
    throw error;
  }
}
