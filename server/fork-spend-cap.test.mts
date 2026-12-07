// fork: the cap state machine and the anomaly detector (server/fork-spend-cap.mts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { capKey, capPercent, parseCapKey, pauseReason } from "../shared/spend-cap.mts";
import {
  DEFAULT_ANOMALY_LIMITS,
  detectAnomaly,
  newCapRecord,
  stepCap,
  type CapEvent,
  type CapStep,
} from "./fork-spend-cap.mts";

const T = "2026-12-07T10:00:00.000Z";
const spend = (spentUsd: number, period = "2026-12"): CapEvent => ({ type: "spend", spentUsd, period, at: T });
const run = (events: CapEvent[], limit = 10) => {
  let record = newCapRecord(limit, "2026-12");
  const effects: string[][] = [];
  for (const event of events) {
    const step: CapStep = stepCap(record, event);
    record = step.record;
    effects.push(step.effects.map((effect) => effect.type));
  }
  return { record, effects };
};

test("under 80% nothing happens; 80% warns once; 100% pauses once", () => {
  const { record, effects } = run([spend(2), spend(8), spend(8.5), spend(9.9), spend(10), spend(12)]);
  assert.deepEqual(effects, [[], ["warn"], [], [], ["pause"], []]);
  assert.equal(record.state.phase, "paused");
});

test("a jump over 80% straight to 100% pauses and does not also warn", () => {
  const { effects, record } = run([spend(1), spend(11)]);
  assert.deepEqual(effects, [[], ["pause"]]);
  assert.deepEqual(record.state.phase === "paused" && record.state.cause, { kind: "budget" });
});

test("the same spend twice is the same state and no second effect (retries are safe)", () => {
  const first = stepCap(newCapRecord(10, "2026-12"), spend(9));
  const again = stepCap(first.record, spend(9));
  assert.deepEqual(again.effects, []);
  assert.deepEqual(again.record, first.record);
});

test("Continue anyway resumes, and the cap stays quiet for the rest of the period", () => {
  const { record, effects } = run([spend(11), { type: "continue", at: T }, spend(15), spend(40)]);
  assert.deepEqual(effects, [["pause"], ["resume"], [], []]);
  assert.equal(record.state.phase, "continued");
});

test("Continue anyway on a cap that is not paused does nothing", () => {
  const { effects, record } = run([spend(1), { type: "continue", at: T }]);
  assert.deepEqual(effects, [[], []]);
  assert.equal(record.state.phase, "ok");
});

test("a new month starts over: warned and continued caps are ok again, and a paused one resumes", () => {
  const next = (spentUsd: number) => spend(spentUsd, "2027-01");
  const warned = run([spend(9), next(1)]);
  assert.equal(warned.record.state.phase, "ok");
  assert.equal(warned.record.period, "2027-01");
  const continued = run([spend(11), { type: "continue", at: T }, next(11)]);
  assert.equal(continued.record.state.phase, "paused");
  const paused = run([spend(11), next(1)]);
  assert.deepEqual(paused.effects, [["pause"], ["resume"]]);
  assert.equal(paused.record.state.phase, "ok");
});

const limit = (limitUsd: number, spentUsd: number): CapEvent => ({ type: "limit-changed", limitUsd, spentUsd, at: T });

test("raising the limit lifts a budget pause and starts the cap over", () => {
  let step = stepCap(newCapRecord(10, "2026-12"), spend(11));
  step = stepCap(step.record, limit(50, 11));
  assert.deepEqual(
    step.effects.map((e) => e.type),
    ["resume"],
  );
  assert.equal(step.record.limitUsd, 50);
  assert.equal(step.record.state.phase, "ok");
  assert.deepEqual(stepCap(step.record, spend(11)).effects, []);
  // And lowering it under the spend pauses at once, with no second look needed.
  const low = stepCap(step.record, limit(5, 11));
  assert.deepEqual(
    low.effects.map((e) => e.type),
    ["pause"],
  );
});

test("a limit still under the spend keeps a budget pause as it is: nothing is lifted and nothing is paused again", () => {
  const paused = stepCap(newCapRecord(10, "2026-12"), spend(12));
  const raised = stepCap(paused.record, limit(11, 12));
  assert.deepEqual(raised.effects, []);
  assert.equal(raised.record.limitUsd, 11);
  assert.deepEqual(raised.record.state, paused.record.state, "it stays the same pause, not a new one");
  // Raised to 14 the spend is at 86%: lifted, with the 80% warning that now applies.
  const near = stepCap(paused.record, limit(14, 12));
  assert.deepEqual(
    near.effects.map((e) => e.type),
    ["resume", "warn"],
  );
  assert.equal(near.record.state.phase, "warned");
});

test("within a period a cap only goes up: a smaller spend (T3 with no prices) lifts no pause and lowers no warning", () => {
  const paused = run([spend(12), spend(0), spend(8.5), spend(1)]);
  assert.deepEqual(paused.effects, [["pause"], [], [], []]);
  assert.deepEqual(paused.record.state.phase === "paused" && paused.record.state.cause, { kind: "budget" });
  const warned = run([spend(8.5), spend(0), spend(2)]);
  assert.deepEqual(warned.effects, [["warn"], [], []]);
  assert.equal(warned.record.state.phase, "warned");
  // What does lift a budget pause: the person's limit, Continue anyway, or the period (a new month) ending.
  assert.deepEqual(
    stepCap(paused.record, limit(50, 12)).effects.map((e) => e.type),
    ["resume"],
  );
  assert.deepEqual(
    stepCap(paused.record, cont()).effects.map((e) => e.type),
    ["resume"],
  );
  assert.deepEqual(
    stepCap(paused.record, spend(0, "2027-01")).effects.map((e) => e.type),
    ["resume"],
  );
});

test("an anomaly pause survives a new period: a stuck run is no healthier at midnight", () => {
  const held = run([anomaly("heavy-context"), spend(1, "2027-01"), spend(1, "2027-01")]);
  assert.deepEqual(held.effects, [["pause"], [], []], "nothing is lifted, and nobody is told it is running again");
  assert.deepEqual(held.record.state.phase === "paused" && held.record.state.cause, {
    kind: "anomaly",
    why: "heavy-context",
  });
  assert.equal(held.record.period, "2027-01", "but the cap counts the new month from now on");
  // What the old month decided doesn't follow it: the choice to go past that budget, and the warning, are over.
  const old = run([spend(11), cont(), anomaly(), spend(1, "2027-01")]).record;
  assert.equal(old.state.phase === "paused" && old.state.pastBudgetAt, undefined);
  const after = stepCap(old, cont(14));
  assert.deepEqual(after.record.state.phase === "paused" && after.record.state.cause, { kind: "budget" });
});

test("an anomaly pauses; raising the money limit does not lift an anomaly pause; Continue anyway does", () => {
  let step = stepCap(newCapRecord(10, "2026-12"), { type: "anomaly", why: "stalled", at: T });
  assert.deepEqual(
    step.effects.map((e) => e.type),
    ["pause"],
  );
  assert.deepEqual(stepCap(step.record, { type: "anomaly", why: "stalled", at: T }).effects, []);
  step = stepCap(step.record, limit(99, 0));
  assert.equal(step.record.state.phase, "paused");
  assert.deepEqual(step.effects, []);
  assert.equal(stepCap(step.record, spend(0)).record.state.phase, "paused");
  step = stepCap(step.record, { type: "continue", at: T });
  assert.equal(step.record.state.phase, "continued");
  // The person went on past the anomaly, not past the money: a later stuck run is stopped like the first.
  assert.deepEqual(
    stepCap(step.record, { type: "anomaly", why: "stalled", at: T }).effects.map((e) => e.type),
    ["pause"],
  );
});

test("cap keys round-trip and refuse anything that is not a bot slug or a task id", () => {
  assert.equal(capKey({ kind: "bot", bot: "scout" }), "bot:scout");
  assert.deepEqual(parseCapKey("bot:scout"), { kind: "bot", bot: "scout" });
  assert.deepEqual(parseCapKey("routine:task-1"), { kind: "routine", task: "task-1" });
  assert.equal(parseCapKey("bot:../x"), null);
  assert.equal(parseCapKey("chat:x"), null);
  assert.equal(capPercent(8, 10), 80);
  assert.equal(capPercent(1, 0), 0);
  assert.equal(pauseReason({ kind: "budget" }), "Paused by budget");
});

const probe = (over: Partial<Parameters<typeof detectAnomaly>[0]> = {}) => ({
  now: 100 * 60_000,
  startedAt: 0,
  lastProgressAt: 99 * 60_000,
  inputTokens: 1_000,
  outputTokens: 500,
  ...over,
});

test("a long turn with no output is stalled; one that keeps making progress is not", () => {
  assert.equal(detectAnomaly(probe({ lastProgressAt: 70 * 60_000 })), "stalled");
  assert.equal(detectAnomaly(probe({ lastProgressAt: 80 * 60_000 + 1 })), null);
  assert.equal(detectAnomaly(probe({ lastProgressAt: 80 * 60_000 })), "stalled");
  assert.equal(detectAnomaly(probe({ startedAt: 0, now: 600 * 60_000, lastProgressAt: 599 * 60_000 })), null);
});

test("a run that read a lot and wrote almost nothing is a heavy-context anomaly", () => {
  const heavy = DEFAULT_ANOMALY_LIMITS.heavyInputTokens;
  assert.equal(detectAnomaly(probe({ inputTokens: heavy, outputTokens: 100 })), "heavy-context");
  assert.equal(detectAnomaly(probe({ inputTokens: heavy, outputTokens: heavy * 0.01 })), null);
  assert.equal(detectAnomaly(probe({ inputTokens: heavy - 1, outputTokens: 0 })), null);
  // The limits are the caller's to change.
  assert.equal(
    detectAnomaly(probe({ lastProgressAt: 90 * 60_000 }), { ...DEFAULT_ANOMALY_LIMITS, stallMs: 5 * 60_000 }),
    "stalled",
  );
});

const anomaly = (why: "stalled" | "heavy-context" = "heavy-context"): CapEvent => ({ type: "anomaly", why, at: T });

test("Continue anyway after an anomaly goes back to real spend: the money cap still holds this month", () => {
  const { record, effects } = run([anomaly(), { type: "continue", at: T }, spend(2), spend(8.5), spend(12)]);
  assert.deepEqual(effects, [["pause"], ["resume"], [], ["warn"], ["pause"]]);
  assert.deepEqual(record.state.phase === "paused" && record.state.cause, { kind: "budget" });
});

test("Continue anyway after a budget pause still silences the budget for the period", () => {
  const { record, effects } = run([spend(11), { type: "continue", at: T }, spend(40)]);
  assert.deepEqual(effects, [["pause"], ["resume"], []]);
  assert.equal(record.state.phase, "continued");
});

test("a cap warned before its anomaly is not warned again after Continue anyway", () => {
  const { record, effects } = run([spend(8.5), anomaly("stalled"), { type: "continue", at: T }, spend(8.7)]);
  assert.deepEqual(effects, [["warn"], ["pause"], ["resume"], []]);
  assert.equal(record.state.phase, "warned");
});

const cont = (spentUsd?: number): CapEvent => ({
  type: "continue",
  at: T,
  ...(spentUsd === undefined ? {} : { spentUsd }),
});

test("a second anomaly after Continue anyway pauses again", () => {
  const again = run([anomaly(), cont(), spend(1), anomaly("stalled")]);
  assert.deepEqual(again.effects, [["pause"], ["resume"], [], ["pause"]]);
});

test("the stuck-run guard stays on after Continue anyway on a budget pause: an anomaly pauses the bot", () => {
  const { record, effects } = run([spend(11), cont(), anomaly("stalled")]);
  assert.deepEqual(effects, [["pause"], ["resume"], ["pause"]]);
  assert.deepEqual(record.state.phase === "paused" && record.state.cause, { kind: "anomaly", why: "stalled" });
});

test("continuing past that anomaly keeps the budget quiet: the person had already gone past it for the period", () => {
  const { record, effects } = run([spend(11), cont(), anomaly(), cont(), spend(40), spend(80), anomaly("stalled")]);
  assert.deepEqual(effects, [["pause"], ["resume"], ["pause"], ["resume"], [], [], ["pause"]]);
  assert.equal(record.state.phase, "paused", "the guard went on watching, and stopped the next stuck run");
  const quiet = run([spend(11), cont(), anomaly(), cont(), spend(80)]);
  assert.equal(quiet.record.state.phase, "continued");
});

test("a new limit ends the choice to go past the budget, even while an anomaly holds the bot", () => {
  const held = run([spend(11), cont(), anomaly()]).record;
  const raised = stepCap(held, limit(12, 11));
  assert.equal(raised.record.state.phase, "paused", "the anomaly pause stands");
  // Continuing past the anomaly now goes back to real spend: $14 is over $12.
  const after = stepCap(raised.record, cont(14));
  assert.deepEqual(after.record.state.phase === "paused" && after.record.state.cause, { kind: "budget" });
});

test("Continue anyway after an anomaly, over the limit, goes from one pause to the other: nothing is lifted", () => {
  const { effects, record } = run([anomaly(), cont(12)]);
  assert.deepEqual(effects, [["pause"], ["pause"]], "no 'resume', so no routines switched on and off again");
  assert.deepEqual(record.state.phase === "paused" && record.state.cause, { kind: "budget" });
});

test("Continue anyway after an anomaly, under the limit, resumes; near it, resumes and warns once", () => {
  const under = run([anomaly(), cont(2)]);
  assert.deepEqual(under.effects, [["pause"], ["resume"]]);
  assert.equal(under.record.state.phase, "ok");
  const near = run([anomaly(), cont(8.5)]);
  assert.deepEqual(near.effects, [["pause"], ["resume", "warn"]]);
  assert.equal(near.record.state.phase, "warned");
});

const seen = (at = T): CapEvent => ({ type: "seen", at });

test("an 80% warning seen by the person stays seen for the period, and only for the period", () => {
  const warned = run([spend(8.5)]).record;
  const marked = stepCap(warned, seen());
  assert.equal(marked.record.warnSeenAt, T);
  assert.deepEqual(marked.effects, []);
  assert.deepEqual(stepCap(marked.record, seen("later")).record.warnSeenAt, T, "seen twice is seen once");
  // More spend in the same period brings no new warning and doesn't unsee it.
  assert.equal(stepCap(marked.record, spend(9)).record.warnSeenAt, T);
  // A new period and a new limit each start the cap over.
  assert.equal(stepCap(marked.record, spend(1, "2027-01")).record.warnSeenAt, undefined);
  assert.equal(stepCap(marked.record, limit(50, 8.5)).record.warnSeenAt, undefined);
});

test("only a warning can be seen: an ok cap and a paused one ignore it", () => {
  assert.equal(stepCap(newCapRecord(10, "2026-12"), seen()).record.warnSeenAt, undefined);
  const paused = run([spend(12)]).record;
  assert.equal(stepCap(paused, seen()).record.warnSeenAt, undefined);
});
