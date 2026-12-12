// Usage and limits on the gateway (server/plan-usage.mts): the facts read out of the ledger, the quote of the dollar, the saved
// choices, and the thresholds the cap state machine is lent.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_PLAN_SETTINGS, DEFAULT_RATE } from "../shared/plan-usage.mts";
import type { UsageEntry } from "./bot-usage.mts";
import { buildPlanFacts, createPlanUsage, createRateSource, parseRate, weekOf } from "./plan-usage.mts";
import { newCapRecord, stepCap } from "./spend-cap.mts";

const entry = (day: string, bot: string, model: string, input: number, output = 0): UsageEntry => ({
  key: `${day}:${bot}:${model}:${input}`,
  day,
  bot,
  source: "you",
  model,
  input,
  cached: 0,
  cacheWrite: 0,
  output,
});

// 2026-12-11 is a Friday: its week is Monday the 7th to Sunday the 13th.
const TODAY = "2026-12-11";
const PRICES = { "claude-opus": { input: 10, output: 50 } };

test("a week is Monday to Sunday, whichever day of it today is", () => {
  assert.deepEqual(weekOf("2026-12-11"), [
    "2026-12-07",
    "2026-12-08",
    "2026-12-09",
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
  ]);
  assert.equal(weekOf("2026-12-07")[0], "2026-12-07", "Monday starts its own week");
  assert.equal(weekOf("2026-12-13")[0], "2026-12-07", "Sunday ends it");
  assert.equal(weekOf("2027-01-01")[0], "2026-12-28", "across the new year");
});

test("the facts: this month priced in dollars, this week by day and by bot, per maker", () => {
  const facts = buildPlanFacts({
    entries: [
      entry("2026-11-30", "atlas", "claude-opus", 1_000_000), // last month: not this month's, not this week's
      entry("2026-12-02", "atlas", "claude-opus", 1_000_000), // this month, not this week: $10
      entry("2026-12-08", "atlas", "claude-opus", 500_000, 100_000), // Tuesday: $5 + $5
      entry("2026-12-11", "dev", "claude-opus", 200_000), // today: $2
      entry("2026-12-11", "dev", "gpt-5-codex", 400_000), // no price: tokens only
      entry("2026-12-12", "atlas", "claude-opus", 999), // tomorrow (a clock that moved back): ignored
    ],
    prices: PRICES,
    today: TODAY,
    zone: "UTC",
  });
  assert.equal(facts.since, "2026-11-30");
  assert.equal(facts.makers.claude.monthUsd, 22);
  assert.equal(facts.makers.claude.monthTokens, 1_800_000);
  assert.equal(facts.makers.claude.monthUnpricedTokens, 0);
  assert.deepEqual(facts.makers.claude.week, [0, 600_000, 0, 0, 200_000, 0, 0]);
  assert.equal(facts.makers.openai.monthUsd, 0);
  assert.equal(facts.makers.openai.monthUnpricedTokens, 400_000, "no price: counted, never turned into dollars");
  assert.deepEqual(
    facts.bots.toSorted((a, b) => a.bot.localeCompare(b.bot)),
    [
      { bot: "atlas", tokens: 600_000, usd: 10, unpricedTokens: 0 },
      { bot: "dev", tokens: 600_000, usd: 2, unpricedTokens: 400_000 },
    ],
  );
});

test("an empty ledger is an empty week, not an error", () => {
  const facts = buildPlanFacts({ entries: [], prices: {}, today: TODAY, zone: "UTC" });
  assert.equal(facts.since, null);
  assert.deepEqual(facts.bots, []);
  assert.deepEqual(facts.makers.claude.week, [0, 0, 0, 0, 0, 0, 0]);
});

const withDir = async (run: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? tmpdir(), "plan-usage-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("the quote: read once, kept, and never believed when it makes no sense", async () => {
  assert.equal(parseRate({ result: "success", rates: { BRL: 5.43 } }), 5.43);
  for (const body of [
    null,
    {},
    { result: "error" },
    { result: "success", rates: { BRL: "5" } },
    { result: "success", rates: { BRL: 0.5 } },
    { result: "success", rates: { BRL: 500 } },
  ])
    assert.equal(parseRate(body), null, JSON.stringify(body));

  await withDir(async (dir) => {
    const file = path.join(dir, "fx.json");
    let clock = Date.parse("2026-12-11T10:00:00Z");
    let wanted = false;
    const calls: string[] = [];
    let answer: unknown = { result: "success", rates: { BRL: 5.43 } };
    const fetcher = (async (url: string) => {
      calls.push(String(url));
      if (answer === "down") throw new Error("offline");
      return { ok: true, json: async () => answer };
    }) as unknown as typeof fetch;
    const source = createRateSource({ file, needed: async () => wanted, fetcher, now: () => clock });

    // Nobody needs reais: nothing is asked of the internet, and the default stands in, marked as one.
    assert.deepEqual(await source.get(), DEFAULT_RATE);
    await source.settled();
    assert.equal(calls.length, 0);

    // Somebody does: the first answer is still the default (it never waits), the next is the quote.
    wanted = true;
    assert.equal((await source.get()).source, "default");
    await source.settled();
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.startsWith("https://"), "https only");
    const read = await source.get();
    assert.deepEqual([read.usdBrl, read.source], [5.43, "live"]);
    assert.equal(JSON.parse(await readFile(file, "utf8")).usdBrl, 5.43);

    // Within twelve hours it is not asked again.
    clock += 11 * 3_600_000;
    await source.get();
    await source.settled();
    assert.equal(calls.length, 1);

    // After that it is, and a read that fails leaves the last quote, now called saved.
    clock += 2 * 3_600_000;
    answer = "down";
    const stale = await source.get();
    await source.settled();
    assert.equal(calls.length, 2);
    assert.deepEqual([stale.usdBrl, stale.source], [5.43, "saved"]);
    answer = { result: "success", rates: { BRL: 9999 } };
    clock += 13 * 3_600_000;
    await source.get();
    await source.settled();
    assert.equal((await source.get()).usdBrl, 5.43, "a quote that makes no sense is not kept");

    // A new process starts from the file.
    const again = createRateSource({ file, needed: async () => false, fetcher, now: () => clock });
    assert.deepEqual([(await again.get()).usdBrl, (await again.get()).source], [5.43, "saved"]);
  });
});

test("the choices: saved to a file, validated, and a change judges the caps again", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "plan-usage.json");
    let judged = 0;
    const plan = createPlanUsage({
      file,
      entries: async () => [entry(TODAY, "atlas", "claude-opus", 100_000)],
      prices: async () => PRICES,
      zone: async () => "UTC",
      rate: async () => DEFAULT_RATE,
      changed: () => void judged++,
      now: () => Date.parse("2026-12-11T12:00:00Z"),
    });
    assert.deepEqual(await plan.settings(), DEFAULT_PLAN_SETTINGS);
    assert.equal(await plan.wantsReais(), false);
    assert.deepEqual(await plan.thresholds(), { warn: 0.8, pause: 1 }, "an install that never chose behaves as before");

    await plan.update({
      unit: "brl",
      warnAt: 70,
      pauseAt: 95,
      plans: { claudeAgent: { amount: 550, currency: "BRL" } },
    });
    assert.equal(judged, 1);
    assert.deepEqual(await plan.thresholds(), { warn: 0.7, pause: 0.95 });
    assert.equal(await plan.wantsReais(), true);
    assert.equal(JSON.parse(await readFile(file, "utf8")).plans.claudeAgent.amount, 550);

    await plan.update({ unit: "brl" }); // nothing changed: no second judging
    assert.equal(judged, 1);
    await assert.rejects(plan.update({ warnAt: 99 }), { status: 400 });
    await assert.rejects(plan.update({ unit: "gold" }), { status: 400 });
    assert.equal((await plan.settings()).warnAt, 70, "a refused patch changes nothing");

    const view = await plan.view();
    assert.equal(view.facts.today, TODAY);
    assert.equal(view.facts.makers.claude.monthUsd, 1);
    assert.equal(view.settings.unit, "brl");

    // A new process reads what was saved.
    const second = createPlanUsage({
      file,
      entries: async () => [],
      prices: async () => ({}),
      zone: async () => "UTC",
      rate: async () => DEFAULT_RATE,
    });
    assert.equal((await second.settings()).pauseAt, 95);
  });
});

test("a choices file that can't be read is kept aside and the page still opens", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "plan-usage.json");
    await writeFile(file, "{ not json");
    const plan = createPlanUsage({
      file,
      entries: async () => [],
      prices: async () => ({}),
      zone: async () => "UTC",
      rate: async () => DEFAULT_RATE,
    });
    assert.deepEqual(await plan.settings(), DEFAULT_PLAN_SETTINGS);
    assert.equal(await readFile(`${file}.broken`, "utf8"), "{ not json");
  });
});

// ---- the thresholds lent to a cap ----

const at = "2026-12-11T10:00:00.000Z";
const kinds = (effects: { type: string }[]) => effects.map((effect) => effect.type);

test("a cap with no thresholds warns at 80% and pauses at 100%, as it always did", () => {
  const record = newCapRecord(10, "2026-12");
  assert.deepEqual(kinds(stepCap(record, { type: "spend", spentUsd: 7.9, period: "2026-12", at }).effects), []);
  assert.deepEqual(kinds(stepCap(record, { type: "spend", spentUsd: 8, period: "2026-12", at }).effects), ["warn"]);
  assert.deepEqual(kinds(stepCap(record, { type: "spend", spentUsd: 9.8, period: "2026-12", at }).effects), ["warn"]);
  assert.deepEqual(kinds(stepCap(record, { type: "spend", spentUsd: 10, period: "2026-12", at }).effects), ["pause"]);
});

test("a cap pauses at the share of its limit the person chose, and warns at theirs", () => {
  const record = newCapRecord(10, "2026-12");
  const thresholds = { warn: 0.7, pause: 0.95 };
  const spend = (spentUsd: number) => stepCap(record, { type: "spend", spentUsd, period: "2026-12", at, thresholds });
  assert.deepEqual(kinds(spend(6.9).effects), []);
  assert.deepEqual(kinds(spend(7).effects), ["warn"]);
  assert.deepEqual(kinds(spend(9.4).effects), ["warn"]);
  const paused = spend(9.5);
  assert.deepEqual(kinds(paused.effects), ["pause"]);
  assert.equal(paused.record.state.phase, "paused");
  assert.equal(paused.record.limitUsd, 10, "the limit is what the person set; the pause line is only where it acts");
  assert.match((paused.effects[0] as { reason: string }).reason, /95% of the cost limit \(\$9\.50 \/ \$10\.00\)/);
});

test("a new limit is judged with the thresholds too", () => {
  const record = newCapRecord(100, "2026-12");
  const thresholds = { warn: 0.5, pause: 0.9 };
  const step = stepCap(record, { type: "limit-changed", limitUsd: 10, spentUsd: 9, at, thresholds });
  assert.equal(step.record.state.phase, "paused");
});

test("'Continue anyway' after a budget pause still works under chosen thresholds", () => {
  const thresholds = { warn: 0.7, pause: 0.95 };
  let record = newCapRecord(10, "2026-12");
  record = stepCap(record, { type: "spend", spentUsd: 9.6, period: "2026-12", at, thresholds }).record;
  assert.equal(record.state.phase, "paused");
  const after = stepCap(record, { type: "continue", at, spentUsd: 9.6, thresholds });
  assert.equal(after.record.state.phase, "continued");
  assert.deepEqual(kinds(after.effects), ["resume"]);
  // Past a budget the money stays quiet for the period, whatever the thresholds.
  assert.deepEqual(
    kinds(stepCap(after.record, { type: "spend", spentUsd: 12, period: "2026-12", at, thresholds }).effects),
    [],
  );
});
