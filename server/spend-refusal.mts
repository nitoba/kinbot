// What a turn that a limit stopped is answered with, everywhere a person's turn can be refused (a room's post, a private chat's
// message): 429 `spend-limit` with the limit that held it and when the month turns. The words are for a person who may have no
// idea of limits: they say whose limit it is, never an amount of anyone else's.
import type { SpendDecision, SpendLimitRefusal } from "../shared/room-people.mts";

const WORDS = {
  "person-limit": "You've reached your limit for this month. It starts over on the 1st, or an admin can raise it.",
  "room-limit": "This room has reached its limit for this month. It starts over on the 1st, or an admin can raise it.",
  "org-limit":
    "The organization has reached its limit for this month. It starts over on the 1st, or an admin can raise it.",
  "not-checked": "Kinbot couldn't check the spend limits just now, so this didn't run. Try again in a few minutes.",
} as const;

/** The 429's body for a decision that said no. */
export function spendRefusal(decision: Extract<SpendDecision, { ok: false }>): SpendLimitRefusal {
  return {
    error: WORDS[decision.reason],
    code: "spend-limit",
    reason: decision.reason,
    resetsAt: decision.resetsAt,
    ...(decision.zone ? { zone: decision.zone } : {}),
  };
}
