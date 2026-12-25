// The Work board (delivery 7), driven the way a person does: the page mounted for real in happy-dom, the Work
// overview's rows handed in, and Kinbot's engine answered by the test. Columns, the range switch, paging, a card that opens its
// target, the empty and loading states and the phone's tabs.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { DONE_PAGE, type BoardKind, type RowFacts } from "../src/lib/kinbot/workBoard.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

// React act's browser fallback creates Node message ports in this bundled test; close them after the suite.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://work-board.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "FormData",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "work-board-entry",
      resolveId: (id) => (id.endsWith("virtual:work-board") ? "\0work-board" : undefined),
      load: (id) =>
        id === "\0work-board"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WorkBoardPage } from ${JSON.stringify(`${src}components/kinbot/WorkBoard.tsx`)};
             export { useWorkHistory } from ${JSON.stringify(`${src}components/kinbot/workHistory.ts`)};
             export { NeedsYouPage } from ${JSON.stringify(`${src}components/kinbot/NeedsYou.tsx`)};
             export { Sidebar } from ${JSON.stringify(`${src}components/Sidebar.tsx`)};
             export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:work-board", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "work-board-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  WorkBoardPage,
  NeedsYouPage,
  Sidebar,
  useWorkHistory,
  WorkRows,
  useApp,
  t3,
  setLocale,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Noon: today has hours on both sides of it, whatever time the suite runs. The clock stands there, so ages are exact.
const now = new Date().setHours(12, 0, 0, 0);
const ago = (ms: number) => new Date(now - ms).toISOString();
const botOf = (slug: string, name: string, color: string) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color,
  shape: "ball",
  workspaceRoot: `/bots/${slug}`,
});
const atlas = botOf("atlas", "Atlas", "green");
const dev = botOf("dev", "Dev", "blue");

const facts = (kind: BoardKind, over: Partial<RowFacts> = {}): RowFacts => ({
  kind,
  model: null,
  branch: null,
  progress: null,
  machine: null,
  room: null,
  startedAt: null,
  error: null,
  ...over,
});
const row = (id: string, title: string, over: Record<string, unknown>): WorkRow =>
  ({ id, title, bot: atlas, inApp: true, ...over }) as WorkRow;
const needs = (id: string, title: string, requestKind: "approval" | "question", bot = atlas, at = ago(2 * MIN)) =>
  row(id, title, {
    bot,
    group: "needs",
    status: "Needs you",
    request: { kind: "inline", id: `req-${id}` },
    requestKind,
    at,
    facts: facts("chat"),
  });
const working = (id: string, title: string, over: Partial<RowFacts> = {}, extra: Record<string, unknown> = {}) =>
  row(id, title, {
    group: "working",
    status: "Working",
    at: ago(41_000),
    facts: facts(over.kind ?? "subagent", over),
    ...extra,
  });
const done = (
  id: string,
  title: string,
  status: "Completed" | "Failed",
  at: string,
  over: Partial<RowFacts> = {},
  bot = atlas,
) => row(id, title, { bot, group: "done", status, at, facts: facts(over.kind ?? "subagent", over) });

/** The board of the design's frame: two things waiting, three moving, four finished. */
const frame = (): WorkRow[] => [
  needs("prod", "Production server", "approval"),
  needs("login", "Login refactor", "question", dev, ago(HOUR)),
  working("p95", "Measure p95 per route", { model: "GPT-5 mini", progress: "6 of ~10 routes" }),
  working(
    "tests",
    "Run login test suite",
    {
      kind: "worktree",
      branch: "feat/iron-session",
      machine: { id: "mac", label: "mac-studio" },
    },
    { at: ago(192_000) },
  ),
  working(
    "papers",
    "Read 12 RAG eval papers",
    {
      kind: "delegated",
      model: "Claude Sonnet",
      progress: "Reading paper 7 of 12",
    },
    { at: ago(8 * MIN) },
  ),
  done("debian", "Upgrade Debian on server", "Completed", ago(3 * HOUR), {
    kind: "room",
    room: "#infra",
    startedAt: ago(3 * HOUR + 17 * MIN),
  }),
  done("ci", "Fix flaky CI", "Completed", ago(4 * HOUR), { kind: "worktree", branch: "fix/ci" }, dev),
  done("price", "Price watch: Dell S2722QC", "Completed", ago(5 * HOUR), { kind: "routine" }),
  // Archived: put away, so its failure no longer waits on you and stays a red card in Done.
  {
    ...done("backup", "Check backups", "Failed", ago(6 * HOUR), { kind: "routine", error: "disk full" }, dev),
    archived: true,
  },
];

let root, selected;
let host: HTMLElement;
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now });
  selected = [];
  t3.call = async () => ({});
  t3.dispatch = async (command) => {
    selected.push(command);
    return { sequence: 1 };
  };
  globalThis.fetch = async () => Response.json([]);
  useApp.setState({
    bots: { atlas, dev },
    threads: {},
    threadData: {},
    selected: null,
    selectedThreadId: null,
    page: "work",
    connection: "open",
    machines: [],
    toast: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  setLocale("en");
  mock.timers.reset();
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = (rows: WorkRow[], props: Record<string, unknown> = {}) =>
  act(async () => {
    root.render(h(WorkRows.Provider, { value: rows }, h(WorkBoardPage, props)));
    await flush();
  });
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll("button")];
const byText = (text: string, scope: ParentNode = document) =>
  buttons(scope).find((el) => el.textContent.trim() === text || el.textContent.trim().startsWith(`${text} `));
const column = (name: string) => host.querySelector<HTMLElement>(`section[aria-labelledby="work-${name}"]`);
const cards = (scope: ParentNode) => [...scope.querySelectorAll<HTMLElement>("[data-board-card]")];
const ids = (scope: ParentNode) => cards(scope).map((card) => card.dataset.boardCard);
const heading = (name: string) => column(name)?.querySelector("h2")?.textContent;
const tabEls = () => [...host.querySelectorAll('[role="tab"]')];
const card = (id: string) => host.querySelector<HTMLElement>(`[data-board-card="${id}"]`);

test("the board has three columns, each with its dot, name and count, and the cards of what the bots opened", async () => {
  await render(frame());
  assert.deepEqual([heading("needs"), heading("working"), heading("done")], ["Needs you2", "Working3", "Done4"]);
  assert.deepEqual(ids(column("needs")), ["prod", "login"], "newest first");
  assert.deepEqual(ids(column("working")), ["p95", "tests", "papers"]);
  assert.deepEqual(ids(column("done")), ["backup", "debian", "ci", "price"], "failures first, then newest first");
  assert.match(host.textContent, /What your bots are doing/);

  const prod = card("prod");
  assert.equal(prod.dataset.tone, "warn", "a card that needs you has the amber tone");
  assert.match(prod.textContent, /View request/, "an approval's button says what it opens");
  assert.match(card("login").textContent, /Answer/, "a question's says it wants an answer");
  assert.match(prod.textContent, /Wants your approval/);
  assert.match(prod.textContent, /Atlas· Production server/, "the bot, then where it was asked");
  assert.match(prod.textContent, /Approval/);
  assert.match(prod.textContent, /2 min/);
  assert.match(card("login").textContent, /Question/);
});

test("a working card shows only the progress its item reported: its words and a bar from a count", async () => {
  await render(frame());
  const p95 = card("p95");
  assert.match(p95.textContent, /Atlas· helper/, "plain words: a helper, not a subagent");
  assert.match(p95.textContent, /6 of ~10 routes/);
  assert.match(p95.textContent, /41 s/);
  const bar = p95.querySelector('[role="progressbar"]');
  assert.equal(bar.getAttribute("aria-valuenow"), "60");
  assert.match(bar.firstElementChild.getAttribute("style"), /width:\s*60%/);

  const papers = card("papers");
  assert.match(papers.textContent, /Reading paper 7 of 12/);
  assert.equal(papers.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "58");
});

test("an item with no progress shows its live status, shimmering, with no bar and no invented count", async () => {
  await render(frame());
  const tests = card("tests");
  assert.match(tests.textContent, /Dev|Atlas/);
  assert.match(tests.textContent, /project copy · feat\/iron-session/, "plain words: a project copy, not a worktree");
  // No count to go on: the bar is a band that goes back and forth, with no percentage.
  const band = tests.querySelector('[role="progressbar"]');
  assert.ok(band.hasAttribute("data-indeterminate"));
  assert.equal(band.getAttribute("aria-valuenow"), null, "no invented percentage");
  assert.equal(band.firstElementChild.getAttribute("style"), null, "and no width");
  assert.doesNotMatch(tests.textContent, /\bof\b/);
  assert.ok(tests.querySelector(".shimmer"), "the status line shimmers like Kinbot's other live text");
  assert.match(tests.textContent, /Working…/);
  assert.match(tests.textContent, /mac-studio/, "a machine chip when it runs elsewhere");
  assert.doesNotMatch(card("p95").textContent, /mac-studio/);
});

test("a machine that went away keeps its card: a badge says why and the clock stops", async () => {
  useApp.setState({
    machines: [
      {
        environmentId: "mac",
        label: "mac-studio",
        local: false,
        status: "asleep",
        lastSeenAt: ago(12 * MIN),
        route: "direct",
      },
    ],
  });
  await render(frame());
  const tests = card("tests");
  assert.match(tests.textContent, /mac-studio offline/);
  assert.match(tests.textContent, /Last seen 12 min ago/);
  assert.equal(badgeOf(tests), "offline", "the face sleeps under the machine's badge, not the working one");
  assert.equal(tests.querySelector(".shimmer"), null, "frozen work doesn't shimmer");
});

test("finished cards say where they ran and when; a failed one is red and says why", async () => {
  await render(frame());
  assert.match(card("debian").textContent, /Atlas· #infra · 17 min/);
  assert.match(card("price").textContent, /routine/);
  assert.ok(card("debian").querySelector("time"), "when it finished");
  const failed = card("backup");
  assert.equal(failed.dataset.outcome, "failed", "a failed row is the red one");
  assert.match(failed.textContent, /Dev· routine failed · disk full/);
  assert.notEqual(card("ci").dataset.outcome, "failed");
});

const badgeOf = (el: Element | null) => el?.querySelector(".kin-face-badge")?.getAttribute("data-kind") ?? null;

test("each card's face wears the badge of its column: the hand, the dots, the red cross, and none when it finished", async () => {
  await render(frame());
  assert.equal(badgeOf(card("prod")), "waiting");
  assert.equal(badgeOf(card("login")), "waiting");
  for (const id of ["p95", "tests", "papers"]) assert.equal(badgeOf(card(id)), "working", id);
  assert.equal(badgeOf(card("backup")), "failed", "a failed run");
  for (const id of ["debian", "ci", "price"]) assert.equal(badgeOf(card(id)), null, `${id} finished: no badge`);
  assert.equal(card("prod").querySelector(".kin-face-badge")?.getAttribute("aria-label"), "Waiting for you");
});

test("a card opens where the work lives: its thread in the app, or T3 Code when it only exists on another machine", async () => {
  await render([...frame(), working("far", "Far away", { kind: "delegated" }, { inApp: false })]);
  const link = card("p95");
  assert.equal(link.tagName, "A");
  assert.match(link.getAttribute("href"), /^\?bot=atlas&thread=p95$/);
  await click(link);
  assert.equal(useApp.getState().selected, "atlas");
  assert.equal(useApp.getState().selectedThreadId, "p95");
  assert.equal(useApp.getState().page, null, "the page makes room for the thread");

  useApp.setState({ selected: null, selectedThreadId: null, page: "work" });
  const far = card("far");
  assert.equal(far.getAttribute("target"), "_blank");
  assert.match(far.getAttribute("href"), /^\/api\/thread-link\?environmentId=.*&threadId=far$/);
  assert.equal(useApp.getState().selectedThreadId, null);
});

test("the range switch bounds Done by when it finished, and what is live stays", async () => {
  const rows = [
    ...frame().filter((r) => r.group !== "done"),
    done("minutes", "Just finished", "Completed", ago(5 * MIN)),
    done("yesterday", "Yesterday's", "Completed", ago(DAY + HOUR)),
    done("last-week", "Last week's", "Completed", ago(5 * DAY)),
    done("last-month", "Last month's", "Completed", ago(20 * DAY)),
    done("ancient", "Too old", "Completed", ago(45 * DAY)),
  ];
  await render(rows);
  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  assert.deepEqual(
    buttons(range).map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    [
      ["Today", "true"],
      ["7 days", "false"],
      ["30 days", "false"],
    ],
  );
  assert.deepEqual(ids(column("done")), ["minutes"]);
  await click(byText("7 days", range));
  assert.deepEqual(ids(column("done")), ["minutes", "yesterday", "last-week"]);
  assert.equal(heading("done"), "Done3");
  await click(byText("30 days", range));
  assert.deepEqual(ids(column("done")), ["minutes", "yesterday", "last-week", "last-month"]);
  assert.deepEqual([ids(column("needs")).length, ids(column("working")).length], [2, 3], "the live columns don't move");
});

test("Done shows a page and 'Show N more' brings the next, inside the chosen range", async () => {
  const many = Array.from({ length: DONE_PAGE + 4 }, (_, index) =>
    done(`d${index}`, `Done ${index}`, "Completed", ago((index + 1) * MIN)),
  );
  const older = done("older", "From last week", "Completed", ago(3 * DAY));
  await render([...many, older]);
  assert.equal(cards(column("done")).length, DONE_PAGE);
  assert.equal(heading("done"), `Done${DONE_PAGE + 4}`, "the count is the range's, not the page's");
  const more = byText("Show 4 more", column("done"));
  assert.equal(more.textContent, "Show 4 more");
  await click(more);
  assert.equal(cards(column("done")).length, DONE_PAGE + 4);
  assert.equal(byText("Show", column("done")), undefined, "nothing left to page");

  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  await click(byText("7 days", range));
  assert.equal(cards(column("done")).length, DONE_PAGE, "a new range starts at its first page");
  assert.equal(byText("Show 5 more", column("done")).textContent, "Show 5 more");
});

test("when a wide range holds more older threads than were loaded, Done says what it shows and loads more", async () => {
  await render(frame());
  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  await click(byText("30 days", range));
  assert.equal(useWorkHistory.getState().range, "month", "the overview learns the range the board shows");
  assert.doesNotMatch(column("done").textContent, /Showing/, "nothing is left out, so nothing is said");
  await act(async () => useWorkHistory.setState({ left: 25 }));
  assert.match(column("done").textContent, /Showing helpers from the last 20 conversations\. Load 20 more/);
  await click(byText("Load 20 more", column("done")));
  assert.equal(useWorkHistory.getState().limit, 40);
  await click(byText("Today", range));
  assert.doesNotMatch(column("done").textContent, /Showing/, "Today loads nothing older");
});

test("an empty column says so, and an empty board says nothing is running", async () => {
  await render([done("only", "Only this", "Completed", ago(HOUR))]);
  assert.match(column("needs").textContent, /Nothing is waiting on you\./);
  assert.match(column("working").textContent, /Nothing is running\./);
  assert.deepEqual(ids(column("done")), ["only"]);

  await render([]);
  const empty = host.querySelector('[role="status"]');
  assert.match(empty.textContent, /Your bots are resting/);
  assert.match(empty.textContent, /What they do shows up here\./);
  assert.ok(byText("Ask for something", empty), "and a way to ask a bot for something");
  assert.equal(column("needs"), null);
});

test("while T3 hasn't answered the board shows placeholders in the cards' layout, not an empty board", async () => {
  useApp.setState({ connection: "connecting" });
  await render([]);
  assert.ok(host.querySelector('[role="status"][aria-label="Loading work"]'));
  assert.doesNotMatch(host.textContent, /Your bots are resting/);
  assert.equal(host.querySelectorAll("section[aria-label]").length, 3, "one placeholder column each");
});

test("Needs you means one thing: the page, the board's column and the sidebar's badge count the same items", async () => {
  const failed = (id: string, title: string, kind: BoardKind) =>
    row(id, title, { group: "done", status: "Failed", at: ago(HOUR), facts: facts(kind, { error: "disk full" }) });
  const rows = [
    needs("prod", "Production server", "approval"),
    needs("login", "Login refactor", "question", dev, ago(HOUR)),
    failed("chat", "Backups", "chat"),
    failed("routine", "Weekly check", "routine"),
  ];
  useApp.setState({ settings: { sections: [], beta: {} } });
  const mount = async (page: unknown) => {
    await act(async () => {
      root.render(h(WorkRows.Provider, { value: rows }, h(Sidebar), page));
      await flush();
    });
  };
  const badge = (label: string) =>
    host.querySelector(`button[aria-label="${label}"]`)?.getAttribute("aria-description");

  await mount(h(WorkBoardPage, {}));
  assert.deepEqual(ids(column("needs")).toSorted(), ["chat", "login", "prod", "routine"]);
  assert.deepEqual(ids(column("done")), [], "a failure that needs you is not also in Done");
  assert.match(card("routine").textContent, /Failed\. Weekly check.*disk full/, "its name, and why it failed");
  // Guide · Sidebar gives Work its own count (what is running), so the amber one is Needs you's alone.
  assert.equal(badge("Work"), null, "nothing is running here, so Work shows no count");
  assert.equal(badge("Needs you"), "4 waiting for you");

  await mount(h(NeedsYouPage, { narrow: false, onBack: () => {} }));
  const listed = host.querySelectorAll('[aria-label="Waiting on you"] [role="option"]');
  assert.equal(listed.length, 4, "the page lists the same four");
  const kinds = [...listed].map((option) => option.querySelector(".kin-kind-badge")?.getAttribute("data-kind"));
  // Round 6a draws the kind on the face (shield, ?, ⚠) instead of the status hand and cross.
  assert.deepEqual(kinds.toSorted(), ["approval", "failed", "failed", "question"], `Needs you faces say why: ${kinds}`);
});

const failedRun = (id: string, title: string, kind: BoardKind, over: Partial<RowFacts> = {}) =>
  row(id, title, {
    group: "done",
    status: "Failed",
    at: ago(HOUR),
    facts: facts(kind, { error: "disk full", ...over }),
  });

test("a failed routine stays in Needs you with its own red state, first, and Try again runs the routine again", async () => {
  const rows = [
    needs("prod", "Production server", "approval"),
    failedRun("backups", "Check backups", "routine", { taskId: "task-backups" }),
    failedRun("export", "Export the inventory", "subagent"),
  ];
  const calls: [string, unknown][] = [];
  t3.call = async (tag: string, payload: unknown) => {
    calls.push([tag, payload]);
    return {};
  };
  await render(rows);
  assert.deepEqual(ids(column("needs")), ["backups", "export", "prod"], "failures first, then asks, newest first");
  assert.deepEqual(ids(column("done")), [], "a failed routine is not in Done");
  const red = card("backups");
  assert.equal(red.dataset.tone, "danger", "its own red tone, not the approvals' amber");
  assert.equal(card("prod").dataset.tone, "warn");
  assert.equal(red.querySelector("[data-ask]")?.getAttribute("data-ask"), "failed");
  assert.equal(badgeOf(red), "failed", "the failure's cross on the face");
  assert.match(red.querySelector("a").getAttribute("href"), /thread=backups/, "the card's face opens its thread");
  assert.ok(byText("Try again", red), "Try again is on the card");
  assert.equal(byText("Try again", card("export")), undefined, "only a routine run has a routine to run again");
  assert.ok([...card("export").querySelectorAll("a")].some((el) => el.textContent.trim() === "Open"));

  await click(byText("Try again", red));
  assert.deepEqual(calls, [["scheduledTasks.runNow", { id: "task-backups" }]], "the Routines page's Run now call");
  assert.match(red.textContent, /Running again/);
});

test("Dismiss on a failed card tells the gateway, and the card moves to Done, still red", async () => {
  const at = ago(HOUR);
  const sent: { url: string; body: unknown }[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ dismissed: { backups: at } });
    }
    return Response.json(url.includes("/api/needs/dismissed") ? { dismissed: {} } : []);
  };
  await render([failedRun("backups", "Check backups", "routine", { taskId: "task-backups" })]);
  assert.deepEqual(ids(column("needs")), ["backups"]);
  await click(byText("Dismiss", card("backups")));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.deepEqual(sent, [{ url: "/api/needs/dismissed", body: { id: "backups", at } }]);
  assert.deepEqual(ids(column("needs")), [], "it no longer waits on anyone");
  assert.deepEqual(ids(column("done")), ["backups"], "it is in Done, so it isn't dead-ended");
  assert.equal(card("backups").dataset.outcome, "failed", "with its red row");
});

test("on a phone one column shows at a time behind three tabs, opening on what needs you", async () => {
  let back = 0;
  await render(frame(), { onBack: () => (back += 1) });
  const tabs = [...host.querySelectorAll('[role="tab"]')];
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ["Needs you 2", "Working 3", "Done 4"],
  );
  assert.deepEqual(
    tabs.map((tab) => tab.getAttribute("aria-selected")),
    ["true", "false", "false"],
  );
  assert.deepEqual(ids(host), ["prod", "login"]);
  assert.equal(host.querySelector('[role="group"][aria-label="Time range"]'), null, "the range belongs to Done");

  await click(tabs[1]);
  assert.deepEqual(ids(host), ["p95", "tests", "papers"]);
  await click(tabs[2]);
  assert.deepEqual(ids(host), ["backup", "debian", "ci", "price"]);
  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  assert.ok(range, "Done carries the range switch on a phone");
  assert.ok(
    tabs.every((tab) => tab.className.includes("min-h-11")),
    "the tabs are a finger wide: 44 px",
  );
  assert.ok(
    [...range.querySelectorAll("button")].every((chip) => chip.className.includes("max-sm:min-h-11")),
    "and so are the range chips",
  );
  await click(host.querySelector('button[aria-label="Back"]'));
  assert.equal(back, 1);
});

test("on a phone with nothing waiting the board opens on Working, and a tab the person picked stays", async () => {
  const rows = frame().filter((r) => r.group !== "needs");
  await render(rows, { onBack: () => {} });
  assert.equal(tabEls().find((tab) => tab.getAttribute("aria-selected") === "true").textContent, "Working 3");
  await click(tabEls()[2]);
  await render([needs("late", "Late ask", "approval"), ...rows], { onBack: () => {} });
  assert.equal(
    tabEls().find((tab) => tab.getAttribute("aria-selected") === "true").textContent,
    "Done 4",
    "a new ask doesn't pull the person away",
  );
  assert.equal(tabEls()[0].textContent, "Needs you 1");
});

// ---- round 6a (frames M6GsE, r5qXLm) ----
test("a card is its own link: no arrow on any of them, and one button where one is needed", async () => {
  await render(frame());
  for (const id of ["p95", "papers", "tests"]) {
    assert.equal(card(id).tagName, "A", `${id} is a link`);
    assert.equal(card(id).querySelectorAll(".kin-open-mark").length, 0, `${id} has no arrow`);
  }
  for (const id of ["prod", "login"]) assert.ok(card(id).querySelector(".work-btn"), `${id} has its one button`);
  for (const id of ["debian", "ci", "price", "backup"]) assert.equal(card(id).tagName, "A", `${id} is a link row`);
  // The kind of ask is still said, to a screen reader, in the same words.
  assert.match(card("prod").querySelector("[data-ask]").textContent, /^Approval\./);
  assert.match(card("login").querySelector("[data-ask]").textContent, /^Question\./);
});

test("the columns are full-height panels that share one row, so no bottom is ragged", async () => {
  await render(frame());
  const grid = column("needs").parentElement;
  assert.ok(grid.className.includes("min-h-full"), "the row fills the page");
  assert.ok(!grid.className.includes("items-start"), "and each panel stretches to it");
  assert.equal(grid.children.length, 3);
});

test("the board draws without a console error, also with a routine that has no prompt and an item with no text", async () => {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const routine = done("r", "Check backups", "Failed", ago(2 * HOUR), { kind: "routine", error: null }, dev);
    const quiet = working("q", "", { kind: "subagent" });
    useApp.setState({
      tasks: [{ id: "t1", title: "Check backups", prompt: undefined, schedule: { type: "webhook" } }],
    });
    await render([...frame(), routine, quiet]);
    await click(byText("7 days"));
    await click(byText("30 days"));
  } finally {
    console.error = original;
  }
  assert.deepEqual(
    errors.map((args) => String(args[0]).slice(0, 120)),
    [],
    "nothing logged: no TypeError on .trim()",
  );
});

test("in Portuguese the board speaks the glossary: the columns, the plain words and a button that says what it opens", async () => {
  setLocale("pt-BR");
  await render(frame());
  assert.deepEqual(
    [heading("needs"), heading("working"), heading("done")],
    ["Precisa de você2", "Trabalhando3", "Terminados4"],
  );
  assert.match(card("prod").textContent, /Ver pedido/);
  assert.match(card("login").textContent, /Responder/);
  assert.match(card("p95").textContent, /Atlas· ajudante/, "ajudante, not subagente");
  assert.match(card("p95").textContent, /trabalhando/);
  assert.match(card("tests").textContent, /cópia do projeto · feat\/iron-session/);
  assert.match(card("papers").textContent, /pedido de outro bot/);
  assert.match(host.textContent, /O que seus bots estão fazendo/);
  assert.doesNotMatch(host.textContent, /subagent|worktree|delegat/i, "none of the technical words");
  assert.equal(byText("Hoje", host.querySelector('[role="group"]')).getAttribute("aria-pressed"), "true");
});

test("in Portuguese a phone's tabs are the short ones (Espera, Trabalhando, Prontos) and an empty board says the bots are resting", async () => {
  setLocale("pt-BR");
  await render(frame(), { onBack: () => {} });
  assert.deepEqual(
    tabEls().map((tab) => tab.textContent),
    ["Espera 2", "Trabalhando 3", "Prontos 4"],
  );
  await render([]);
  assert.match(host.querySelector('[role="status"]').textContent, /Seus bots estão descansando/);
  assert.ok(byText("Pedir algo"), "and a way to ask a bot for something");
});

test("an empty board's 'Ask for something' goes to a bot's chat", async () => {
  await render([]);
  assert.equal(useApp.getState().selected, null);
  await click(byText("Ask for something"));
  assert.equal(useApp.getState().selected, "atlas", "the first bot's chat opens");
});

test("a working card that reports no progress shows a band, never a percentage; one that reports a count fills to it", async () => {
  await render(frame());
  const band = card("tests").querySelector('[role="progressbar"]');
  assert.ok(band.hasAttribute("data-indeterminate"), "no count: the band that goes back and forth");
  assert.ok(!band.hasAttribute("aria-valuenow"), "and no value to read out");
  const filled = card("p95").querySelector('[role="progressbar"]');
  assert.ok(!filled.hasAttribute("data-indeterminate"));
  assert.equal(filled.getAttribute("aria-valuenow"), "60");
  // A machine that went away: nobody said how far it was, so the track is empty, with no grey fill to read as an amount.
  useApp.setState({
    machines: [
      {
        environmentId: "mac",
        label: "mac-studio",
        local: false,
        status: "asleep",
        lastSeenAt: ago(12 * MIN),
        route: "direct",
      },
    ],
  });
  await render(frame());
  const track = card("tests").querySelector(".work-bar");
  assert.ok(track.hasAttribute("data-frozen"));
  assert.equal(track.childElementCount, 0, "the track is empty");
  assert.equal(card("tests").querySelector('[role="progressbar"]'), null, "and reports no progress");
});

test("a machine that went away with a count keeps it, frozen", async () => {
  useApp.setState({
    machines: [
      {
        environmentId: "mac",
        label: "mac-studio",
        local: false,
        status: "asleep",
        lastSeenAt: ago(MIN),
        route: "direct",
      },
    ],
  });
  await render([
    working("counted", "Run tests", { machine: { id: "mac", label: "mac-studio" }, progress: "64 of 112 tests" }),
  ]);
  const bar = card("counted").querySelector('[role="progressbar"]');
  assert.ok(bar.hasAttribute("data-frozen"));
  assert.equal(bar.getAttribute("aria-valuenow"), "57");
});

test("a press that lands on a card that has just moved does nothing; a moment later it does", async (context) => {
  let clock = 10_000;
  context.mock.method(performance, "now", () => clock);
  const calls: unknown[] = [];
  t3.call = async (_tag: string, payload: unknown) => (calls.push(payload), {});
  const first = failedRun("one", "First", "routine", { taskId: "task-one" });
  const second = failedRun("two", "Second", "routine", { taskId: "task-two" });
  const newer = { ...failedRun("new", "Newer", "routine", { taskId: "task-new" }), at: ago(MIN) } as WorkRow;
  await render([first, second]);
  // The board opened long ago; then a failure arrives on top and everything slides down under the pointer.
  clock += 5000;
  await render([newer, first, second]);
  assert.deepEqual(ids(column("needs")), ["new", "one", "two"]);
  clock += 300;
  await click(byText("Try again", card("one")));
  assert.deepEqual(calls, [], "aimed at something else: dropped");
  assert.equal(useApp.getState().selectedThreadId, null);
  clock += 600;
  await click(byText("Try again", card("one")));
  assert.deepEqual(calls, [{ id: "task-one" }], "now it is the one the person saw");
});

test("a row added under the others moves nothing, so a press still counts; so does one right after the range changes", async (context) => {
  let clock = 10_000;
  context.mock.method(performance, "now", () => clock);
  await render([done("a", "A", "Completed", ago(MIN))]);
  clock += 5000;
  await render([done("a", "A", "Completed", ago(MIN)), done("b", "B", "Completed", ago(2 * MIN))]);
  await click(card("a"));
  assert.equal(useApp.getState().selectedThreadId, "a");
  useApp.setState({ selected: null, selectedThreadId: null, page: "work" });
  await click(byText("7 days"));
  await click(card("b"));
  assert.equal(useApp.getState().selectedThreadId, "b");
});

const dayHeadings = () => [...column("done").querySelectorAll("h3")].map((el) => el.textContent);

test("over more than a day, Done has a heading for each day", async () => {
  await render([
    done("today", "Now", "Completed", ago(5 * MIN)),
    done("yesterday", "Before", "Completed", ago(DAY + MIN)),
    done("last-week", "Long ago", "Completed", ago(5 * DAY)),
  ]);
  assert.deepEqual(dayHeadings(), [], "today alone needs none");
  await click(byText("7 days"));
  assert.equal(dayHeadings().length, 3);
  assert.deepEqual(dayHeadings().slice(0, 2), ["Today", "Yesterday"]);
});
