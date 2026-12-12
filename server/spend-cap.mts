// The cap state machine (issue #56). Pure: it takes a record, an event and the clock, and answers the new record
// plus the effects the gateway must carry out. It decides nothing about T3; `spend.mts` does the carrying out.
//
// The thresholds are `evaluateBudget`'s (a warning at 80% of a USD limit, "exceeded" at 100%), so a cap and a budget
// never disagree about when to speak.
import type { CapRecord, CapState, PauseCause } from "../shared/spend-cap.mts";
import { evaluateBudget } from "./bot-usage.mts";

export type CapEffect =
  { type: "warn"; reason: string } | { type: "pause"; cause: PauseCause; reason: string } | { type: "resume" };

/**
 * The share of a limit at which a cap warns and at which it pauses (Settings › Usage and limits, #290). Absent is what a cap
 * always was: warn at 80%, pause at 100%. An event carries them, so a change in Settings is judged on the next spend.
 */
export type CapThresholds = { warn: number; pause: number };
export const DEFAULT_THRESHOLDS: CapThresholds = { warn: 0.8, pause: 1 };

export type CapEvent =
  /** `spentUsd` is what the cap's period has cost so far; `period` names it (a month, or a run id). */
  | { type: "spend"; spentUsd: number; period: string; at: string; thresholds?: CapThresholds }
  | { type: "anomaly"; why: Extract<PauseCause, { kind: "anomaly" }>["why"]; at: string }
  /**
   * "Continue anyway". `spentUsd` is what the period has cost: after an anomaly the budget is judged by it before anything
   * is switched on, so a bot already over its limit goes from one pause to the other without being lifted in between.
   */
  | { type: "continue"; at: string; spentUsd?: number; thresholds?: CapThresholds }
  /** The person changed the limit. `spentUsd` is what the period has cost: the new limit is judged against it at once. */
  | { type: "limit-changed"; limitUsd: number; spentUsd: number; at: string; thresholds?: CapThresholds }
  /** The person saw the 80% warning of this period. */
  | { type: "seen"; at: string };

export type CapStep = { record: CapRecord; effects: CapEffect[] };

const OK: CapState = { phase: "ok" };

export function newCapRecord(limitUsd: number, period: string): CapRecord {
  return { limitUsd, period, state: OK };
}

const same = (record: CapRecord, ...effects: CapEffect[]): CapStep => ({ record, effects });

const withoutSeen = (record: CapRecord): CapRecord => {
  const next = { ...record };
  delete next.warnSeenAt;
  return next;
};

/** When the person was warned in this period, if they were: kept through an anomaly pause, so the warning isn't sent twice. */
const warnedAtOf = (state: CapState): string | undefined =>
  state.phase === "warned" ? state.at : state.phase === "ok" ? undefined : state.warnedAt;

/**
 * One step. Every event is idempotent: the same `spend` twice gives the second time no effect, so a retry, a restart or
 * two callers racing cannot notify twice or pause twice.
 */
export function stepCap(record: CapRecord, event: CapEvent): CapStep {
  const { state } = record;

  if (event.type === "limit-changed") {
    // A paused-by-anomaly cap keeps its pause: raising the money limit does not make a stuck run healthy.
    if (state.phase === "paused" && state.cause.kind === "anomaly") {
      // A new limit also ends the person's choice to go past the old budget.
      const { pastBudgetAt: _gone, ...held } = state;
      return same({ ...withoutSeen(record), limitUsd: event.limitUsd, state: held });
    }
    // The cap starts over, but is judged against what was spent before anything is lifted: a limit that is still under
    // the spend keeps the pause, so T3's routines and the person's phone are not switched on and off again.
    return judgeSpend(
      { ...withoutSeen(record), limitUsd: event.limitUsd, state: OK },
      state,
      event.spentUsd,
      event.at,
      true,
      event.thresholds,
    );
  }

  if (event.type === "seen") {
    // Only a standing warning can be seen, and once is enough for the period.
    if (state.phase !== "warned" || record.warnSeenAt) return same(record);
    return same({ ...record, warnSeenAt: event.at });
  }

  if (event.type === "continue") {
    if (state.phase !== "paused") return same(record);
    // A person who had gone past the budget and was then stopped for a stuck run is still past the budget.
    if (state.pastBudgetAt)
      return same({ ...record, state: { phase: "continued", at: event.at, after: "budget" } }, { type: "resume" });
    const continued: CapState = {
      phase: "continued",
      at: event.at,
      after: state.cause.kind,
      ...(state.warnedAt ? { warnedAt: state.warnedAt } : {}),
    };
    // Past an anomaly the budget is judged first: lifting and pausing again would switch the routines on and off.
    if (state.cause.kind === "anomaly" && event.spentUsd !== undefined)
      return judgeSpend({ ...record, state: continued }, state, event.spentUsd, event.at, false, event.thresholds);
    return same({ ...record, state: continued }, { type: "resume" });
  }

  if (event.type === "anomaly") {
    // A pause that stands needs no second one. Past a budget pause the stuck-run guard stays on.
    if (state.phase === "paused") return same(record);
    const cause: PauseCause = { kind: "anomaly", why: event.why };
    const warnedAt = warnedAtOf(state);
    const pastBudgetAt = state.phase === "continued" && state.after === "budget" ? state.at : undefined;
    return same(
      {
        ...record,
        state: {
          phase: "paused",
          at: event.at,
          cause,
          ...(warnedAt ? { warnedAt } : {}),
          ...(pastBudgetAt ? { pastBudgetAt } : {}),
        },
      },
      { type: "pause", cause, reason: "A run looks stuck" },
    );
  }

  // spend. A new period starts the cap over, except for an anomaly pause: a stuck run is no healthier at midnight, so
  // only a person lifts it (what the old period decided, the budget continue and the warning, doesn't follow it).
  const next: CapState =
    state.phase === "paused" && state.cause.kind === "anomaly"
      ? { phase: "paused", at: state.at, cause: state.cause }
      : OK;
  const base: CapRecord =
    event.period === record.period ? record : { ...withoutSeen(record), period: event.period, state: next };
  return judgeSpend(base, state, event.spentUsd, event.at, false, event.thresholds);
}

/**
 * `start` is the record to judge (a new period or a new limit starts it at `ok`); `prior` is the state it had before, which
 * says what must be lifted. `held`: the limit changed, not the period, so a budget pause that the spend still deserves stands.
 * A pause is lifted only if the cap does not end up paused: from one pause to another nothing is switched on in between.
 */
function judgeSpend(
  start: CapRecord,
  prior: CapState,
  spentUsd: number,
  at: string,
  held: boolean,
  thresholds: CapThresholds = DEFAULT_THRESHOLDS,
): CapStep {
  const step = judgeCore(start, prior, spentUsd, at, held, thresholds);
  const lifts =
    prior.phase === "paused" &&
    step.record.state.phase !== "paused" &&
    !step.effects.some((effect) => effect.type === "resume");
  return lifts ? same(step.record, { type: "resume" }, ...step.effects) : step;
}

function judgeCore(
  start: CapRecord,
  prior: CapState,
  spentUsd: number,
  at: string,
  held: boolean,
  { warn, pause }: CapThresholds,
): CapStep {
  let base = start;
  // `evaluateBudget` is asked about the pause line (`pause` of the limit) and told the warning's share of that line. At the
  // defaults (80%, 100%) this is the question it was always asked, in the words it always used.
  const evaluation = evaluateBudget(
    { tokens: 0, costUsd: spentUsd },
    { maxCostUsd: base.limitUsd * pause, warnRatio: warn / pause, autoPause: true },
  );
  if (pause !== 1 && evaluation.state !== "ok") {
    const share = Math.round((evaluation.state === "exceeded" ? pause : warn) * 100);
    evaluation.reason = `${evaluation.state === "exceeded" ? "Reached" : "Approaching"} ${share}% of the cost limit ($${spentUsd.toFixed(2)} / $${base.limitUsd.toFixed(2)})`;
  }
  let current = base.state;

  if (current.phase === "continued") {
    // Past a budget pause the money stays quiet for the period. Past an anomaly it was never the problem: judge by spend.
    if (current.after === "budget") return same(base);
    current = current.warnedAt ? { phase: "warned", at: current.warnedAt } : OK;
    base = { ...base, state: current };
  }

  // A pause stands. Within a period a cap only goes up (ok, warned, paused): a smaller spend is not news that the money
  // came back, it is T3 with no prices (restarting, not up yet) or a ledger pruned empty, and acting on it would
  // switch the routines on and tell the person "running again" for a bot that is not. What lifts a pause is a person
  // (a new limit, Continue anyway) or the end of the period.
  if (current.phase === "paused") return same(base);

  if (evaluation.state === "exceeded") {
    if (held && prior.phase === "paused" && prior.cause.kind === "budget") return same({ ...base, state: prior });
    const cause: PauseCause = { kind: "budget" };
    return same(
      { ...base, state: { phase: "paused", at, cause } },
      {
        type: "pause",
        cause,
        reason: evaluation.reason ?? "Budget reached",
      },
    );
  }

  if (evaluation.state === "warning") {
    if (current.phase === "warned") return same(base);
    return same(
      { ...base, state: { phase: "warned", at } },
      {
        type: "warn",
        reason: evaluation.reason ?? "Close to the limit",
      },
    );
  }
  // Under 80%: a warned cap stays warned (a new limit is what starts it over, through `limit-changed`).
  return same(base);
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
