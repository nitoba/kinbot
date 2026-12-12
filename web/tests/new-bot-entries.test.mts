// "New bot in 2 steps" (delivery 8), the doors to it. Every way the app opens "New bot" lands on the two-step
// dialog, not on Kinbot's single sheet: the sidebar's + menu, the sidebar's empty list, Home's first-time card,
// the keyboard shortcut, ⌘K and the dialog state itself (the Bot map, the adopt dialog's Back, "Replace the main bot").
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Fragment } from "react";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, isModule } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://new-bot-entries.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "localStorage",
  "history",
  "location",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = globalThis.matchMedia = (media: string) =>
  ({ media, matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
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
      name: "new-bot-entries",
      resolveId: (id) => (id.endsWith("virtual:new-bot-entries") ? "\0new-bot-entries" : undefined),
      load: (id) =>
        id === "\0new-bot-entries"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { Shell, useShortcuts } from ${JSON.stringify(`${src}App.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
      transform: (code, id) =>
        isModule(id, `${src}App.tsx`) ? { code: `${code}\nexport { Shell, useShortcuts };`, map: null } : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:new-bot-entries", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "new-bot-entries-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  Shell,
  useShortcuts,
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

const botOf = (slug: string, name: string) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "ball",
  hidden: false,
  primary: slug === "atlas",
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
});

let root, host;
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/");
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  globalThis.fetch = async () => Response.json([]);
  useApp.setState({
    bots: { atlas: botOf("atlas", "Atlas") },
    historicalBots: {},
    threads: {},
    archivedThreads: {},
    threadData: {},
    tasks: [],
    selected: null,
    selectedThreadId: null,
    page: null,
    selectedRoom: null,
    dialog: null,
    toast: null,
    offline: false,
    connection: "open",
    machines: [],
    providers: [],
    projects: {},
    detailsOpen: false,
    sidebarCompact: false,
    settings: { userName: "Nitoba", sections: [], theme: "system" },
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const Keys = () => {
  useShortcuts();
  return null;
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = () =>
  act(async () => {
    // App registers the keyboard shortcuts around the Shell; the test mounts that hook beside it.
    root.render(h(Fragment, null, h(Shell), h(Keys)));
    await flush();
  });
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")];
const byText = (text: string | RegExp) =>
  buttons().find((el) => (typeof text === "string" ? el.textContent!.trim() === text : text.test(el.textContent!)));
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const shortcut = async (name: string) =>
  act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: name, ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flush();
  });
/** The dialog is on screen, on its templates (issue #287), and Kinbot's single sheet is not. */
const assertNewBot = () => {
  assert.equal(useApp.getState().dialog, "new-bot");
  const dialog = document.querySelector(".kin-new-bot");
  assert.ok(dialog, "the dialog opened");
  assert.match(dialog.textContent!, /New bot/);
  assert.match(dialog.textContent!, /Start from a template\. You can change everything later\./);
  assert.ok(!document.querySelector(".new-bot-sheet"), "Kinbot's single sheet did not");
};

// The desktop sidebar's header Create menu is gone (Guide · Sidebar): BOTS has its own + and a "New bot" row.
test("the sidebar's BOTS + and its New bot row open it", async () => {
  await render();
  await click(host.querySelector('.kin-section-title button[aria-label="New bot"]'));
  assertNewBot();
  useApp.setState({ dialog: null });
  await render();
  await click(byText("New bot"));
  assertNewBot();
});

test("the sidebar's empty list opens it", async () => {
  useApp.setState({ bots: {} });
  await render();
  await click(byText("Create your first Bot"));
  assertNewBot();
});

test("Home's first-time card opens it", async () => {
  useApp.setState({ bots: {} });
  await render();
  await click(byText(/Create my bot/));
  assertNewBot();
});

test("Ctrl+N opens it", async () => {
  await render();
  await shortcut("n");
  assertNewBot();
});

test("the search's Create New Bot action opens it", async () => {
  await render();
  await shortcut("k");
  const search = document.querySelector<HTMLInputElement>('input[type="search"], input[placeholder*="Search"]');
  assert.ok(search, "the search opened");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(search, "new bot");
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  const action = [...document.querySelectorAll<HTMLElement>("button, [role='option']")].find((el) =>
    /Create New Bot/.test(el.textContent!),
  );
  await click(action);
  assertNewBot();
});

test("anything that sets the dialog to new-bot gets it, and Back from the adopt dialog returns to it", async () => {
  await render();
  await act(async () => {
    useApp.setState({ dialog: "new-bot" });
    await flush();
  });
  assertNewBot();
  globalThis.fetch = async () => Response.json({ projects: [] });
  await click(document.querySelector('.kin-new-bot [role="tab"][data-id="scratch"]'));
  await click(byText(/Use an existing T3 project/));
  assert.equal(useApp.getState().dialog, "adopt-project");
  assert.ok(!document.querySelector(".kin-new-bot"));
  await click(document.querySelector('button[aria-label="Back"]'));
  assertNewBot();
});
