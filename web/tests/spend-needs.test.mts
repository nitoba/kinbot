// #56's last open criterion, "Needs you" means one thing everywhere. A bot the budget paused, and a cap at 80% the
// person hasn't seen, are waiting on them: the Home stat, the sidebar's count and the Needs you header must all say the
// same number, and say the same after the person dismisses the warning. No assertion compares a DOM element itself (a
// failing one once used 12 GB); they read text and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("spend-needs", (path) =>
  [
    `export { NeedsYouPage } from ${path("components/kinbot/NeedsYou.tsx")};`,
    `export { HomePage } from ${path("components/kinbot/Home.tsx")};`,
    `export { WorkRows } from ${path("components/useWorkOverview.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useSpend } from ${path("lib/kinbot/spendStore.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
    `import { createElement as el } from "react";`,
    `import { useNeedsCount } from ${path("components/kinbot/useNeedsYou.ts")};`,
    `export const SidebarCount = () => el("output", { "data-count": "sidebar" }, String(useNeedsCount()));`,
    `export { NeedsTitleBadge } from ${path("components/kinbot/NeedsTitleBadge.tsx")};`,
  ].join("\n"),
);
const { h, mod, click, buttonNamed } = env;
const { NeedsYouPage, HomePage, WorkRows, useApp, useSpend, t3, SidebarCount, NeedsTitleBadge } = mod as any;
after(() => env.close());

const NOW = "2026-12-07T12:00:00.000Z";
const botOf = (slug: string, name: string, primary = false) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "sphere",
  hidden: false,
  primary,
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
});
const atlas = botOf("atlas", "Atlas", true);
const scout = botOf("scout", "Scout");
const approval = {
  id: "prod",
  title: "Production server",
  bot: atlas,
  inApp: true,
  group: "needs",
  status: "Needs you",
  request: { kind: "inline", id: "prod-request" },
  requestKind: "approval",
  at: new Date(Date.now() - 60_000).toISOString(),
};
const capOf = (key: string, state: object, over = {}) => ({
  key,
  limitUsd: 20,
  period: "2026-12",
  state,
  spentUsd: 17,
  unpricedTokens: 0,
  ...over,
});
const baseView = (caps: Record<string, unknown>) => ({
  today: "2026-12-07",
  zone: "UTC",
  pricedModels: 1,
  stallMinutes: 20,
  bots: {},
  chats: {},
  runs: {},
  caps,
});

const realFetch = globalThis.fetch;
let view: ReturnType<typeof baseView>;
beforeEach(() => {
  localStorage.clear();
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => false });
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const seen = /^\/api\/spend\/caps\/([^/]+)\/seen$/.exec(String(url));
    if (seen && init.method === "POST") {
      const key = decodeURIComponent(seen[1]!);
      view.caps[key] = { ...(view.caps[key] as object), warnSeenAt: NOW };
      return Response.json(view);
    }
    if (String(url).split("?")[0] === "/api/spend") return Response.json(view);
    return Response.json([]);
  }) as typeof fetch;
  useApp.setState({
    bots: { atlas, scout },
    historicalBots: {},
    threads: {},
    archivedThreads: {},
    threadData: {},
    tasks: [],
    rooms: [],
    toast: null,
  });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

// (#89) The installed app's icon badge, as the page sets it.
let badge: number | undefined;
const nav = navigator as Navigator & {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};
nav.setAppBadge = async (n) => void (badge = n);
nav.clearAppBadge = async () => void (badge = 0);
const counts = () => ({
  home: document.querySelector("[data-home-needs]")?.getAttribute("data-home-needs") ?? undefined,
  sidebar: document.querySelector('[data-count="sidebar"]')?.textContent,
  header: document.querySelector("header")?.textContent?.match(/(\d+) things? (?:is|are) waiting on you/)?.[1],
  title: document.title.match(/^\((\d+)\)/)?.[1] ?? "0",
  badge: String(badge ?? 0),
});
const mount = (rows: unknown[]) =>
  env.mount(
    h(
      WorkRows.Provider,
      { value: rows },
      h(SidebarCount),
      h(NeedsTitleBadge),
      h(NeedsYouPage, { narrow: false, onBack: () => {} }),
      h(HomePage, { narrow: false }),
    ),
  );

test("Home, the sidebar, the Needs you page, the tab title and the app badge count the same: a request, a bot paused by budget and an 80% warning", async () => {
  view = baseView({
    "bot:scout": capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } }, { spentUsd: 20.4 }),
    "bot:atlas": capOf("bot:atlas", { phase: "warned", at: NOW }),
  });
  useSpend.setState({ view });
  await mount([approval]);
  assert.deepEqual(counts(), { home: "3", sidebar: "3", header: "3", title: "3", badge: "3" });
});

test("a bot paused by budget is something waiting on you even when nothing else is: Home is not 'calm'", async () => {
  view = baseView({
    "bot:scout": capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } }, { spentUsd: 20.4 }),
  });
  useSpend.setState({ view });
  await mount([]);
  assert.deepEqual(counts(), { home: "1", sidebar: "1", header: "1", title: "1", badge: "1" });
  assert.match(document.querySelector('[aria-label="Home"]')?.textContent ?? "", /1 thing needs you/);
});

test("dismissing the warning takes it off all three, and a warning already seen was never counted", async () => {
  view = baseView({
    "bot:atlas": capOf("bot:atlas", { phase: "warned", at: NOW }),
    "bot:scout": capOf("bot:scout", { phase: "warned", at: NOW }, { warnSeenAt: NOW }),
  });
  useSpend.setState({ view });
  await mount([approval]);
  assert.deepEqual(counts(), { home: "2", sidebar: "2", header: "2", title: "2", badge: "2" });
  // A warning is a row of the list; its card, with Dismiss, opens on the right.
  await click(document.getElementById("needs-extra:limit:bot:atlas"));
  await click(buttonNamed("Dismiss"));
  assert.deepEqual(counts(), { home: "1", sidebar: "1", header: "1", title: "1", badge: "1" });
});

test("a budget item is a row of the Needs you list: its card opens on the right, and J and K walk onto it", async () => {
  view = baseView({
    "bot:scout": capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } }, { spentUsd: 20.4 }),
  });
  useSpend.setState({ view });
  await mount([approval]);
  const row = document.getElementById("needs-extra:limit:bot:scout")!;
  assert.ok(row, "the paused bot is a row, with the others");
  assert.equal(row.getAttribute("data-kind"), "limit");
  assert.match(row.querySelector(".needs-kind")!.textContent!, /Limit/, "its own label");
  await click(row);
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.equal(row.getAttribute("aria-selected"), "true");
  assert.ok(buttonNamed("Continue anyway", pane as HTMLElement), "its card, with the same buttons it always had");
  const other = [...document.querySelectorAll('[role="option"]')].find((el) => el !== row)!;
  await env.act(async () => {
    // The row is selected, so the next row is below it and J goes there; if it is the last, K goes up.
    const options = [...document.querySelectorAll('[role="option"]')];
    const key = options.indexOf(row) < options.length - 1 ? "j" : "k";
    env.window.dispatchEvent(new env.window.KeyboardEvent("keydown", { key, bubbles: true }));
    await env.flush();
  });
  assert.equal(row.getAttribute("aria-selected"), "false", "a key moved off the card");
  assert.equal(other.getAttribute("aria-selected"), "true");
});

test("an empty filter counts every other thing that waits, a limit included, and Enter claims nothing on a limit", async () => {
  view = baseView({
    "bot:scout": capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } }, { spentUsd: 20.4 }),
  });
  useSpend.setState({ view });
  await mount([]);
  await click(document.getElementById("needs-extra:limit:bot:scout"));
  assert.doesNotMatch(document.querySelector("footer")!.textContent!, /↵/, "a limit has no chat to open");
  await click([...document.querySelectorAll('[role="tab"]')].find((tab) => tab.getAttribute("data-id") === "failed"));
  assert.match(document.body.textContent!, /Nothing failed|No failures|1 thing still needs you/);
  assert.match(document.body.textContent!, /1 thing still needs you/);
});

test("Home's row of a limit opens the Needs you page on it", async () => {
  view = baseView({
    "bot:scout": capOf("bot:scout", { phase: "paused", at: NOW, cause: { kind: "budget" } }, { spentUsd: 20.4 }),
  });
  useSpend.setState({ view });
  await mount([approval]);
  await click(document.querySelector('[data-need-row="limit"] button'));
  assert.equal(useApp.getState().needsFocus, "extra:limit:bot:scout");
});
