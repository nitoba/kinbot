// Per-Bot bearers for the "bot" MCP server. The long-lived BOT_MCP_TOKEN is the secret; each Bot
// gets an HMAC of its slug, so a leaked token cannot be reused for another Bot's memory.
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * What a caller with the shared secret itself is told (#306 stage 0.3). It once let any caller act for any bot; every bot's
 * tool settings carry its own bearer since, written again at every start, so only a hand-made config or an old script sends it.
 */
export const SHARED_TOKEN_REFUSED =
  "Kinbot's shared bot key no longer opens the bot tools: each bot has its own key in its tool settings, written again at every start. Start a new session of the bot.";

export function tokenForBot(secret: string, slug: string): string {
  return createHmac("sha256", secret).update(`kinbot-bot:${slug}`).digest("hex");
}

/** The raw bearer from an Authorization header, or null. */
export function bearerToken(header: unknown): string | null {
  const match = /^Bearer\s+(.+)$/iu.exec(String(header ?? "").trim());
  return match?.[1]?.trim() || null;
}

/** Constant-time comparison; a different length is simply not a match. */
export function tokenMatches(value: string | null | undefined, expected: string | null | undefined): boolean {
  if (!value || !expected) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
