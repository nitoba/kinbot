// Spend and caps on screen (issues #55 and #56), driven the way a person does it: a bot's spend and limit, Home's plan
// limits (and the provider that stops reporting), a paused bot's face, chat card and Needs you item, a routine's run cost and
// per-run limit. The gateway is answered by the test's `fetch`. No assertion compares a DOM element itself; they read text,
// attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("spend-ui", (path) =>
  [
    `export { BotSpendCard, RoutineSpend } from ${path("components/kinbot/SpendParts.tsx")};`,
    `export { QuotaList } from ${path("components/kinbot/QuotaRings.tsx")};`,
    `export { BudgetBanner } from ${path("components/kinbot/BudgetBanner.tsx")};`,
    `export { BudgetNeeds } from ${path("components/kinbot/BudgetNeeds.tsx")};`,
    `export { StatusFace } from ${path("components/kinbot/StatusFace.tsx")};`,
    `export { RoutineRuns } from ${path("components/kinbot/RoutineRuns.tsx")};`,
    `export { SidebarBotRow } from ${path("components/kinbot/SidebarBots.tsx")};`,
    `export { ChatListHeader } from ${path("components/kinbot/ChatListHeader.tsx")};`,
    `export { quotaRows } from ${path("lib/kinbot/quota.ts")};`,
    `export { parseProviderUsage } from ${path("lib/usageApi.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useSpend, useWatchSpend } from ${path("lib/kinbot/spendStore.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const {
  BotSpendCard,
  RoutineSpend,
  QuotaList,
  BudgetBanner,
  BudgetNeeds,
  StatusFace,
  RoutineRuns,
  SidebarBotRow,
  ChatListHeader,
  quotaRows,
  parseProviderUsage,
  useApp,
  useSpend,
  useWatchSpend,
} = mod as any;
after(() => env.close());

const NOW = "2026-12-07T12:00:00.000Z";
const spend = (over: Record<string, number> = {}) => ({
  tokens: 0,
  usd: 0,
  pricedTokens: 0,
  unpricedTokens: 0,
  turns: 0,
  ...over,
});
const priced = (usd: number, tokens: number) => spend({ usd, tokens, pricedTokens: tokens, turns: 1 });
const capOf = (key: string, state: object, over = {}) => ({
  key,
  limitUsd: 20,
  period: "2026-12",
  state,
  spentUsd: 8,
  unpricedTokens: 0,
  ...over,
});

let view: any;
let requests: { method: string; path: string; body: any }[];
let refuse: string | null;
/** The next "Continue anyway" or "Dismiss" waits for this, then fails with `breakWith` when that is set. */
let hold: Promise<void> | null;
let breakWith: string | null;
/** The next reads of /api/spend wait for this, as a slow gateway would. */
let holdRead: Promise<void> | null;
const realFetch = globalThis.fetch;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const baseView = () => ({
  today: "2026-12-07",
  zone: "UTC",
  pricedModels: 2,
  stallMinutes: 20,
  bots: { scout: { today: priced(1.2, 340_000), week: priced(6.5, 2_100_000), month: priced(8, 3_000_000) } },
  chats: {},
  runs: {},
  caps: {},
});

beforeEach(() => {
  localStorage.clear();
  view = baseView();
  requests = [];
  refuse = null;
  hold = null;
  breakWith = null;
  holdRead = null;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: String(url), body });
    if (String(url).split("?")[0] === "/api/spend") {
      await holdRead;
      return json(200, view);
    }
    const cap = /^\/api\/spend\/caps\/([^/]+)(\/continue|\/seen)?$/.exec(String(url));
    if (cap) {
      if (refuse) return json(400, { error: refuse });
      const key = decodeURIComponent(cap[1]!);
      if (cap[2]) {
        await hold;
        if (breakWith) return json(500, { error: breakWith });
      }
      if (cap[2] === "/seen") view.caps[key] = { ...view.caps[key], warnSeenAt: NOW };
      else if (cap[2]) view.caps[key] = { ...view.caps[key], state: { phase: "continued", at: NOW, after: "budget" } };
      else if (body.limitUsd === null) delete view.caps[key];
      else
        view.caps[key] = capOf(
          key,
          { phase: "ok" },
          { limitUsd: body.limitUsd, spentUsd: view.caps[key]?.spentUsd ?? 8 },
        );
      return json(200, view);
    }
    const history = /^\/api\/routine-history\?task=(.+)$/.exec(String(url));
    if (history) return json(200, { observingSince: NOW, incomplete: false, observing: true, rows: runRows });
    return json(404, { error: "Not found" });
  }) as typeof fetch;
  useSpend.setState({ view: null, error: null });
  useApp.setState({ bots: {}, threads: {}, tasks: [] });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
});

let runRows: object[] = [];
const text = (el: Element | null | undefined) => el?.textContent ?? "";
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const limitField = () => q('input[aria-label^="Scout limit"]') as HTMLInputElement | null;

test("a bot's page shows today, 7 days and the month in dollars and tokens", async () => {
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  const figures = text(q('[role="group"][aria-label="Spending"]'));
  assert.match(figures, /Today\s*\$1\.20\s*340k tokens/);
  assert.match(figures, /7 days\s*\$6\.50\s*2\.1M tokens/);
  assert.match(figures, /This month\s*\$8\.00\s*3\.0M tokens/);
});

test("with no price from T3 the tokens lead and the cost is unknown, never a number made up", async () => {
  view.pricedModels = 0;
  view.bots.scout = {
    today: spend({ tokens: 340_000, unpricedTokens: 340_000 }),
    week: spend({ tokens: 340_000, unpricedTokens: 340_000 }),
    month: spend({ tokens: 340_000, unpricedTokens: 340_000 }),
  };
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  const figures = text(q('[role="group"][aria-label="Spending"]'));
  assert.match(figures, /340k tokens\s*cost unknown/);
  assert.ok(!figures.includes("$"), "no dollar figure when nothing is priced");
  assert.match(text(document.body), /T3 hasn't priced any model yet/);
});

test("a limit is typed in dollars, saved to the gateway, and the meter shows where it stands", async () => {
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.equal(buttonNamed("Save limit"), undefined, "nothing to save yet");
  await typeInto(limitField(), "20");
  await click(buttonNamed("Save limit"));
  const put = requests.find((r) => r.method === "PUT")!;
  assert.equal(decodeURIComponent(put.path), "/api/spend/caps/bot:scout");
  assert.deepEqual(put.body, { limitUsd: 20 });
  const meter = q('[role="meter"][aria-label="Scout spending against its limit"]')!;
  assert.equal(meter.getAttribute("aria-valuenow"), "40");
  assert.match(meter.getAttribute("aria-valuetext")!, /\$8\.00 of \$20\.00/);
  assert.equal(buttonNamed("Save limit"), undefined, "saved");
});

test("a limit that isn't dollars is refused on the spot, and one the gateway refuses says why", async () => {
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  await typeInto(limitField(), "twenty");
  assert.match(text(q('[role="alert"]')), /Type a limit in dollars/);
  assert.equal(limitField()!.getAttribute("aria-invalid"), "true");
  assert.equal(buttonNamed("Save limit"), undefined);
  assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
  await typeInto(limitField(), "5");
  refuse = "The limit must be a number of dollars above 0.";
  await click(buttonNamed("Save limit"));
  assert.match(text(q('[role="alert"]')), /above 0/);
});

test("clearing the field removes the limit", async () => {
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "ok" });
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.equal(limitField()!.value, "20");
  await typeInto(limitField(), "");
  await click(buttonNamed("Remove limit"));
  assert.deepEqual(requests.find((r) => r.method === "PUT")!.body, { limitUsd: null });
  assert.equal(q('[role="meter"]'), null, "no cap, no meter");
});

test("a paused bot's limit offers Continue anyway, which resumes it", async () => {
  view.caps["bot:scout"] = capOf(
    "bot:scout",
    { phase: "paused", at: NOW, cause: { kind: "budget" } },
    { spentUsd: 20.4 },
  );
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.match(text(q('[role="meter"]')?.parentElement), /Paused by budget · \$20\.40 of \$20\.00/);
  await click(buttonNamed("Continue anyway"));
  assert.ok(
    requests.some((r) => r.method === "POST" && decodeURIComponent(r.path) === "/api/spend/caps/bot:scout/continue"),
  );
  assert.equal(buttonNamed("Continue anyway"), undefined);
  assert.match(text(q('[role="meter"]')?.parentElement), /Continuing past the limit/);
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
const win = (id: string, label: string, usedPercent: number, resetsAt?: string) => ({
  id,
  label,
  usedPercent,
  ...(resetsAt ? { resetsAt } : {}),
});
const rowsOf = (providers: object[], seen = {}) =>
  quotaRows(parseProviderUsage({ providers }), seen, Date.parse(NOW)).rows;

test("Home shows each provider's 5-hour and weekly rings with when they renew, and says what Claude through T3 weighs", async () => {
  const rows = rowsOf([
    provider("codex", [
      win("five-hour", "Session", 34, "2026-12-07T14:00:00Z"),
      win("weekly", "Weekly", 86, "2026-12-10T12:00:00Z"),
    ]),
    provider("claude", [win("five-hour", "Session", 12, "2026-12-07T13:00:00Z")]),
  ]);
  await env.mount(h(QuotaList, { rows }));
  const codex = q('[data-provider="codex"]')!;
  assert.match(text(codex), /5-hour\s*Resets in 2 hours/);
  assert.match(text(codex), /Weekly\s*Resets in 3 days/);
  assert.equal(codex.querySelector('[aria-label="Codex 5-hour limit used"]')!.getAttribute("aria-valuenow"), "34");
  assert.ok(
    codex.querySelector('[aria-label="Codex Weekly limit used"]')!.hasAttribute("data-warn"),
    "86% is in warning colour",
  );
  assert.ok(!codex.querySelector('[aria-label="Codex 5-hour limit used"]')!.hasAttribute("data-warn"));
  assert.match(text(q('[data-provider="claude"]')), /1\.6 to 1\.7 times on the 5-hour meter/);
  assert.ok(!text(codex).includes("1.6 to 1.7"), "the note is Claude's alone");
});

test("a provider that stopped reporting its limits stays on Home as No data, with the last number it gave", async () => {
  const seen = { codex: { percent: 61, at: "2026-12-05T10:00:00.000Z" } };
  const rows = rowsOf([provider("codex", null), provider("claude", [win("five-hour", "Session", 12)])], seen);
  await env.mount(h(QuotaList, { rows }));
  assert.deepEqual(
    [...document.querySelectorAll("[data-provider]")].map((el) => el.getAttribute("data-provider")),
    ["codex", "claude"],
  );
  const codex = q('[data-provider="codex"]')!;
  assert.ok(codex.hasAttribute("data-nodata"));
  assert.match(text(codex), /No data/);
  assert.match(text(codex), /stopped reporting its limits\. Last seen: 61% used\./);
  assert.equal(codex.querySelectorAll('[role="meter"]').length, 0, "no ring is drawn for a number nobody reported");
});

const scout = {
  slug: "scout",
  name: "Scout",
  projectId: "p-scout",
  mainThreadId: "scout-main",
  color: "green",
  shape: "ball",
};

test("a paused bot's chat says why, shows what it spent, and Continue anyway resumes it", async () => {
  useApp.setState({ bots: { scout } });
  view.caps["bot:scout"] = capOf(
    "bot:scout",
    { phase: "paused", at: NOW, cause: { kind: "budget" } },
    { spentUsd: 20.4 },
  );
  useSpend.setState({ view });
  await env.mount(h(BudgetBanner, { slug: "scout", name: "Scout" }));
  const card = q('[role="status"]')!;
  assert.match(text(card), /Scout is paused\. Paused by budget\./);
  assert.match(text(card), /\$20\.40 of \$20\.00/);
  assert.match(text(card), /its routines are off/);
  await click(buttonNamed("Continue anyway", card));
  assert.equal(q('[role="status"]'), null, "resumed: the card leaves");
});

test("a bot that isn't paused shows no card", async () => {
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "warned", at: NOW }, { spentUsd: 17 });
  useSpend.setState({ view });
  await env.mount(h(BudgetBanner, { slug: "scout", name: "Scout" }));
  assert.equal(q('[role="status"]'), null);
});

test("a paused bot's face rests and wears the 'Paused by budget' badge; an unpaused one doesn't", async () => {
  useApp.setState({ bots: { scout }, threads: { "scout-main": { id: "scout-main", projectId: "p-scout" } } });
  const face = () => h(StatusFace, { bot: scout, status: "working", size: 48, threadId: "scout-main" });
  await env.mount(face());
  await env.act(async () => flush());
  assert.equal(q('[aria-label="Paused by budget"]'), null);
  assert.equal(q('[aria-label="Working"]') !== null, true, "working, as before");
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.render(face());
  assert.equal(q('[aria-label="Paused by budget"]')!.getAttribute("data-kind"), "paused");
  assert.equal(q('[aria-label="Working"]'), null, "the budget wins over the status");
});

test("Needs you lists what the budget stopped, newest first, and Continue anyway clears it", async () => {
  useApp.setState({ bots: { scout }, tasks: [{ id: "daily", title: "Daily digest" }] });
  view.caps["bot:scout"] = capOf(
    "bot:scout",
    { phase: "paused", at: "2026-12-07T10:00:00Z", cause: { kind: "budget" } },
    { spentUsd: 20.4 },
  );
  view.caps["routine:daily"] = capOf(
    "routine:daily",
    { phase: "paused", at: "2026-12-07T11:00:00Z", cause: { kind: "anomaly", why: "stalled" } },
    { limitUsd: 2, spentUsd: 0.5, period: "run-1" },
  );
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  const items = [...document.querySelectorAll("[data-need]")];
  assert.deepEqual(
    items.map((el) => el.getAttribute("data-need")),
    ["routine:daily", "bot:scout"],
  );
  assert.match(text(items[0]), /Daily digest · Paused: a run made no progress/);
  assert.match(text(items[1]), /Scout · Paused by budget\s*\$20\.40 of \$20\.00/);
  await click(buttonNamed("Continue anyway", items[1]));
  assert.deepEqual(
    [...document.querySelectorAll("[data-need]")].map((el) => el.getAttribute("data-need")),
    ["routine:daily"],
  );
});

const costOf = (runId: string) => text(q(`[data-run="execution:t:${runId}"] [data-run-cost]`));
const task = { id: "daily", title: "Daily digest", runCount: 2, lastRunAt: NOW, lastRunStatus: "succeeded" };
const execution = (runId: string, at: string) => ({
  id: `execution:t:${runId}`,
  taskId: "daily",
  at,
  status: "completed",
  trigger: "scheduled",
  threadId: "t",
  runId,
  source: "execution",
});

test("every run of a routine shows its tokens and estimated cost, and says when T3 hasn't reported usage", async () => {
  runRows = [
    execution("run-2", "2026-12-07T09:00:00Z"),
    execution("run-1", "2026-12-06T09:00:00Z"),
    execution("run-0", "2026-12-05T09:00:00Z"),
  ];
  view.runs = {
    daily: {
      "run-2": priced(0.42, 120_000),
      "run-1": spend({ tokens: 80_000, unpricedTokens: 80_000, turns: 2 }),
    },
  };
  await env.mount(h(RoutineRuns, { task, now: Date.parse(NOW), zone: "UTC", onOpen: () => {} }));
  await env.act(async () => flush());
  await env.act(async () => flush());
  assert.equal(costOf("run-2"), "$0.42 · 120k tokens");
  assert.equal(costOf("run-1"), "80.0k tokens · cost unknown");
  assert.equal(costOf("run-0"), "No usage reported yet");
});

test("a saved routine has a limit per run; an unsaved one asks to be saved first; Claude carries the 5-hour note", async () => {
  view.caps["routine:daily"] = capOf("routine:daily", { phase: "ok" }, { limitUsd: 2, spentUsd: 0.5, period: "run-1" });
  await env.mount(h(RoutineSpend, { taskId: "daily", title: "Daily digest", provider: "claudeAgent" }));
  await env.act(async () => flush());
  const field = q('input[aria-label^="Daily digest limit"]') as HTMLInputElement;
  assert.equal(field.value, "2");
  assert.match(text(document.body), /per run/);
  assert.match(text(q('[data-note="claude-weight"]')), /1\.6 to 1\.7 times/);
  await typeInto(field, "3.5");
  await click(buttonNamed("Save limit"));
  const put = requests.find((r) => r.method === "PUT")!;
  assert.equal(decodeURIComponent(put.path), "/api/spend/caps/routine:daily");
  assert.deepEqual(put.body, { limitUsd: 3.5 });
  await env.render(h(RoutineSpend, { taskId: null, title: "New", provider: "codex" }));
  assert.match(text(document.body), /Save the routine first/);
  assert.equal(q('[data-note="claude-weight"]'), null);
});

const MIN_20 = 20_000;
/** The app's own watch: it only needs to know what is paused. */
const Watcher = () => (useWatchSpend({ passive: true }), null);
const visibility = (state: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });

test("the app's own spend watch reads nothing while the tab is hidden, and never asks for a fresh ledger", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    await env.mount(h(Watcher));
    await env.act(async () => flush());
    assert.deepEqual(
      requests.map((request) => request.path),
      ["/api/spend"],
    );
    visibility("hidden");
    await env.act(async () => {
      mock.timers.tick(MIN_20 * 6);
      await flush();
    });
    assert.equal(requests.length, 1, "six polls came and went with nobody looking");
    visibility("visible");
    await env.act(async () => {
      mock.timers.tick(MIN_20);
      await flush();
    });
    assert.equal(requests.length, 2);
    await env.unmount();
  } finally {
    visibility("visible");
    mock.timers.reset();
  }
});

test("a screen that shows money asks the gateway for a current ledger", async () => {
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.equal(requests[0]!.path, "/api/spend?fresh=1");
});

test("'Continue anyway' says it is working, and a refusal says why and lets the person try again", async () => {
  useApp.setState({ bots: { scout } });
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.mount(h(BudgetBanner, { slug: "scout", name: "Scout" }));
  breakWith = "T3 is away.";
  let release!: () => void;
  hold = new Promise<void>((resolve) => (release = resolve));
  await env.act(async () => {
    buttonNamed("Continue anyway")!.click();
    await flush();
  });
  const pending = buttonNamed(/Continuing/);
  assert.ok(pending, "the button names the verb in progress");
  assert.equal(pending.getAttribute("aria-busy"), "true");
  await env.act(async () => {
    release();
    await flush();
  });
  assert.match(text(q('[role="alert"]')), /T3 is away\./);
  assert.ok(buttonNamed("Continue anyway"), "back to the idle label, ready to try again");
  assert.equal(q('[role="status"]') !== null, true, "the bot is still shown paused: nothing changed");
  breakWith = null;
  hold = null;
  await click(buttonNamed("Continue anyway"));
  assert.equal(q('[role="status"]'), null);
});

test("Needs you's 'Continue anyway' has the same pending and refusal states", async () => {
  useApp.setState({ bots: { scout } });
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  breakWith = "T3 is away.";
  await click(buttonNamed("Continue anyway"));
  assert.match(text(q('[data-need="bot:scout"] [role="alert"]')), /T3 is away\./);
  assert.ok(buttonNamed("Continue anyway"));
});

test("a limit over usage with no price says in so many words that it isn't counting", async () => {
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "ok" }, { spentUsd: 0, unpricedTokens: 500_000 });
  useSpend.setState({ view });
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  const warning = q('[data-warning="not-counting"]');
  assert.ok(warning, "a warning, not a footnote");
  assert.match(text(warning), /isn't counting/);
  assert.equal(q(".kin-cap")!.getAttribute("data-tone"), "warn", "the meter doesn't look healthy either");
  assert.doesNotMatch(text(q(".kin-cap")), /\$0\.00 of \$20\.00 · 0%/, "no calm '$0 of $20'");
});

test("a limit with some priced spend keeps its quiet note, and one with nothing unpriced has none", async () => {
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "ok" }, { spentUsd: 3, unpricedTokens: 500_000 });
  useSpend.setState({ view });
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.equal(q('[data-warning="not-counting"]'), null);
  assert.match(text(q(".kin-cap-editor")), /cost unknown/);
});

test("a face rests with the badge worded by why the bot is paused", async () => {
  useApp.setState({ bots: { scout }, threads: { "scout-main": { id: "scout-main", projectId: "p-scout" } } });
  const face = () => h(StatusFace, { bot: scout, status: "working", size: 48, threadId: "scout-main" });
  view.caps["bot:scout"] = capOf("bot:scout", {
    phase: "paused",
    at: NOW,
    cause: { kind: "anomaly", why: "stalled" },
  });
  useSpend.setState({ view });
  await env.mount(face());
  await env.act(async () => flush());
  assert.equal(q('[aria-label="Paused by budget"]'), null, "it is not a budget pause");
  assert.equal(q('[aria-label="Paused: a run made no progress"]')!.getAttribute("data-kind"), "paused");
  view.caps["bot:scout"] = capOf("bot:scout", {
    phase: "paused",
    at: NOW,
    cause: { kind: "anomaly", why: "heavy-context" },
  });
  useSpend.setState({ view });
  await env.render(face());
  assert.ok(q('[aria-label="Paused: a run read a lot and wrote almost nothing"]'));
});

test("a routine's limit says when it applies: while the run goes, or from the next run", async () => {
  view.caps["routine:daily"] = capOf("routine:daily", { phase: "ok" }, { limitUsd: 2, spentUsd: 0.4, period: "run-1" });
  useSpend.setState({ view });
  await env.mount(h(RoutineSpend, { taskId: "daily", title: "Daily digest", provider: "codex" }));
  await env.act(async () => flush());
  assert.match(text(q('[data-note="cap-timing"]')), /while a run goes/);
  view.caps["routine:daily"] = capOf(
    "routine:daily",
    { phase: "ok" },
    { limitUsd: 2, spentUsd: 0.4, period: "run-1", live: "none" },
  );
  useSpend.setState({ view });
  await env.act(async () => flush());
  assert.match(text(q('[data-note="cap-timing"]')), /applies from the next run/);
  view.caps["routine:daily"] = capOf(
    "routine:daily",
    { phase: "ok" },
    { limitUsd: 2, spentUsd: 0.4, period: "run-1", live: "reported" },
  );
  useSpend.setState({ view });
  await env.act(async () => flush());
  assert.match(text(q('[data-note="cap-timing"]')), /stops the run that passes it/);
});

test("an 80% warning is a Needs you item with Raise limit and Dismiss; Dismiss removes it for the period", async () => {
  useApp.setState({ bots: { scout } });
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "warned", at: NOW }, { spentUsd: 17 });
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  const item = q('[data-need="bot:scout"]')!;
  assert.equal(item.getAttribute("data-kind"), "warning");
  assert.match(text(item), /Scout · 85% of its limit/);
  assert.match(text(item), /\$17\.00 of \$20\.00/);
  assert.ok(buttonNamed("Raise limit", item) && buttonNamed("Dismiss", item));
  await click(buttonNamed("Dismiss", item));
  assert.equal(q("[data-need]"), null, "seen: gone");
  assert.deepEqual(
    requests.filter((r) => r.method === "POST").map((r) => r.path),
    ["/api/spend/caps/bot%3Ascout/seen"],
  );
});

test("Raise limit opens the limit field in the item itself", async () => {
  useApp.setState({ bots: { scout } });
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "warned", at: NOW }, { spentUsd: 17 });
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  assert.equal(limitField(), null);
  await click(buttonNamed("Raise limit"));
  const field = limitField()!;
  assert.ok(field, "the field is there");
  await typeInto(field, "40");
  await click(buttonNamed("Save limit"));
  assert.equal(view.caps["bot:scout"].limitUsd, 40);
});

test("a warning already seen is not listed; a paused bot is listed above warnings", async () => {
  useApp.setState({ bots: { scout, atlas: { ...scout, slug: "atlas", name: "Atlas" } } });
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "warned", at: NOW }, { spentUsd: 17, warnSeenAt: NOW });
  view.caps["bot:atlas"] = capOf("bot:atlas", { phase: "warned", at: NOW }, { spentUsd: 17 });
  view.caps["routine:daily"] = capOf("routine:daily", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  assert.deepEqual(
    [...document.querySelectorAll("[data-need]")].map((el) => el.getAttribute("data-need")),
    ["routine:daily", "bot:atlas"],
  );
});

const roster = {
  chats: 1,
  waiting: 0,
  waitingKind: null,
  working: 0,
  only: null,
  failed: false,
  sleeping: true,
  unread: 0,
  fresh: false,
};

test("a paused bot says so under its name in the sidebar, instead of 'Asleep'", async () => {
  useApp.setState({ bots: { scout }, threads: {} });
  await env.mount(h(SidebarBotRow, { bot: scout, roster, selected: false, onMenu() {} }));
  assert.match(text(q(".kin-bot-line")), /Asleep/);
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.act(async () => flush());
  assert.equal(text(q(".kin-bot-line")), "Paused by budget");
  view.caps["bot:scout"] = capOf("bot:scout", {
    phase: "paused",
    at: NOW,
    cause: { kind: "anomaly", why: "stalled" },
  });
  useSpend.setState({ view });
  await env.act(async () => flush());
  assert.equal(text(q(".kin-bot-line")), "Paused: a run made no progress");
});

test("a paused bot's chat header says so, instead of 'Ready when you are'", async () => {
  useApp.setState({ bots: { scout }, threads: {} });
  const chats = { lives: {}, selected: null, startChat: async () => {}, creating: false, canCreate: true };
  await env.mount(h(ChatListHeader, { bot: scout, chats }));
  assert.match(text(q('header [role="status"]')), /Ready when you are/);
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.act(async () => flush());
  assert.equal(text(q('header [role="status"]')), "Paused by budget");
});

test("a budget pause in Needs you offers Raise limit, as the chat's card promises; an anomaly pause doesn't", async () => {
  useApp.setState({ bots: { scout }, tasks: [{ id: "daily", title: "Daily digest" }] });
  view.caps["bot:scout"] = capOf(
    "bot:scout",
    { phase: "paused", at: "2026-12-07T10:00:00Z", cause: { kind: "budget" } },
    { spentUsd: 20.4 },
  );
  view.caps["routine:daily"] = capOf(
    "routine:daily",
    { phase: "paused", at: "2026-12-07T11:00:00Z", cause: { kind: "anomaly", why: "stalled" } },
    { limitUsd: 2, spentUsd: 0.5, period: "run-1" },
  );
  useSpend.setState({ view });
  await env.mount(h(BudgetNeeds));
  assert.equal(buttonNamed("Raise limit", q('[data-need="routine:daily"]')!), undefined);
  assert.ok(buttonNamed("Continue anyway", q('[data-need="routine:daily"]')!));
  const budget = q('[data-need="bot:scout"]')!;
  assert.ok(buttonNamed("Continue anyway", budget), "it keeps Continue anyway");
  await click(buttonNamed("Raise limit", budget));
  await typeInto(limitField(), "40");
  await click(buttonNamed("Save limit"));
  assert.equal(view.caps["bot:scout"].limitUsd, 40);
  assert.equal(q('[data-need="bot:scout"]'), null, "raised above the spend: the pause is lifted and the item goes");
});

test("the limit editor says what Continue anyway does, by why the bot is paused", async () => {
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } });
  useSpend.setState({ view });
  await env.mount(h(BotSpendCard, { slug: "scout", name: "Scout" }));
  await env.act(async () => flush());
  assert.match(text(q(".kin-cap-editor")), /Works again until the period ends\. A stuck run is still stopped\./);
  view.caps["bot:scout"] = capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "anomaly", why: "stalled" } });
  useSpend.setState({ view });
  await env.act(async () => flush());
  const words = text(q(".kin-cap-editor"));
  assert.match(words, /Works again\. The limit still stops it when it is reached\./);
  assert.doesNotMatch(words, /until the period ends/);
  // A stuck run on a bot the person had already let go past its budget: continuing goes back to that quiet budget.
  view.caps["bot:scout"] = capOf("bot:scout", {
    phase: "paused",
    at: NOW,
    cause: { kind: "anomaly", why: "heavy-context" },
    pastBudgetAt: NOW,
  });
  useSpend.setState({ view });
  await env.act(async () => flush());
  const quiet = text(q(".kin-cap-editor"));
  assert.match(quiet, /Works again, and the budget stays quiet until the period ends\. A stuck run is still stopped\./);
  assert.doesNotMatch(quiet, /still stops it when it is reached/);
});

test("a money screen that opens while the background read is on its way still gets the prices", async () => {
  let release!: () => void;
  holdRead = new Promise<void>((resolve) => (release = resolve));
  await env.mount(h("div", null, h(Watcher), h(BotSpendCard, { slug: "scout", name: "Scout" })));
  await env.act(async () => {
    release();
    await flush();
    await flush();
  });
  assert.deepEqual(
    requests.map((request) => request.path),
    ["/api/spend", "/api/spend?fresh=1"],
    "the unpriced answer is not what the screen is left with",
  );
});
