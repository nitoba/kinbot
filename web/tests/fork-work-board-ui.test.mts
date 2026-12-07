// fork: the Work board (delivery 7), driven the way a person does: the page mounted for real in happy-dom, the Work
// overview's rows handed in, and T3 answered by the test. Columns, the range switch, paging, a card that opens its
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
import { DONE_PAGE, type BoardKind, type RowFacts } from "../src/lib/fork/workBoard.ts";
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
      name: "fork-work-board-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-work-board") ? "\0fork-work-board" : undefined),
      load: (id) =>
        id === "\0fork-work-board"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WorkBoardPage } from ${JSON.stringify(`${src}components/fork/WorkBoard.tsx`)};
             export { useWorkHistory } from ${JSON.stringify(`${src}components/fork/workHistory.ts`)};
             export { NeedsYouPage } from ${JSON.stringify(`${src}components/fork/NeedsYou.tsx`)};
             export { Sidebar } from ${JSON.stringify(`${src}components/Sidebar.tsx`)};
             export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-work-board", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "fork-work-board-"));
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
  assert.deepEqual(ids(column("done")), ["debian", "ci", "price", "backup"]);
  assert.match(host.textContent, /What your bots opened: subagents, delegated threads and worktrees/);

  const prod = card("prod");
  assert.ok(prod.className.includes("border-warn"), "a card that needs you has the amber border");
  assert.match(prod.textContent, /Wants your approval/);
  assert.match(prod.textContent, /Atlas· Production server/, "the bot, then where it was asked");
  assert.match(prod.textContent, /Approval/);
  assert.match(prod.textContent, /2 min/);
  assert.match(card("login").textContent, /Question/);
});

test("a working card shows only the progress its item reported: its words and a bar from a count", async () => {
  await render(frame());
  const p95 = card("p95");
  assert.match(p95.textContent, /Atlas· Subagent · GPT-5 mini/);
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
  assert.match(tests.textContent, /Worktree · feat\/iron-session/);
  assert.equal(tests.querySelector('[role="progressbar"]'), null);
  assert.doesNotMatch(tests.textContent, /\bof\b/);
  assert.ok(tests.querySelector(".shimmer"), "the status line shimmers like the fork's other live text");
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
  assert.match(tests.textContent, /Last seen 12 min ago on mac-studio/);
  assert.equal(tests.querySelector(".shimmer"), null, "frozen work doesn't shimmer");
});

test("finished cards say where they ran and when; a failed one is red and says why", async () => {
  await render(frame());
  assert.match(card("debian").textContent, /Atlas· #infra · 17 min/);
  assert.match(card("price").textContent, /Routine/);
  assert.ok(card("debian").querySelector("time"), "when it finished");
  const failed = card("backup");
  assert.ok(failed.className.includes("border-danger"));
  assert.match(failed.textContent, /Dev· Routine failed · disk full/);
  assert.match(failed.textContent, /Open to see why/);
  assert.ok(!card("ci").className.includes("border-danger"));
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
  assert.equal(more.textContent, "Show 4 more from today");
  await click(more);
  assert.equal(cards(column("done")).length, DONE_PAGE + 4);
  assert.equal(byText("Show", column("done")), undefined, "nothing left to page");

  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  await click(byText("7 days", range));
  assert.equal(cards(column("done")).length, DONE_PAGE, "a new range starts at its first page");
  assert.equal(byText("Show 5 more", column("done")).textContent, "Show 5 more from the last 7 days");
});

test("when a wide range holds more older threads than were loaded, Done says what it shows and loads more", async () => {
  await render(frame());
  const range = host.querySelector('[role="group"][aria-label="Time range"]');
  await click(byText("30 days", range));
  assert.equal(useWorkHistory.getState().range, "month", "the overview learns the range the board shows");
  assert.doesNotMatch(column("done").textContent, /Showing/, "nothing is left out, so nothing is said");
  await act(async () => useWorkHistory.setState({ left: 25 }));
  assert.match(column("done").textContent, /Showing subagents from the last 20 threads\. Load 20 more/);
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
  assert.match(empty.textContent, /Nothing running/);
  assert.match(empty.textContent, /When a bot starts a subagent, delegates or opens a worktree, it shows up here\./);
  assert.equal(column("needs"), null);
});

test("while T3 hasn't answered the board shows placeholders in the cards' layout, not an empty board", async () => {
  useApp.setState({ connection: "connecting" });
  await render([]);
  assert.ok(host.querySelector('[role="status"][aria-label="Loading work"]'));
  assert.doesNotMatch(host.textContent, /Nothing running/);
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
  assert.match(card("routine").textContent, /Run failed/);
  // fork: Guide · Sidebar gives Work its own count (what is running), so the amber one is Needs you's alone.
  assert.equal(badge("Work"), null, "nothing is running here, so Work shows no count");
  assert.equal(badge("Needs you"), "4 waiting for you");

  await mount(h(NeedsYouPage, { narrow: false, onBack: () => {} }));
  const listed = host.querySelectorAll('[aria-label="Waiting on you"] [role="option"]');
  assert.equal(listed.length, 4, "the page lists the same four");
  const kinds = [...listed].map((option) => option.querySelector(".kin-kind-badge")?.getAttribute("data-kind"));
  // fork: round 6a draws the kind on the face (shield, ?, ⚠) instead of the status hand and cross.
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
  assert.ok(red.className.includes("border-danger"), "a red border, not the approvals' amber");
  assert.ok(!card("prod").className.includes("border-danger"));
  assert.equal(red.querySelector("[data-ask]")?.getAttribute("data-ask"), "failed");
  assert.ok(red.querySelector("svg.lucide-triangle-alert"), "the failure icon");
  const open = [...red.querySelectorAll("a")].find((el) => el.textContent.trim() === "Open");
  assert.ok(open, "Open is on the card");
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
  assert.ok(card("backups").className.includes("border-danger"), "with its red border");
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
  assert.deepEqual(ids(host), ["debian", "ci", "price", "backup"]);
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
test("every card ends in the open mark, and the chips carry their icons", async () => {
  await render(frame());
  for (const id of ["prod", "login", "p95", "tests", "papers", "debian", "ci", "price", "backup"])
    assert.ok(card(id).querySelector(".kin-open-mark"), `${id} says it opens`);
  assert.equal(card("prod").querySelectorAll(".kin-open-mark").length, 1, "one mark per card");
  assert.equal(card("tests").querySelectorAll(".kin-open-mark").length, 1, "also with a machine chip: still one");
  const chipOf = (id: string, selector: string) => card(id).querySelector<HTMLElement>(selector);
  assert.ok(chipOf("prod", "[data-ask]").querySelector("svg.lucide-hand"), "Approval: the hand");
  assert.ok(chipOf("login", "[data-ask]").querySelector("svg.lucide-hand"), "Question: the hand");
  const failed = [...card("backup").querySelectorAll("span")].find((el) => el.textContent === "Open to see why");
  assert.ok(failed.querySelector("svg.lucide-triangle-alert"), "Open to see why: the warning");
  assert.match(chipOf("prod", "[data-ask]").textContent, /^Approval$/, "the words did not change");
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
