// Authentication routes: /api/login, /api/logout, /api/session.
import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { safeEqual } from "../safe-equal.mts";
import { createRouter, type SendFn } from "./router.mts";

const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10_000;
// fork: failed sign-ins from every client without a device cookie, together, per window. A known device never counts
// toward it or waits on it, so someone rotating addresses can't lock the user out of a browser they signed in from.
const MAX_FAILURES_ALL = 30;
const DEVICE_COOKIE = "bot_device";
const DEVICE_MAX_AGE_S = 365 * 24 * 3600;
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

export function createAuthRoutes({
  cookieName,
  makeSession,
  sign,
  passwordRequired,
  passwordMatches,
  authed,
  hasAccess,
  readBody,
  send,
  isHttps,
  isolated = () => false,
}: {
  cookieName: string;
  makeSession: () => string;
  /** fork: signs the device cookie; the gateway keys it apart from the sessions, so a new password keeps devices known. */
  sign: (value: string) => string;
  passwordRequired: () => Promise<boolean>;
  passwordMatches: (password: string) => Promise<boolean>;
  authed: (req: IncomingMessage) => Promise<boolean>;
  hasAccess: boolean;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  send: SendFn;
  isHttps: (req: IncomingMessage) => boolean;
  /** fork: bots are isolated (docs/design/ISOLATION.md): a process on this computer may be a bot's, not a proxy. */
  isolated?: () => boolean;
}) {
  // Login attempts per client: 5 failures lock that client out for 15 minutes.
  // Bounded and pruned so long-running gateways cannot leak memory.
  const attempts = new Map<string, { count: number; last: number }>();
  let failuresAll = { count: 0, since: 0 }; // fork

  function pruneAttempts(now = Date.now()) {
    for (const [key, entry] of attempts) {
      if (now - entry.last >= ATTEMPT_WINDOW_MS) attempts.delete(key);
    }
    while (attempts.size >= MAX_ATTEMPTS) {
      const oldest = attempts.keys().next().value;
      if (oldest === undefined) break;
      attempts.delete(oldest);
    }
  }

  function clientIp(req: IncomingMessage) {
    const peer = req.socket.remoteAddress ?? "?";
    // Only a proxy on this machine (cloudflared, tailscale serve) is trusted to say who the client is.
    // It appends the client it saw as the last hop; earlier entries come from the client and can be anything.
    if (!LOOPBACK.test(peer)) return peer;
    // fork: while bots are isolated, a bot's process on the loopback could name any client it likes, so every loopback
    // request shares one count (and every 127.x address is the same machine).
    if (isolated()) return "loopback";
    return String(req.headers["x-forwarded-for"] ?? "").split(",").pop()!.trim() || peer;
  }

  // A browser that has signed in before carries a signed device cookie, and its attempts are counted
  // on that device instead of the address. So someone sharing its address (behind the same proxy or
  // NAT) cannot lock it out, and the cookie can only be had by signing in.
  function deviceKey(req: IncomingMessage) {
    const raw = /(?:^|;\s*)bot_device=([^;]*)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    const i = raw.lastIndexOf(".");
    if (i < 0 || !raw.startsWith("d1.") || !safeEqual(raw.slice(i + 1), sign(`device.${raw.slice(0, i)}`))) return null;
    return `device:${raw.slice(0, i)}`;
  }

  function newDeviceCookie(secure: string) {
    const v = `d1.${randomBytes(16).toString("hex")}`;
    // Signed under its own prefix, so a device cookie never passes as a session (signed bare) or back.
    return `${DEVICE_COOKIE}=${v}.${sign(`device.${v}`)}; HttpOnly; SameSite=Lax; Path=/api/login; Max-Age=${DEVICE_MAX_AGE_S}${secure}`;
  }

  function loginBlocked(ip: string) {
    const a = attempts.get(ip);
    if (!a) return false;
    if (Date.now() - a.last >= ATTEMPT_WINDOW_MS) {
      attempts.delete(ip);
      return false;
    }
    return a.count >= 5;
  }

  // fork: the count across every client without a device cookie
  function allBlocked(now = Date.now()) {
    return now - failuresAll.since < ATTEMPT_WINDOW_MS && failuresAll.count >= MAX_FAILURES_ALL;
  }

  /** Counts one failure across clients; the answer takes it back (if its window is still the current one). */
  function allFailed(now = Date.now()) {
    if (now - failuresAll.since >= ATTEMPT_WINDOW_MS) failuresAll = { count: 0, since: now };
    const counted = failuresAll;
    counted.count++;
    return () => {
      if (failuresAll === counted) counted.count--;
    };
  }

  function loginFailed(ip: string) {
    const now = Date.now();
    pruneAttempts(now);
    const a = attempts.get(ip);
    const fresh = !a || now - a.last > ATTEMPT_WINDOW_MS;
    attempts.set(ip, { count: fresh ? 1 : a.count + 1, last: now });
  }

  const router = createRouter();

  router.post("/api/login", async ({ req, res }) => {
    const ip = clientIp(req);
    const device = deviceKey(req);
    const key = device ?? ip;
    if (loginBlocked(key) || (!device && allBlocked())) // fork: allBlocked
      return send(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
    // fork: counted as a failure before the password is checked, and taken back when it was right, so requests sent
    // together can't all pass the check before any of them counts.
    loginFailed(key);
    const refund = device ? () => {} : allFailed();
    const { password } = await readBody(req, 4096);
    const ok = !(await passwordRequired()) || (await passwordMatches(password));
    if (!ok) {
      console.warn(`failed login from ${ip}${device ? " (known device)" : ""}`);
      return send(res, 401, { error: "wrong password" });
    }
    attempts.delete(key);
    refund(); // fork
    const secure = isHttps(req) ? "; Secure" : "";
    const session = `${cookieName}=${makeSession()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${secure}`;
    return send(res, 200, { ok: true }, { "set-cookie": device ? session : [session, newDeviceCookie(secure)] });
  });

  router.any("/api/session", async ({ req, res }) => {
    const needsPassword = await passwordRequired();
    // Cloudflare's login only helps requests that came through Cloudflare; on this machine or the LAN, use the password.
    const accessLogin = hasAccess && !(needsPassword && !req.headers["cf-ray"]);
    return send(res, 200, { authenticated: await authed(req), passwordRequired: needsPassword, accessLogin });
  });

  router.any("/api/logout", ({ res }) => {
    return send(res, 200, { ok: true }, { "set-cookie": `${cookieName}=; Path=/; Max-Age=0` });
  });

  return {
    handle: router.handle,
    /** fork: a new device cookie, for a route that hands out a session (the device then skips the shared cap). */
    deviceCookie: (req: IncomingMessage) => newDeviceCookie(isHttps(req) ? "; Secure" : ""),
    clearAttempts: () => {
      attempts.clear();
      failuresAll = { count: 0, since: 0 }; // fork
    },
  };
}
