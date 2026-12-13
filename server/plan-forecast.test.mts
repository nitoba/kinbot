// "Will my plan last?" (shared/plan-forecast.mts) and the choices behind Usage and limits (shared/plan-usage.mts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SAVINGS_MIN_DAYS,
  daysOfData,
  forecastPlan,
  savingsOf,
  sharesOf,
  weekHeights,
  windowLength,
  type PlanWindow,
} from "../shared/plan-forecast.mts";
import {
  applyPlanPatch,
  currencyOf,
  DEFAULT_PLAN_SETTINGS,
  fromUsd,
  makerOfModel,
  makerOfProvider,
  readPlanSettings,
  thresholdsOf,
  toUsd,
  DEFAULT_RATE,
} from "../shared/plan-usage.mts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-11T12:00:00Z");

/** A weekly window used `percent`, that began `begunAgo` ago and so renews `7 days - begunAgo` from now. */
const weekly = (percent: number, begunAgo: number): PlanWindow => ({
  id: "weekly",
  label: "Weekly",
  percent,
  resetsAt: new Date(NOW + 7 * DAY - begunAgo).toISOString(),
});
const session = (percent: number, begunAgo: number): PlanWindow => ({
  id: "five-hour",
  label: "Session",
  percent,
  resetsAt: new Date(NOW + 5 * HOUR - begunAgo).toISOString(),
});

test("a window's length comes from what T3 calls it", () => {
  assert.equal(windowLength({ id: "weekly", label: "Weekly" }), 7 * DAY);
  assert.equal(windowLength({ id: "five-hour", label: "Session" }), 5 * HOUR);
  assert.equal(windowLength({ id: "x", label: "Opus only (week)" }), 7 * DAY);
  assert.equal(windowLength({ id: "monthly", label: "Credits" }), null);
});

test("no windows, no forecast", () => assert.equal(forecastPlan([], NOW, 80), null));

test("a plan that is used up says when it comes back, from the last window that is used up", () => {
  const forecast = forecastPlan([session(100, 2 * HOUR), weekly(40, 3 * DAY)], NOW, 80);
  assert.equal(forecast?.state, "at-limit");
  assert.equal((forecast as { returnsAt: number }).returnsAt, NOW + 3 * HOUR);
  const both = forecastPlan([session(100, 2 * HOUR), weekly(100, 3 * DAY)], NOW, 80);
  assert.equal((both as { returnsAt: number }).returnsAt, NOW + 4 * DAY);
  // A used-up window T3 gave no renewal for: used up, return unknown.
  const unknown = forecastPlan([{ id: "weekly", label: "Weekly", percent: 100, resetsAt: null }], NOW, 80);
  assert.deepEqual(unknown, { state: "at-limit", percent: 100, returnsAt: null });
});

test("less than two days into a week there is no pace to trust", () => {
  const forecast = forecastPlan([weekly(8, 1.5 * DAY)], NOW, 80);
  assert.equal(forecast?.state, "little-data");
  // A short window is judged by its own third: 2 hours into a 5-hour session is enough.
  assert.equal(forecastPlan([session(30, 1 * HOUR)], NOW, 80)?.state, "little-data");
  assert.equal(forecastPlan([session(30, 2 * HOUR)], NOW, 80)?.state, "lasts");
});

test("at its pace a plan runs out before renewing, or lasts with room to spare", () => {
  // 62% in 4 days: 15.5% a day, 38% left lasts 2.45 days more; 3 days remain, so it runs out first.
  const ends = forecastPlan([weekly(62, 4 * DAY)], NOW, 80);
  assert.equal(ends?.state, "ends");
  assert.ok(Math.abs((ends as { endsAt: number }).endsAt - (NOW + (38 / 62) * 4 * DAY)) < 1000);
  // 30% in 4 days: 7.5% a day, 70% left lasts 9.3 days; it renews in 3, with 6.3 days to spare.
  const lasts = forecastPlan([weekly(30, 4 * DAY)], NOW, 80);
  assert.equal(lasts?.state, "lasts");
  assert.ok(Math.abs((lasts as { slackMs: number }).slackMs - ((70 / 30) * 4 * DAY - 3 * DAY)) < 1000);
  // Nothing used in four days: it lasts, and there is no slack worth naming.
  assert.deepEqual(forecastPlan([weekly(0, 4 * DAY)], NOW, 80), {
    state: "lasts",
    percent: 0,
    renewsAt: NOW + 3 * DAY,
    slackMs: null,
  });
});

test("past the warning line the plan is near the limit, and says when it would run out if it would", () => {
  const near = forecastPlan([weekly(84, 5 * DAY)], NOW, 80);
  assert.equal(near?.state, "near");
  assert.ok((near as { endsAt: number }).endsAt < NOW + 2 * DAY);
  // 85% but at a pace that lasts until it renews (a quiet end of the week): near, with no end named.
  const quiet = forecastPlan([weekly(85, 6.9 * DAY)], NOW, 80);
  assert.equal(quiet?.state, "near");
  assert.equal((quiet as { endsAt: number | null }).endsAt, null);
  // The line is the person's: at 90 the same 84% is not near.
  assert.notEqual(forecastPlan([weekly(84, 5 * DAY)], NOW, 90)?.state, "near");
});

test("the longest window decides, not a busy afternoon", () => {
  const forecast = forecastPlan([session(70, 3 * HOUR), weekly(20, 5 * DAY)], NOW, 80);
  assert.equal(forecast?.state, "lasts");
});

test("a window with no renewal time can't be forecast", () => {
  const forecast = forecastPlan([{ id: "weekly", label: "Weekly", percent: 20, resetsAt: null }], NOW, 80);
  assert.equal(forecast?.state, "little-data");
});

test("the week's bars read against the tallest day", () => {
  assert.deepEqual(weekHeights([0, 2, 4, 0, 1, 0, 0]), [0, 0.5, 1, 0, 0.25, 0, 0]);
  assert.deepEqual(weekHeights([0, 0, 0, 0, 0, 0, 0]), [0, 0, 0, 0, 0, 0, 0]);
});

test("who used most: dollars when every bot has a price, tokens when any has none", () => {
  const priced = sharesOf([
    { bot: "dev", tokens: 100, usd: 6, unpricedTokens: 0 },
    { bot: "atlas", tokens: 900, usd: 4, unpricedTokens: 0 },
  ]);
  assert.equal(priced.by, "usd");
  assert.deepEqual(
    priced.shares.map((share) => [share.bot, share.percent]),
    [
      ["dev", 60],
      ["atlas", 40],
    ],
  );
  assert.equal(priced.shares[0]!.fraction, 1);
  const mixed = sharesOf([
    { bot: "dev", tokens: 100, usd: 0, unpricedTokens: 100 },
    { bot: "atlas", tokens: 300, usd: 4, unpricedTokens: 0 },
    { bot: "idle", tokens: 0, usd: 0, unpricedTokens: 0 },
  ]);
  assert.equal(mixed.by, "tokens");
  assert.deepEqual(
    mixed.shares.map((share) => [share.bot, share.percent]),
    [
      ["atlas", 75],
      ["dev", 25],
    ],
    "a bot that did nothing isn't listed",
  );
  assert.deepEqual(sharesOf([]), { shares: [], by: "tokens" });
});

test("the 'already paid for itself' band needs a week of data, a price, and a plan that is truly ahead", () => {
  const ok = { apiUsd: 211, priceUsd: 100, days: SAVINGS_MIN_DAYS };
  assert.equal(savingsOf(ok)?.ratio, 2.11);
  assert.equal(savingsOf({ ...ok, days: SAVINGS_MIN_DAYS - 1 }), null, "under a week");
  assert.equal(savingsOf({ ...ok, priceUsd: 0 }), null, "no price for the plan");
  assert.equal(savingsOf({ ...ok, apiUsd: 0 }), null, "nothing priced");
  assert.equal(savingsOf({ ...ok, apiUsd: 80 }), null, "the plan hasn't paid for itself, so it isn't told it has");
  assert.equal(savingsOf({ ...ok, apiUsd: 100 })?.ratio, 1);
});

test("days of data counts the first day and today", () => {
  assert.equal(daysOfData(null, "2026-12-11"), 0);
  assert.equal(daysOfData("2026-12-11", "2026-12-11"), 1);
  assert.equal(daysOfData("2026-12-05", "2026-12-11"), 7);
  assert.equal(daysOfData("2026-12-12", "2026-12-11"), 0, "a ledger from the future has nothing");
});

// ---- the choices ----

test("a patch changes what it names and nothing else", () => {
  const next = applyPlanPatch(DEFAULT_PLAN_SETTINGS, { unit: "brl", warnAt: 70 });
  assert.deepEqual(next, { ...DEFAULT_PLAN_SETTINGS, unit: "brl", warnAt: 70 });
  const priced = applyPlanPatch(DEFAULT_PLAN_SETTINGS, { plans: { claudeAgent: { amount: 550, currency: "BRL" } } });
  assert.deepEqual((priced as typeof DEFAULT_PLAN_SETTINGS).plans, { claudeAgent: { amount: 550, currency: "BRL" } });
  const removed = applyPlanPatch(priced as typeof DEFAULT_PLAN_SETTINGS, { plans: { claudeAgent: null } });
  assert.deepEqual((removed as typeof DEFAULT_PLAN_SETTINGS).plans, {});
});

test("a patch that isn't a choice is refused, not saved half way", () => {
  for (const patch of [
    { unit: "euro" },
    { warnAt: 80.5 },
    { warnAt: 99 },
    { pauseAt: 50 },
    { warnAt: 90, pauseAt: 90 },
    { plans: { claudeAgent: { amount: -5, currency: "BRL" } } },
    { plans: { claudeAgent: { amount: 5, currency: "EUR" } } },
    { plans: { "../x": { amount: 5, currency: "USD" } } },
    { plans: [] },
    "unit",
    null,
  ])
    assert.ok("error" in (applyPlanPatch(DEFAULT_PLAN_SETTINGS, patch) as object), JSON.stringify(patch));
  // The warning has to stay under the pause, whichever one moves.
  assert.ok("error" in (applyPlanPatch({ ...DEFAULT_PLAN_SETTINGS, pauseAt: 90 }, { warnAt: 90 }) as object));
});

test("a saved file that is wrong falls back to the defaults, field by field", () => {
  assert.deepEqual(readPlanSettings(null), DEFAULT_PLAN_SETTINGS);
  assert.deepEqual(readPlanSettings("nope"), DEFAULT_PLAN_SETTINGS);
  const read = readPlanSettings({
    unit: "usd",
    warnAt: 5,
    plans: { a: { amount: 10, currency: "USD" }, b: { amount: "x", currency: "USD" } },
  });
  assert.equal(read.unit, "usd");
  assert.equal(read.warnAt, 80, "a warning of 5% isn't one: the default stands");
  assert.deepEqual(read.plans, {}, "one bad price drops the list, never the page");
});

test("thresholds are shares of a limit", () => {
  assert.deepEqual(thresholdsOf({ warnAt: 80, pauseAt: 95 }), { warn: 0.8, pause: 0.95 });
});

test("money moves between reais and dollars at the quote, and a unit has a currency", () => {
  const rate = { ...DEFAULT_RATE, usdBrl: 5 };
  assert.equal(toUsd({ amount: 550, currency: "BRL" }, rate), 110);
  assert.equal(toUsd({ amount: 20, currency: "USD" }, rate), 20);
  assert.equal(fromUsd(10, "BRL", rate), 50);
  assert.equal(fromUsd(10, "USD", rate), 10);
  assert.equal(currencyOf("brl", "en"), "BRL");
  assert.equal(currencyOf("usd", "pt-BR"), "USD");
  assert.equal(currencyOf("percent", "pt-BR"), "BRL");
  assert.equal(currencyOf("percent", "en"), "USD");
});

test("a model's name says whose it is, and so does a provider's", () => {
  assert.equal(makerOfModel("claude-opus-4-7"), "claude");
  assert.equal(makerOfModel("gpt-5.2-codex"), "openai");
  assert.equal(makerOfModel("o3-mini"), "openai");
  assert.equal(makerOfModel("gemini-3-pro"), "gemini");
  assert.equal(makerOfModel("fixture-local"), "other");
  assert.equal(makerOfProvider("claudeAgent"), "claude");
  assert.equal(makerOfProvider("codex"), "openai");
  assert.equal(makerOfProvider("acp", "Gemini CLI"), "gemini");
  assert.equal(makerOfProvider("opencode", "OpenCode"), "other");
});
