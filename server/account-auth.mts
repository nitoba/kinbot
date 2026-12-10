// better-auth behind the owner's account (issue #240): the password's hash, the sessions and the two steps. It is called as
// a library: none of its routes is mounted, its sign-up is off, and only routes/account.mts decides what a request may do.
import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { twoFactor } from "better-auth/plugins/two-factor";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { MAX_ACCOUNT_PASSWORD, MIN_ACCOUNT_PASSWORD, type TwoStepsSetup } from "../shared/account.mts";

export const TRUST_DAYS = 30;

/** The cookies better-auth sets that stay better-auth's: the ones of the second step. */
const PASSED_ON = ["two_factor", "trust_device", "dont_remember"] as const;

export function authOptions(db: DatabaseSync, secret: string, prefix: string) {
  return {
    database: db,
    secret,
    // Never used: no route of better-auth's answers, and the cookies' `Secure` follows each request (account.mts).
    baseURL: "http://localhost",
    telemetry: { enabled: false },
    logger: { disabled: true },
    rateLimit: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_ACCOUNT_PASSWORD,
      maxPasswordLength: MAX_ACCOUNT_PASSWORD,
    },
    user: { additionalFields: { color: { type: "string", required: false, input: false } } },
    advanced: { cookiePrefix: prefix, useSecureCookies: false },
    plugins: [twoFactor({ issuer: PRODUCT_NAME, trustDeviceMaxAge: TRUST_DAYS * 24 * 3600 })],
  } satisfies BetterAuthOptions;
}

export type SignInResult = {
  /** `code`: the password is right and the second step is still to come. `late`: that step waited too long. */
  result: "in" | "code" | "wrong" | "late" | "locked";
  /** The session's token, with `in`. */
  token: string | null;
  /** The `Set-Cookie` values of the second step, without `Secure`. */
  cookies: string[];
  /** better-auth's name for "don't ask this device for a code", when it set one. */
  trustId: string | null;
};

type Answer = { token?: string; twoFactorRedirect?: boolean; code?: string; totpURI?: string; backupCodes?: string[] };

export async function createAccountAuth({ db, secret, prefix }: { db: DatabaseSync; secret: string; prefix: string }) {
  const auth = betterAuth(authOptions(db, secret, prefix));
  const context = await auth.$context;

  /** Its session cookie, as better-auth signs it, for a session this gateway already checked. */
  const signed = (token: string) =>
    encodeURIComponent(`${token}.${createHmac("sha256", secret).update(token).digest("base64")}`);
  const secondStep = (jar: Record<string, string>) =>
    PASSED_ON.filter((name) => jar[`${prefix}.${name}`]).map(
      (name) => `${prefix}.${name}=${encodeURIComponent(jar[`${prefix}.${name}`])}`,
    );

  async function call(endpoint: (input: never) => Promise<unknown>, body: object, cookies: string[]) {
    const response = (await endpoint({
      body,
      headers: new Headers({ cookie: cookies.join("; ") }),
      asResponse: true,
    } as never)) as Response;
    const text = await response.text();
    const set = response.headers.getSetCookie();
    const value = (name: string) => {
      const found = set.find((line) => line.startsWith(`${prefix}.${name}=`));
      return found ? decodeURIComponent(found.slice(prefix.length + name.length + 2).split(";")[0]) : null;
    };
    return {
      status: response.status,
      ok: response.ok,
      answer: (text ? JSON.parse(text) : {}) as Answer,
      cookies: set.filter((line) => PASSED_ON.some((name) => line.startsWith(`${prefix}.${name}=`))),
      /** A cookie's value with its signature off. */
      unsigned: (name: string) => value(name)?.replace(/\.[^.]*$/, "") || null,
    };
  }

  const outcome = (reply: Awaited<ReturnType<typeof call>>): SignInResult => ({
    result: reply.ok
      ? reply.answer.twoFactorRedirect
        ? "code"
        : "in"
      : reply.answer.code === "ACCOUNT_TEMPORARILY_LOCKED"
        ? "locked"
        : reply.answer.code === "INVALID_TWO_FACTOR_COOKIE" ||
            reply.answer.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE"
          ? "late"
          : "wrong",
    token: reply.ok ? (reply.answer.token ?? null) : null,
    cookies: reply.cookies,
    trustId: reply.unsigned("trust_device")?.split("!")[1] ?? null,
  });

  return {
    hash: (password: string) => context.password.hash(password),
    verify: (hash: string, password: string) => context.password.verify({ hash, password }),
    /** A wrong e-mail and a wrong password take the same time: better-auth hashes either way. */
    async signIn(input: { email: string; password: string; remember: boolean; jar: Record<string, string> }) {
      const trust = secondStep(input.jar).filter((cookie) => cookie.startsWith(`${prefix}.trust_device=`));
      return outcome(
        await call(
          auth.api.signInEmail,
          { email: input.email, password: input.password, rememberMe: input.remember },
          trust,
        ),
      );
    },
    async code(input: { code: string; backup: boolean; trust: boolean; jar: Record<string, string> }) {
      return outcome(
        await call(
          input.backup ? auth.api.verifyBackupCode : auth.api.verifyTOTP,
          { code: input.code, trustDevice: input.trust },
          secondStep(input.jar),
        ),
      );
    },
    /** `on` when two steps are already on. */
    async beginTwoSteps(token: string, password: string): Promise<TwoStepsSetup | "on"> {
      const { ok, answer } = await call(auth.api.enableTwoFactor, { password }, [
        `${prefix}.session_token=${signed(token)}`,
      ]);
      if (!ok || !answer.totpURI) return "on";
      return {
        uri: answer.totpURI,
        secret: new URL(answer.totpURI).searchParams.get("secret") ?? "",
        backupCodes: answer.backupCodes ?? [],
      };
    },
    /** The token of the session that replaces this one, or null when the code is wrong. */
    async confirmTwoSteps(token: string, code: string): Promise<string | null> {
      const reply = await call(auth.api.verifyTOTP, { code }, [`${prefix}.session_token=${signed(token)}`]);
      return reply.ok ? (reply.unsigned("session_token") ?? token) : null;
    },
    async disableTwoSteps(token: string, password: string): Promise<string | null> {
      const reply = await call(auth.api.disableTwoFactor, { password }, [`${prefix}.session_token=${signed(token)}`]);
      return reply.ok ? (reply.unsigned("session_token") ?? token) : null;
    },
    async newBackupCodes(token: string, password: string): Promise<string[] | null> {
      const reply = await call(auth.api.generateBackupCodes, { password }, [
        `${prefix}.session_token=${signed(token)}`,
      ]);
      return reply.ok ? (reply.answer.backupCodes ?? null) : null;
    },
    async backupCodesLeft(userId: string): Promise<number> {
      const { backupCodes } = await auth.api.viewBackupCodes({ body: { userId } });
      return backupCodes.length;
    },
  };
}

export type AccountAuth = Awaited<ReturnType<typeof createAccountAuth>>;
