// fork: the cap state machine (issue #56). Pure: it takes a record, an event and the clock, and answers the new record
// plus the effects the gateway must carry out. It decides nothing about T3; `fork-spend.mts` does the carrying out.
//
// The thresholds are `evaluateBudget`'s (a warning at 80% of a USD limit, "exceeded" at 100%), so a cap and a budget
// never disagree about when to speak.
import type { CapRecord, CapState, PauseCause } from "../shared/spend-cap.mts";
import { evaluateBudget } from "./bot-usage.mts";

export type CapEffect =
  { type: "warn"; reason: string } | { type: "pause"; cause: PauseCause; reason: string } | { type: "resume" };

export type CapEvent =
  /** `spentUsd` is what the cap's period has cost so far; `period` names it (a month, or a run id). */
  | { type: "spend"; spentUsd: number; period: string; at: string }
  | { type: "anomaly"; why: Extract<PauseCause, { kind: "anomaly" }>["why"]; at: string }
  | { type: "continue"; at: string }
  /** The person changed the limit: the cap starts over from `ok` and the next `spend` judges it again. */
  | { type: "limit-changed"; limitUsd: number };

export type CapStep = { record: CapRecord; effects: CapEffect[] };

const OK: CapState = { phase: "ok" };

export function newCapRecord(limitUsd: number, period: string): CapRecord {
  return { limitUsd, period, state: OK };
}

/**
 * One step. Every event is idempotent: the same `spend` twice gives the second time no effect, so a retry, a restart or
 * two callers racing cannot notify twice or pause twice.
 */
export function stepCap(record: CapRecord, event: CapEvent): CapStep {
  const same = (next: CapRecord, ...effects: CapEffect[]): CapStep => ({ record: next, effects });
  const { state } = record;

  if (event.type === "limit-changed") {
    // A paused-by-anomaly cap keeps its pause: raising the money limit does not make a stuck run healthy.
    const keep = state.phase === "paused" && state.cause.kind === "anomaly";
    return same(
      { ...record, limitUsd: event.limitUsd, state: keep ? state : OK },
      ...(state.phase === "paused" && !keep ? [{ type: "resume" } as const] : []),
    );
  }

  if (event.type === "continue") {
    if (state.phase !== "paused") return same(record);
    return same({ ...record, state: { phase: "continued", at: event.at } }, { type: "resume" });
  }

  if (event.type === "anomaly") {
    // The person already chose to go on this period; and a pause that stands needs no second one.
    if (state.phase === "paused" || state.phase === "continued") return same(record);
    const cause: PauseCause = { kind: "anomaly", why: event.why };
    return same(
      { ...record, state: { phase: "paused", at: event.at, cause } },
      { type: "pause", cause, reason: "A run looks stuck" },
    );
  }

  // spend
  const base: CapRecord = event.period === record.period ? record : { ...record, period: event.period, state: OK };
  const rolled = base !== record;
  const effects: CapEffect[] = rolled && state.phase === "paused" ? [{ type: "resume" }] : [];
  const evaluation = evaluateBudget(
    { tokens: 0, costUsd: event.spentUsd },
    { maxCostUsd: record.limitUsd, autoPause: true },
  );
  const current = base.state;

  if (current.phase === "continued") return same(base, ...effects);

  if (evaluation.state === "exceeded") {
    if (current.phase === "paused") return same(base, ...effects);
    const cause: PauseCause = { kind: "budget" };
    return same({ ...base, state: { phase: "paused", at: event.at, cause } }, ...effects, {
      type: "pause",
      cause,
      reason: evaluation.reason ?? "Budget reached",
    });
  }

  if (current.phase === "paused" && current.cause.kind === "budget") {
    // The spend fell under the limit (the limit was raised, or a price changed): the money no longer holds the work.
    const next: CapState = evaluation.state === "warning" ? { phase: "warned", at: event.at } : OK;
    return same({ ...base, state: next }, ...effects, { type: "resume" });
  }
  if (current.phase === "paused") return same(base, ...effects);

  if (evaluation.state === "warning") {
    if (current.phase === "warned") return same(base, ...effects);
    return same({ ...base, state: { phase: "warned", at: event.at } }, ...effects, {
      type: "warn",
      reason: evaluation.reason ?? "Close to the limit",
    });
  }
  // Under 80%: a warned cap whose spend fell (limit raised) is ok again.
  return same(current.phase === "warned" ? { ...base, state: OK } : base, ...effects);
}

// ---- Anomalies ----

/** What the gateway has seen of one active run. Times are epoch ms; tokens are what its finished turns used. */
export type RunProbe = {
  now: number;
  startedAt: number;
  /** The last time the run changed anything the person could see (a new item, a turn that finished). */
  lastProgressAt: number;
  /** Everything the run read: uncached input, cache reads and cache writes. */
  inputTokens: number;
  outputTokens: number;
};

export type AnomalyLimits = {
  /** A run that shows no progress for this long is stuck. */
  stallMs: number;
  /** A run that read at least this much… */
  heavyInputTokens: number;
  /** …and wrote less than this share of it is spending its context on nothing. */
  minOutputRatio: number;
};

export const DEFAULT_ANOMALY_LIMITS: AnomalyLimits = {
  stallMs: 20 * 60_000,
  heavyInputTokens: 2_000_000,
  minOutputRatio: 0.002,
};

/** The reason a run is anomalous, or null. A stall is judged first: a stuck run is stuck whatever it read. */
export function detectAnomaly(
  probe: RunProbe,
  limits: AnomalyLimits = DEFAULT_ANOMALY_LIMITS,
): Extract<PauseCause, { kind: "anomaly" }>["why"] | null {
  if (probe.now - probe.lastProgressAt >= limits.stallMs) return "stalled";
  if (probe.inputTokens >= limits.heavyInputTokens && probe.outputTokens < probe.inputTokens * limits.minOutputRatio)
    return "heavy-context";
  return null;
}
