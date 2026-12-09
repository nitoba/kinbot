// fork: #56's last open criterion, "Needs you" means one thing everywhere. A bot the budget paused, and a cap at 80% the
// person hasn't seen, are waiting on them: the Home stat, the sidebar's count and the Needs you header must all say the
// same number, and say the same after the person dismisses the warning. No assertion compares a DOM element itself (a
// failing one once used 12 GB); they read text and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("spend-needs", (path) =>
  [
    `export { NeedsYouPage } from ${path("components/fork/NeedsYou.tsx")};`,
    `export { HomePage } from ${path("components/fork/Home.tsx")};`,
    `export { WorkRows } from ${path("components/useWorkOverview.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useSpend } from ${path("lib/fork/spendStore.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
    `import { createElement as el } from "react";`,
    `import { useNeedsCount } from ${path("components/fork/useNeedsYou.ts")};`,
    `export const SidebarCount = () => el("output", { "data-count": "sidebar" }, String(useNeedsCount()));`,
    `export { NeedsTitleBadge } from ${path("components/fork/NeedsTitleBadge.tsx")};`,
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

// fork (#89): the installed app's icon badge, as the page sets it.
let badge: number | undefined;
const nav = navigator as Navigator & {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};
nav.setAppBadge = async (n) => void (badge = n);
nav.clearAppBadge = async () => void (badge = 0);
const counts = () => ({
  home: document.querySelector('[data-stat="needs"]')?.textContent?.match(/\d+/)?.[0],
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
  await click(buttonNamed("Dismiss"));
  assert.deepEqual(counts(), { home: "1", sidebar: "1", header: "1", title: "1", badge: "1" });
});
