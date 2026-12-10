// "Resolved today" on the Needs you page when nothing waits (frame Mb3DK): what left the list while the app was
// open, and how it ended. Nothing is stored: it is what this session saw leave, so an empty list says nothing rather
// than inventing history.
import { t } from "../i18n.ts";
import { approvalDecision, findRequest, questionAnswers, requestStatus } from "../runtimeRequests.ts";
import type { RuntimeRequest, TurnItem } from "../types.ts";
import { sameRequest } from "./needsYou.ts";

export type Resolved = {
  /** The thread that asked. */
  id: string;
  /** The request that was answered: a thread can ask again. */
  requestId: string;
  botSlug: string;
  title: string;
  /** "Approved", "You picked iron-session", "Declined". */
  outcome: string;
  /** An approval or an answer reads green; every other end (declined, expired, cancelled) is plain. */
  good: boolean;
  at: number;
};

/**
 * How a request that left the list ended, from the thread's items; null while they still say it waits (the list can hear of
 * the answer first), or don't say. Only an accept is "Approved": a request that expired, was cancelled or can't be answered
 * any more says that.
 */
export function resolvedOutcome(
  data: { items?: Record<string, TurnItem>; requests?: Record<string, RuntimeRequest> } | undefined,
  requestId: string,
): Pick<Resolved, "outcome" | "good"> | null {
  const item = data?.items && Object.values(data.items).find((candidate) => sameRequest(candidate, requestId));
  if (!item) return null;
  const request = findRequest(data.requests ?? {}, requestId);
  const status = requestStatus(item, request);
  if (status === "pending") return null;
  if (status !== "resolved") return { outcome: t(`card.status.${status}`), good: false };
  if (item.type === "user_input_request") {
    const answers = Object.values(questionAnswers(item, request)).flat();
    if (!answers.length) return { outcome: t("needs.closed"), good: false };
    return { outcome: answers[0] ? t("needs.picked", { answer: answers[0] }) : t("needs.answered"), good: true };
  }
  switch (approvalDecision(item, request)) {
    case "accept":
    case "acceptForSession":
    case "acceptAlways":
      return { outcome: t("needs.approved"), good: true };
    case "decline":
      return { outcome: t("needs.declined"), good: false };
    case "cancel":
      return { outcome: t("card.status.cancelled"), good: false };
    default:
      return { outcome: t("needs.closed"), good: false };
  }
}

const entries: Resolved[] = [];
const listeners = new Set<() => void>();
let snapshot: readonly Resolved[] = entries;

export function noteResolved(entry: Resolved) {
  if (entries.some((known) => known.id === entry.id && known.requestId === entry.requestId)) return;
  entries.unshift(entry);
  snapshot = [...entries];
  listeners.forEach((listener) => listener());
}

export function resetResolvedForTest() {
  entries.length = 0;
  snapshot = [];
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
