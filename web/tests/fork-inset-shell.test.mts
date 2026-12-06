// fork: the desktop shell. The page sits in ONE rounded container beside the sidebar (docs/design/DESIGN.md, 2026-12-06
// "Conteúdo em container arredondado no desktop"); a phone keeps it edge to edge. The Shell is real; the gateway and T3
// are the boundaries. What a browser draws (radius, shadow, clipping) is checked by looking at the fixture, so here the
// structure is asserted: what is inside the container, what is outside, and that its stylesheet is tokens only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, isModule } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://inset.test", width: 1440, height: 900 }));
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
let phone = false;
window.matchMedia = globalThis.matchMedia = (media: string) =>
  ({
    media,
    matches: phone && media.includes("pointer: coarse"),
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;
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
      name: "fork-inset-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-inset") ? "\0fork-inset" : undefined),
      load: (id) =>
        id === "\0fork-inset"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { Shell } from ${JSON.stringify(`${src}App.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
      transform: (code, id) =>
        isModule(id, `${src}App.tsx`) ? { code: `${code}\nexport { Shell };`, map: null } : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-inset", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "fork-inset-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const { createElement: h, act, createRoot, Shell, useApp, t3 } = await import(pathToFileURL(testEntry).href);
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
  shape: "sphere",
  hidden: false,
  primary: true,
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
});
const mainThread = {
  id: "atlas-main",
  projectId: "p-atlas",
  title: "Atlas",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: new Date().toISOString(),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "atlas-main" },
  tags: [],
  status: "idle",
};

let root, host;
beforeEach(() => {
  phone = false;
  localStorage.clear();
  history.replaceState(null, "", "/");
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  globalThis.fetch = async () => Response.json({ entries: [], edges: [], unread: [] });
  useApp.setState({
    bots: { atlas: botOf("atlas", "Atlas") },
    historicalBots: {},
    threads: { "atlas-main": mainThread },
    archivedThreads: {},
    threadData: {},
    tasks: [],
    tasksTimeZone: null,
    selected: null,
    selectedThreadId: null,
    page: "home",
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
const mount = () =>
  act(async () => {
    root.render(h(Shell));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const container = () => document.querySelector<HTMLElement>("main[data-inset]");

test("the wide layout draws the page inside the one container, the sidebar outside it", async () => {
  await mount();
  const inset = container();
  assert.ok(inset, "the container exists");
  assert.ok(inset.classList.contains("kin-inset"));
  assert.ok(inset.querySelector('[aria-label="Home"]'), "Home is inside the container");
  const sidebar = document.querySelector("aside.bot-sidebar");
  assert.ok(sidebar, "the sidebar exists");
  assert.ok(!inset.contains(sidebar), "the sidebar sits outside it");
  assert.equal(document.querySelectorAll("main[data-inset]").length, 1, "one container, not one per page");
});

test("the frame is the sidebar's colour, and the old half-frame (top-left corner, borders) is gone", async () => {
  await mount();
  const inset = container();
  assert.ok(inset);
  const frame = inset.parentElement;
  assert.ok(frame && frame.classList.contains("bg-sidebar"), "the frame takes the sidebar token");
  assert.ok(!frame.classList.contains("bg-app"));
  assert.ok(document.querySelector("aside.bot-sidebar")!.classList.contains("bg-sidebar"));
  for (const old of ["rounded-tl-[14px]", "border-t", "border-l", "border-line"]) {
    assert.ok(!inset.classList.contains(old), `${old} left main`);
  }
});

test("a bot's chat list, the conversation and the details panel are all inside the container", async () => {
  useApp.setState({ page: null, selected: "atlas", selectedThreadId: "atlas-main", detailsOpen: true });
  await mount();
  const inset = container();
  assert.ok(inset);
  for (const [name, selector] of [
    ["chat list", ".kin-chat-list"],
    ["conversation", ".chat-view"],
    ["details", ".bot-details"],
  ]) {
    const part = document.querySelector(selector);
    assert.ok(part, `${name} renders`);
    assert.ok(inset.contains(part), `${name} is inside the container`);
  }
  assert.ok(inset.querySelector('[aria-label="Resize details"]'), "the details divider is inside");
  assert.ok(document.querySelector('[aria-label="Resize sidebar"]'), "the sidebar's resize handle is still there");
});

test("the collapsed sidebar (rail) keeps the same container", async () => {
  useApp.setState({ sidebarCompact: true });
  await mount();
  assert.ok(container(), "the container exists beside the rail");
  assert.ok(document.querySelector("aside.compact-sidebar"));
  assert.ok(!document.querySelector('[aria-label="Resize sidebar"]'), "no sidebar handle on the rail");
});

test("a phone renders no container: the page is edge to edge", async () => {
  phone = true;
  await mount();
  assert.ok(!container(), "no data-inset");
  assert.ok(!document.querySelector(".kin-inset"));
  const frame = document.querySelector("main")?.parentElement;
  assert.ok(!frame || !frame.classList.contains("bg-sidebar"));
});

test("fork-inset.css is the container's rule, tokens only, and is registered", async () => {
  const css = await readFile(new URL("../src/fork-inset.css", import.meta.url), "utf8");
  const rule = /\.kin-inset\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(rule, /margin:\s*10px 10px 10px 0;/);
  assert.match(rule, /border:\s*1px solid var\(--border\);/);
  assert.match(rule, /border-radius:\s*16px;/);
  assert.match(rule, /background:\s*var\(--bg-chat\);/);
  assert.match(rule, /overflow:\s*clip;/);
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i.test(rule), "no hard-coded colour in the rule");
  assert.ok(!/transform|filter|contain:|will-change/.test(rule), "nothing that traps fixed descendants");
  const fork = await readFile(new URL("../src/fork.css", import.meta.url), "utf8");
  assert.match(fork, /@import "\.\/fork-inset\.css"/);
  const attributes = await readFile(new URL("../../.gitattributes", import.meta.url), "utf8");
  assert.match(attributes, /web\/src\/fork-inset\.css text eol=lf/);
  const quality = await readFile(new URL("../../tools/fork-quality.mts", import.meta.url), "utf8");
  assert.match(quality, /"web\/src\/fork-inset\.css"/);
});
