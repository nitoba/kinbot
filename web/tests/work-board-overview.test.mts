// The Work board fed by the real Work overview (delivery 7): the store holds what T3's shell stream and the parent
// threads' projections hold, `useWorkOverview` builds its rows, and the board shows them. Nothing is handed to the page.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// React act's browser fallback creates Node message ports in this bundled test; close them after the suite.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://work-board-overview.test", width: 1440, height: 900 }));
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
      name: "work-board-overview-entry",
      resolveId: (id) => (id.endsWith("virtual:work-board-overview") ? "\0work-board-overview" : undefined),
      load: (id) =>
        id === "\0work-board-overview"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WorkBoardPage } from ${JSON.stringify(`${src}components/kinbot/WorkBoard.tsx`)};
             export { WorkRows, useWorkOverview } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:work-board-overview", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "work-board-overview-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  WorkBoardPage,
  WorkRows,
  useWorkOverview,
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
// Noon, so "today" holds the last hour whatever time the suite runs.
const now = new Date().setHours(12, 0, 0, 0);
const ago = (ms: number) => new Date(now - ms).toISOString();
const model = { instanceId: "fixture", model: "fixture" };
const shell = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: "p-atlas",
  title: id,
  status: "idle",
  latestRunId: null,
  activeRunId: null,
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  lastVisitedAt: null,
  modelSelection: model,
  runtimeMode: "auto",
  lineage: { parentThreadId: null, rootThreadId: id, relationshipToParent: null },
  archivedAt: null,
  createdAt: ago(60 * MIN),
  updatedAt: ago(MIN),
  ...over,
});
/** A child of Atlas's main thread that ran (or runs) on its own. */
const child = (id: string, title: string, status: string, started: number, over: Record<string, unknown> = {}) =>
  shell(id, {
    title,
    status,
    latestRunId: `run-${id}`,
    activeRunId: status === "running" ? `run-${id}` : null,
    latestRunStartedAt: ago(started),
    latestRunCompletedAt: status === "running" ? null : ago(started - 10 * MIN),
    lineage: { parentThreadId: "atlas-main", rootThreadId: "atlas-main", relationshipToParent: "subagent" },
    ...over,
  });
const atlas = {
  slug: "atlas",
  name: "Atlas",
  projectId: "p-atlas",
  mainThreadId: "atlas-main",
  color: "green",
  shape: "ball",
  workspaceRoot: "/bots/atlas",
};
const agent = (id: string, over: Record<string, unknown>) => ({
  id,
  title: id,
  status: "running",
  childThreadId: null,
  startedAt: ago(8 * MIN),
  completedAt: null,
  updatedAt: ago(MIN),
  result: null,
  ...over,
});

let root, host: HTMLElement;
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now });
  t3.call = async () => ({ threads: [] });
  t3.dispatch = async () => ({ sequence: 1 });
  t3.stream = () => ({ cancel() {}, live: () => true, done: new Promise(() => {}) });
  globalThis.fetch = async () => Response.json({ previews: {} });
  useApp.setState({
    bots: { atlas },
    threads: {
      "atlas-main": shell("atlas-main", { title: "Atlas" }),
      measure: child("measure", "Measure p95 per route", "running", 41_000),
      tree: child("tree", "Run login test suite", "running", 3 * MIN, {
        worktreePath: "/w/feat-iron-session",
        branch: "feat/iron-session",
      }),
      ci: child("ci", "Fix flaky CI", "completed", 30 * MIN),
      broken: child("broken", "Check backups", "failed", 40 * MIN, { lastError: "disk full" }),
      ask: child("ask", "Review the build output", "waiting", 2 * MIN, {
        pendingRuntimeRequest: { id: "req", kind: "command", blocking: true },
      }),
    },
    threadData: {
      "atlas-main": {
        items: {},
        runs: {},
        requests: {},
        loaded: true,
        subagents: {
          measure: agent("measure", {
            childThreadId: "measure",
            progress: "6 of ~10 routes",
            model: "fixture",
            providerInstanceId: "fixture",
          }),
          papers: agent("papers", {
            remoteChild: { threadId: "remote-papers", environmentId: "mac", label: "mac-studio" },
            progress: "Reading paper 7 of 12",
          }),
        },
      },
    },
    machines: [
      {
        environmentId: "local",
        label: "This machine",
        local: true,
        status: "online",
        lastSeenAt: null,
        route: "local",
      },
      {
        environmentId: "mac",
        label: "mac-studio",
        local: false,
        status: "online",
        lastSeenAt: ago(MIN),
        route: "linked",
      },
    ],
    providers: [
      {
        instanceId: "fixture",
        driver: "fixture",
        displayName: "Fixture",
        enabled: true,
        status: "ready",
        models: [{ slug: "fixture", name: "Fixture idle model" }],
      },
    ],
    rooms: {},
    tasks: [],
    routineAlerts: {},
    runtimeFeatures: { ...useApp.getState().runtimeFeatures, linkThreadStream: true },
    selected: null,
    selectedThreadId: null,
    page: "work",
    connection: "open",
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

function Overview() {
  return h(WorkRows.Provider, { value: useWorkOverview(true) }, h(WorkBoardPage, {}));
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = () =>
  act(async () => {
    root.render(h(Overview));
    await flush();
    await flush();
  });
const column = (name: string) => host.querySelector<HTMLElement>(`section[aria-labelledby="work-${name}"]`);
const ids = (name: string) =>
  [...column(name).querySelectorAll<HTMLElement>("[data-board-card]")].map((card) => card.dataset.boardCard);
const PAPERS = "environment:mac:remote-papers"; // how the app keys a thread on another machine
const card = (id: string) => host.querySelector<HTMLElement>(`[data-board-card="${id}"]`);

test("the overview's rows say what each thread is, and the board puts them in the right columns", async () => {
  await render();
  assert.deepEqual(
    ids("needs"),
    ["broken", "ask"],
    "the subagent that failed comes first, then the approval, as the Needs you page lists them",
  );
  assert.match(card("ask").textContent, /Wants your approval/);
  assert.deepEqual(
    ids("working").toSorted(),
    ["measure", PAPERS, "tree"].toSorted(),
    "a subagent, a worktree and a delegate on another machine",
  );
  assert.deepEqual(ids("done"), ["ci"], "a subagent that finished");
  assert.ok(!host.textContent.includes("atlas-main"), "the bot's own conversation is not work it opened");
});

test("a subagent's own progress, a worktree's branch and a delegate's machine reach their cards; a failure waits on you", async () => {
  await render();
  const measure = card("measure");
  assert.match(measure.textContent, /Atlas· helper/);
  assert.doesNotMatch(measure.textContent, /Fixture idle model/, "the model is not what the work is for");
  assert.match(measure.textContent, /6 of ~10 routes/);
  assert.equal(measure.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "60");

  const tree = card("tree");
  assert.match(tree.textContent, /project copy · feat\/iron-session/);
  const band = tree.querySelector('[role="progressbar"]');
  assert.ok(
    band.hasAttribute("data-indeterminate") && band.getAttribute("aria-valuenow") === null,
    "a worktree thread reports no progress, so its bar is a band with no percentage",
  );

  const papers = card(PAPERS);
  assert.match(papers.textContent, /another bot's request/);
  assert.match(papers.textContent, /Reading paper 7 of 12/);
  assert.match(papers.textContent, /mac-studio/);

  assert.match(card("broken").textContent, /Failed\..*disk full/);
  assert.match(card("broken").textContent, /Check backups/);
  assert.match(card("ci").textContent, /helper · 10 min/);
});

test("7 and 30 days load the parents of older subagent work: one finished 3 days ago is Done for 7 days, not for Today", async () => {
  const DAY = 24 * 60 * MIN;
  const subscribed: string[] = [];
  t3.stream = (method: string, params: { threadId?: string }, onEvent: (event: unknown) => void) => {
    if (method === "orchestration.subscribeThread" && params.threadId) subscribed.push(params.threadId);
    // The finished subagent is recorded only in its parent's projection: its own shell never ran.
    if (method === "orchestration.subscribeThread" && params.threadId === "old-parent")
      setTimeout(() =>
        onEvent({
          kind: "snapshot",
          projection: {
            subagents: [
              agent("old-sub", {
                childThreadId: "old-sub",
                status: "completed",
                startedAt: ago(3 * DAY + 10 * MIN),
                completedAt: ago(3 * DAY),
                updatedAt: ago(3 * DAY),
              }),
            ],
          },
        }),
      );
    return { cancel() {}, live: () => true, done: new Promise(() => {}) };
  };
  const underMain = { parentThreadId: "atlas-main", rootThreadId: "atlas-main", relationshipToParent: "subagent" };
  useApp.setState((state) => ({
    threads: {
      ...state.threads,
      "old-parent": shell("old-parent", { title: "Audit", updatedAt: ago(3 * DAY), lineage: underMain }),
      "old-sub": shell("old-sub", {
        title: "Audit the routes",
        updatedAt: ago(3 * DAY),
        lineage: { parentThreadId: "old-parent", rootThreadId: "atlas-main", relationshipToParent: "subagent" },
      }),
    },
  }));
  await render();
  assert.ok(!ids("done").includes("old-sub"), "Today doesn't reach back three days");
  assert.ok(!subscribed.includes("old-parent"), "nor does it load a parent last touched three days ago");

  const week = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Time range"] button')].find(
    (button) => button.textContent === "7 days",
  );
  await act(async () => {
    week.click();
    await flush();
    await flush();
    await flush();
  });
  assert.ok(subscribed.includes("old-parent"), "7 days loads the older parent's projection");
  assert.ok(ids("done").includes("old-sub"), "and its subagent's outcome is in Done");
  assert.match(card("old-sub").textContent, /Audit the routes/);
});
