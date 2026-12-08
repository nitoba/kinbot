// fork: requests that went stale or can no longer be answered (issue #63), as pure words and rules the card and Needs you share.
// Two kinds of dead end: a request that has waited so long its bot has probably moved on ("old"), and one T3 says can't be
// answered at all because the run that asked ended ("dead"). Both can be dismissed from Needs you; neither is answered for the person.
import type { RuntimeRequest } from "../types.ts";

export const STALE_MS = 24 * 3_600_000;

export type StaleKind = "old" | "dead";

/** How long, in the words a person uses: "26 hours", "3 days". */
export function waitedLabel(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 48) return `${Math.max(1, hours)} hour${hours === 1 ? "" : "s"}`;
  return `${Math.floor(hours / 24)} days`;
}

/** What is wrong with a request that is still listed, or null when it is fine. `createdAt` is when T3 raised it. */
export function staleKind(
  request: Pick<RuntimeRequest, "status" | "responseCapability"> | undefined,
  createdAt: string | null | undefined,
  now: number,
): StaleKind | null {
  if (request?.responseCapability?.type === "not_resumable") return "dead";
  if (request && request.status !== "pending") return null;
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(at) && now - at >= STALE_MS ? "old" : null;
}

export function staleWords(kind: StaleKind, botName: string, waitedMs: number): string {
  return kind === "dead"
    ? `This can't be answered any more: the run that asked has ended. Dismiss it to clear it from Needs you.`
    : `Waiting for ${waitedLabel(waitedMs)}. ${botName} may have moved on. Answer it, or dismiss it from Needs you; it stays in the chat.`;
}
