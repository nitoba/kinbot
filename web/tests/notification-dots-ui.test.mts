import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { after, afterEach, beforeEach, test } from "node:test";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(
  new Window({
    url: "http://notification-dots.test",
    width: 1024,
    height: 768,
    settings: { device: { prefersReducedMotion: "reduce" } },
  }),
);
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "localStorage",
  "history",
  "location",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "MutationObserver",
  "IntersectionObserver",
  "ResizeObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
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
      name: "notification-dots-test-entry",
      resolveId: (id) => (id.endsWith("virtual:notification-dots") ? "\0notification-dots" : undefined),
      load: (id) =>
        id === "\0notification-dots"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { Sidebar } from ${JSON.stringify(`${src}components/Sidebar.tsx`)};
      export { useApp, markVisibleThreadRead, select } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:notification-dots", write: false },
});
const entry = entryChunk(bundle);
const directory = await mkdtemp(join(tmpdir(), "notification-dots-test-"));
await writeFile(join(directory, "entry.mjs"), entry.code);
const {
  createElement: h,
  act,
  createRoot,
  Sidebar,
  useApp,
  markVisibleThreadRead,
  select,
  t3,
} = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const at = (hour: number) => `2026-12-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
const request = { id: "request-1", kind: "approval", blocking: true };
const bot = (patch: Record<string, unknown> = {}) =>
  ({
    slug: "alpha",
    name: "Alpha",
    shape: "blob",
    color: "blue",
    section: null,
    pinned: false,
    hidden: false,
    primary: false,
    notifications: true,
    projectId: "project",
    mainThreadId: "main",
    createdAt: at(9),
    ...patch,
  }) as any;
const baseThread = (patch: Record<string, unknown> = {}) =>
  ({
    id: "main",
    projectId: "project",
    title: "Conversation",
    status: "completed",
    activityRunStatus: "completed",
    pendingRuntimeRequest: null,
    latestRunCompletedAt: at(11),
    latestVisibleMessage: { id: "message", role: "assistant", text: "Done", updatedAt: at(11) },
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "main" },
    archivedAt: null,
    lastVisitedAt: at(10),
    updatedAt: at(11),
    ...patch,
  }) as any;

let root, host, thread, commands;
beforeEach(() => {
  thread = baseThread();
  commands = [];
  useApp.setState({
    bots: { alpha: bot() },
    historicalBots: {},
    threads: { main: thread },
    archivedThreads: {},
    previews: {},
    tasks: [],
    selected: null,
    selectedThreadId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
    page: null,
    settings: { sections: [] },
    sidebarCompact: false,
  });
  t3.dispatch = async (command) => {
    commands.push(command);
    if (command.type === "thread.visit") thread = { ...thread, lastVisitedAt: command.visitedAt };
    return { sequence: 1 };
  };
  t3.call = async () => ({ thread });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true, force: true });
});

const render = async () => act(async () => root.render(h(Sidebar, { wide: false })));

// The desktop sidebar draws Kinbot's rows (one status per bot, in `lib/kinbot/sidebar.ts`'s order: waiting, failed,
// working, unread), not Kinbot's row with a spinner and a dot side by side. These keep what the dots were for: the
// state is in the row's name, a routine's quiet pass is no news, and a failure is named as one.
const spokenRow = (name: string) =>
  host.querySelector(`.kin-bot-row [aria-label^="Chat with ${name}"]`)?.getAttribute("aria-label");

test("a Bot waiting on you says so first, even while it works", async () => {
  thread = baseThread({ status: "waiting", activityRunStatus: "running", pendingRuntimeRequest: request });
  useApp.setState({ threads: { main: thread }, selected: "alpha" });
  await render();
  assert.equal(spokenRow("Alpha"), "Chat with Alpha, waiting for you", "the row's name carries the one status");
  assert.ok(host.querySelector('.kin-bot-row .kin-face-badge[data-kind="waiting"]'), "the face wears it too");
});

test("unread and working: the work is the Bot's status until it ends", async () => {
  thread = baseThread({ status: "running", activityRunStatus: "running" });
  useApp.setState({ threads: { main: thread } });
  await render();
  assert.equal(spokenRow("Alpha"), "Chat with Alpha, working");
  assert.ok(host.querySelector('.kin-bot-row .kin-face-badge[data-kind="working"]'));
});

test("an unread reply is named unread, and a routine's quiet pass is not", async () => {
  thread = baseThread({ latestRunId: "run-quiet" });
  useApp.setState({ threads: { main: thread }, quietRuns: {} });
  await render();
  assert.equal(spokenRow("Alpha"), "Chat with Alpha, unread", "a reply nobody read is news");
  await act(async () => useApp.setState({ quietRuns: { main: "run-quiet" } }));
  try {
    assert.equal(spokenRow("Alpha"), "Chat with Alpha", "the quiet pass names no unread state");
    assert.ok(
      !host.querySelector('.kin-bot-row .kin-face-badge[data-kind="unread"]'),
      "and the face wears no badge for it",
    );
  } finally {
    useApp.setState({ quietRuns: {} });
  }
});

test("a routine's quiet pass, known only from the gateway's preview after a reload, is no news either", async () => {
  thread = baseThread({ latestRunId: "run-quiet" });
  const preview = {
    role: "assistant",
    kind: "text",
    text: "Nothing new. (pass)",
    at: at(11),
    pass: true,
    routine: { taskId: "task", runId: "run-quiet" },
  };
  useApp.setState({ threads: { main: thread }, quietRuns: {}, previews: { main: preview } });
  await render();
  try {
    assert.equal(spokenRow("Alpha"), "Chat with Alpha");
    // A report that only ends in the word is news.
    await act(async () =>
      useApp.setState({ previews: { main: { ...preview, text: "- lint (pass)", pass: undefined } } }),
    );
    assert.equal(spokenRow("Alpha"), "Chat with Alpha, unread");
  } finally {
    useApp.setState({ previews: {} });
  }
});

test("the rail and the phone's pinned cards name the state too", async () => {
  thread = baseThread({ pendingRuntimeRequest: request });
  useApp.setState({ threads: { main: thread }, sidebarCompact: true });
  await render();
  const compact = host.querySelector('.compact-sidebar [aria-label="Alpha"]');
  assert.ok(compact, "the rail's face is named for the Bot");
  assert.match(compact.getAttribute("aria-description") ?? "", /waiting for you/, "and describes what waits");

  await act(async () => root.unmount());
  host.replaceChildren();
  useApp.setState({ sidebarCompact: false, bots: { alpha: bot({ pinned: true }) } });
  root = createRoot(host);
  await act(async () => root.render(h(Sidebar, { wide: true })));
  const pinned = host.querySelector('.bot-row[aria-label="Chat with Alpha, needs your reply"]');
  assert.ok(pinned, "a pinned row names the state too");
});

test("a failed run is named as one", async () => {
  thread = baseThread({
    status: "failed",
    activityRunStatus: "failed",
    latestRunCompletedAt: at(11),
    lastVisitedAt: at(12),
  });
  useApp.setState({ threads: { main: thread } });
  await render();
  assert.equal(spokenRow("Alpha"), "Chat with Alpha, something went wrong");
});

test("a read receipt waits for visibility and no modal or narrow drawer covers the chat", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let visibility: "visible" | "hidden" = "hidden";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  let narrow = false;
  const nativeMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({
    matches: narrow,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as any;
  useApp.setState({
    selected: "alpha",
    selectedThreadId: null,
    dialog: null,
    detailsOpen: false,
    page: null,
    exchangeBotSlug: null,
    threads: { main: thread },
  });
  try {
    assert.equal(await markVisibleThreadRead(), false);
    assert.equal(commands.length, 0, "a hidden tab acknowledges nothing");
    await act(async () => select("alpha"));
    assert.equal(commands.length, 0, "selecting a Bot in a hidden tab sends no receipt");

    visibility = "visible";
    useApp.setState({ dialog: "settings" });
    assert.equal(await markVisibleThreadRead(), false);
    assert.equal(commands.length, 0, "a modal over the chat acknowledges nothing");

    useApp.setState({ dialog: null });
    const viewer = document.createElement("div");
    viewer.setAttribute("aria-modal", "true");
    document.body.append(viewer);
    assert.equal(await markVisibleThreadRead(), false);
    assert.equal(commands.length, 0, "a modal the store does not track, such as a file viewer, also covers the chat");
    viewer.remove();

    useApp.setState({ detailsOpen: true });
    narrow = true;
    assert.equal(await markVisibleThreadRead(), false);
    assert.equal(commands.length, 0, "a narrow Details drawer acknowledges nothing");

    narrow = false;
    useApp.setState({ detailsOpen: false });
    assert.equal(await markVisibleThreadRead(), true);
    assert.equal(commands[0]?.type, "thread.visit", "only the visible chat sends the receipt");
  } finally {
    globalThis.matchMedia = nativeMatchMedia;
    if (descriptor) Object.defineProperty(document, "visibilityState", descriptor);
    else delete (document as unknown as Record<string, unknown>).visibilityState;
  }
});
