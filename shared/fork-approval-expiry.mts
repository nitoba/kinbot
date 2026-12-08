// fork: when a request that has a deadline is about to expire (issue #63). T3 (0.1.x) sends no `expiresAt` for its approvals yet, so
// nothing here invents one: a request shows its time left and warns before the end only when T3 (or a later T3) gives it a time.
// The page (the card's "expires in 3 min", in the warning colour) and the gateway (a push before the end) both read this file, so
// they agree on when "soon" starts.

/** The warning comes this long before the deadline. */
export const EXPIRY_WARN_MS = 5 * 60_000;

export type ExpiryState = "none" | "waiting" | "soon" | "expired";

/** The deadline as milliseconds, or null for anything that isn't a time. */
export function parseExpiry(value: unknown): number | null {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** "waiting" until the last EXPIRY_WARN_MS, "soon" inside them, "expired" at the deadline; "none" for a request with no time. */
export function expiryState(expiresAt: unknown, now: number): ExpiryState {
  const at = parseExpiry(expiresAt);
  if (at === null) return "none";
  if (at <= now) return "expired";
  return at - now <= EXPIRY_WARN_MS ? "soon" : "waiting";
}

/**
 * How long to wait before the warning is due: 0 when it is due now, null when there is nothing to warn about (no time, or the
 * deadline passed). A request that arrives with less than the warning window left is warned at once, not never.
 */
export function warnDelay(expiresAt: unknown, now: number): number | null {
  const at = parseExpiry(expiresAt);
  if (at === null || at <= now) return null;
  return Math.max(0, at - EXPIRY_WARN_MS - now);
}
