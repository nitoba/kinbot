// fork: caps on spend, in money (issue #56). The types here are the one model of a cap that the gateway enforces and the
// app shows; the state machine that moves a cap between states is `server/fork-spend-cap.mts`.
//
// A cap belongs to one scope and counts one period, and the pairing is fixed by the scope, so a bot with a "per run"
// cap or a routine with a monthly one cannot be written down:
//
//   bot      → counts the calendar month, in the person's zone
//   routine  → counts one run

export type CapScope = { kind: "bot"; bot: string } | { kind: "routine"; task: string };

export const capKey = (scope: CapScope): string =>
  scope.kind === "bot" ? `bot:${scope.bot}` : `routine:${scope.task}`;

export function parseCapKey(key: string): CapScope | null {
  const bot = /^bot:([a-z0-9][a-z0-9-]{0,62})$/.exec(key);
  if (bot) return { kind: "bot", bot: bot[1]! };
  const task = /^routine:([\w:%.-]{1,600})$/.exec(key);
  return task ? { kind: "routine", task: task[1]! } : null;
}

/** A cap is a limit in USD. Zero and negative limits mean "no cap", which is the absence of a record. */
export type Cap = { scope: CapScope; limitUsd: number };

/** Why a cap stopped work: the money ran out, or a run looked stuck. */
export type PauseCause = { kind: "budget" } | { kind: "anomaly"; why: "stalled" | "heavy-context" };

/**
 * Where a cap stands in its period:
 *
 *   ok ──80%──▶ warned ──100%──▶ paused ──"Continue anyway"──▶ continued
 *    └──────────────100%──────────▲                                │
 *   (a new period, or a new limit, starts again at ok) ◀───────────┘
 *
 * Within a period a cap only goes up. A smaller spend lifts no pause and lowers no warning: it is T3 with no prices (not up
 * yet, restarting) or a pruned ledger, not money coming back. A person (a new limit, "Continue anyway") or the end of the
 * period lifts a budget pause; an anomaly pause survives a new period too and waits for a person.
 *
 * `continued` is the person's decision to keep going, and it remembers what they continued past (`after`). Past a budget
 * pause the money cap stays quiet until its period ends or the limit changes, but the stuck-run guard stays on: with no
 * ceiling left it matters most, so an anomaly still pauses the bot (`pastBudgetAt` keeps the choice through that pause,
 * and continuing past the anomaly returns to a quiet budget). Past an anomaly the budget is not quiet: the run was
 * stuck, the money was never the problem, so the cap goes back to `ok`, `warned` or `paused` by what was really spent.
 */
export type CapState =
  | { phase: "ok" }
  | { phase: "warned"; at: string }
  | { phase: "paused"; at: string; cause: PauseCause; warnedAt?: string; pastBudgetAt?: string }
  | { phase: "continued"; at: string; after: PauseCause["kind"]; warnedAt?: string };

/** What the gateway keeps for one cap. `period` is the month (`2026-12`) for a bot and the run id for a routine. */
export type CapRecord = {
  limitUsd: number;
  period: string;
  state: CapState;
  /** Routines this cap switched off in T3. Only these are switched on again; one the person turned off stays off. */
  disabledTasks?: string[];
  /**
   * The person removed this cap while routines it switched off were still off. The record stays, holding nothing, until
   * they are on again; the app never sees it, and the reconcile deletes it once `disabledTasks` is empty.
   */
  removed?: true;
  /** When the person saw this period's 80% warning (dismissed it in Needs you). A new period or a new limit clears it. */
  warnSeenAt?: string;
  /**
   * A routine cap counts runs after this one: the last run that had already finished when the cap was made. A limit
   * can't judge a run it didn't exist for.
   */
  after?: string;
};

/** The words for a pause, used by the chat card, the Needs you item and the push. */
export function pauseReason(cause: PauseCause): string {
  if (cause.kind === "budget") return "Paused by budget";
  return cause.why === "stalled"
    ? "Paused: a run made no progress"
    : "Paused: a run read a lot and wrote almost nothing";
}

/** Percent of the limit spent, whole numbers, never negative. */
export const capPercent = (spentUsd: number, limitUsd: number): number =>
  limitUsd > 0 ? Math.max(0, Math.round((spentUsd / limitUsd) * 100)) : 0;

export const isPaused = (state: CapState): state is Extract<CapState, { phase: "paused" }> => state.phase === "paused";
