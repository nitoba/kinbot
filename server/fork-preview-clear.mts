// fork: "Clear cookies and cache" for a Bot's browser tab (#119). T3's `preview.clearProfile` removes the profile's whole folder,
// and a profile is keyed by its id alone: the `default` profile is T3 Code's own, shared with every other Bot and with the
// owner's tabs, so clearing it signs all of them out and closes their pages. So the gateway never forwards that RPC from a page.
// This is the one way to clear: two steps, the first names what would be cleared (and says when it is shared) and hands back a
// single-use token, the second needs the token, and for a shared profile the profile's name typed back.
import { randomBytes } from "node:crypto";
import type { PreviewGate } from "./fork-preview-gate.mts";

export type ClearResult = { status: number; body: Record<string, unknown> };
type Pending = { environment: string; threadId: string; tabId: string; profileId: string; expires: number };

/** The profile a tab uses is shared when it is the default one: T3 Code's own, and the owner's other tabs and Bots'. */
const text = (value: unknown, max = 200) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
export const isSharedProfile = (profileId: string) => profileId === "default";

export function createProfileClear({
  gate,
  tabProfile,
  clear,
  now = Date.now,
  ttlMs = 60_000,
}: {
  gate: PreviewGate;
  /** The profile the thread's tab uses, from T3's own list (never from the page), or null when the tab is not there. */
  tabProfile: (environmentId: string | null, threadId: string, tabId: string) => Promise<string | null>;
  clear: (environmentId: string | null, profileId: string) => Promise<void>;
  now?: () => number;
  ttlMs?: number;
}) {
  const pending = new Map<string, Pending>();
  const sweep = () => {
    for (const [token, entry] of pending) if (entry.expires <= now()) pending.delete(token);
  };

  async function prepare(body: Record<string, unknown>, environmentId: string | null): Promise<ClearResult> {
    const threadId = text(body.threadId),
      tabId = text(body.tabId);
    if (!threadId || !tabId) return { status: 400, body: { error: "Name a thread and a tab." } };
    const verdict = await gate(environmentId, { threadId, tabId });
    if (!verdict.ok) return { status: verdict.code === 4404 ? 404 : 403, body: { error: verdict.reason } };
    const profileId = await tabProfile(environmentId, threadId, tabId).catch(() => null);
    if (!profileId) return { status: 404, body: { error: "That tab has no profile to clear." } };
    if (profileId === "incognito") return { status: 400, body: { error: "A private tab keeps nothing to clear." } };
    sweep();
    if (pending.size >= 50) return { status: 429, body: { error: "Too many clears waiting. Try again in a minute." } };
    const token = randomBytes(18).toString("hex");
    pending.set(token, { environment: environmentId ?? "local", threadId, tabId, profileId, expires: now() + ttlMs });
    return { status: 200, body: { profileId, shared: isSharedProfile(profileId), token, expiresInMs: ttlMs } };
  }

  async function confirm(body: Record<string, unknown>, environmentId: string | null): Promise<ClearResult> {
    const token = text(body.token, 100);
    const entry = token ? pending.get(token) : undefined;
    if (token) pending.delete(token); // single use, whatever happens next
    if (
      !entry ||
      entry.expires <= now() ||
      entry.environment !== (environmentId ?? "local") ||
      entry.threadId !== body.threadId ||
      entry.tabId !== body.tabId
    ) {
      return { status: 409, body: { error: "That confirmation has expired. Ask again." } };
    }
    if (isSharedProfile(entry.profileId) && body.typed !== entry.profileId) {
      return {
        status: 400,
        body: { error: `Type “${entry.profileId}” to clear a profile T3 Code and other Bots share.` },
      };
    }
    const verdict = await gate(environmentId, { threadId: entry.threadId, tabId: entry.tabId });
    if (!verdict.ok) return { status: verdict.code === 4404 ? 404 : 403, body: { error: verdict.reason } };
    // The tab may have moved to another profile since the first step: what was shown is what is cleared, or nothing is.
    if ((await tabProfile(environmentId, entry.threadId, entry.tabId).catch(() => null)) !== entry.profileId) {
      return { status: 409, body: { error: "The tab's profile changed. Ask again." } };
    }
    await clear(environmentId, entry.profileId);
    return { status: 200, body: { ok: true, profileId: entry.profileId } };
  }

  /** `{ step: "prepare" }` or `{ step: "confirm", token, typed }`. */
  async function handle(body: Record<string, unknown>): Promise<ClearResult> {
    const environmentId =
      body.environmentId === undefined || body.environmentId === null ? null : text(body.environmentId, 128);
    if (body.environmentId !== undefined && body.environmentId !== null && environmentId === null)
      return { status: 400, body: { error: "Invalid environment." } };
    if (body.step === "prepare") return prepare(body, environmentId);
    if (body.step === "confirm") return confirm(body, environmentId);
    return { status: 400, body: { error: "Unknown step." } };
  }
  return { handle };
}
export type ProfileClear = ReturnType<typeof createProfileClear>;
