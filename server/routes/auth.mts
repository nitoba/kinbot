// Authentication routes: /api/login, /api/logout, /api/session.
import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { createAttempts } from "../attempts.mts";
import { PAGE_KEY_HEADER } from "../page-key.mts";
import { safeEqual } from "../safe-equal.mts";
import { createRouter, type SendFn } from "./router.mts";

const DEVICE_COOKIE = "bot_device";
const DEVICE_MAX_AGE_S = 365 * 24 * 3600;

export function createAuthRoutes({
  cookieName,
  makeSession,
  pageKey,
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
  /** (#245) The key the page keeps for a session, which it sends with the cookie. */
  pageKey: (session: string) => string;
  /** Signs the device cookie; the gateway keys it apart from the sessions, so a new password keeps devices known. */
  sign: (value: string) => string;
  passwordRequired: () => Promise<boolean>;
  passwordMatches: (password: string) => Promise<boolean>;
  authed: (req: IncomingMessage) => Promise<boolean>;
  hasAccess: boolean;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  send: SendFn;
  isHttps: (req: IncomingMessage) => boolean;
  /** Bots are isolated (docs/design/ISOLATION.md): a process on this computer may be a bot's, not a proxy. */
  isolated?: () => boolean;
}) {
  // Login attempts per client: 5 failures lock that client out for 15 minutes.
  const attempts = createAttempts({ isolated });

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

  const router = createRouter();

  router.post("/api/login", async ({ req, res }) => {
    const device = deviceKey(req);
    if (attempts.waitMs(req, device)) return send(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
    const attempt = attempts.begin(req, device);
    const { password } = await readBody(req, 4096);
    const ok = !(await passwordRequired()) || (await passwordMatches(password));
    if (!ok) {
      console.warn(`failed login from ${attempts.clientIp(req)}${device ? " (known device)" : ""}`);
      return send(res, 401, { error: "wrong password" });
    }
    attempt.worked();
    const secure = isHttps(req) ? "; Secure" : "";
    const value = makeSession();
    const session = `${cookieName}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${secure}`;
    return send(
      res,
      200,
      { ok: true },
      { "set-cookie": device ? session : [session, newDeviceCookie(secure)], [PAGE_KEY_HEADER]: pageKey(value) },
    );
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
    /** a new device cookie, for a route that hands out a session (the device then skips the shared cap). */
    deviceCookie: (req: IncomingMessage) => newDeviceCookie(isHttps(req) ? "; Secure" : ""),
    clearAttempts: attempts.clear,
  };
}
