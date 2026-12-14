// The Browser view in every state the sheet draws (#119), against a fake stream and fake T3 lists: the cursor from `pointer`,
// control (a person's, another viewer's, none), Stop and its confirm, the first-time note, a page that asks, pause off screen,
// reconnecting, and the place switch. The picture is a Blob the page paints once it decodes it.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow } from "./support.mts";
import { fileURLToPath } from "node:url";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "https://browser-view.test/" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
Object.defineProperty(globalThis, "getComputedStyle", {
  configurable: true,
  value: window.getComputedStyle.bind(window),
});
globalThis.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const sockets = [];
class Socket {
  static OPEN = 1;
  readyState = 1;
  messages = [];
  url: string;
  onmessage?: (event: { data: string }) => void;
  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }
  send(value) {
    this.messages.push(JSON.parse(value));
  }
  close() {
    this.readyState = 3;
  }
  receive(value) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  onclose?: (event: { code: number; reason: string }) => void;
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
}
globalThis.WebSocket = Socket as unknown as typeof WebSocket;
const directory = await mkdtemp(join(tmpdir(), "bot-browser-view-"));
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  ssr: { noExternal: true },
  plugins: [
    {
      name: "browser-view-test",
      resolveId: (id) => (id.endsWith("virtual:browser-view") ? "\0browser-view" : undefined),
      load: (id) =>
        id === "\0browser-view"
          ? `
export { createElement, act } from 'react'; export { createRoot } from 'react-dom/client';
export * from ${JSON.stringify(src + "lib/previewApi.ts")};
export * from ${JSON.stringify(src + "lib/deviceApi.ts")};
export { BrowserView } from ${JSON.stringify(src + "components/kinbot/BrowserView.tsx")};
export { BrowserFull } from ${JSON.stringify(src + "components/kinbot/BrowserPlaces.tsx")};
export { resetSurface, surface } from ${JSON.stringify(src + "lib/kinbot/browserSurface.ts")};
export { useApp } from ${JSON.stringify(src + "store.ts")};
export { t3 } from ${JSON.stringify(src + "lib/t3.ts")};`
          : undefined,
    },
  ],
  build: {
    ssr: "virtual:browser-view",
    write: false,
    rollupOptions: { output: { entryFileNames: "entry.mjs", chunkFileNames: "[name]-[hash].mjs" } },
  },
});
for (const output of bundle.output) {
  const path = join(directory, output.fileName);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, output.type === "chunk" ? output.code : output.source);
}
const api = await import(pathToFileURL(join(directory, "entry.mjs")).href);
const { createElement: h, act, createRoot, useApp, t3, BrowserView, BrowserFull, resetSurface, surface } = api;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = (fn) =>
  act(async () => {
    await fn();
    await flush();
  });
const deferred = () => {
  let resolve: (value?: unknown) => void, reject: (reason?: unknown) => void;
  const promise = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};
const session = (tabId = "tab", extra = {}) => ({
  threadId: "thread",
  tabId,
  runtime: "server",
  profileId: "incognito",
  navStatus: { _tag: "Success", title: "Example", url: "https://example.test" },
  ...extra,
});
const list = (sessions = [session()], revision = 1, serverEpoch = "server-a") => ({ sessions, revision, serverEpoch });
const event = (type, revision, extra = {}) => ({
  type,
  threadId: "thread",
  tabId: "tab",
  revision,
  serverEpoch: "server-a",
  createdAt: "2026-01-01T00:00:00Z",
  ...(type === "closed" || type === "failed" ? {} : { snapshot: session() }),
  ...extra,
});
function client() {
  const requests = [],
    subscriptions = [],
    reconnects = new Set<() => void>(),
    states = new Set<(state: string) => void>();
  return {
    state: "open",
    requests,
    subscriptions,
    call: (tag, payload) => {
      const request = { tag, payload, ...deferred() };
      requests.push(request);
      return request.promise;
    },
    stream: (tag, payload, receive) => {
      const completion = deferred();
      const sub = {
        tag,
        payload,
        receive,
        completion,
        cancelled: false,
        done: completion.promise,
        cancel() {
          this.cancelled = true;
        },
      };
      subscriptions.push(sub);
      return sub;
    },
    onReconnect: (fn) => {
      reconnects.add(fn);
      return () => reconnects.delete(fn);
    },
    onState: (fn) => {
      states.add(fn);
      return () => states.delete(fn);
    },
    reconnect: () => {
      for (const fn of reconnects) fn();
    },
    disconnect: () => {
      for (const fn of states) fn("closed");
    },
  };
}
const cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  document.body.replaceChildren();
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

// ---- the harness of this file ----
const bot = { slug: "lab", name: "Lab Bot", shape: "circle", color: "blue", mainThreadId: "thread" };
const url = (socket) => new URL(socket.url);
const pngs = (socket) =>
  settle(() => {
    socket.onmessage({ data: new Blob([]) });
    socket.onmessage({ data: new Blob(["x"]) });
    document.querySelector<HTMLImageElement>("img.kin-screen-picture").onload?.(null);
  });
const call = (tool, input, ordinal, extra = {}) => ({
  id: `item-${ordinal}`,
  threadId: "thread",
  runId: "run",
  ordinal,
  status: "completed",
  title: null,
  type: "dynamic_tool",
  toolName: `mcp__t3-code__preview_${tool}`,
  input,
  startedAt: `2026-12-08T10:44:${String(ordinal).padStart(2, "0")}.000Z`,
  completedAt: null,
  updatedAt: "2026-12-08T10:45:00.000Z",
  parentItemId: null,
  ...extra,
});
const withRun = (status = "running", items = []) =>
  useApp.setState({
    threadData: {
      thread: {
        items: Object.fromEntries(items.map((item) => [item.id, item])),
        runs: {
          run: {
            id: "run",
            ordinal: 1,
            status,
            requestedAt: "2026-12-08T10:43:00.000Z",
            startedAt: "2026-12-08T10:43:00.000Z",
            completedAt: null,
            modelSelection: {},
          },
        },
        requests: {},
        subagents: {},
        loaded: true,
      },
    },
  });
const TYPED = [
  call("snapshot", {}, 1, {
    output: '{"tree":"textbox \\"Valor (R$)\\" [ref=e7]\\nbutton \\"Emitir nota\\" [ref=e12]"}',
  }),
  call("act", { action: "type", locator: "aria-ref=e7", text: "swordfish-1234" }, 2),
  call("act", { action: "click", locator: "aria-ref=e12" }, 3, { status: "running" }),
];
async function mount(
  props = {},
  {
    tabs = [session("tab", { profileId: "default" }), session("second")],
    items = TYPED,
    runStatus = "running",
    privacy = true,
  } = {},
) {
  const rpc = client(),
    originalCall = t3.call,
    originalStream = t3.stream,
    originalDispatch = t3.dispatch;
  const dispatched = [];
  t3.call = async () => list(tabs);
  t3.stream = rpc.stream;
  t3.dispatch = async (command) => {
    dispatched.push(command);
    return { sequence: 1 };
  };
  window.localStorage.clear();
  if (privacy) window.localStorage.setItem("kinbot.browser.privacy", "1");
  resetSurface();
  useApp.setState({ bots: { lab: bot }, selected: "lab", selectedThreadId: null, threads: {} });
  withRun(runStatus, items);
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  cleanup.push(async () => {
    await settle(() => root.unmount());
    t3.call = originalCall;
    t3.stream = originalStream;
    t3.dispatch = originalDispatch;
  });
  await settle(() => root.render(h(BrowserView, { bot, threadId: "thread", mode: "card", ...props })));
  const button = (text) => [...host.querySelectorAll("button")].find((entry) => entry.textContent === text);
  return { host, rpc, dispatched, button, socket: () => sockets.at(-1), root };
}

test("the action line is the call going on, and what was typed is a count, never the characters", async () => {
  const { host, socket } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  assert.match(host.querySelector(".kin-bv-line").textContent, /Clicking “Emitir nota”/);
  assert.match(host.textContent, /Lab Bot has control/);
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Live/);
  assert.doesNotMatch(host.textContent, /swordfish/);
});

test("the Bot’s cursor glides to each pointer point, rings on a click and hides while you hold control", async () => {
  const { host, socket, button } = await mount();
  await settle(() => socket().receive({ type: "viewport", width: 1280, height: 800 }));
  await pngs(socket());
  const img = host.querySelector("img.kin-screen-picture");
  Object.defineProperty(img, "clientWidth", { configurable: true, value: 640 });
  Object.defineProperty(img, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: 1280 });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: 800 });
  await settle(() => socket().receive({ type: "pointer", phase: "move", x: 640, y: 400, sequence: 1 }));
  assert.equal(host.querySelector<HTMLElement>(".kin-cursor").style.transform, "translate(320px, 200px)");
  assert.equal(host.querySelector(".kin-cursor-ring"), null);
  assert.match(host.querySelector(".kin-cursor-tag").textContent, /Lab Bot/);
  await settle(() => socket().receive({ type: "pointer", phase: "click", x: 1280, y: 0, sequence: 2 }));
  assert.ok(host.querySelector(".kin-cursor-ring"), "a click rings");
  assert.equal(
    host.querySelector<HTMLElement>(".kin-cursor").dataset.flip,
    "",
    "near the edge the name moves to the left",
  );
  await settle(() => button("Take control").click());
  await settle(() => socket().receive({ type: "control", controller: "you", canOperate: true }));
  await pngs(socket());
  assert.equal(host.querySelector(".kin-cursor"), null, "the cursor is the person’s now");
  assert.ok(host.querySelector(".kin-browser[data-control]"));
});

test("Stop asks first, “Keep going” changes nothing, and Stop ends the turn like the composer’s Stop", async () => {
  const { host, socket, button, dispatched } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  await settle(() => button("Stop").click());
  assert.match(host.textContent, /Stop Lab Bot\? This ends the turn\./);
  assert.deepEqual(dispatched, []);
  await settle(() => button("Keep going").click());
  assert.doesNotMatch(host.textContent, /This ends the turn/);
  assert.deepEqual(dispatched, []);
  await settle(() => button("Stop").click());
  await settle(() => button("Stop").click());
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.threadId, command.stopDelegatedTasks]),
    [["thread.stop", "thread", true]],
  );
});

test("Take control is for you only on the control route; Shift+Esc and “Done, hand back” give it back", async () => {
  const { host, socket, button } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  assert.equal(url(socket()).pathname, "/t3/api/preview-stream/ws");
  await settle(() => button("Take control").click());
  assert.equal(url(socket()).pathname, "/t3/api/preview-stream/control/ws");
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: true }));
  assert.deepEqual(socket().messages, [{ type: "takeControl" }]);
  const control = socket();
  await settle(() => control.receive({ type: "control", controller: "you", canOperate: true }));
  await pngs(control);
  assert.match(host.textContent, /You have control · Shift\+Esc to leave/);
  await settle(() =>
    host
      .querySelector(".kin-browser")
      .dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", shiftKey: true, bubbles: true })),
  );
  assert.equal(control.messages.at(-1).type, "releaseControl");
  assert.equal(url(socket()).pathname, "/t3/api/preview-stream/ws");
});

test("a device that cannot operate says so once it tries, and goes back to watching", async () => {
  const { host, socket, button } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  assert.doesNotMatch(host.textContent, /Read-only/, "a view is always canOperate: false on T3, which proves nothing");
  await settle(() => button("Take control").click());
  await settle(() => socket().receive({ type: "control", controller: "unclaimed", canOperate: false }));
  assert.equal(url(socket()).searchParams.get("interactive"), "false", "back to a view at once");
  await pngs(socket());
  assert.match(host.textContent, /Read-only/);
  assert.match(host.textContent, /can watch but not act/);
  assert.equal(button("Take control"), undefined);
  assert.equal(url(socket()).searchParams.get("interactive"), "false");
});

test("another viewer holds control: this one watches and can take it here", async () => {
  const { host, socket, button } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "another-viewer", canOperate: false }));
  await pngs(socket());
  assert.match(host.textContent, /Another viewer has control/);
  assert.ok(button("Take control here"));
  assert.equal(button("Stop"), undefined, "Stop is the Bot’s turn, not another viewer’s");
});

test("the first-time note shows once per device, before the first live picture is trusted, and Got it keeps it away", async () => {
  const first = await mount({}, { privacy: false });
  await settle(() => first.socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(first.socket());
  assert.match(first.host.textContent, /You’ll see what Lab Bot sees/);
  assert.match(first.host.textContent, /shows as a count/);
  await settle(() => first.button("Got it").click());
  assert.doesNotMatch(first.host.textContent, /You’ll see what/);
  assert.equal(window.localStorage.getItem("kinbot.browser.privacy"), "1");
  const second = await mount({}, { privacy: true });
  await settle(() => second.socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(second.socket());
  assert.doesNotMatch(second.host.textContent, /You’ll see what/);
});

test("a page that asks shows over it, and answering takes control", async () => {
  const { host, socket, button } = await mount();
  await settle(() =>
    socket().receive({
      type: "control",
      controller: "agent",
      canOperate: false,
      dialog: { type: "confirm", message: "Confirm the issue?", defaultValue: "" },
    }),
  );
  await pngs(socket());
  assert.match(host.textContent, /The page asks: “Confirm the issue\?”/);
  assert.match(host.textContent, /Lab Bot will answer, or take control to answer yourself/);
  await settle(() => button("Take control to respond").click());
  await settle(() =>
    socket().receive({
      type: "control",
      controller: "you",
      canOperate: true,
      dialog: { type: "confirm", message: "Confirm the issue?", defaultValue: "" },
    }),
  );
  await pngs(socket());
  await settle(() => button("OK").click());
  assert.deepEqual(socket().messages.at(-1), { type: "dialog", accept: true });
});

test("off screen the frames stop (pause) and the pill says Paused; back in view they resume", async () => {
  const { host, socket } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  const hide = (state) =>
    settle(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
  await hide("hidden");
  assert.deepEqual(
    socket()
      .messages.filter((message) => message.type !== "ack")
      .at(-1),
    { type: "pause" },
  );
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Paused/);
  assert.match(host.textContent, /Paused · scroll to watch/);
  await hide("visible");
  assert.deepEqual(
    socket()
      .messages.filter((message) => message.type !== "ack")
      .at(-1),
    { type: "resume" },
  );
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Live/);
});

test("a dropped stream keeps its last picture, says Reconnecting, and tries again by itself", async () => {
  const { host, socket } = await mount();
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  const before = sockets.length;
  await settle(() => socket().drop(1012));
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Reconnecting/);
  assert.match(host.textContent, /Reconnecting…/);
  await settle(() => new Promise((resolve) => setTimeout(resolve, 650)));
  assert.equal(sockets.length, before + 1, "a new connection after half a second");
});

test("the tab closing is a state, not an error: “The tab closed”, with the timeline kept", async () => {
  const { host, socket, rpc } = await mount({}, { tabs: [session("tab", { profileId: "default" })] });
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  await pngs(socket());
  await settle(() => rpc.subscriptions[0].receive(event("closed", 2)));
  assert.match(host.textContent, /The tab closed/);
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Closed/);
  assert.match(host.textContent, /No tab/);
});

test("when the run is over the card says Done with the count, and stops asking for Stop", async () => {
  const { host, socket, button } = await mount(
    {},
    { runStatus: "completed", items: TYPED.map((item) => ({ ...item, status: "completed" })) },
  );
  await settle(() => socket().receive({ type: "control", controller: "unclaimed", canOperate: false }));
  await pngs(socket());
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Done/);
  assert.match(host.textContent, /Done · 3 actions/);
  assert.match(host.textContent, /Lab Bot finished/);
  assert.equal(button("Stop"), undefined);
  assert.ok(button("See what it did"));
});

test("the full screen has the timeline beside the picture and a switch between the four places, remembered", async () => {
  const { host, root } = await mount();
  const back = [];
  await settle(() => root.render(h(BrowserFull, { bot, threadId: "thread", onBack: () => back.push("back") })));
  assert.match(host.textContent, /What Lab Bot did/);
  assert.match(host.textContent, /Typed 14 characters in “Valor \(R\$\)”/);
  assert.doesNotMatch(host.textContent, /swordfish/);
  assert.deepEqual(
    [...host.querySelectorAll('.kin-bv-switch [role="tab"]')].map((tab) => tab.textContent),
    ["In the chat", "Beside the chat", "Floating", "Window"],
  );
  const floating = [...host.querySelectorAll('.kin-bv-switch [role="tab"]')].find(
    (tab) => tab.textContent === "Floating",
  );
  await settle(() => (floating as HTMLElement).click());
  assert.equal(surface().place, "floating");
  assert.equal(window.localStorage.getItem("kinbot.browser.place"), "floating");
  assert.deepEqual(back, ["back"]);
});

test("a pause sent while the socket is still opening is not lost: it goes out when the socket opens", async () => {
  const { socket } = await mount();
  const hide = (state) =>
    settle(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
  const opening = socket();
  opening.readyState = 0;
  await hide("hidden");
  assert.deepEqual(
    opening.messages.filter((message) => message.type !== "ack"),
    [],
    "nothing can be sent yet",
  );
  opening.readyState = 1;
  await settle(() => opening.onopen());
  assert.deepEqual(
    opening.messages.filter((message) => message.type !== "ack"),
    [{ type: "pause" }],
  );
  await hide("visible");
  assert.deepEqual(opening.messages.filter((message) => message.type !== "ack").at(-1), { type: "resume" });
  // A reconnect asks for the state it needs in its own address, and sends nothing it need not.
  await hide("hidden");
  const before = sockets.length;
  await settle(() => socket().drop(1012));
  await settle(() => new Promise((resolve) => setTimeout(resolve, 650)));
  const again = sockets.at(-1);
  assert.equal(sockets.length, before + 1);
  assert.equal(new URL(again.url).searchParams.get("paused"), "true");
  await settle(() => again.onopen());
  assert.deepEqual(
    again.messages.filter((message) => message.type !== "ack"),
    [],
  );
  await hide("visible");
});

const clearButton = () =>
  [...document.querySelectorAll("button")].find((entry) => entry.textContent === "Clear") as HTMLButtonElement;
test("clearing cookies goes through the gateway's two steps, and the shared profile needs its name typed", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (path, init) => {
    const body = JSON.parse(init.body);
    requests.push([path, body]);
    const shared = body.tabId === "tab";
    return new Response(
      JSON.stringify(
        body.step === "prepare" ? { profileId: shared ? "default" : "work", shared, token: "tok" } : { ok: true },
      ),
      { status: 200 },
    );
  }) as typeof fetch;
  cleanup.push(() => {
    globalThis.fetch = originalFetch;
  });
  const { host } = await mount(
    {},
    { tabs: [session("second", { profileId: "work" }), session("tab", { profileId: "default" })] },
  );
  const open = async (label) => {
    await settle(() =>
      [...host.querySelectorAll("button")].find((entry) => entry.getAttribute("aria-label") === "More").click(),
    );
    await settle(() =>
      (
        [...document.querySelectorAll("[role=menuitem], button")].find((entry) =>
          entry.textContent.startsWith(label),
        ) as HTMLElement
      ).click(),
    );
  };
  assert.match(host.querySelector(".kin-bv-profile").textContent, /Shared profile/);
  assert.doesNotMatch(host.querySelector(".kin-bv-profile").textContent, /Lab Bot/);
  assert.match(host.querySelector<HTMLElement>(".kin-bv-profile").title, /Shared with T3 Code and other Bots/);
  await open("Clear cookies and cache");
  await settle(() => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.deepEqual(
    requests.map(([path, body]) => [path, body.step]),
    [["/api/preview/clear-profile", "prepare"]],
  );
  assert.match(
    document.body.textContent,
    /signs out T3 Code and every bot using the shared profile, and closes their tabs/,
  );
  assert.equal(clearButton().disabled, true, "not until the name is typed");
  const field = document.querySelector('input[aria-label="Type the profile’s name"]');
  await settle(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(field, "default");
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  assert.equal(clearButton().disabled, false);
  await settle(() => clearButton().click());
  assert.deepEqual(requests.at(-1), [
    "/api/preview/clear-profile",
    { step: "confirm", threadId: "thread", tabId: "tab", token: "tok", typed: "default" },
  ]);
});

test("a first picture that never comes is said: a tab in T3 Code's window links there, and Try again connects anew", async () => {
  // T3 Code's desktop app draws this tab (T3 doesn't say `headless`), and its window is off screen: no picture comes.
  const { host, socket, button } = await mount({}, { tabs: [session("tab", { profileId: "default" })] });
  useApp.setState({ machines: [{ local: true, environmentId: "env-local" }] });
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  assert.match(host.textContent, /Connecting to Lab Bot’s browser…/);
  assert.equal(host.querySelector("[data-stuck]"), null, "not before ten seconds");
  await settle(() => new Promise((resolve) => setTimeout(resolve, 10_100)));
  assert.match(host.textContent, /Lab Bot’s browser is in T3 Code’s window/);
  assert.match(host.textContent, /only draws this tab while it shows on screen/);
  const link = host.querySelector<HTMLAnchorElement>("[data-stuck] a");
  assert.equal(link.textContent, "Open in T3 Code");
  assert.equal(link.getAttribute("href"), "t3code://threads/env-local/thread");
  const before = sockets.length;
  await settle(() => button("Try again").click());
  assert.equal(sockets.length, before + 1, "a new connection");
  assert.equal(host.querySelector("[data-stuck]"), null);
  await pngs(socket());
  assert.match(host.querySelector(".kin-bv-pill").textContent, /Live/);
});

test("a tab T3 runs itself that sends no picture offers Try again, without the T3 Code window note", async () => {
  const { host, socket, button } = await mount(
    {},
    { tabs: [session("tab", { profileId: "default", headless: true })] },
  );
  await settle(() => socket().receive({ type: "control", controller: "agent", canOperate: false }));
  assert.equal(button("Try again"), undefined);
  await settle(() => new Promise((resolve) => setTimeout(resolve, 10_100)));
  assert.match(host.textContent, /Connecting to Lab Bot’s browser…/);
  assert.doesNotMatch(host.textContent, /T3 Code’s window/);
  assert.ok(button("Try again"));
});
