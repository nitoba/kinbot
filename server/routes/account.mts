// The accounts (issue #240; people came with organizations stage 2). What each route takes and answers is in
// docs/internals.md, "The owner's account"; the types, in shared/account.mts. Every refusal is { error, code } with a code of
// AccountErrorCode. The first account is the server's owner; the others are people who came by an invite (routes/people.mts),
// and sign in, out, and look after their own password, two steps and devices by the same routes. Each one answers only for
// the session that asks: nobody reaches another account's devices or password. The access keys are the owner's alone.
//   GET    /api/account                     AccountState; no sign-in
//   POST   /api/account                     { token | appPassword?, name, email, password?, color?, remember? }: the first access
//   POST   /api/account/link                { kind: "setup" | "password", token } -> { valid }
//   POST   /api/account/sign-in             { email?, password, remember? } -> { signedIn, needs }
//   POST   /api/account/code                { code, backup?, trust? } -> { signedIn }
//   POST   /api/account/sign-out
//   POST   /api/account/password/reset      { token, password }: a `kinbot password` link, or a person's, from an admin
// Signed in with an account:
//   GET    /api/account/me                  AccountDetails
//   PATCH  /api/account/me                  { name?, color?, email?, password? }: the e-mail asks for the password
//   PUT    /api/account/password            { password, next, signOutOthers? }
//   POST   /api/account/sign-out-others
//   DELETE /api/account/devices/<id>
//   POST   /api/account/two-steps           { password } -> TwoStepsSetup
//   POST   /api/account/two-steps/confirm   { code }
//   POST   /api/account/two-steps/codes     { password } -> { backupCodes }
//   DELETE /api/account/two-steps           { password }
// Access keys for the owner's programs (server/access-keys.mts); signed in, or on an install with no account whoever is in:
//   GET    /api/account/keys                { keys: AccessKey[] }
//   POST   /api/account/keys                { name, room | rooms: "all", password? } -> { key, keys }: the key is shown this once
//   DELETE /api/account/keys/<id>           { keys }
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAvatarColor } from "../../shared/avatar-color.mts";
import {
  MAX_ACCOUNT_NAME,
  MAX_ACCOUNT_PASSWORD,
  MIN_ACCOUNT_PASSWORD,
  type AccountDetails,
  type AccountErrorCode,
  type AccountState,
} from "../../shared/account.mts";
import { MAX_KEY_NAME } from "../../shared/access-keys.mts";
import { AccessKeyError, addKey, keyName, keysToConfirm, listKeys } from "../access-keys.mts";
import type { Account } from "../account.mts";
import { describeAgent, type Device, type LiveSession, type User } from "../account-store.mts";
import type { SignInResult } from "../account-auth.mts";
import { createAttempts } from "../attempts.mts";
import type { People } from "../people.mts";
import { loopbackPeer } from "../local-names.mts";
import { PAGE_KEY_HEADER } from "../page-key.mts";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";

// What better-auth accepts as an e-mail when signing in (zod's own pattern): anything else could never get back in.
const EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
// A known device waits only for its own mistakes, and briefly: nobody else can keep the owner out of it.
const KNOWN_DEVICE = { max: 10, windowMs: 60_000 };
const NO_STORE = { "cache-control": "no-store" };

const MESSAGES: Record<AccountErrorCode, string> = {
  wrong: "That isn't right. Check it and try again.",
  wait: "Too many tries. Wait a little and try again.",
  "bad-link": "This link expired or was already used.",
  exists: "This Kinbot already has an account.",
  "not-set-up": "This Kinbot isn't set up yet.",
  "no-account": "This Kinbot has no account yet.",
  "signed-out": "Sign in first.",
  "code-expired": "The sign-in took too long. Start again.",
  name: `Write your name, up to ${MAX_ACCOUNT_NAME} characters.`,
  email: "Write a valid e-mail.",
  password: `The password needs ${MIN_ACCOUNT_PASSWORD} to ${MAX_ACCOUNT_PASSWORD} characters.`,
  color: "Pick one of the colours.",
  "two-steps-on": "Two steps are already on.",
  "two-steps-off": "Two steps are off.",
  "account-unreadable": "Kinbot can't read its account.",
  "localhost-taken":
    "Another program is using this port of localhost. Open Kinbot at 127.0.0.1, with the same port, to sign in.",
  "key-name": `Name the key, up to ${MAX_KEY_NAME} characters.`,
  "key-taken": "There is already a key with that name.",
  "key-room": "That room doesn't exist.",
  "keys-found": "There are access keys already. Confirm that they stay.",
  "needs-account": "Create your account before opening Kinbot to the internet.",
  "email-taken": "There is an account with that e-mail already.",
  "name-reserved": "That is the server owner's name. Pick another one.",
  forbidden: "Only the server's owner can do this.",
};
const STATUS: Partial<Record<AccountErrorCode, number>> = {
  wrong: 401,
  wait: 429,
  "signed-out": 401,
  "not-set-up": 401,
  "code-expired": 401,
  exists: 409,
  "no-account": 409,
  "two-steps-on": 409,
  "two-steps-off": 409,
  "localhost-taken": 409,
  "needs-account": 409,
  "key-taken": 409,
  "email-taken": 409,
  "name-reserved": 409,
  forbidden: 403,
  "keys-found": 409,
  "account-unreadable": 503,
};
export const accountRefusal = (code: AccountErrorCode) => ({ error: MESSAGES[code], code });

export class Refusal extends Error {
  code: AccountErrorCode;
  extra: object;
  constructor(code: AccountErrorCode, extra: object = {}) {
    super(code);
    this.code = code;
    this.extra = extra;
  }
}

const cleanName = (value: unknown) => {
  // It is shown in many places, bots' instructions included: one line, no control or direction characters.
  const name =
    typeof value === "string"
      ? value
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (!name || name.length > MAX_ACCOUNT_NAME) throw new Refusal("name");
  return name;
};
const cleanEmail = (value: unknown) => {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) throw new Refusal("email");
  return email;
};
const cleanPassword = (value: unknown) => {
  if (typeof value !== "string" || value.length < MIN_ACCOUNT_PASSWORD || value.length > MAX_ACCOUNT_PASSWORD)
    throw new Refusal("password");
  return value;
};
const cleanColor = (value: unknown) => {
  if (!isAvatarColor(value)) throw new Refusal("color");
  return value;
};
/** What was typed as a password or a code, long or not, but never long enough to cost anything. */
const typed = (value: unknown) => (typeof value === "string" ? value.slice(0, 1024) : "");

const deviceKey = (device: Device | null) => device && `device:${device.id}`;
const limitOf = (device: Device | null) => (device ? KNOWN_DEVICE : {});

// A password that still needs its code doesn't clear the tries: someone who has it could guess codes without end.
const unfinished = (reply: SignInResult) => reply.result !== "in";

export function createAccountRoutes({
  account,
  signedInBefore,
  appPasswordSet,
  appPasswordMatches,
  onCreated,
  onName = () => {},
  people,
  isolated = () => false,
  removeKey = (id) => account.store.removeAccessKey(id),
  roomName = async () => null,
  readBody,
  requireJson,
  send,
  isHttps,
  now = Date.now,
}: {
  account: Account;
  /** The rule from before accounts: whether this request is in. Only an install with no account asks. */
  signedInBefore: (req: IncomingMessage) => Promise<boolean>;
  appPasswordSet: () => Promise<boolean>;
  appPasswordMatches: (password: string) => Promise<boolean>;
  /** The account was just made: the old ways in are closed here. */
  onCreated: () => Promise<void>;
  onName?: (name: string) => void;
  /** The people's tables: a person's password link is spent here. */
  people?: Pick<People, "store" | "refreshRooms">;
  isolated?: () => boolean;
  /** Takes an access key away, and what it has open with it. */
  removeKey?: (id: string) => boolean;
  roomName?: (id: string) => Promise<string | null>;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  send: SendFn;
  isHttps: (req: IncomingMessage) => boolean;
  now?: () => number;
}) {
  const { store, cookies } = account;
  const attempts = createAttempts({ isolated, now });
  /** Wrong invite secrets and e-mails tried on an invite: per address only, never the sign-in's shared cap. */
  const inviteAttempts = createAttempts({ isolated, now, shared: false });
  const router = createRouter();
  /** Whether a person's password link still opens: what its maker may do is read against the rooms and bots there are now. */
  async function personsLink(token: unknown): Promise<boolean> {
    await people?.refreshRooms();
    return people?.store.resetValid(token) === true;
  }

  /** Runs a check of something secret. A wrong one counts, and too many wait. `halfway`: right, with more to come. */
  async function tried<T>(
    req: IncomingMessage,
    check: () => Promise<T | null>,
    halfway: (result: T) => boolean = () => false,
  ): Promise<T> {
    const device = account.device(req);
    const wait = attempts.waitMs(req, deviceKey(device), limitOf(device));
    if (wait) throw new Refusal("wait", { retryAfterMs: wait });
    const attempt = attempts.begin(req, deviceKey(device), limitOf(device));
    const result = await check();
    if (result === null) {
      console.warn(
        `[account] a wrong password or code from ${attempts.clientIp(req)}${device ? " (known device)" : ""}`,
      );
      throw new Refusal("wrong", { retryAfterMs: attempts.waitMs(req, deviceKey(device), limitOf(device)) });
    }
    if (halfway(result)) attempt.undo();
    else attempt.worked();
    return result;
  }

  /** The server owner's name, whatever its case: a person who takes it could pass for them. */
  const reservedName = (name: string) => {
    const owner = store.owner();
    return owner !== null && owner.name.toLocaleLowerCase() === name.toLocaleLowerCase();
  };

  /** Checks the password of the account that is signed in; a wrong one counts as a try. */
  const ownPassword = async (req: IncomingMessage, who: Who, password: unknown) => {
    const given = typed(password);
    const auth = await account.auth();
    await tried(req, async () => ((await auth.verify(who.user.passwordHash, given)) ? true : null));
    return given;
  };

  /** A signed-in account: the session, the account it is for and whether it is the server owner's. */
  type Who = { session: LiveSession; user: User; serverOwner: boolean };
  function signedIn(req: IncomingMessage): Who {
    if (account.status() !== "ready") throw new Refusal(account.status() === "setup" ? "not-set-up" : "no-account");
    const found = account.signedIn(req);
    if (!found) throw new Refusal("signed-out");
    return found;
  }

  /** The answer to a right password (and code): the session goes on this device. */
  function enter(
    req: IncomingMessage,
    res: ServerResponse,
    reply: SignInResult,
    remember: boolean,
    status = 200,
    extra: object = {},
  ) {
    const bound = store.bindSession({
      token: reply.token!,
      known: account.device(req),
      remember,
      userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
      address: attempts.clientIp(req).slice(0, 100),
      trustId: reply.trustId,
    });
    if (!bound) throw new Refusal("code-expired");
    // "Not you?": whoever this browser was signed in as before is signed out of it now, push and open pages included.
    account.ended(bound.ended);
    return send(
      res,
      status,
      { signedIn: true, needs: null, ...extra },
      {
        ...NO_STORE,
        // (#245) The page keeps it, and sends it with the cookie: a cookie copied by a page on another port isn't enough.
        [PAGE_KEY_HEADER]: account.issueKey(bound.sessionId),
        "set-cookie": [
          cookies.session(req, reply.token!, remember),
          ...(remember ? cookies.stay(req) : []),
          ...(bound.deviceToken ? [cookies.device(req, bound.deviceToken)] : []),
          ...cookies.passOn(req, reply.cookies),
        ],
      },
    );
  }

  async function state(req: IncomingMessage): Promise<AccountState> {
    const status = account.status();
    const device = account.device(req);
    const found = account.signedIn(req);
    const person = found && account.personOf(found.user, found.serverOwner ? "owner" : "person");
    const knownUser = device && store.user(device.userId);
    const canCreate = status === "none" && (await signedInBefore(req));
    return {
      status,
      signedIn: person !== null,
      needs: person
        ? null
        : status === "setup"
          ? "setup"
          : status === "ready"
            ? account.codePending(req)
              ? "code"
              : device
                ? "password"
                : "sign-in"
            : null,
      known: knownUser ? { name: knownUser.name, color: knownUser.color } : null,
      person,
      canCreate,
      appPassword: status === "none" && (await appPasswordSet()),
      insecure: !isHttps(req) && !loopbackPeer(req.socket.remoteAddress),
      retryAfterMs: attempts.waitMs(req, deviceKey(device), limitOf(device)),
    };
  }

  /** A refusal, answered with its code and what it adds (how long to wait). */
  function refuse(res: ServerResponse, error: Refusal) {
    const wait = (error.extra as { retryAfterMs?: number }).retryAfterMs;
    return send(
      res,
      STATUS[error.code] ?? 400,
      { ...accountRefusal(error.code), ...error.extra },
      { ...NO_STORE, ...(error.code === "wait" && wait ? { "retry-after": String(Math.ceil(wait / 1000)) } : {}) },
    );
  }

  type Handler = (ctx: RouteContext & { body: Record<string, unknown> }) => Promise<unknown>;
  /** One route: its JSON body read, and a refusal answered with its code. */
  const route = (handler: Handler) => async (ctx: RouteContext) => {
    try {
      let body: Record<string, unknown> = {};
      if (!["GET", "HEAD"].includes(ctx.req.method ?? "GET")) {
        // A page of another site can't send JSON without asking first, and a request with no body has nothing to declare.
        const empty = ctx.req.headers["content-length"] === undefined || ctx.req.headers["content-length"] === "0";
        if (!empty || ctx.req.headers["transfer-encoding"]) requireJson(ctx.req);
        const read: unknown = await readBody(ctx.req, 8192);
        if (read && typeof read === "object" && !Array.isArray(read)) body = read as Record<string, unknown>;
      }
      return await handler({ ...ctx, body });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refuse(ctx.res, error);
    }
  };

  router.get(
    "/api/account",
    route(async ({ req, res }) => {
      const session = account.live(req);
      const token = session?.token;
      // The cookie starts over with the session it names.
      const fresh = token && session.device.remember ? { "set-cookie": cookies.session(req, token, true) } : {};
      return send(res, 200, await state(req), { ...NO_STORE, ...fresh });
    }),
  );

  router.post(
    "/api/account/link",
    route(async ({ res, body }) => {
      const kind = body.kind === "password" ? "password" : "setup";
      const valid = store.linkValid(kind, body.token) || (kind === "password" && (await personsLink(body.token)));
      return send(res, 200, { valid }, NO_STORE);
    }),
  );

  router.post(
    "/api/account",
    route(async ({ req, res, body }) => {
      if (account.status() === "ready") throw new Refusal("exists");
      const byLink = body.token !== undefined;
      if (byLink) {
        if (!store.linkValid("setup", body.token)) throw new Refusal("bad-link");
      } else {
        if (account.status() === "setup") throw new Refusal("not-set-up");
        if (!(await signedInBefore(req))) throw new Refusal("signed-out");
        // Whoever has today's password confirms it, so a session left open isn't enough to take Kinbot over.
        if (await appPasswordSet()) {
          const given = typed(body.appPassword);
          await tried(req, async () => ((await appPasswordMatches(given)) ? true : null));
        }
      }
      const name = cleanName(body.name);
      const email = cleanEmail(body.email);
      const color = body.color === undefined || body.color === null ? null : cleanColor(body.color);
      // Today's password becomes the account's unless another was picked.
      const password = cleanPassword(body.password ?? (byLink ? undefined : body.appPassword));
      // The keys outlive whoever made them, so the owner says yes to each.
      const keys = keysToConfirm(store, body.keys);
      if (keys)
        throw new Refusal("keys-found", {
          keys: await Promise.all(
            keys.map(async (key) => ({
              ...key,
              roomName: key.scope && "room" in key.scope ? await roomName(key.scope.room) : null,
            })),
          ),
        });
      const auth = await account.auth();
      const passwordHash = await auth.hash(password);
      const made = store.createOwner({ name, email, color, passwordHash }, byLink ? { link: body.token } : {});
      if (made !== "created") throw new Refusal(made);
      account.closeBefore();
      await onCreated();
      onName(name);
      const remember = body.remember !== false;
      const reply = await auth.signIn({ email, password, remember, jar: {} });
      return enter(req, res, reply, remember, 201);
    }),
  );

  const signIn = route(async ({ req, res, body }) => {
    if (account.status() !== "ready") throw new Refusal(account.status() === "setup" ? "not-set-up" : "no-account");
    const auth = await account.auth();
    const device = account.device(req);
    const remember = body.remember === true;
    // A known device says only the password; one that isn't known and gives no e-mail is as wrong as any other.
    const email =
      typeof body.email === "string" && body.email.trim()
        ? body.email.trim().toLowerCase().slice(0, 254)
        : device
          ? (store.user(device.userId)?.email ?? "nobody@kinbot.invalid")
          : "nobody@kinbot.invalid";
    const given = typed(body.password);
    const password = given.length > MAX_ACCOUNT_PASSWORD ? "" : given; // too long is wrong, and takes as long to say
    const reply = await tried(
      req,
      async () => {
        const result = await auth.signIn({ email, password, remember, jar: account.jar(req) });
        return result.result === "wrong" ? null : result;
      },
      unfinished,
    );
    if (reply.result === "in") return enter(req, res, reply, remember);
    return send(
      res,
      200,
      { signedIn: false, needs: "code" },
      { ...NO_STORE, "set-cookie": [...(remember ? cookies.stay(req) : []), ...cookies.passOn(req, reply.cookies)] },
    );
  });
  router.post("/api/account/sign-in", signIn);
  router.post("/api/login", signIn); // the app's page from before accounts, until it has one of its own

  router.post(
    "/api/account/code",
    route(async ({ req, res, body }) => {
      if (account.status() !== "ready") throw new Refusal("no-account");
      if (!account.codePending(req)) throw new Refusal("code-expired");
      const auth = await account.auth();
      const jar = account.jar(req);
      const code = typed(body.code).trim();
      const reply = await tried(
        req,
        async () => {
          const result = await auth.code({
            code: body.backup === true ? code : code.replace(/\D/g, ""),
            backup: body.backup === true,
            trust: body.trust === true,
            jar,
          });
          return result.result === "wrong" ? null : result;
        },
        unfinished,
      );
      if (reply.result === "late") throw new Refusal("code-expired");
      if (reply.result === "locked")
        throw new Refusal("wait", {
          retryAfterMs: Math.max(1000, store.codesLockedUntil(account.codePendingFor(req) ?? "") - now()),
        });
      // The password step said whether to stay signed in; better-auth kept it in its own cookie.
      const remember = !account.forgets(req);
      return enter(req, res, reply, remember);
    }),
  );

  const signOut = route(async ({ req, res }) => {
    const session = account.live(req);
    if (session) account.ended(store.signOut(session.device));
    return send(res, 200, { ok: true }, { ...NO_STORE, "set-cookie": cookies.endSession(req) });
  });
  router.post("/api/account/sign-out", signOut);
  router.any("/api/logout", signOut); // what the app calls today, with a GET

  router.post(
    "/api/account/password/reset",
    route(async ({ req, res, body }) => {
      const owners = store.linkValid("password", body.token);
      // A person's link, from an admin of their organization (routes/people.mts): another secret, spent the same way.
      const persons = !owners && (await personsLink(body.token));
      if (!owners && !persons) throw new Refusal("bad-link");
      const password = cleanPassword(body.password);
      const hash = await (await account.auth()).hash(password);
      const ended = owners ? store.resetPassword(body.token, hash) : people!.store.useReset(body.token, hash);
      if (ended === "bad-link") throw new Refusal("bad-link");
      account.ended(ended);
      // The owner's link comes from the terminal: the browser they reset from may sign in at once. A person's link, from
      // an admin, changes nobody's tries.
      if (owners) attempts.forget(req, deviceKey(account.device(req)));
      return send(res, 200, { ok: true }, NO_STORE);
    }),
  );

  // ---------- signed in ----------

  async function details({ session, user, serverOwner }: Who): Promise<AccountDetails> {
    const auth = user.twoSteps ? await account.auth() : null;
    return {
      person: account.personOf(user, serverOwner ? "owner" : "person"),
      createdAt: user.createdAt,
      passwordChangedAt: user.passwordChangedAt,
      twoSteps: { on: user.twoSteps, backupCodesLeft: auth ? await auth.backupCodesLeft(user.id) : 0 },
      devices: store.devices(user.id).map((device) => ({
        id: device.id,
        current: device.id === session.device.id,
        signedIn: device.live,
        ...describeAgent(device.userAgent),
        address: device.address,
        createdAt: new Date(device.createdAt).toISOString(),
        lastSeenAt: new Date(device.seenAt).toISOString(),
      })),
    };
  }

  router.get(
    "/api/account/me",
    route(async ({ req, res }) => send(res, 200, await details(signedIn(req)), NO_STORE)),
  );

  router.patch(
    "/api/account/me",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      const patch = {
        ...(body.name !== undefined ? { name: cleanName(body.name) } : {}),
        ...(body.color !== undefined ? { color: cleanColor(body.color) } : {}),
        ...(body.email !== undefined ? { email: cleanEmail(body.email) } : {}),
      };
      if (patch.name !== undefined && patch.name !== who.user.name && !who.serverOwner && reservedName(patch.name))
        throw new Refusal("name-reserved");
      if (patch.email !== undefined && patch.email !== who.user.email) {
        const taken = store.userByEmail(patch.email);
        if (taken && taken.id !== who.user.id) throw new Refusal("email-taken");
        await ownPassword(req, who, body.password);
      }
      store.updateUser(who.user.id, patch);
      // The name goes into the bots' instructions as their owner's: only the server's owner's does.
      if (patch.name !== undefined && who.serverOwner) onName(patch.name);
      return send(res, 200, await details({ ...who, user: store.user(who.user.id)! }), NO_STORE);
    }),
  );

  router.put(
    "/api/account/password",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      const next = cleanPassword(body.next);
      await ownPassword(req, who, body.password);
      const hash = await (await account.auth()).hash(next);
      account.ended(
        store.setPassword(who.user.id, hash, { endOthers: body.signOutOthers === true, keep: who.session.device.id }),
      );
      return send(res, 200, { ok: true }, NO_STORE);
    }),
  );

  router.post(
    "/api/account/sign-out-others",
    route(async ({ req, res }) => {
      const who = signedIn(req);
      account.ended(store.endOthers(who.user.id, who.session.device.id));
      return send(res, 200, await details(who), NO_STORE);
    }),
  );

  router.delete(
    /^\/api\/account\/devices\/([0-9a-f-]{36})$/,
    route(async ({ req, res, match }) => {
      const who = signedIn(req);
      // Only one of the asker's own: another account's device is as good as none.
      if (!store.devices(who.user.id).some((device) => device.id === match![1]))
        return send(res, 404, { error: "not found" }, NO_STORE);
      account.ended(store.endDevice(match![1]));
      if (match![1] === who.session.device.id)
        return send(res, 200, { ok: true }, { ...NO_STORE, "set-cookie": cookies.endSession(req) });
      return send(res, 200, await details(who), NO_STORE);
    }),
  );

  router.post(
    "/api/account/two-steps",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      const password = await ownPassword(req, who, body.password);
      const setup = await (await account.auth()).beginTwoSteps(who.session.token, password);
      if (setup === "on") throw new Refusal("two-steps-on");
      return send(res, 200, setup, NO_STORE);
    }),
  );

  /** better-auth gives a session that turned two steps on or off a new token. */
  const moved = (req: IncomingMessage, { session }: Who, token: string) => {
    store.moveSession(session.device.id, token);
    return { ...NO_STORE, "set-cookie": cookies.session(req, token, session.device.remember) };
  };

  router.post(
    "/api/account/two-steps/confirm",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      if (who.user.twoSteps) throw new Refusal("two-steps-on");
      const code = typed(body.code).replace(/\D/g, "");
      const auth = await account.auth();
      const token = await tried(req, () => auth.confirmTwoSteps(who.session.token, code));
      return send(res, 200, { ok: true }, moved(req, who, token));
    }),
  );

  router.post(
    "/api/account/two-steps/codes",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      if (!who.user.twoSteps) throw new Refusal("two-steps-off");
      const password = await ownPassword(req, who, body.password);
      const backupCodes = await (await account.auth()).newBackupCodes(who.session.token, password);
      if (!backupCodes) throw new Refusal("signed-out");
      return send(res, 200, { backupCodes }, NO_STORE);
    }),
  );

  router.delete(
    "/api/account/two-steps",
    route(async ({ req, res, body }) => {
      const who = signedIn(req);
      if (!who.user.twoSteps) throw new Refusal("two-steps-off");
      const password = await ownPassword(req, who, body.password);
      const token = await (await account.auth()).disableTwoSteps(who.session.token, password);
      if (!token) throw new Refusal("signed-out");
      store.forgetTrust(who.user.id);
      return send(res, 200, { ok: true }, moved(req, who, token));
    }),
  );

  // ---------- access keys ----------

  /** Whoever may make and remove keys: the owner signed in, or before there is an account, whoever this install lets in. */
  async function keysOwner(req: IncomingMessage) {
    // A person who came by an invite has no keys to make: they are for the owner's own programs.
    if (account.status() !== "none") {
      if (!signedIn(req).serverOwner) throw new Refusal("forbidden");
    } else if (!(await signedInBefore(req))) throw new Refusal("signed-out");
  }
  const keysNow = () => ({ keys: listKeys(store) });

  router.get(
    "/api/account/keys",
    route(async ({ req, res }) => {
      await keysOwner(req);
      return send(res, 200, keysNow(), NO_STORE);
    }),
  );

  router.post(
    "/api/account/keys",
    route(async ({ req, res, body }) => {
      await keysOwner(req);
      try {
        const name = keyName(body.name); // before the password, which counts tries
        // Every room only when it says so: one that names none is a mistake.
        const everyRoom = body.rooms === "all" && body.room === undefined;
        const room = typeof body.room === "string" ? body.room : "";
        if (!everyRoom && (await roomName(room)) === null) throw new Refusal("key-room");
        if (store.owner()) await ownPassword(req, signedIn(req), body.password);
        const { key } = addKey(store, { name, scope: everyRoom ? { rooms: "all" } : { room } });
        return send(res, 201, { key, ...keysNow() }, NO_STORE);
      } catch (error) {
        throw error instanceof AccessKeyError ? new Refusal(error.code) : error;
      }
    }),
  );

  router.delete(
    /^\/api\/account\/keys\/([0-9a-f]{12})$/,
    route(async ({ req, res, match }) => {
      await keysOwner(req);
      removeKey(match![1]);
      return send(res, 200, keysNow(), NO_STORE);
    }),
  );

  return {
    handle: router.handle,
    /** What the invite's routes (routes/invites.mts) use of the sign-in: the same tries, cookies and checks. */
    shared: {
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
    },
  };
}
