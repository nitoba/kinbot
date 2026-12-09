// fork: "Resolved today" on the Needs you page when nothing waits (frame Mb3DK): what left the list while the app was
// open, and how it ended. Nothing is stored: it is what this session saw leave, so an empty list says nothing rather
// than inventing history.
import { t } from "../i18n.ts";
import { approvalDecision, findRequest, questionAnswers } from "../runtimeRequests.ts";
import type { RuntimeRequest, TurnItem } from "../types.ts";
import { sameRequest } from "./needsYou.ts";

export type Resolved = {
  id: string;
  botSlug: string;
  title: string;
  /** "Approved", "You picked iron-session", "Declined". */
  outcome: string;
  /** Approved and answered read green; a decline is plain. */
  good: boolean;
  at: number;
};

/** How a request that left the list ended, from the thread's items; null when the items don't say. */
export function resolvedOutcome(
  data: { items?: Record<string, TurnItem>; requests?: Record<string, RuntimeRequest> } | undefined,
  requestId: string,
): Pick<Resolved, "outcome" | "good"> | null {
  const item = data?.items && Object.values(data.items).find((candidate) => sameRequest(candidate, requestId));
  if (!item) return null;
  const request = findRequest(data.requests ?? {}, requestId);
  if (item.type === "user_input_request") {
    const [answer] = Object.values(questionAnswers(item, request)).flat();
    return answer
      ? { outcome: t("needs.picked", { answer }), good: true }
      : { outcome: t("needs.answered"), good: true };
  }
  const decision = approvalDecision(item, request);
  if (decision === "decline" || decision === "cancel") return { outcome: t("needs.declined"), good: false };
  return { outcome: t("needs.approved"), good: true };
}

const entries: Resolved[] = [];
const listeners = new Set<() => void>();
let snapshot: readonly Resolved[] = entries;

export function noteResolved(entry: Resolved) {
  if (entries.some((known) => known.id === entry.id && known.at === entry.at)) return;
  entries.unshift(entry);
  snapshot = [...entries];
  listeners.forEach((listener) => listener());
}

export const subscribeResolved = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const resolvedSnapshot = () => snapshot;

/** Only today's, newest first. */
export function resolvedToday(list: readonly Resolved[], now: number) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return list.filter((entry) => entry.at >= start.getTime());
}
