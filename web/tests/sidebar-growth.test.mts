// A sidebar that grows with use (issue #294): what each item waits for, the "New" mark once, "Show everything", and that
// the open page never leaves. The model is plain functions; the rows are driven the way a person sees them.
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, unknown>; setState: (patch: object) => void };
type Facts = { routines: number; work: number; bots: number; rooms: number; cards: number };
type Rec = { baseline: boolean; shown: string[]; seen: string[] };
const env = await moduleEnv<{
  SidebarNav: unknown;
  RoomsList: unknown;
  RoomsRail: unknown;
  WorkRows: { Provider: unknown };
  useApp: Store;
  useSidebarGrowth: Store;
  useGrowthDriver: (page: string | null) => void;
  setRecord: (record: Rec) => void;
  setShowAll: (on: boolean) => void;
  hasContent: (item: string, facts: Facts) => boolean;
  growStep: (record: Rec, facts: Facts, settled: boolean) => Rec;
  markSeen: (record: Rec, item: string) => Rec;
  readRecord: (raw: string | null) => Rec;
}>(
  "sidebar-growth",
  (path) => `export { SidebarNav } from ${path("components/kinbot/SidebarNav.tsx")};
             export { RoomsSection as RoomsList, RoomsRail } from ${path("components/kinbot/SidebarRooms.tsx")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useSidebarGrowth, useGrowthDriver, setRecord, setShowAll, hasContent, growStep, markSeen, readRecord } from ${path("lib/kinbot/sidebarGrowth.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: env.window.DOMRect });
after(() => env.close());

const NOTHING: Facts = { routines: 0, work: 0, bots: 1, rooms: 0, cards: 0 };
const EMPTY: Rec = { baseline: false, shown: [], seen: [] };
const ALL = ["routines", "work", "map", "dashboard", "rooms"];

beforeEach(() => {
  mod.useSidebarGrowth.setState({ record: EMPTY, live: [], showAll: false });
});
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ bots: {}, tasks: [], rooms: {}, page: "home", connection: "closed", auth: "unknown" });
});

const has = (item: string, facts: Partial<Facts>) => mod.hasContent(item, { ...NOTHING, ...facts });

test("each item waits for its own content: a routine, a piece of work, a second bot, a pinned card, a room", () => {
  assert.deepEqual(
    ALL.map((item) => has(item, {})),
    [false, false, false, false, false],
    "a new install has none",
  );
  assert.equal(has("routines", { routines: 1 }), true);
  assert.equal(has("work", { work: 1 }), true);
  assert.equal(has("map", { bots: 1 }), false, "the map means nothing with one bot");
  assert.equal(has("map", { bots: 2 }), true);
  assert.equal(has("dashboard", { cards: 1 }), true, "(#307) the dashboard comes with its first card");
  assert.equal(has("rooms", { rooms: 1 }), true);
});

test("the first look at an install that already has things shows them with no mark", () => {
  const veteran = mod.growStep(EMPTY, { routines: 3, work: 0, bots: 4, rooms: 0, cards: 0 }, true);
  assert.deepEqual(veteran, { baseline: true, shown: ["routines", "map"], seen: ["routines", "map"] });
  const fresh = mod.growStep(EMPTY, NOTHING, true);
  assert.deepEqual(fresh, { baseline: true, shown: [], seen: [] }, "a new install keeps nothing, and is ready");
});

test("what arrives later is New, once, and stays", () => {
  const day1 = mod.growStep(EMPTY, NOTHING, true);
  const later = mod.growStep(day1, { ...NOTHING, routines: 1 }, true);
  assert.deepEqual(later, { baseline: true, shown: ["routines"], seen: [] });
  assert.equal(mod.growStep(later, { ...NOTHING, routines: 0 }, true), later, "an item never leaves again");
  const opened = mod.markSeen(later, "routines");
  assert.deepEqual(opened.seen, ["routines"]);
  const again = mod.growStep(opened, { ...NOTHING, routines: 2 }, true);
  assert.deepEqual(again.seen, ["routines"], "and it is not New a second time");
  assert.equal(mod.markSeen(opened, "routines"), opened);
});

test("a half-loaded app decides nothing", () => {
  assert.equal(mod.growStep(EMPTY, { routines: 2, work: 1, bots: 3, rooms: 1, cards: 1 }, false), EMPTY);
});

test("a damaged record reads as none", () => {
  assert.deepEqual(mod.readRecord(null), EMPTY);
  assert.deepEqual(mod.readRecord("{not json"), EMPTY);
  assert.deepEqual(mod.readRecord(JSON.stringify({ baseline: true, shown: ["map", "nope", 4], seen: "x" })), {
    baseline: true,
    shown: ["map"],
    seen: [],
  });
});

const bot = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name: slug,
  projectId: `p-${slug}`,
  shape: "ball",
  color: "green",
  ...extra,
});
const room = (id: string) => ({
  id,
  name: id,
  description: "",
  section: null,
  pinned: false,
  mode: "panel",
  members: [bot("atlas")],
  lastTurnAt: null,
  lastActivityAt: null,
  lastText: "",
  queued: 0,
  running: false,
});
const labels = () => [...document.querySelectorAll(".kin-nav-row")].map((row) => row.getAttribute("aria-label"));
const markOf = (label: string) =>
  document.querySelector(`.kin-nav-row[aria-label="${label}"] .kin-nav-new`)?.textContent ?? null;

/** The sidebar's navigation with the driver that keeps its record, as Sidebar mounts them. */
function Sidebar({ rows = [] }: { rows?: unknown[] }) {
  mod.useGrowthDriver(mod.useApp.getState().page as string);
  return h(mod.WorkRows.Provider, { value: rows }, h(mod.SidebarNav), h(mod.RoomsList));
}
const settled = { baseline: true, shown: [], seen: [] } satisfies Rec;

test("a new install shows Home, Needs you and All chats, and the rest joins with its content", async () => {
  mod.setRecord(settled);
  await env.mount(h(Sidebar));
  assert.deepEqual(labels(), ["Home", "Needs you", "All chats"]);
  assert.equal(document.querySelector(".kin-rooms"), null, "no Rooms section either");

  await env.act(async () => mod.useApp.setState({ bots: { atlas: bot("atlas"), dev: bot("dev") } }));
  assert.deepEqual(labels(), ["Home", "Needs you", "All chats", "Bot map"]);
  assert.equal(markOf("Bot map"), "New", "the new item says so");
  assert.equal(markOf("Home"), null);

  await env.act(async () => mod.useApp.setState({ rooms: { infra: room("infra") } }));
  assert.ok(document.querySelector(".kin-rooms"), "the first room brings the section");
  assert.match(document.querySelector(".kin-rooms .kin-section-title")!.textContent!, /Rooms\s*New/);
});

test("the mark goes when the page is opened, and the row stays", async () => {
  mod.setRecord(settled);
  await env.mount(h(Sidebar));
  await env.act(async () => mod.useApp.setState({ bots: { atlas: bot("atlas"), dev: bot("dev") } }));
  assert.equal(markOf("Bot map"), "New");
  await env.act(async () => mod.useApp.setState({ page: "map" }));
  await env.unmount();
  await env.mount(h(Sidebar));
  assert.equal(markOf("Bot map"), null, "seen");
  assert.ok(labels().includes("Bot map"));
  assert.deepEqual(mod.useSidebarGrowth.getState().record, { baseline: true, shown: ["map"], seen: ["map"] });
});

test("what joins while its page is open has no mark to wait for", async () => {
  mod.setRecord(settled);
  mod.useApp.setState({ page: "map" });
  await env.mount(h(Sidebar));
  await env.act(async () => mod.useApp.setState({ bots: { atlas: bot("atlas"), dev: bot("dev") } }));
  assert.equal(markOf("Bot map"), null);
  assert.deepEqual(mod.useSidebarGrowth.getState().record, { baseline: true, shown: ["map"], seen: ["map"] });
});

test("the open page never leaves, even with no content (a link, a back button)", async () => {
  mod.setRecord(settled);
  mod.useApp.setState({ page: "work" });
  await env.mount(h(Sidebar));
  assert.ok(labels().includes("Work"));
});

test("Show everything in the sidebar brings every item and no mark", async () => {
  mod.setRecord(settled);
  await env.mount(h(Sidebar));
  await env.act(async () => mod.setShowAll(true));
  assert.deepEqual(labels(), ["Home", "Needs you", "All chats", "Routines", "Work", "Bot map", "Dashboard"]);
  assert.ok(document.querySelector(".kin-rooms"), "and Rooms, with its 'no rooms yet'");
  assert.equal(document.querySelectorAll(".kin-nav-new").length, 0);
  assert.equal(localStorage.getItem("kinbot.sidebar.all"), "1", "kept on this device");
  await env.act(async () => mod.setShowAll(false));
  assert.deepEqual(labels(), ["Home", "Needs you", "All chats"]);
});

test("the rail follows the same rule, with a dot instead of a word", async () => {
  mod.setRecord(settled);
  mod.useApp.setState({ bots: { atlas: bot("atlas"), dev: bot("dev") } });
  function Rail() {
    mod.useGrowthDriver("home");
    return h(mod.WorkRows.Provider, { value: [] }, h(mod.SidebarNav, { compact: true }), h(mod.RoomsRail));
  }
  await env.mount(h(Rail));
  assert.deepEqual(labels(), ["Home", "Needs you", "All chats", "Bot map"]);
  const dot = document.querySelector('.kin-nav-row[aria-label="Bot map"] .kin-nav-new-dot');
  assert.ok(dot, "a dot");
  assert.equal(dot.textContent, "");
});

test("a veteran's first look marks nothing New", async () => {
  mod.useApp.setState({ bots: { atlas: bot("atlas"), dev: bot("dev") }, auth: "ready", connection: "open" });
  mod.setRecord(settled);
  mod.useSidebarGrowth.setState({ record: EMPTY });
  await env.mount(h(Sidebar));
  // Before the app has had a moment to hear everything, the item shows (it has content) but no mark is decided.
  assert.ok(labels().includes("Bot map"));
  assert.equal(markOf("Bot map"), null);
});
