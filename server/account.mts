// The owner's account in the running gateway (issue #240): who a request is, the cookies, and the connections that end
// with a session. The routes are in routes/account.mts; what is on disk, in account-store.mts.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Person } from "../shared/account.mts";
import { createAccountAuth, type AccountAuth } from "./account-auth.mts";
import { appKeysDir, assertAppKeys } from "./app-keys.mts";
import { isolationEnabled } from "./isolation-control.mts";
import { hashPageKey, mintTicket, newPageKey, presentedKey, showsSecondSecret, type PageTicket } from "./page-key.mts";
import {
  ACCOUNT_DB,
  openAccountStore,
  REMEMBER_MS,
  type Device,
  type Ended,
  type LiveSession,
  type Owner,
  type User,
} from "./account-store.mts";

const YEAR_S = 365 * 24 * 3600;
const SECRET_KEY = "secret";
const SETUP_KEY = "setup";

/** A new profile's setup link, for the default profile's gateway to hand to its owner; null when it waits for none. */
export function profileSetupToken(home: string, profileHome: string): string | null {
  const keysDir = appKeysDir(home, profileHome);
  // Its own gateway makes it, at its first start.
  if (!existsSync(path.join(keysDir, ACCOUNT_DB))) return null;
  const store = openAccountStore(keysDir, {
    beforeWrite: () => assertAppKeys(keysDir, { isolated: isolationEnabled(profileHome) }),
  });
  try {
    return store.meta(SETUP_KEY) === "required" && !store.owner() ? store.mintLink("setup") : null;
  } finally {
    store.close();
  }
}

/** Something that stays open: a response that streams, or an upgraded socket. */
type Closable = { once(event: "close", listener: () => void): unknown; destroy(): unknown };

function jar(req: IncomingMessage) {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    try {
      if (name) out[name] = decodeURIComponent(rest.join("="));
    } catch {
      /* not one of ours */
    }
  }
  return out;
}
const secure = (req: IncomingMessage) => (req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "");
/** Who an account is: the server's owner, or a person who came by an invite. */
const personOf = (user: Owner, role: Person["role"] = "owner"): Person => ({
  id: user.id,
  name: user.name,
  email: user.email,
  color: user.color,
  role,
});
function quietly(job: () => void) {
  try {
    job();
  } catch (error) {
    console.error("[account]", (error as Error).message);
  }
}

const cookie = (req: IncomingMessage, name: string, value: string, maxAgeS: number | null) =>
  `${name}=${value}; HttpOnly; SameSite=Lax; Path=/${maxAgeS === null ? "" : `; Max-Age=${maxAgeS}`}${secure(req)}`;
/** better-auth's own cookies (the second step's), with this request's `Secure`. */
const passOn = (req: IncomingMessage, cookies: string[]) => cookies.map((line) => line + secure(req));

export type Account = ReturnType<typeof createAccount>;

export function createAccount({
  keysDir,
  beforeWrite,
  firstStart,
  required = true,
  onEnded = () => {},
  now = Date.now,
}: {
  keysDir: string;
  beforeWrite?: () => void;
  /** This install never ran: nobody gets in before a setup link is used. Remembered until there is an account. */
  firstStart: boolean;
  /** False with BOT_PASSWORD or KINBOT_ACCOUNT_SETUP=off: not now. What is remembered stays, for a start without them. */
  required?: boolean;
  /** Devices that were ended or signed out. */
  onEnded?: (ended: Ended) => void;
  now?: () => number;
}) {
  // Two installs can share a host name (the app and a fixture, on other ports), and cookies don't tell ports apart.
  const prefix = `kinbot-${keysDir.split(/[\\/]/).pop()!.slice(0, 8)}`;
  const SESSION = `${prefix}.session`;
  const DEVICE = `${prefix}.device`;
  const FORGET = `${prefix}.dont_remember`; // better-auth's, from a sign-in that didn't ask to stay
  const store = openAccountStore(keysDir, { now, ...(beforeWrite ? { beforeWrite } : {}) });
  if (firstStart && !store.owner()) store.setMeta(SETUP_KEY, "required");

  const setupRequired = () => required && store.meta(SETUP_KEY) === "required" && !store.owner();
  const status = () => (store.owner() ? "ready" : setupRequired() ? "setup" : "none");

  /** better-auth, loaded when there is something to check: an install with no account never pays for it. */
  let loading: Promise<AccountAuth> | null = null;
  function auth() {
    loading ??= (async () => {
      let secret = store.meta(SECRET_KEY);
      if (!secret) {
        secret = randomBytes(32).toString("hex");
        store.setMeta(SECRET_KEY, secret);
      }
      return createAccountAuth({ db: store.db, secret, prefix });
    })();
    loading.catch(() => (loading = null));
    return loading;
  }

  // ---------- cookies ----------

  /** Without "stay signed in" the browser drops it when it closes. */
  const sessionCookie = (req: IncomingMessage, token: string, remember: boolean) =>
    cookie(req, SESSION, token, remember ? REMEMBER_MS / 1000 : null);
  const deviceCookie = (req: IncomingMessage, token: string) => cookie(req, DEVICE, token, YEAR_S);
  const endSessionCookie = (req: IncomingMessage) => cookie(req, SESSION, "", 0);
  const forgets = (req: IncomingMessage) => FORGET in jar(req);
  /** What an earlier sign-in said of staying signed in doesn't hold for one that asks to. */
  const stayCookies = (req: IncomingMessage) => (forgets(req) ? [cookie(req, FORGET, "", 0)] : []);

  // ---------- who ----------

  /** (#245) Signs the read tickets of this account's sessions; the session's own secret, kept with them. */
  const ticketSecret = () => store.meta(SECRET_KEY) ?? "";
  /** The session this request is in: its cookie, and the second secret that only its pages have (#245). */
  function live(req: IncomingMessage): LiveSession | null {
    const session = store.session(jar(req)[SESSION]);
    if (!session) return null;
    const shown = showsSecondSecret(req, {
      keyHashes: () => store.pageKeys(session.sessionId),
      ticketSecret: ticketSecret(),
      now: now(),
    });
    return shown ? session : null;
  }
  const device = (req: IncomingMessage): Device | null => store.deviceByToken(jar(req)[DEVICE]);
  /**
   * The server's owner, when this request is in their session: today's whole way in (the gateway's own checks stand on it).
   * A person who came by an invite is not this: they are `signedIn`, and the gatekeeper decides what they reach.
   * Being used is what keeps a session going.
   */
  function who(req: IncomingMessage): Person | null {
    const session = live(req);
    const owner = session && store.owner();
    if (!session || !owner || owner.id !== session.device.userId) return null;
    store.touch(session.device);
    return personOf(owner);
  }
  /** Whoever this request's session is: the server's owner or a person with an invite. */
  function signedIn(req: IncomingMessage): { user: User; session: LiveSession; serverOwner: boolean } | null {
    const session = live(req);
    const user = session && store.user(session.device.userId);
    if (!session || !user) return null;
    store.touch(session.device);
    return { user, session, serverOwner: store.owner()?.id === user.id };
  }

  // ---------- open connections ----------

  /** What is open, by the device it is for; "" is what opened before there was an account. */
  const open = new Map<string, Set<Closable>>();

  /** Keeps track of something that stays open, so ending its device closes it. */
  function hold(req: IncomingMessage, what: Closable) {
    const id = live(req)?.device.id ?? "";
    const set = open.get(id) ?? new Set();
    open.set(id, set.add(what));
    what.once("close", () => {
      set.delete(what);
      if (!set.size && open.get(id) === set) open.delete(id);
    });
  }
  function close(id: string) {
    for (const what of open.get(id) ?? []) what.destroy();
    open.delete(id);
  }
  /** Closes what every device of one person has open (their access changed: they come back, and are checked again). */
  function closeUser(userId: string) {
    for (const each of store.devices(userId)) close(each.id);
  }
  function ended(list: Ended) {
    for (const { id } of list) close(id);
    if (list.length) onEnded(list);
  }
  /** Closes what its session no longer covers: one that ran out, or that the CLI ended. */
  function sweepOpen() {
    if (!store.owner()) return;
    const signedIn = new Set(store.devices().flatMap((each) => (each.live ? [each.id] : [])));
    for (const id of open.keys()) if (!signedIn.has(id)) close(id);
  }
  const timers = [setInterval(() => quietly(sweepOpen), 15_000), setInterval(() => quietly(store.sweep), 6 * 3600_000)];
  for (const timer of timers) timer.unref();

  return {
    store,
    auth,
    status,
    who,
    signedIn,
    closeUser,
    live,
    device,
    jar,
    personOf,
    hold: (req: IncomingMessage, what: ServerResponse | Closable) => hold(req, what as Closable),
    ended,
    /** Everything that opened with no account, when one is created. */
    closeBefore: () => close(""),
    sweepOpen,
    cookies: { session: sessionCookie, device: deviceCookie, endSession: endSessionCookie, stay: stayCookies, passOn },
    /** Whether the sign-in this browser is in the middle of asked not to stay signed in. */
    forgets,
    /** The pending second step's name, from the cookie better-auth keeps while it waits. */
    codePending: (req: IncomingMessage) =>
      store.codePending((jar(req)[`${prefix}.two_factor`] ?? "").replace(/\.[^.]*$/, "")),
    /** The account the pending second step is for. */
    codePendingFor: (req: IncomingMessage) =>
      store.codePendingFor((jar(req)[`${prefix}.two_factor`] ?? "").replace(/\.[^.]*$/, "")),
    /** (#245) A key for the page that just signed in to this session; it answers in the `x-kinbot-key` header. */
    issueKey(sessionId: string): string {
      const key = newPageKey();
      store.addPageKey(sessionId, hashPageKey(key));
      return key;
    },
    /** A read ticket for this request's session, only when it showed the key itself (a ticket never makes another). */
    ticket(req: IncomingMessage): PageTicket | null {
      const session = store.session(jar(req)[SESSION]);
      const key = presentedKey(req);
      const hash = key && hashPageKey(key);
      const secret = ticketSecret();
      return session && hash && secret && store.pageKeys(session.sessionId).includes(hash)
        ? mintTicket(secret, hash, now())
        : null;
    },
    /** Isolation goes on: a bot could have read the tokens until now, so this device gets new ones and the others end. */
    renew(req: IncomingMessage): { cookies: string[]; key: string } | null {
      const session = live(req);
      if (!session) return null;
      const renewed = store.renew(session);
      ended(renewed.ended);
      const key = newPageKey();
      store.addPageKey(session.sessionId, hashPageKey(key));
      return {
        cookies: [sessionCookie(req, renewed.token, session.device.remember), deviceCookie(req, renewed.deviceToken)],
        key,
      };
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
      store.close();
    },
  };
}
