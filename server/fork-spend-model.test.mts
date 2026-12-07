// fork: the spend model (shared/spend.mts): scopes, windows, prices from T3, and "cost unknown".
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  costState,
  inScope,
  inWindow,
  priceBookFromT3,
  priceTokens,
  scopeKey,
  shiftDay,
  spendByRun,
  spendOf,
  windowSince,
  windowSpend,
  type PriceBook,
  type SpendEntry,
} from "../shared/spend.mts";

const entry = (over: Partial<SpendEntry> = {}): SpendEntry => ({
  bot: "scout",
  day: "2026-12-07",
  model: "m1",
  tokens: { input: 1_000_000, cached: 0, cacheWrite: 0, output: 100_000 },
  ...over,
});
const prices: PriceBook = { m1: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };

test("a turn is priced from its model's rate, per million tokens", () => {
  assert.equal(priceTokens(entry().tokens, prices.m1), 3 + 1.5);
  const cached = { input: 0, cached: 2_000_000, cacheWrite: 1_000_000, output: 0 };
  assert.equal(priceTokens(cached, prices.m1), 0.6 + 3.75);
});

test("a model with no price, or a missing cache rate for a kind the turn used, is unpriced, never guessed", () => {
  assert.equal(priceTokens(entry().tokens, undefined), null);
  assert.equal(priceTokens({ input: 1, cached: 1, cacheWrite: 0, output: 1 }, { input: 1, output: 1 }), null);
  assert.equal(priceTokens({ input: 1, cached: 0, cacheWrite: 0, output: 1 }, { input: 1, output: 1 }), 2e-6);
});

test("spend keeps the priced dollars and the unpriced tokens apart", () => {
  const spend = spendOf([entry(), entry({ model: "mystery" })], prices);
  assert.equal(spend.usd, 4.5);
  assert.equal(spend.pricedTokens, 1_100_000);
  assert.equal(spend.unpricedTokens, 1_100_000);
  assert.equal(spend.tokens, 2_200_000);
  assert.equal(costState(spend), "partial");
  assert.equal(costState(spendOf([entry({ model: "mystery" })], prices)), "unknown");
  assert.equal(costState(spendOf([entry()], prices)), "known");
  assert.equal(costState(spendOf([], prices)), "none");
});

test("windows end today: today, the last seven days, the month so far", () => {
  const today = "2026-12-07";
  assert.equal(windowSince("today", today), "2026-12-07");
  assert.equal(windowSince("week", today), "2026-12-01");
  assert.equal(windowSince("month", today), "2026-12-01");
  assert.equal(windowSince("week", "2026-12-03"), "2026-11-27");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(inWindow("2026-12-08", "week", today), false);
  const spend = windowSpend(
    [entry({ day: "2026-12-07" }), entry({ day: "2026-12-02" }), entry({ day: "2026-11-30" })],
    prices,
    "2026-12-07",
  );
  assert.deepEqual([spend.today.turns, spend.week.turns, spend.month.turns], [1, 2, 2]);
  assert.equal(windowSpend([entry({ day: "2026-11-30" })], prices, "2026-12-07").month.turns, 0);
});

test("scopes pick a bot, one of its chats, or one run of a routine", () => {
  const a = entry({ thread: "t1" });
  const b = entry({ thread: "t2", task: "task-1", run: "run-1" });
  const other = entry({ bot: "other", thread: "t1" });
  assert.equal(inScope(a, { kind: "bot", bot: "scout" }), true);
  assert.equal(inScope(other, { kind: "bot", bot: "scout" }), false);
  assert.equal(inScope(a, { kind: "chat", bot: "scout", thread: "t1" }), true);
  assert.equal(inScope(b, { kind: "chat", bot: "scout", thread: "t1" }), false);
  assert.equal(inScope(b, { kind: "routine-run", task: "task-1", run: "run-1" }), true);
  assert.equal(inScope(a, { kind: "routine-run", task: "task-1", run: "run-1" }), false);
  assert.equal(scopeKey({ kind: "routine-run", task: "x", run: "y" }), "run:x:y");
});

test("spend per run groups a routine's turns by run and ignores turns with no run", () => {
  const runs = spendByRun(
    [
      entry({ task: "t", run: "r1" }),
      entry({ task: "t", run: "r1" }),
      entry({ task: "t", run: "r2" }),
      entry({ task: "t" }),
      entry({ task: "other", run: "r1" }),
    ],
    prices,
    "t",
  );
  assert.deepEqual(Object.keys(runs).toSorted(), ["r1", "r2"]);
  assert.equal(runs.r1!.turns, 2);
  assert.equal(runs.r1!.usd, 9);
});

test("T3's own overrides price a model, and aliases reuse a price", () => {
  const book = priceBookFromT3({
    overrides: {
      "model-x": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8, cacheReadCostPerMillionTokens: 0.2 },
      junk: { inputCostPerMillionTokens: "2" },
    },
    aliases: { "model-x-latest": "model-x", dangling: "nowhere" },
  });
  assert.deepEqual(book["model-x"], { input: 2, output: 8, cacheRead: 0.2 });
  assert.deepEqual(book["model-x-latest"], book["model-x"]);
  assert.equal(book.junk, undefined);
  assert.equal(book.dangling, undefined);
});

const bucket = (model: string, over: Record<string, unknown> = {}) => ({
  provider: "claudeAgent",
  model,
  costUsd: 99,
  totals: {
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 2_000_000,
    cacheCreationTokens: 0,
    outputTokens: 500_000,
  },
  categoryCostUsd: { input: 3, cacheRead: 0.6, cacheWrite: 0, output: 7.5 },
  ...over,
});

test("T3's usage summary gives a rate only where T3 split the cost by kind, and an override wins", () => {
  const book = priceBookFromT3({
    buckets: [
      bucket("split"),
      bucket("blended", { categoryCostUsd: undefined }),
      bucket("empty", { totals: { outputTokens: 0 } }),
    ],
    overrides: { split: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 1 } },
  });
  assert.deepEqual(Object.keys(book), ["split"]);
  assert.deepEqual(book.split, { input: 1, output: 1 });
  const unoverridden = priceBookFromT3({ buckets: [bucket("split")] });
  assert.deepEqual(unoverridden.split, { input: 3, output: 15, cacheRead: 0.3 });
  // T3 did not price the cache writes (no tokens): a turn that wrote cache is unpriced rather than free.
  assert.equal(priceTokens({ input: 0, cached: 0, cacheWrite: 5, output: 0 }, unoverridden.split), null);
});

test("garbage from T3 gives an empty price book, not an error", () => {
  assert.deepEqual(priceBookFromT3({}), {});
  assert.deepEqual(priceBookFromT3({ buckets: "x", overrides: [], aliases: 3 }), {});
  assert.deepEqual(priceBookFromT3({ buckets: [null, 4, { model: 1 }] }), {});
});

test("a bucket where T3 could not price some records gives no rate: its split cost under-counts the tokens", () => {
  const book = priceBookFromT3({
    buckets: [bucket("whole"), bucket("partial", { unpricedRecords: 3 }), bucket("clean", { unpricedRecords: 0 })],
  });
  assert.deepEqual(Object.keys(book).toSorted(), ["clean", "whole"]);
});
