// The sidebar's contents (Guide · Sidebar), driven the way a person sees them: the BOTS list with the live line and
// the count bubble of each bot, read from the thread shells the app holds; the section folding; "New bot".
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { CATALOG } from "../../shared/i18n/catalog.mts";

type Store = { getState: () => Record<string, unknown>; setState: (patch: object) => void };
const env = await moduleEnv<{
  BotsSection: unknown;
  SidebarNav: unknown;
  HomeRow: unknown;
  RoomsList: unknown;
  SidebarFooter: unknown;
  SidebarBrand: unknown;
  RailBrand: unknown;
  RailScroll: unknown;
  NewBotRail: unknown;
  RoomsRail: unknown;
  BotPeek: unknown;
  peek: {
    peekAsk: (...args: unknown[]) => unknown;
    peekActivity: (...args: unknown[]) => { kind: string; title: string }[];
    peekCounts: (chats: number, routines: number, memories: number | null) => { text: string }[];
    elapsed: (ms: number) => string;
  };
  WorkRows: { Provider: unknown };
  t3: { call: unknown; dispatch: unknown; stream: unknown };
  questionDraft: (identity: object, questions: unknown[]) => { getSnapshot: () => { response: string } };
  roomOrder: (rooms: Record<string, unknown>) => { id: string }[];
  useApp: Store;
  useSidebarGrowth: Store;
  COLUMN_LIMITS: { sidebar: { initial: number } };
}>(
  "sidebar-ui",
  (path) => `export { BotsSection } from ${path("components/kinbot/SidebarBots.tsx")};
             export { SidebarNav } from ${path("components/kinbot/SidebarNav.tsx")};
             export { HomeRow } from ${path("components/kinbot/HomeRow.tsx")};
             export { RoomsSection as RoomsList, roomOrder } from ${path("components/kinbot/SidebarRooms.tsx")};
             export { SidebarFooter } from ${path("components/kinbot/SidebarFooter.tsx")};
             export { SidebarBrand, RailBrand } from ${path("components/kinbot/SidebarBrand.tsx")};
             export { RailScroll } from ${path("components/kinbot/RailScroll.tsx")};
             export { NewBotRail } from ${path("components/kinbot/SidebarBots.tsx")};
             export { RoomsRail } from ${path("components/kinbot/SidebarRooms.tsx")};
             export { COLUMN_LIMITS } from ${path("lib/layout.ts")};
             export { BotPeek } from ${path("components/kinbot/BotPeek.tsx")};
             import * as peek from ${path("lib/kinbot/peek.ts")};
             export { peek };
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { t3 } from ${path("lib/t3.ts")};
             export { questionDraft } from ${path("lib/questionDrafts.ts")};
             export { useSidebarGrowth } from ${path("lib/kinbot/sidebarGrowth.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
// The hover card reads and builds boxes; the harness does not hand over the window's DOMRect.
Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: env.window.DOMRect });
after(() => env.close());
// These tests are about what each row holds, so every row is there; sidebar-growth.test.mts is about when they join.
beforeEach(() => mod.useSidebarGrowth.setState({ showAll: true }));
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({
    threads: {},
    threadData: {},
    bots: {},
    tasks: [],
    rooms: {},
    roomSeen: {},
    selected: null,
    selectedThreadId: null,
    selectedRoom: null,
    providers: [],
    settings: null,
    page: "home",
    connection: "closed",
    dialog: null,
  });
});

/** One clock for the whole file, so two rooms "30 min ago" are exactly as recent and their order is stable. */
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const bot = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  shape: "ball",
  color: "green",
  ...extra,
});
/** A read chat that finished a few minutes ago; `extra` says what it is doing instead. */
const chat = (id: string, projectId: string, title: string, extra: Record<string, unknown> = {}, main = false) => ({
  id,
  projectId,
  title,
  archivedAt: null,
  pinnedAt: null,
  createdAt: ago(60 * 24),
  updatedAt: ago(5),
  latestUserMessageAt: ago(6),
  latestRunCompletedAt: ago(5),
  lastVisitedAt: ago(1),
  latestVisibleMessage: { id: `${id}-m`, role: "assistant", text: `last words of ${title}`, updatedAt: ago(5) },
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: main ? [] : ["kinbot:chat"],
  status: "completed",
  ...extra,
});
const main = (slug: string, extra: Record<string, unknown> = {}) =>
  chat(`${slug}-main`, `p-${slug}`, slug, extra, true);
const side = (slug: string, id: string, title: string, extra: Record<string, unknown> = {}) =>
  chat(id, `p-${slug}`, title, extra);
const RUNNING = {
  status: "running",
  activityRunStatus: "running",
  activeRunId: "run",
  latestRunCompletedAt: undefined,
};

async function seed(threads: Record<string, unknown>, state: Record<string, unknown> = {}) {
  await env.act(async () => {
    mod.useApp.setState({ threads, ...state });
  });
}
const sections = (bots: unknown[], selected: string | null = null) =>
  h(mod.BotsSection, {
    pinned: [],
    groups: [{ name: "", bots }],
    selected,
    onMenu() {},
    onSectionMenu() {},
  });
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-bot-row")].find(
    (row) => row.querySelector(".bot-row-name")?.textContent === name,
  )!;
const buttonOf = (name: string) => rowOf(name).querySelector("button")!;
const lineOf = (name: string) => rowOf(name)?.querySelector<HTMLElement>(".kin-bot-line");
const bubbleOf = (name: string) => rowOf(name)?.querySelector<HTMLElement>(".kin-bubble") ?? null;

test("each bot's line says what it is doing, from its own chats", async () => {
  const bots = [
    bot("atlas", "Atlas"),
    bot("dev", "Dev"),
    bot("fin", "Finanças"),
    bot("pesq", "Pesquisa"),
    bot("saude", "Saúde"),
    bot("oops", "Oops"),
  ];
  await seed({
    "atlas-main": main("atlas", RUNNING),
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }),
    "fin-main": main("fin"),
    "fin-a": side("fin", "fin-a", "Budget"),
    "fin-b": side("fin", "fin-b", "Taxes"),
    "pesq-main": main("pesq", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "saude-main": main("saude", {
      createdAt: ago(60 * 24),
      latestUserMessageAt: ago(240),
      latestRunCompletedAt: ago(240),
      lastVisitedAt: ago(200),
      latestVisibleMessage: { id: "m", role: "assistant", text: "x", updatedAt: ago(240) },
    }),
    "oops-main": main("oops", { status: "failed", activityRunStatus: "failed", latestRunCompletedAt: ago(3) }),
  });
  await env.mount(sections(bots));
  const expected: [string, string, string][] = [
    ["Atlas", "Working…", "working"],
    ["Dev", "Waits on your answer", "waiting"],
    ["Finanças", "Ready · 3 chats", "idle"],
    ["Saúde", "Asleep", "sleeping"],
    ["Oops", "Something went wrong", "failed"],
  ];
  for (const [name, text, tone] of expected) {
    assert.equal(lineOf(name)?.textContent, text, name);
    assert.equal(rowOf(name).getAttribute("data-tone"), tone, `${name} tone`);
  }
  assert.ok(lineOf("Atlas")!.querySelector(".kin-shimmer-text"), "live work shimmers");
  assert.ok(!lineOf("Dev")!.querySelector(".kin-shimmer-text"), "a waiting bot does not");
});

test("only the open bot's row is lit, in that bot's colour", async () => {
  await seed({ "atlas-main": main("atlas"), "dev-main": main("dev") });
  await env.mount(sections([bot("atlas", "Atlas"), bot("dev", "Dev")], "dev"));
  assert.ok(buttonOf("Dev").classList.contains("kin-lit"));
  assert.match(buttonOf("Dev").getAttribute("style") ?? "", /--bot-fill/);
  assert.ok(!buttonOf("Atlas").classList.contains("kin-lit"));
  assert.ok(!/--bot-fill/.test(buttonOf("Atlas").getAttribute("style") ?? ""));
});

test("the bubble is what waits on you, else what is unread, else nothing", async () => {
  await seed({
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }),
    "dev-a": side("dev", "dev-a", "Login", { pendingRuntimeRequest: { id: "r2", kind: "command_execution_approval" } }),
    "pesq-main": main("pesq", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "pesq-a": side("pesq", "pesq-a", "Papers", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "fin-main": main("fin"),
  });
  await env.mount(sections([bot("dev", "Dev"), bot("pesq", "Pesquisa"), bot("fin", "Finanças")]));
  assert.equal(bubbleOf("Dev")?.textContent, "2");
  assert.equal(bubbleOf("Dev")?.getAttribute("data-tone"), "waiting");
  assert.equal(bubbleOf("Pesquisa")?.textContent, "2");
  assert.equal(bubbleOf("Pesquisa")?.getAttribute("data-tone"), "unread");
  assert.ok(!bubbleOf("Finanças"), "a quiet bot has no bubble");
  assert.ok(rowOf("Dev").querySelector("button")!.getAttribute("aria-description")!.includes("2 waiting"));
});

test("an approval says what it wants to do, in the conversation screen's words", async () => {
  await seed({
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "command_execution_approval", blocking: true } }),
  });
  await env.mount(sections([bot("dev", "Dev")]));
  assert.equal(lineOf("Dev")?.textContent, "Wants to run a command");
});

test("work in one chat names it; in the open chat it says so; in several it counts them", async () => {
  await seed({
    "atlas-main": main("atlas"),
    "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING),
  });
  await env.mount(sections([bot("atlas", "Atlas")]));
  assert.equal(lineOf("Atlas")?.textContent, "Working on Compare VPS providers");

  await seed(
    { "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING) },
    { selected: "atlas", selectedThreadId: "atlas-vps" },
  );
  await env.render(sections([bot("atlas", "Atlas")], "atlas"));
  assert.equal(lineOf("Atlas")?.textContent, "Working in this chat");

  await seed(
    {
      "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING),
      "atlas-prod": side("atlas", "atlas-prod", "Production server", RUNNING),
    },
    { selected: null, selectedThreadId: null },
  );
  await env.render(sections([bot("atlas", "Atlas")]));
  assert.equal(lineOf("Atlas")?.textContent, "Working in 2 chats");
});

test("a changed line and a changed count are new elements, so they cross-fade and pop", async () => {
  await seed({ "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }) });
  await env.mount(sections([bot("dev", "Dev")]));
  const line = lineOf("Dev")!;
  const bubble = bubbleOf("Dev")!;
  assert.ok(line.classList.contains("kin-swap"));
  assert.ok(bubble.classList.contains("kin-count"));
  await seed({ "dev-main": main("dev", RUNNING) });
  assert.ok(lineOf("Dev") !== line, "the line is a new element");
  assert.equal(lineOf("Dev")?.textContent, "Working…");
  assert.ok(!bubbleOf("Dev"), "nothing waits any more");
});

test("the row never invents: a bot with no conversation has no 'Ready'", async () => {
  await seed({});
  await env.mount(sections([bot("new", "Newcomer", { mainThreadId: null })]));
  assert.equal(lineOf("Newcomer")?.textContent, "No chats yet");
});

test("BOTS folds with a count, and New bot opens its dialog", async () => {
  await seed({ "fin-main": main("fin") });
  await env.mount(sections([bot("fin", "Finanças"), bot("dev", "Dev")]));
  const header = document.querySelector<HTMLButtonElement>('[aria-label^="Bots, "]')!;
  const fold = document.querySelector<HTMLElement>(".kin-fold")!;
  assert.equal(fold.getAttribute("data-open"), "true");
  await env.click(header);
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(fold.getAttribute("data-open"), "false");
  assert.ok(fold.hasAttribute("inert"), "folded rows cannot be reached");
  assert.equal(header.querySelector(".kin-count")?.textContent, "2", "the folded header counts its bots");
  await env.click(header);
  assert.equal(fold.getAttribute("data-open"), "true");
  await env.click(env.buttonNamed("New bot", fold));
  assert.equal(mod.useApp.getState().dialog, "new-bot");
});

test("the header's + also starts a new bot", async () => {
  await env.mount(sections([]));
  await env.click(document.querySelector('.kin-section-title [aria-label="New bot"]'));
  assert.equal(mod.useApp.getState().dialog, "new-bot");
});

// ---- navigation, rooms, brand and footer ----

/** A Work row with real facts: `kind` is what the board reads to put it on a column ("chat" is on none while working). */
const workRow = (id: string, group: string, kind = "subagent") => ({
  id,
  title: id,
  bot: bot("atlas", "Atlas"),
  inApp: true,
  group,
  status: group,
  at: null,
  facts: { kind, model: null, branch: null, progress: null, machine: null, room: null, startedAt: null, error: null },
});
const nav = (rows: unknown[] = [], props: Record<string, unknown> = {}) =>
  h(mod.WorkRows.Provider, { value: rows }, h(mod.SidebarNav, props));
const navButton = (label: string) => document.querySelector<HTMLButtonElement>(`.kin-nav-row[aria-label="${label}"]`)!;
const countOf = (label: string) => navButton(label)?.querySelector<HTMLElement>(".kin-bubble") ?? null;

test("the navigation runs Home, Needs you, All chats, Routines, Work, Bot map, Dashboard", async () => {
  await env.mount(nav());
  const labels = [...document.querySelectorAll(".kin-nav-row")].map((row) => row.getAttribute("aria-label"));
  assert.deepEqual(labels, ["Home", "Needs you", "All chats", "Routines", "Work", "Bot map", "Dashboard"]);
});

test("the desktop rows are the design board's size: 38 px rows, a 24 px icon box, a 264 px sidebar to start with", async () => {
  assert.equal(mod.COLUMN_LIMITS.sidebar.initial, 264);
  await env.mount(nav());
  const row = navButton("Home");
  const classes = row.className.split(/\s+/);
  for (const name of ["h-[38px]", "gap-3.5", "rounded-xl", "pl-4", "pr-2.5"])
    assert.equal(classes.includes(name), true, name);
  const box = row.querySelector(".kin-nav-icon")!.className.split(/\s+/);
  assert.equal(box.includes("size-6"), true);
  assert.equal(row.querySelector("svg")!.getAttribute("width"), "20");
  assert.equal(row.querySelector("span.flex-1")!.className.includes("font-medium"), true);
  // Muted until current or hovered; Routines draws a calendar with a clock.
  assert.equal(classes.includes("text-fg"), true, "Home is the open page here");
  assert.equal(navButton("Work").className.split(/\s+/).includes("text-muted"), true);
  assert.equal(navButton("Routines").querySelector("svg")!.getAttribute("data-icon"), "calendar-clock");
});

test("the phone's tiles and the rail's keep their own sizes", async () => {
  await env.mount(nav([], { compact: true }));
  const tile = navButton("Home");
  assert.equal(tile.className.split(/\s+/).includes("size-9"), true);
  assert.equal(tile.querySelector("svg")!.getAttribute("width"), "17");
  await env.unmount();
  await env.mount(h(mod.WorkRows.Provider, { value: [] }, h(mod.HomeRow, { large: true, current: false })));
  const tall = navButton("Home");
  assert.ok(tall.classList.contains("kin-nav-tile"));
  assert.ok(tall.querySelector(".kin-nav-icon")!.classList.contains("kf-tile"));
});

test("the counts are what the pages hold: waiting, open chats, routines, work running", async () => {
  await seed(
    {
      "atlas-main": main("atlas"),
      "atlas-a": side("atlas", "atlas-a", "A"),
      "atlas-b": side("atlas", "atlas-b", "B"),
      "atlas-old": side("atlas", "atlas-old", "Old", { archivedAt: ago(10) }),
      "dev-main": main("dev"),
    },
    {
      bots: { atlas: bot("atlas", "Atlas"), dev: bot("dev", "Dev"), ghost: bot("ghost", "Ghost", { hidden: true }) },
      tasks: [
        { id: "t1", projectId: "p-atlas", threadId: "atlas-main", title: "Digest", enabled: true },
        { id: "t2", projectId: "p-dev", threadId: "dev-main", title: "Backup", enabled: false },
        { id: "t3", projectId: "p-nobody", title: "Orphan", enabled: true },
      ],
    },
  );
  const rows = [
    workRow("w1", "working", "subagent"),
    workRow("w2", "working", "worktree"),
    workRow("chat", "working", "chat"),
    workRow("w3", "done"),
    { ...workRow("n1", "needs"), request: { kind: "inline", id: "r" }, requestKind: "question" },
  ];
  await env.mount(nav(rows));
  assert.equal(
    countOf("All chats")?.textContent,
    "4",
    "main chats and open chats, not the archived one nor a hidden bot's",
  );
  assert.equal(countOf("Routines")?.textContent, "2", "only routines a bot owns");
  assert.equal(
    countOf("Work")?.textContent,
    "2",
    "work running now, the board's Working column: a bot chat is not work",
  );
  assert.equal(countOf("Needs you")?.textContent, "1");
  assert.equal(countOf("Needs you")?.getAttribute("data-tone"), "waiting", "what waits on you is amber");
  assert.equal(countOf("Work")?.getAttribute("data-tone"), "unread", "the other counts are neutral");
  assert.equal(countOf("Home")?.textContent ?? null, null);
});

test("a count of zero says nothing, and a change is a new element that pops", async () => {
  await env.mount(nav([workRow("w1", "working")]));
  const before = countOf("Work")!;
  assert.ok(before.classList.contains("kin-count"));
  await env.render(nav([workRow("w1", "working"), workRow("w2", "working")]));
  assert.ok(countOf("Work") !== before, "a new number is a new element");
  await env.render(nav([]));
  assert.ok(!countOf("Work"), "no count at zero");
});

test("the rail shows the same items as icons, with a badge only for what waits on you", async () => {
  const rows = [workRow("w1", "working"), { ...workRow("n1", "needs"), request: { kind: "inline", id: "r" } }];
  await env.mount(nav(rows, { compact: true }));
  assert.equal(
    document.querySelectorAll(".kin-nav-row").length,
    7,
    "Bot map and the dashboard (#307) are on the rail too",
  );
  assert.ok(!navButton("Work").textContent!.includes("Work"), "no label");
  assert.ok(countOf("Needs you"), "the amber badge stays");
  assert.ok(!countOf("Work"), "a neutral total would be noise");
  assert.ok(navButton("Needs you").title.includes("1"), "the tooltip carries the count");
});

const room = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  description: "",
  section: null,
  pinned: false,
  mode: "panel",
  members: [bot("atlas", "Atlas"), bot("dev", "Dev"), bot("fin", "Fin"), bot("pesq", "Pesq")],
  lastTurnAt: ago(30),
  lastActivityAt: ago(30),
  lastText: "hello",
  queued: 0,
  running: false,
  ...extra,
});
const rooms = (...list: { id: string }[]) => Object.fromEntries(list.map((entry) => [entry.id, entry]));
const roomRow = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-room-row")].find((row) => row.textContent!.includes(name))!;

test("a room is '# name' with its member faces and an unread dot", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await seed(
    {},
    {
      rooms: rooms(
        room("r1", "infra", { members: [bot("atlas", "Atlas"), bot("dev", "Dev")] }),
        room("r2", "home"),
        room("r3", "study", { members: [bot("pesq", "Pesq")], lastActivityAt: null }),
      ),
      roomSeen: { r2: ago(1) },
    },
  );
  await env.mount(h(mod.RoomsList));
  const names = [...document.querySelectorAll(".kin-room-row")].map(
    (row) => row.querySelector(".bot-row-name")?.textContent,
  );
  assert.deepEqual(names, ["home", "infra", "study"], "equally recent rooms by name, the quiet one last");
  assert.equal(roomRow("infra").querySelector(".kin-room-hash")?.textContent, "#");
  assert.equal(roomRow("infra").querySelectorAll(".kin-member-face").length, 2);
  assert.equal(roomRow("home").querySelectorAll(".kin-member-face").length, 3, "three faces and a +1");
  assert.equal(roomRow("home").querySelector(".kin-member-more")?.textContent, "+1");
  assert.equal(roomRow("study").querySelectorAll(".kin-member-face").length, 1);
  assert.ok(roomRow("infra").querySelector(".kin-room-dot"), "something new in infra");
  assert.ok(!roomRow("home").querySelector(".kin-room-dot"), "home was seen after its last message");
  assert.ok(!roomRow("study").querySelector(".kin-room-dot"), "study has nothing");
});

test("pinned rooms come first, then the most recent", async () => {
  const list = rooms(
    room("a", "a", { lastActivityAt: ago(50) }),
    room("b", "b", { lastActivityAt: ago(5) }),
    room("c", "c", { pinned: true, lastActivityAt: ago(500) }),
  );
  assert.deepEqual(
    mod.roomOrder(list).map((entry) => entry.id),
    ["c", "b", "a"],
  );
});

test("a room answering shimmers, a room open is current, and the header's + starts a room", async () => {
  await seed(
    {},
    { rooms: rooms(room("r1", "infra", { running: true }), room("r2", "home")), page: "room", selectedRoom: "r2" },
  );
  await env.mount(h(mod.RoomsList));
  assert.ok(roomRow("infra").querySelector(".kin-shimmer-text"), "answering is live work");
  assert.ok(!roomRow("home").querySelector(".kin-shimmer-text"));
  assert.equal(roomRow("home").querySelector("button")?.getAttribute("aria-current"), "page");
  assert.ok(roomRow("infra").querySelector("button")!.getAttribute("aria-label")!.includes("answering"));
  await env.click(document.querySelector('.kin-section-title [aria-label="New room"]'));
  assert.deepEqual(mod.useApp.getState().dialog, { kind: "room" });
});

test("ROOMS folds and says so when there are none", async () => {
  await env.mount(h(mod.RoomsList));
  assert.ok(document.body.textContent!.includes("No rooms yet"));
  const header = document.querySelector<HTMLButtonElement>('[aria-label^="Rooms, "]')!;
  await env.click(header);
  assert.equal(document.querySelector(".kin-fold")!.getAttribute("data-open"), "false");
});

test("the footer says whether T3 is connected, and the gear opens Settings", async () => {
  await seed({}, { connection: "open", settings: { userName: "Nitoba" } });
  await env.mount(h(mod.SidebarFooter));
  assert.ok(document.body.textContent!.includes("Nitoba"));
  assert.ok(document.body.textContent!.includes("Connected"));
  assert.ok(document.querySelector('[title="Kinbot\'s engine connected"]'), "the whole words, under the pointer");
  assert.ok(document.querySelector(".kin-conn-dot")!.classList.contains("bg-success"));
  await seed({}, { connection: "connecting" });
  assert.ok(document.body.textContent!.includes("Connecting…"));
  await seed({}, { connection: "closed" });
  assert.ok(document.body.textContent!.includes("Disconnected"));
  for (const words of [CATALOG.en, CATALOG["pt-BR"]] as Record<string, string>[])
    for (const state of ["open", "connecting", "closed"])
      assert.ok(words[`sidebar.engine.${state}`]!.length <= 12, "room for 12 letters: a longer one loses the state");
  await env.click(document.querySelector('button[aria-label="Settings"]'));
  assert.equal(mod.useApp.getState().page, "settings", "Settings is a page");
});

test("your name opens Kinbot's account menu (the rail keeps Kinbot's own footer)", async () => {
  await seed({}, { connection: "open", settings: { userName: "Nitoba" } });
  await env.mount(h(mod.SidebarFooter, {}));
  await env.click(document.querySelector('button[aria-label="Open account menu"]'));
  for (const item of ["Usage", "Settings", "Log out"])
    assert.ok(document.body.textContent!.includes(item), `${item} is in the account menu`);
});

test("the brand row names the product and holds what is put in it", async () => {
  await env.mount(h(mod.SidebarBrand, null, h("button", { "aria-label": "Collapse sidebar" })));
  assert.ok(document.querySelector(".kin-brand")!.textContent!.includes("Kinbot"));
  assert.ok(document.querySelector('button[aria-label="Collapse sidebar"]'));
});

// ---- the rail ----

test("the rail's ball is the Expand button, and a click expands", async () => {
  let expanded = 0;
  await env.mount(h(mod.RailBrand, { onExpand: () => (expanded += 1) }));
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')!;
  assert.ok(button.querySelector(".kin-brand-face svg.kin-logo"), "the logo");
  assert.ok(button.querySelector(".kin-brand-expand svg"), "the Expand icon it turns into on hover");
  assert.equal(button.getAttribute("aria-keyshortcuts"), "Meta+B");
  await env.click(button);
  assert.equal(expanded, 1);
});

/** happy-dom has no layout: say how tall the column and its viewport are. */
function sized(client: number, scroll: number) {
  const proto = window.HTMLElement.prototype;
  Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => client });
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => scroll });
  return () => {
    delete (proto as unknown as Record<string, unknown>).clientHeight;
    delete (proto as unknown as Record<string, unknown>).scrollHeight;
  };
}
const scrollTo = (el: HTMLElement, top: number) =>
  env.act(async () => {
    el.scrollTop = top;
    el.dispatchEvent(new window.Event("scroll"));
    await env.flush();
  });

test("a rail taller than the screen scrolls, with a fade on the side that has more", async () => {
  const restore = sized(300, 900);
  try {
    await env.mount(h(mod.RailScroll, null, h("div", null, "faces")));
    const area = document.querySelector<HTMLElement>(".kin-rail-scroll")!;
    const list = area.querySelector<HTMLElement>(".kin-rail-list")!;
    assert.ok(list.classList.contains("overflow-y-auto"), "a scroll container");
    assert.ok(area.querySelector(".kin-rail-fade-top") && area.querySelector(".kin-rail-fade-bottom"), "two fades");
    assert.equal(area.getAttribute("data-top"), "false", "at the top there is nothing above");
    assert.equal(area.getAttribute("data-bottom"), "true", "and more below");
    await scrollTo(list, 200);
    assert.equal(area.getAttribute("data-top"), "true");
    assert.equal(area.getAttribute("data-bottom"), "true");
    await scrollTo(list, 600);
    assert.equal(area.getAttribute("data-top"), "true");
    assert.equal(area.getAttribute("data-bottom"), "false", "at the end there is nothing below");
  } finally {
    restore();
  }
});

test("a rail that fits has no fades", async () => {
  const restore = sized(900, 900);
  try {
    await env.mount(h(mod.RailScroll, null, h("div", null, "faces")));
    const area = document.querySelector<HTMLElement>(".kin-rail-scroll")!;
    assert.equal(area.getAttribute("data-top"), "false");
    assert.equal(area.getAttribute("data-bottom"), "false");
  } finally {
    restore();
  }
});

test("the rail's rooms are '#' with the members' faces, and its + starts a bot", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await seed(
    {},
    {
      rooms: rooms(
        room("r1", "infra", { members: [bot("atlas", "Atlas"), bot("dev", "Dev")] }),
        room("r2", "home", { lastActivityAt: null }),
      ),
      roomSeen: {},
    },
  );
  await env.mount(h("div", null, h(mod.RoomsRail), h(mod.NewBotRail)));
  const tiles = [...document.querySelectorAll<HTMLElement>(".kin-rail-rooms button")];
  assert.equal(tiles.length, 2);
  const infra = tiles.find((tile) => tile.title === "infra")!;
  assert.equal(infra.textContent!.trim().startsWith("#"), true);
  assert.equal(infra.querySelectorAll(".kin-member-face").length, 2);
  assert.ok(infra.querySelector(".kin-room-dot"), "unread");
  assert.ok(!tiles.find((tile) => tile.title === "home")!.querySelector(".kin-room-dot"));
  await env.click(document.querySelector('button[aria-label="New bot"]'));
  assert.equal(mod.useApp.getState().dialog, "new-bot");
});

test("no rooms, no rooms on the rail", async () => {
  await env.mount(h(mod.RoomsRail));
  assert.ok(!document.querySelector(".kin-rail-rooms"));
});

// ---- the hover card ----

const wait = (ms: number) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
/** The card opens 300 ms after the pointer arrives; it is a dialog on the body. */
async function hover(who: unknown, remembers = true) {
  globalThis.fetch = async (url) =>
    String(url).startsWith("/api/memory")
      ? !remembers
        ? Response.json({}, { status: 500 })
        : Response.json({
            bot: { path: "MEMORY.md", text: "- likes tea\n- lives in Porto\n", revision: "1" },
            shared: { path: "", text: "", revision: "" },
          })
      : Response.json([]);
  await env.mount(h(mod.BotPeek, { bot: who }, h("button", { "aria-label": "face" }, "face")));
  const wrap = document.querySelector("main span")!;
  await env.act(async () => {
    wrap.dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 340));
  });
  return document.querySelector<HTMLElement>(".kin-peek");
}

test("the card says role, model and access under the name, from what the bot holds", async () => {
  const atlas = bot("atlas", "Atlas", { label: "Code", accessLevel: "full-access" });
  await seed(
    { "atlas-main": main("atlas", { modelSelection: { instanceId: "p1", model: "gpt-5", options: [] } }) },
    { providers: [{ instanceId: "p1", driver: "codex", models: [{ slug: "gpt-5", name: "GPT-5" }] }] },
  );
  assert.ok(await hover(atlas), "the card opened");
  const header = document.querySelector(".kin-peek")!.firstElementChild!.textContent!;
  assert.ok(header.includes("Code"), header);
  assert.ok(header.includes("Full access"), header);
});

test("a bot that waits shows the ask in amber, with answers it can send and a way into the chat", async () => {
  const dev = bot("dev", "Dev");
  const asked: unknown[] = [];
  await seed(
    { "dev-main": main("dev", { pendingRuntimeRequest: { id: "req-1", kind: "user_input", blocking: true } }) },
    {
      threadData: {
        "dev-main": {
          loaded: true,
          runs: {},
          items: {
            q: {
              id: "q",
              type: "user_input_request",
              requestId: "req-1",
              status: "pending",
              questions: [
                {
                  id: "lib",
                  question: "Which session library?",
                  options: [{ label: "iron-session" }, { label: "lucia" }],
                },
              ],
            },
          },
        },
      },
    },
  );
  await hover(dev);
  const ask = document.querySelector<HTMLElement>(".kin-peek-ask")!;
  assert.ok(ask, "the ask block");
  assert.ok(ask.textContent!.includes("Waits on your answer"));
  assert.ok(ask.textContent!.includes("Which session library?"));
  const labels = [...ask.querySelectorAll("button")].map((button) => button.textContent);
  assert.deepEqual(labels, ["iron-session", "lucia", "Answer…"]);
  void asked;
});

test("an approval asks for review and never offers quick answers", async () => {
  await seed({
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "command_execution_approval", blocking: true } }),
  });
  await hover(bot("dev", "Dev"));
  const ask = document.querySelector<HTMLElement>(".kin-peek-ask")!;
  assert.ok(ask.textContent!.includes("Wants your approval"));
  assert.deepEqual(
    [...ask.querySelectorAll("button")].map((button) => button.textContent),
    ["Review…"],
  );
});

test("activity lists live work with its clock and the runs that ended, nothing when there is none", async () => {
  const atlas = bot("atlas", "Atlas");
  const threads = {
    "atlas-main": main("atlas"),
    "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", { ...RUNNING, latestRunStartedAt: ago(3) }),
    "atlas-old": side("atlas", "atlas-old", "Budget", { latestRunCompletedAt: ago(40) }),
  };
  const items = mod.peek.peekActivity(atlas, threads);
  assert.deepEqual(
    items.map((item) => `${item.kind}:${item.title}`),
    ["working:Compare VPS providers", "done:Main", "done:Budget"],
  );
  assert.deepEqual(mod.peek.peekActivity(atlas, {}), [], "no threads, no activity");
  await seed(threads);
  await hover(atlas);
  const list = document.querySelector<HTMLElement>('[aria-label="Activity"]')!;
  assert.ok(list, "the list");
  assert.ok(list.querySelector(".kin-shimmer-text"), "live work shimmers");
  assert.ok(list.textContent!.includes("3m"), "and shows how long it has been going");
  assert.equal(list.querySelectorAll("li").length, 3);
});

test("the card leaves out what has no data: no ask, no activity, no counts", async () => {
  await seed({});
  await hover(bot("new", "Newcomer", { mainThreadId: null, projectId: null }), false);
  assert.ok(!document.querySelector(".kin-peek-ask"));
  assert.ok(!document.querySelector('[aria-label="Activity"]'));
  assert.ok(!document.querySelector(".kin-peek-counts"), "nothing to count");
});

test("counts: chats, the routines the bot owns and what it remembers, each only when above zero", async () => {
  assert.deepEqual(
    mod.peek.peekCounts(4, 1, 12).map((count) => count.text),
    ["4 chats", "1 routine", "12 memories"],
  );
  assert.deepEqual(
    mod.peek.peekCounts(1, 0, null).map((count) => count.text),
    ["1 chat"],
  );
  assert.deepEqual(mod.peek.peekCounts(0, 0, 0), []);
  await seed(
    { "atlas-main": main("atlas"), "atlas-a": side("atlas", "atlas-a", "A") },
    {
      bots: { atlas: bot("atlas", "Atlas") },
      tasks: [{ id: "t1", projectId: "p-atlas", threadId: "atlas-main", title: "Digest", enabled: true }],
    },
  );
  await hover(bot("atlas", "Atlas"));
  await wait(20);
  const counts = document.querySelector(".kin-peek-counts")!.textContent!;
  assert.ok(counts.includes("2 chats"), counts);
  assert.ok(counts.includes("1 routine"), counts);
  assert.ok(counts.includes("2 memories"), counts);
});

test("elapsed reads like a clock", () => {
  assert.equal(mod.peek.elapsed(12_000), "12s");
  assert.equal(mod.peek.elapsed(192_000), "3m 12s");
  assert.equal(mod.peek.elapsed(3_900_000), "1h 05m");
});

// ---- one status per bot: the line, the face's badge and what a screen reader hears agree ----

const badgeOf = (name: string) => rowOf(name)?.querySelector<HTMLElement>(".kin-face-badge")?.getAttribute("data-kind");
const spoken = (name: string) => rowOf(name)?.querySelector(".bot-row")?.getAttribute("aria-label") ?? "";

test("a bot working in a side chat wears the working badge, as its line says, though its main chat is quiet", async () => {
  await seed({ "atlas-main": main("atlas"), "atlas-a": side("atlas", "atlas-a", "VPS", RUNNING) });
  await env.mount(sections([bot("atlas", "Atlas")]));
  assert.equal(lineOf("Atlas")?.textContent, "Working on VPS");
  assert.equal(badgeOf("Atlas"), "working", "the face follows every chat, not only the main one");
  assert.ok(spoken("Atlas").endsWith(", working"), spoken("Atlas"));
});

test("what waits on you outranks work in the line, the badge and the label alike", async () => {
  await seed({
    "dev-main": main("dev", RUNNING),
    "dev-a": side("dev", "dev-a", "Login", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }),
  });
  await env.mount(sections([bot("dev", "Dev")]));
  assert.equal(lineOf("Dev")?.textContent, "Waits on your answer");
  assert.equal(badgeOf("Dev"), "waiting");
  assert.ok(spoken("Dev").endsWith(", waiting for you"), spoken("Dev"));
});

test("live work is drawn in the bot's own colour", async () => {
  await seed({ "atlas-main": main("atlas", RUNNING) });
  await env.mount(sections([bot("atlas", "Atlas", { color: "purple" })]));
  const line = lineOf("Atlas")!;
  assert.ok(line.getAttribute("style")?.includes("--bot-fill"), "the line carries the bot's tokens");
  assert.ok(
    line.querySelector(".kin-shimmer-text.kin-bot-live"),
    "the shimmer takes the bot's ink, not the muted grey",
  );
});

test("unread ignores only the open chat: the selected bot's other chats still count, on the face and the bubble", async () => {
  const unread = { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) };
  await seed(
    { "pesq-main": main("pesq"), "pesq-a": side("pesq", "pesq-a", "Papers", unread) },
    { selected: "pesq", selectedThreadId: "pesq-main" },
  );
  await env.mount(sections([bot("pesq", "Pesquisa")], "pesq"));
  assert.equal(bubbleOf("Pesquisa")?.textContent, "1", "the unread side chat counts though the bot is selected");
  assert.ok(spoken("Pesquisa").endsWith(", unread"), spoken("Pesquisa"));
  await seed(
    { "pesq-main": main("pesq"), "pesq-a": side("pesq", "pesq-a", "Papers", unread) },
    { selected: "pesq", selectedThreadId: "pesq-a" },
  );
  assert.ok(!bubbleOf("Pesquisa"), "the chat on screen is read");
  assert.ok(!spoken("Pesquisa").includes("unread"), spoken("Pesquisa"));
});

// ---- the hover card: one answer, and the keyboard ----

const QUESTION_DATA = {
  "dev-main": {
    loaded: true,
    runs: {},
    requests: {},
    items: {
      q: {
        id: "q",
        type: "user_input_request",
        requestId: "req-1",
        status: "pending",
        questions: [
          { id: "lib", question: "Which session library?", options: [{ label: "iron-session" }, { label: "lucia" }] },
        ],
      },
    },
  },
};

const chip = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".kin-peek-ask button")].find((b) => b.textContent === label);

test("a quick answer is sent once, however many clicks, and the chat's own card sees it sent", async () => {
  const sent: { type: string }[] = [];
  let release: (() => void) | undefined;
  mod.t3.call = async () => ({ sequence: 1 });
  mod.t3.stream = () => ({ cancel() {}, done: new Promise(() => {}) });
  mod.t3.dispatch = async (command: { type: string }) => {
    sent.push(command);
    await new Promise<void>((resolve) => (release = resolve));
    return { sequence: 1 };
  };
  await seed(
    { "dev-main": main("dev", { pendingRuntimeRequest: { id: "req-1", kind: "user_input", blocking: true } }) },
    { threadData: QUESTION_DATA },
  );
  await hover(bot("dev", "Dev"));
  await env.click(chip("lucia"));
  await env.click(chip("lucia"));
  assert.equal(sent.filter((command) => command.type === "runtime-request.respond").length, 1, "one answer");
  assert.ok(chip("lucia")?.disabled, "the chips wait while it sends");
  await env.act(async () => release?.());
  await wait(10);
  assert.ok(document.querySelector(".kin-peek-sent"), "it says Sent");
  const draft = mod.questionDraft({ threadId: "dev-main", requestId: "req-1", itemId: "q" }, []);
  assert.equal(draft.getSnapshot().response, "submitted", "the chat's question card reads the same draft");
});

const key = (target: Element | null, name: string, shiftKey = false) =>
  env.act(async () => {
    target?.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true }));
  });

test("→ on a face opens its card and goes in; Tab stays inside; Esc and ← go back to the face", async () => {
  globalThis.fetch = async () => Response.json([]);
  await seed({ "atlas-main": main("atlas") });
  await env.mount(h(mod.BotPeek, { bot: bot("atlas", "Atlas") }, h("button", { "aria-label": "face" }, "face")));
  const face = document.querySelector<HTMLButtonElement>('button[aria-label="face"]')!;
  await env.act(async () => face.focus());
  await key(face, "ArrowRight");
  const card = document.querySelector<HTMLElement>(".kin-peek");
  assert.ok(card, "→ opened the card at once");
  assert.ok(card.contains(document.activeElement), "focus moved into the card");
  const buttons = [...card.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  await env.act(async () => buttons[buttons.length - 1].focus());
  await key(document.activeElement, "Tab");
  assert.ok(document.activeElement === buttons[0], "Tab from the last button goes round to the first");
  await wait(200);
  assert.ok(document.querySelector(".kin-peek"), "moving focus inside the card keeps it open");
  await key(document.activeElement, "Escape");
  assert.ok(!document.querySelector(".kin-peek"), "Esc closed it");
  assert.ok(document.activeElement === face, "and focus is back on the face");
  await key(face, "ArrowRight");
  await key(document.activeElement, "ArrowLeft");
  assert.ok(!document.querySelector(".kin-peek"), "← closes it too");
  assert.ok(document.activeElement === face);
});

test("one card at a time: opening the next face's card closes the first", async () => {
  globalThis.fetch = async () => Response.json([]);
  await seed({ "atlas-main": main("atlas"), "dev-main": main("dev") });
  await env.mount(
    h(
      "div",
      null,
      h(mod.BotPeek, { bot: bot("atlas", "Atlas") }, h("button", { "aria-label": "atlas" }, "a")),
      h(mod.BotPeek, { bot: bot("dev", "Dev") }, h("button", { "aria-label": "dev" }, "d")),
    ),
  );
  const atlas = document.querySelector<HTMLButtonElement>('button[aria-label="atlas"]')!;
  const dev = document.querySelector<HTMLButtonElement>('button[aria-label="dev"]')!;
  await env.act(async () => atlas.focus());
  await key(atlas, "ArrowRight");
  await env.act(async () => dev.focus());
  await key(dev, "ArrowRight");
  const cards = [...document.querySelectorAll(".kin-peek")].map((card) => card.getAttribute("aria-label"));
  assert.deepEqual(cards, ["Dev at a glance"]);
});
