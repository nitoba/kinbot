// Settings › Usage and limits as the app reads it (issue #290): the sentence a plan gets, what hides when there is too little to
// say, the "already paid for itself" band, who used most, and limits typed in reais or as a share of the plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";

const src = new URL("../src/lib/", import.meta.url).pathname;
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  ssr: { noExternal: true },
  build: { ssr: true, write: false, rollupOptions: { input: "virtual:plan" } },
  plugins: [
    {
      name: "plan-helpers",
      resolveId: (id) => (id === "virtual:plan" ? "\0plan" : undefined),
      load: (id) =>
        id === "\0plan"
          ? `export * from ${JSON.stringify(src + "kinbot/planModel.ts")}; export * from ${JSON.stringify(src + "kinbot/planWords.ts")}; export * from ${JSON.stringify(src + "kinbot/spend.ts")}; export * from ${JSON.stringify(src + "kinbot/quota.ts")}; export * from ${JSON.stringify(src + "i18n.ts")}; export { parseProviderUsage } from ${JSON.stringify(src + "usageApi.ts")};`
          : undefined,
    },
  ],
});
const lib = await import(`data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`);
const {
  buildPlanModel,
  planSays,
  slackText,
  weekdayLetters,
  formatUsd,
  limitInput,
  setSpendDisplay,
  quotaRows,
  setLocale,
} = lib;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-12T15:00:00Z"); // a Saturday
const rate = { usdBrl: 5, at: "2026-12-12T10:00:00Z", source: "live" };
const emptyMaker = () => ({ monthUsd: 0, monthTokens: 0, monthUnpricedTokens: 0, week: [0, 0, 0, 0, 0, 0, 0] });
const view = (over: Record<string, any> = {}) => ({
  settings: { unit: "percent", warnAt: 80, pauseAt: 100, plans: {}, apiLimits: {}, ...over.settings },
  rate,
  facts: {
    today: "2026-12-12",
    zone: "UTC",
    since: "2026-12-01",
    weekDays: ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"],
    makers: {
      claude: { ...emptyMaker(), monthUsd: 220, week: [0, 100, 300, 0, 0, 50, 0] },
      openai: emptyMaker(),
      gemini: emptyMaker(),
      other: emptyMaker(),
    },
    bots: [
      { bot: "atlas", tokens: 300, usd: 6, unpricedTokens: 0 },
      { bot: "dev", tokens: 100, usd: 4, unpricedTokens: 0 },
    ],
    ...over.facts,
  },
});

const provider = (id: string, windows: object[] | null, kind = "claudeAgent") => ({
  instanceId: id,
  driver: kind,
  displayName: id === "claudeAgent" ? "Claude" : id,
  ...(windows ? { usageLimits: { windows } } : {}),
});
const weekly = (percent: number, begunAgo: number) => ({
  id: "weekly",
  label: "Weekly",
  usedPercent: percent,
  resetsAt: new Date(NOW + 7 * DAY - begunAgo).toISOString(),
});
const rowsOf = (providers: object[], seen = {}) => quotaRows(lib.parseProviderUsage({ providers }), seen, NOW).rows;
const model = (providers: object[], over: Record<string, any> = {}, seen = {}) =>
  buildPlanModel({ rows: rowsOf(providers, seen), view: view(over), now: NOW, renewal: () => "Renews Tuesday" });

test("a plan used for four days says when it runs out, to the hour", () => {
  setLocale("en");
  const { plans } = model([provider("claudeAgent", [weekly(62, 4 * DAY)])]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].kind, "plan");
  assert.equal(plans[0].forecast.state, "ends");
  assert.match(plans[0].says.headline, /^At today's pace, Claude's plan lasts until .+\.$/);
  assert.equal(plans[0].says.detail, "Renews Tuesday");
  assert.equal(plans[0].percent, 62);
  assert.equal(plans[0].bars.today, 5, "Saturday is the sixth day of a week that starts on Monday");
  assert.equal(plans[0].bars.heights[2], 1, "the tallest day is full");
});

test("a plan that lasts says so, with its room to spare", () => {
  setLocale("en");
  const { plans } = model([provider("claudeAgent", [weekly(30, 4 * DAY)])]);
  assert.equal(plans[0].says.headline, "At today's pace, Claude's plan lasts until it renews.");
  assert.match(plans[0].says.detail, /^Renews Tuesday Room to spare: 6 days\.$/);
});

test("too early in the week there is nothing to predict, and no bars to pretend", () => {
  setLocale("en");
  const { plans } = model([provider("claudeAgent", [weekly(8, 1 * DAY)])]);
  assert.equal(plans[0].says.tone, "quiet");
  assert.equal(plans[0].says.headline, "It's too early to tell.");
  assert.equal(plans[0].says.detail, "With two days of use I can say how long the plan lasts.");
});

test("near the limit and at the limit are their own sentences", () => {
  setLocale("en");
  const near = model([provider("claudeAgent", [weekly(84, 5 * DAY)])]).plans[0];
  assert.equal(near.says.tone, "near");
  assert.match(near.says.headline, /^Close to the limit: it lasts until /);
  const at = model([
    provider("claudeAgent", [
      { id: "five-hour", label: "Session", usedPercent: 100, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
      weekly(40, 3 * DAY),
    ]),
  ]).plans[0];
  assert.equal(at.says.tone, "limit");
  assert.match(at.says.headline, /^Claude reached its limit\. Back today at /);
});

test("the warning line is the person's: at 90% an 84% plan is not near", () => {
  setLocale("en");
  const { plans } = model([provider("claudeAgent", [weekly(84, 5 * DAY)])], { settings: { warnAt: 90 } });
  assert.notEqual(plans[0].says.tone, "near");
});

test("a provider that stopped reporting stays a card, with the last number it gave", () => {
  setLocale("en");
  const { plans, api } = model(
    [provider("claudeAgent", null)],
    {},
    { claudeAgent: { percent: 71, at: "2026-12-10T00:00:00Z" } },
  );
  assert.deepEqual(
    [api.length, plans[0].kind, plans[0].lastPercent],
    [0, "no-data", 71],
    "it was a plan before, so it is not mistaken for one paid by use",
  );
});

test("a provider that never reported a plan is paid by use: this month, and its limit", () => {
  setLocale("en");
  const { plans, api } = model([provider("claudeAgent", null)], {
    settings: { apiLimits: { claudeAgent: { amount: 500, currency: "BRL" } } },
  });
  assert.equal(plans.length, 0);
  assert.equal(api[0].spentUsd, 220);
  assert.equal(api[0].limitUsd, 100);
  assert.equal(api[0].percent, 220);
  // Used, but with no price for what it ran: the cost is unknown, never zero.
  const unknown = model([provider("claudeAgent", null)], {
    facts: {
      makers: {
        claude: { ...emptyMaker(), monthTokens: 900, monthUnpricedTokens: 900 },
        openai: emptyMaker(),
        gemini: emptyMaker(),
        other: emptyMaker(),
      },
    },
  });
  assert.equal(unknown.api[0].spentUsd, null);
  assert.equal(unknown.api[0].percent, null);
});

test("the band says a plan paid for itself only with a price, a week of data and a plan that is ahead", () => {
  setLocale("en");
  const plans = { claudeAgent: { amount: 100, currency: "USD" } };
  const paid = model([provider("claudeAgent", [weekly(30, 4 * DAY)])], { settings: { plans } }).paid;
  assert.equal(paid?.ratio, 2.2);
  assert.equal(paid?.plans, 1);
  const none = (over: Record<string, any>) => model([provider("claudeAgent", [weekly(30, 4 * DAY)])], over).paid;
  assert.equal(none({}), null, "no price");
  assert.equal(none({ settings: { plans }, facts: { since: "2026-12-08" } }), null, "five days of data");
  assert.equal(
    none({ settings: { plans: { claudeAgent: { amount: 400, currency: "USD" } } } }),
    null,
    "not ahead of its price",
  );
  // A price in reais is converted at the quote.
  assert.equal(none({ settings: { plans: { claudeAgent: { amount: 250, currency: "BRL" } } } })?.priceUsd, 50);
});

test("in reais or dollars the month is a row of its own, in percent it is not", () => {
  setLocale("en");
  const plans = { claudeAgent: { amount: 400, currency: "USD" } };
  const providers = [provider("claudeAgent", [weekly(30, 4 * DAY)])];
  assert.equal(model(providers, { settings: { plans } }).month, null);
  const month = model(providers, { settings: { plans, unit: "usd" } }).month;
  assert.deepEqual(month, { spentUsd: 220, priceUsd: 400, percent: 55 });
  assert.equal(model(providers, { settings: { plans: {}, unit: "usd" } }).month, null, "no price to be a share of");
});

test("who used most is read against the leader and the total", () => {
  setLocale("en");
  const { shares, sharesBy } = model([provider("claudeAgent", [weekly(30, 4 * DAY)])]);
  assert.equal(sharesBy, "usd");
  assert.deepEqual(
    shares.map((share: { bot: string; percent: number }) => [share.bot, share.percent]),
    [
      ["atlas", 60],
      ["dev", 40],
    ],
  );
});

test("a slack is said in the largest whole unit, and not at all under an hour", () => {
  setLocale("en");
  assert.equal(slackText(null), null);
  assert.equal(slackText(30 * 60_000), null);
  assert.equal(slackText(5 * HOUR), "5 hours");
  assert.equal(slackText(1 * DAY), "1 day");
  assert.equal(slackText(9 * DAY), "more than a week");
});

test("in Portuguese the sentence is the one the board drew, and times are 24-hour", () => {
  setLocale("pt-BR");
  try {
    const { plans } = model([provider("claudeAgent", [weekly(62, 4 * DAY)])]);
    assert.match(plans[0].says.headline, /^No ritmo de hoje, o plano do Claude dura até .+\.$/);
    assert.doesNotMatch(plans[0].says.headline, /AM|PM/);
    assert.deepEqual(
      weekdayLetters([
        "2026-12-07",
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
        "2026-12-11",
        "2026-12-12",
        "2026-12-13",
      ]),
      ["S", "T", "Q", "Q", "S", "S", "D"],
    );
  } finally {
    setLocale("en");
  }
});

test("planSays never claims a pace it hasn't got", () => {
  setLocale("en");
  const little = planSays(
    { state: "little-data", percent: 8, usedMs: DAY },
    { name: "Claude", now: NOW, renews: "Renews Tuesday" },
  );
  assert.equal(little.detail, "With two days of use I can say how long the plan lasts.");
  const unknown = planSays(
    { state: "at-limit", percent: 100, returnsAt: null },
    { name: "Claude", now: NOW, renews: null },
  );
  assert.equal(unknown.headline, "Claude reached its limit.");
});

// ---- limits in the unit the person counts in ----

test("dollars are the unit until the gateway says otherwise", () => {
  setLocale("en");
  setSpendDisplay(null);
  assert.equal(formatUsd(12.3), "$12.30");
  const input = limitInput();
  assert.deepEqual([input.kind, input.prefix, input.text(20), input.parse("20")], ["usd", "$", "20", 20]);
});

test("in reais a limit is typed and shown in reais and kept in dollars", () => {
  setLocale("en");
  setSpendDisplay({ unit: "brl", usdBrl: 5, planUsd: null });
  try {
    assert.equal(formatUsd(10), "R$50.00");
    const input = limitInput();
    assert.deepEqual([input.kind, input.prefix], ["brl", "R$"]);
    assert.equal(input.parse("100"), 20, "R$ 100 is $20 at 5");
    assert.equal(input.parse("R$ 62.50"), 12.5);
    assert.equal(input.text(20), "100");
    assert.equal(input.parse(""), null, "nothing typed is no limit");
    assert.equal(input.parse("abc"), undefined);
  } finally {
    setSpendDisplay(null);
  }
});

test("as a share of the plan, a limit is a part of what the plans cost, and needs a price to be one", () => {
  setLocale("en");
  setSpendDisplay({ unit: "percent", usdBrl: 5, planUsd: 200 });
  try {
    const input = limitInput();
    assert.deepEqual([input.kind, input.suffix], ["percent", "%"]);
    assert.equal(input.parse("25"), 50, "25% of $200");
    assert.equal(input.parse("12.5%"), 25);
    assert.equal(input.text(50), "25");
    for (const bad of ["0", "-5", "abc", "1.234"]) assert.equal(input.parse(bad), undefined, bad);
    assert.equal(formatUsd(10), "$10.00", "money outside the field stays in dollars until reais are chosen");
    setSpendDisplay({ unit: "percent", usdBrl: 5, planUsd: null });
    assert.equal(limitInput().kind, "usd", "a share of no price is nothing: dollars, with a note that says why");
  } finally {
    setSpendDisplay(null);
  }
});

test("typing in Portuguese: a comma is a decimal, and what is shown is typed the same way", () => {
  setLocale("pt-BR");
  setSpendDisplay({ unit: "brl", usdBrl: 5, planUsd: null });
  try {
    const input = limitInput();
    assert.equal(input.parse("62,50"), 12.5);
    assert.equal(input.text(12.5), "62,5");
  } finally {
    setSpendDisplay(null);
    setLocale("en");
  }
});
