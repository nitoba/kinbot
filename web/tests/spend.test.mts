// The app's reading of spend, caps and quota (issues #55 and #56): the words for a cost (never an invented
// price), how a cap stands, who the budget has paused, and a provider that stops reporting its limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";

const src = new URL("../src/lib/", import.meta.url).pathname;
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  ssr: { noExternal: true },
  build: { ssr: true, write: false, rollupOptions: { input: "virtual:spend" } },
  plugins: [
    {
      name: "spend-helpers",
      resolveId: (id) => (id === "virtual:spend" ? "\0spend" : undefined),
      load: (id) =>
        id === "\0spend"
          ? `export * from ${JSON.stringify(src + "kinbot/spend.ts")}; export * from ${JSON.stringify(src + "kinbot/quota.ts")}; export { parseProviderUsage } from ${JSON.stringify(src + "usageApi.ts")};`
          : undefined,
    },
  ],
});
const lib = await import(`data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`);
const {
  formatUsd,
  spendText,
  spendLine,
  capStanding,
  pausedBots,
  budgetNeeds,
  capNotCounting,
  pausedLine,
  parseLimit,
  quotaRows,
  parseProviderUsage,
  CLAUDE_VIA_T3_NOTE,
} = lib;

const spend = (over = {}) => ({ tokens: 0, usd: 0, pricedTokens: 0, unpricedTokens: 0, turns: 0, ...over });
const cap = (key: string, state: object, over = {}) => ({
  key,
  limitUsd: 10,
  period: "2026-12",
  state,
  spentUsd: 4,
  unpricedTokens: 0,
  ...over,
});

test("money reads as dollars: cents, thousands, and a tiny cost is not zero", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(1.2), "$1.20");
  assert.equal(formatUsd(1204.4), "$1,204");
});

test("a priced spend leads with money, an unpriced one says cost unknown and keeps the tokens, never a guessed price", () => {
  assert.deepEqual(spendText(spend({ tokens: 340_000, usd: 1.2, pricedTokens: 340_000 })), {
    money: "$1.20",
    tokens: "340k tokens",
    detail: null,
  });
  assert.equal(spendLine(spend({ tokens: 340_000, usd: 1.2, pricedTokens: 340_000 })), "$1.20 · 340k tokens");
  assert.equal(spendLine(spend({ tokens: 340_000, unpricedTokens: 340_000 })), "340k tokens · cost unknown");
  assert.equal(spendText(spend({ tokens: 340_000, unpricedTokens: 340_000 })).money, "Cost unknown");
  assert.equal(
    spendLine(spend({ tokens: 500_000, usd: 1, pricedTokens: 380_000, unpricedTokens: 120_000 })),
    "$1.00+ · 500k tokens · 120k tokens cost unknown",
  );
  assert.equal(spendLine(spend()), "$0.00 · 0 tokens");
});

test("a cap says where it stands in each state", () => {
  assert.deepEqual(capStanding(cap("bot:a", { phase: "ok" })), {
    percent: 40,
    tone: "ok",
    text: "$4.00 of $10.00 · 40%",
  });
  const warned = capStanding(cap("bot:a", { phase: "warned", at: "t" }, { spentUsd: 8.5 }));
  assert.deepEqual([warned.tone, warned.percent], ["warn", 85]);
  const paused = capStanding(cap("bot:a", { phase: "paused", at: "t", cause: { kind: "budget" } }, { spentUsd: 10.2 }));
  assert.equal(paused.tone, "paused");
  assert.equal(paused.text, "Paused by budget · $10.20 of $10.00");
  assert.match(
    capStanding(cap("bot:a", { phase: "continued", at: "t" }, { spentUsd: 30 })).text,
    /^Continuing past the limit/,
  );
});

test("the budget's pauses are listed for the face and the chat; Needs you adds the 80% warnings, pauses first", () => {
  const view = {
    caps: {
      "bot:scout": cap("bot:scout", { phase: "paused", at: "2026-12-07T10:00:00Z", cause: { kind: "budget" } }),
      "bot:other": cap("bot:other", { phase: "warned", at: "t" }),
      "routine:daily": cap("routine:daily", {
        phase: "paused",
        at: "2026-12-07T11:00:00Z",
        cause: { kind: "anomaly", why: "stalled" },
      }),
    },
  };
  assert.deepEqual([...pausedBots(view).keys()], ["scout"]);
  assert.deepEqual(
    budgetNeeds(view).map((need: { kind: string; scope: string; subject: string }) => [
      need.kind,
      need.scope,
      need.subject,
    ]),
    [
      ["paused", "routine", "daily"],
      ["paused", "bot", "scout"],
      ["warning", "bot", "other"],
    ],
  );
  assert.deepEqual(budgetNeeds(null), []);
  assert.equal(pausedBots(null).size, 0);
});

test("a limit is typed as dollars; nothing typed means no limit; anything else is refused", () => {
  assert.equal(parseLimit("20"), 20);
  assert.equal(parseLimit(" $1,250.50 "), 1250.5);
  assert.equal(parseLimit("12,50"), 12.5, "a decimal comma is not a thousand");
  assert.equal(parseLimit(""), null);
  for (const bad of ["abc", "0", "-5", "1.234", "2e3", "5000000"]) assert.equal(parseLimit(bad), undefined, bad);
});

const provider = (id: string, windows: object[] | null, extra = {}) => ({
  instanceId: id,
  driver: id === "claude" ? "claudeAgent" : "codex",
  displayName: id === "claude" ? "Claude" : "Codex",
  enabled: true,
  installed: true,
  ...(windows ? { usageLimits: { windows } } : {}),
  ...extra,
});
const win = (id: string, label: string, usedPercent: number, resetsAt: string | null = null) => ({
  id,
  label,
  usedPercent,
  ...(resetsAt ? { resetsAt } : {}),
});

test("each provider gets a 5-hour and a weekly ring with its reset time", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const providers = parseProviderUsage({
    providers: [
      provider("codex", [
        win("weekly", "Weekly", 84, "2026-12-09T12:00:00Z"),
        win("five-hour", "Session", 34.4, "2026-12-07T14:00:00Z"),
      ]),
    ],
  });
  const { rows } = quotaRows(providers, {}, now);
  assert.deepEqual(
    rows[0].rings.map((ring: { label: string; percent: number; resets: string }) => [
      ring.label,
      ring.percent,
      ring.resets,
    ]),
    [
      ["5-hour", 34, "Resets in 2 hours"],
      ["Weekly", 84, "Resets in 2 days"],
    ],
  );
  assert.equal(rows[0].noData, false);
});

test("a provider that reports nothing is 'No data', not missing: with no limits record at all, and after it stopped reporting", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const reporting = parseProviderUsage({ providers: [provider("codex", [win("five-hour", "Session", 61)])] });
  const first = quotaRows(reporting, {}, now);
  assert.equal(first.rows[0].noData, false);
  // An update drops usageLimits from the provider: the provider is still listed.
  const stopped = parseProviderUsage({ providers: [provider("codex", null)] });
  assert.equal(stopped.length, 1, "a provider with no limits record is kept");
  const later = quotaRows(stopped, first.seen, now + 3_600_000);
  assert.equal(later.rows.length, 1);
  assert.equal(later.rows[0].noData, true);
  assert.deepEqual(later.rows[0].rings, []);
  assert.equal(later.rows[0].lastKnown.percent, 61);
  assert.equal(later.rows[0].lastKnown.at, new Date(now).toISOString());
  // One the browser never saw report still says so.
  assert.equal(quotaRows(stopped, {}, now).rows[0].lastKnown, null);
  // A provider that is off or not installed is not asked about.
  assert.equal(
    parseProviderUsage({
      providers: [provider("codex", null, { enabled: false }), provider("claude", null, { installed: false })],
    }).length,
    0,
  );
});

test("a provider that reports empty windows says no data, and Claude carries the note about T3's 5-hour weight", () => {
  const providers = parseProviderUsage({
    providers: [provider("claude", []), provider("claude", [win("h", "Session", 10)], { instanceId: "claude2" })],
  });
  const { rows } = quotaRows(providers, {}, Date.now());
  assert.equal(rows[0].noData, true);
  assert.equal(rows[0].note, CLAUDE_VIA_T3_NOTE);
  assert.match(CLAUDE_VIA_T3_NOTE, /1\.6 to 1\.7 times/);
  assert.equal(quotaRows(parseProviderUsage({ providers: [provider("codex", [])] }), {}, 0).rows[0].note, null);
});

test("a warning the person has seen is not a Needs you item; one that hasn't is, once per cap", () => {
  const unseen = cap("bot:a", { phase: "warned", at: "t" });
  const seen = cap("bot:b", { phase: "warned", at: "t" }, { warnSeenAt: "t2" });
  const needs = budgetNeeds({ caps: { "bot:a": unseen, "bot:b": seen, "bot:c": cap("bot:c", { phase: "ok" }) } });
  assert.deepEqual(
    needs.map((need: { key: string }) => need.key),
    ["bot:a"],
  );
  assert.equal(needs[0].kind, "warning");
});

test("a limit over usage with no price says it isn't counting; priced or partly priced usage doesn't", () => {
  const stuck = cap("bot:a", { phase: "ok" }, { spentUsd: 0, unpricedTokens: 900_000, limitUsd: 20 });
  assert.equal(capNotCounting(stuck), true);
  const standing = capStanding(stuck);
  assert.equal(standing.tone, "warn");
  assert.match(standing.text, /^Not counting/);
  assert.equal(
    capNotCounting(cap("bot:a", { phase: "ok" }, { spentUsd: 0, unpricedTokens: 0 })),
    false,
    "nothing spent",
  );
  assert.equal(
    capNotCounting(cap("bot:a", { phase: "ok" }, { spentUsd: 2, unpricedTokens: 900_000 })),
    false,
    "partly priced",
  );
  assert.equal(capStanding(cap("bot:a", { phase: "ok" }, { spentUsd: 2, unpricedTokens: 900_000 })).tone, "ok");
});

test("a limit over partly priced usage shows the plus: the spend is at least what it says", () => {
  const partial = capStanding(cap("bot:a", { phase: "ok" }, { spentUsd: 4, unpricedTokens: 500_000 }));
  assert.equal(partial.text, "$4.00+ of $10.00 · 40%");
  const warned = capStanding(cap("bot:a", { phase: "warned", at: "t" }, { spentUsd: 8.5, unpricedTokens: 5 }));
  assert.equal(warned.text, "85% used · $8.50+ of $10.00");
  assert.equal(capStanding(cap("bot:a", { phase: "ok" }, { spentUsd: 4 })).text, "$4.00 of $10.00 · 40%");
});

test("a paused bot's line says why it is paused, and only a paused one has it", () => {
  assert.deepEqual(pausedLine(cap("bot:a", { phase: "paused", at: "t", cause: { kind: "budget" } })), {
    text: "Paused by budget",
    tone: "waiting",
  });
  assert.equal(
    pausedLine(cap("bot:a", { phase: "paused", at: "t", cause: { kind: "anomaly", why: "stalled" } }))?.text,
    "Paused: a run made no progress",
  );
  assert.equal(pausedLine(cap("bot:a", { phase: "warned", at: "t" })), null);
  assert.equal(pausedLine(null), null);
});
