// The dashboard (#307) as a person sees it: Home's strip of cards marked "Show on Home", and the page's tabs with each card's
// state. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, unknown>; setState: (patch: object) => void };
const env = await moduleEnv<{
  HomeDashboard: unknown;
  DashboardPage: unknown;
  PinBar: unknown;
  PinOffer: unknown;
  useDashboard: Store;
  useApp: Store;
}>(
  "dashboard",
  (path) => `export { HomeDashboard } from ${path("components/kinbot/HomeDashboard.tsx")};
             export { DashboardPage } from ${path("components/kinbot/DashboardPage.tsx")};
             export { PinBar, PinOffer } from ${path("components/kinbot/DashboardPin.tsx")};
             export { useDashboard } from ${path("lib/kinbot/dashboard.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
  mod.useDashboard.setState({ tabs: [], cards: [], declined: [], loaded: false, failed: false });
});

const TABS = [
  { id: "tab_aaaaaaaa", name: "Home" },
  { id: "tab_bbbbbbbb", name: "Money" },
];
let n = 0;
const card = (title: string, extra: Record<string, unknown> = {}) => ({
  id: `card_${String(++n).padStart(8, "0")}`,
  tabId: TABS[0].id,
  bot: "financas",
  threadId: "thread-financas",
  itemId: null,
  title,
  spec: {
    root: "c",
    elements: {
      c: { type: "Card", props: { title }, children: ["s"] },
      s: { type: "Stat", props: { value: "27°" } },
    },
  },
  ask: title,
  size: "small",
  home: false,
  pinnedAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 600_000).toISOString(),
  routine: { taskId: `task-${n}`, time: "08:00" },
  refreshing: null,
  stale: null,
  ...extra,
});
const titles = () => [...document.querySelectorAll(".dash-card-title")].map((el) => el.textContent);
const status = () => [...document.querySelectorAll(".dash-status")].map((el) => el.textContent);
const show = (cards: unknown[]) => mod.useDashboard.setState({ tabs: TABS, cards, declined: [], loaded: true });

test("Home's strip shows the cards marked for Home, three at most, and is not there with none", async () => {
  show([card("Weather"), card("Bills")]);
  await env.mount(h(mod.HomeDashboard));
  assert.equal(document.querySelectorAll(".home-dash .dash-card").length, 0, "none marked: no strip");

  // A selector that filtered in the store returned a new list on every read: React rendered forever (#185).
  await env.act(async () =>
    show([
      card("Spending", { home: true }),
      card("Weather", { home: true }),
      card("Bills"),
      card("Packages", { home: true, tabId: TABS[1].id }),
      card("Medicine", { home: true }),
    ]),
  );
  assert.deepEqual(titles(), ["Spending", "Weather", "Packages"]);
});

test("the page shows the open tab's cards, and each says how fresh it is", async () => {
  show([
    card("Spending"),
    card("Packages", { stale: { reason: "off", at: new Date().toISOString() } }),
    card("Monitor price", { routine: null }),
    card("Investments", { tabId: TABS[1].id, stale: { reason: "app", app: "Nubank", at: new Date().toISOString() } }),
  ]);
  await env.mount(h(mod.DashboardPage, { narrow: false, onBack: () => {} }));
  assert.deepEqual(titles(), ["Spending", "Packages", "Monitor price"]);
  assert.match(status()[1] ?? "", /computer was off/);
  assert.match(status()[2] ?? "", /doesn't update by itself/);

  await env.click([...document.querySelectorAll("[role=tab]")].find((el) => el.textContent === "Money"));
  assert.deepEqual(titles(), ["Investments"], "the other tab's cards are not left behind, fading");
  assert.match(status()[0] ?? "", /Nubank is disconnected/);
});

test("an empty dashboard says how cards get there", async () => {
  show([]);
  await env.mount(h(mod.DashboardPage, { narrow: false, onBack: () => {} }));
  assert.match(document.querySelector(".dash-empty")?.textContent ?? "", /Nothing pinned yet/);
});

// A chat card knows whether it is pinned, whoever pinned it (the person, the bot when asked, or by accepting an offer).
const CHAT = "thread-financas";
const cardEntry = (title: string, id = "item-card") => ({
  kind: "ui-card" as const,
  id,
  at: new Date().toISOString(),
  runId: null,
  ordinal: 4,
  spec: card(title).spec,
});
const FIN = { slug: "financas", name: "Finance", color: "#5b8" };
const pinBar = (title: string, threadId = CHAT) =>
  env.mount(h(mod.PinBar, { entry: cardEntry(title), threadId, bot: FIN }));
const barText = () => document.querySelector(".dash-pinbar")?.textContent ?? "";
const pinButton = () => document.querySelector(".dash-pinbar .dash-pin-btn:not([data-pinned])");

test("a chat card the person pinned says 'On your dashboard · Open' instead of offering the pin", async () => {
  show([card("Spending", { itemId: "item-card" })]);
  await pinBar("Spending");
  assert.equal(pinButton() === null, true);
  assert.match(barText(), /On your dashboard\s*·\s*Open/);
});

test("a card the bot pinned when asked (no call id) is pinned for the chat card above it", async () => {
  show([card("Spending")]);
  await pinBar("Spending");
  assert.equal(pinButton() === null, true, "no second Pin to dashboard");
  assert.match(barText(), /On your dashboard/);
  assert.match(barText(), /Open/);
});

test("a card pinned by accepting a suggestion is pinned for the chat card the suggestion is about", async () => {
  show([card("Spending", { itemId: "item-offer" })]);
  await pinBar("Spending");
  assert.equal(pinButton() === null, true);
  assert.match(barText(), /On your dashboard/);
});

test("unpinned, or pinned from another chat or another card, the chat card offers the pin", async () => {
  show([card("Spending", { threadId: "thread-other" }), card("Packages")]);
  await pinBar("Spending");
  assert.equal(pinButton() === null, false);
  assert.match(barText(), /Pin to dashboard/);

  // Unpinning it brings the button back.
  await env.unmount();
  show([card("Spending")]);
  await pinBar("Spending");
  assert.equal(pinButton() === null, true);
  await env.act(async () => show([]));
  assert.match(barText(), /Pin to dashboard/);
});

test("an offer whose card is already on the dashboard reads as pinned, with no Pin button", async () => {
  show([card("Spending")]);
  const entry = {
    kind: "dash-suggest" as const,
    id: "item-offer",
    at: new Date().toISOString(),
    runId: null,
    spec: card("Spending").spec,
    ask: "Spending?",
    title: "Spending",
  };
  await env.mount(h(mod.PinOffer, { entry, threadId: CHAT, bot: FIN }));
  assert.equal(document.querySelector("[data-dash-offer]")?.getAttribute("data-dash-offer"), "pinned");
});
