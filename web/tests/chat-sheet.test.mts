// The phone chat switcher's front 5 of the design audit (frames c4wEW, Icvcj, J41DrP, y2dtcJ, hyeWA, AdBRU, OBl5e,
// RJavt): the row of bot faces, swipe to archive, Undo, the long-press menu with Copy link, Mark as read and Delete…, and
// the rules behind them (icons, times, groups, the swipe). The rules are tested pure; the sheet is driven the way a person
// does it and the test asserts what they see. Elements are never compared with assert.equal: a failing compare prints
// happy-dom's whole object graph (gigabytes), so they are compared as booleans.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { chatIconKey, hasOnlyMain, sheetGroups, sheetTime } from "../src/lib/kinbot/chatSheet.ts";
import { ACTIONS_WIDTH, dragOffset, swipeAxis, swipeEnd } from "../src/lib/kinbot/chatSwipe.ts";
import type { ChatKind } from "../src/lib/kinbot/chatStatus.ts";
import { chatLink, withChatRefs } from "../src/lib/kinbot/chatRefs.ts";
import { switcherBots } from "../src/lib/kinbot/switcherBots.ts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://chat-sheet.test", width: 390, height: 844 }));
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
      name: "chat-sheet-entry",
      resolveId: (id) => (id.endsWith("virtual:chat-sheet") ? "\0chat-sheet" : undefined),
      load: (id) =>
        id === "\0chat-sheet"
          ? `export { createElement, act, useRef, useState } from "react";
             export { createRoot } from "react-dom/client";
             export { ChatSwitcher } from ${JSON.stringify(`${src}components/kinbot/ChatSwitcher.tsx`)};
             export { SheetUndo } from ${JSON.stringify(`${src}components/kinbot/SheetUndo.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { onUnreadKey } from ${JSON.stringify(`${src}lib/kinbot/unread.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:chat-sheet", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "chat-sheet-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  useRef,
  useState,
  createRoot,
  ChatSwitcher,
  SheetUndo,
  useApp,
  onUnreadKey,
  t3,
} = await import(pathToFileURL(testEntry).href);
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

// ---- The rules, pure. ----

const iconOf = (title: string, extra = {}) => chatIconKey({ title, main: false, archived: false, ...extra });

test("a chat's icon is what its title is about; Main is the pin, or the home when it is all the bot has", () => {
  assert.equal(iconOf("Production server"), "server");
  assert.equal(iconOf("Choose a monitor"), "monitor");
  assert.equal(iconOf("Compare VPS providers"), "cloud");
  assert.equal(iconOf("Kitchen renovation budget"), "hammer");
  assert.equal(iconOf("Gift ideas for Ana"), "gift");
  assert.equal(iconOf("Login refactor"), "key");
  assert.equal(iconOf("Fix flaky CI"), "git", "a pipeline, not a repair: the narrow rule comes first");
  assert.equal(iconOf("Migrate to pnpm"), "package");
  assert.equal(iconOf("Rewrite the README for the open-source release"), "file");
  assert.equal(iconOf("Ana's birthday · restaurant + gift"), "cake", "the birthday wins over the gift");
  assert.equal(iconOf("Servidor de produção"), "server", "Portuguese titles too, accents and all");
  assert.equal(iconOf("New chat"), "chat", "a title about nothing in particular keeps the plain bubble");
  assert.equal(iconOf("Monitor", { archived: true }), "archive");
  assert.equal(iconOf("Main", { main: true }), "pin");
  assert.equal(chatIconKey({ title: "Main", main: true, archived: false }, true), "home");
});

const iso = (date: Date) => date.toISOString();

test("the time at a row's right is now, the clock, the weekday or the date", () => {
  const now = new Date(2026, 11, 9, 15, 30).getTime(); // Wed 9 Dec 2026, 3:30 PM
  assert.equal(sheetTime(iso(new Date(now - 20_000)), now, "en-US"), "now");
  assert.equal(sheetTime(iso(new Date(2026, 11, 9, 14, 20)), now, "en-US"), "2:20 PM");
  assert.equal(sheetTime(iso(new Date(2026, 11, 7, 10, 0)), now, "en-US"), "Mon");
  assert.equal(sheetTime(iso(new Date(2026, 10, 12, 10, 0)), now, "en-US"), "Nov 12");
  assert.equal(sheetTime("not a date", now), "");
});

const row = (id: string, title: string, extra = {}) => ({
  threadId: id,
  title,
  preview: "",
  at: "2026-12-09T10:00:00.000Z",
  main: false,
  pinned: false,
  archived: false,
  empty: false,
  ...extra,
});
const live = (kind: ChatKind | null) => ({ kind, unread: false, line: null });

test("two chats that wait on you get their own group at the top, with counts; one stays where it is", () => {
  const groups = [
    { id: "pinned" as const, label: "Pinned", chats: [row("m", "Main", { main: true })] },
    { id: "today" as const, label: "Today", chats: [row("a", "A"), row("b", "B"), row("c", "C")] },
  ];
  const alone = sheetGroups(groups, { a: live("approval") });
  assert.deepEqual(
    alone.map((group) => group.label),
    ["Pinned", "Today"],
    "one chat waiting is already marked in its row",
  );
  assert.deepEqual(
    alone.map((group) => group.count),
    [null, null],
    "and a short list has no counts",
  );
  const two = sheetGroups(groups, { a: live("approval"), c: live("question"), b: live("working") });
  assert.deepEqual(
    two.map((group) => [group.id, group.label, group.count]),
    [
      ["needs", "Needs you", 2],
      ["pinned", "Pinned", 1],
      ["today", "Today", 1],
    ],
  );
  assert.deepEqual(
    two[0]!.chats.map((chat) => chat.threadId),
    ["a", "c"],
  );
});

test("a long list carries counts on its group headers", () => {
  const many = Array.from({ length: 20 }, (_, index) => row(`c${index}`, `Chat ${index}`));
  const groups = sheetGroups([{ id: "today", label: "Today", chats: many }], {});
  assert.equal(groups[0]!.count, 20);
  assert.equal(sheetGroups([{ id: "today", label: "Today", chats: many.slice(0, 5) }], {})[0]!.count, null);
});

test("hasOnlyMain: the lone Main has no group header", () => {
  const main = row("m", "Main", { main: true });
  assert.ok(hasOnlyMain([{ chats: [main] }]));
  assert.ok(!hasOnlyMain([{ chats: [main, row("a", "A")] }]));
  assert.ok(!hasOnlyMain([{ chats: [main] }, { chats: [row("a", "A")] }]));
});

test("swipe rules: a scroll stays the list's, a leftward drag is the row's, and a release settles it", () => {
  assert.equal(swipeAxis(3, 2, false), null, "too small to tell");
  assert.equal(swipeAxis(-20, 4, false), "x");
  assert.equal(swipeAxis(-4, 30, false), "y", "a scroll");
  assert.equal(swipeAxis(20, 2, false), "y", "a shut row only starts on a leftward drag");
  assert.equal(swipeAxis(20, 2, true), "x", "an open row can be dragged back");
  assert.equal(dragOffset(0, 40, 360), 0, "never right of rest");
  assert.equal(dragOffset(0, -500, 360), -360, "never past the row");
  assert.equal(dragOffset(-ACTIONS_WIDTH, 100, 360), -116);
  assert.equal(swipeEnd(-230, 0, 360), "archive", "most of the way archives");
  assert.equal(swipeEnd(-150, 0, 360), "open");
  assert.equal(swipeEnd(-60, 0, 360), "close");
  assert.equal(swipeEnd(-40, -0.8, 360), "open", "a quick flick opens from a short drag");
  assert.equal(swipeEnd(-150, 0.8, 360), "close", "and a quick flick back closes");
});

const botOf = (slug: string, extra = {}) => ({
  slug,
  name: slug,
  projectId: `p-${slug}`,
  createdAt: "2026-01-01",
  ...extra,
});

test("the bot faces follow the sidebar: the main bot and pinned bots first, none hidden or archived", () => {
  const bots = {
    zed: botOf("zed"),
    atlas: botOf("atlas", { primary: true }),
    cara: botOf("cara", { pinned: true }),
    hid: botOf("hid", { hidden: true }),
    old: botOf("old"),
    mid: botOf("mid"),
  };
  const faces = switcherBots(bots as never, { "p-old": { archivedAt: "2026-02-01" } }, (b) =>
    b.slug === "mid" ? "2" : "1",
  );
  assert.deepEqual(
    faces.map((b) => b.slug),
    ["atlas", "cara", "mid", "zed"],
  );
});

test("Copy link is the link a chat reference carries", () => {
  assert.equal(chatLink("thread-7"), "t3-thread://v1/thread-7");
  assert.ok(withChatRefs("hi", [{ threadId: "thread-7", title: "T" }]).includes(chatLink("thread-7")));
});

test("the swipe slides and the Undo ring run only when motion is welcome", () => {
  const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .kin-swipe-face"));
  assert.match(motion, /\.kin-swipe-face \{\s*transition: transform/);
  assert.match(motion, /\.kin-undo-ring circle \{\s*animation-name: kin-undo-run/);
  const outside = css.replace(motion.slice(0, motion.indexOf("\n}\n") + 3), "");
  assert.ok(!/\.kin-swipe-face \{\s*transition/.test(outside), "no slide outside the motion query");
  assert.match(css, /\.kin-swipe:not\(\[data-open\], \[data-dragging\]\) \.kin-swipe-actions \{\s*visibility: hidden/);
  assert.match(
    css,
    /min-height: min\(640px, calc\(var\(--screen-h\) \* 0\.76\)\)/,
    "the sheet rests at about 640 px, as the boards' do",
  );
});

// ---- The sheet. ----

const bot = { slug: "atlas", name: "Atlas", projectId: "project-alpha", mainThreadId: "main", color: "green" };
const beta = { slug: "beta", name: "Beta", projectId: "project-beta", mainThreadId: "beta-main", color: "orange" };
const realNow = Date.now;
const noon = new Date();
noon.setHours(12, 0, 0, 0);
const shift = noon.getTime() - realNow();
Date.now = () => realNow() + shift;
after(() => {
  Date.now = realNow;
});
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const thread = (id: string, title: string, extra = {}, project = "project-alpha") => ({
  id,
  projectId: project,
  title,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(30),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  ...extra,
});
const waiting = { id: "req", kind: "command_execution_approval", blocking: true };
const chats = () => ({
  main: thread("main", "Atlas", { tags: [] }),
  monitor: thread("monitor", "Choose a monitor", {
    updatedAt: ago(5),
    latestRunCompletedAt: ago(5),
    lastVisitedAt: ago(60),
  }),
  vps: thread("vps", "Compare VPS providers", { updatedAt: ago(90) }),
  budget: thread("budget", "Kitchen budget", { pinnedAt: ago(1000), updatedAt: ago(60 * 24 * 3) }),
  "beta-main": thread("beta-main", "Beta", { tags: [] }, "project-beta"),
  "beta-notes": thread("beta-notes", "Beta field notes", { updatedAt: ago(20) }, "project-beta"),
});

let root, host, fetched, dispatched, copied, archivedIds;
/** What the app asked for but the rows' last words, which it reads in the background at a moment of its own. */
const asked = () => fetched.filter((one) => one !== "POST /api/thread-previews");
beforeEach(() => {
  fetched = [];
  dispatched = [];
  copied = [];
  archivedIds = new Set();
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    fetched.push(`${init.method ?? "GET"} ${url}`);
    return Response.json([]);
  };
  // T3 answers a projection with the thread as the commands so far left it: archived, or not.
  t3.call = async (tag, payload) => {
    if (tag === "orchestration.getArchivedShellSnapshot") return { threads: [], projects: [] };
    if (tag === "orchestration.getThreadProjection") {
      const known = useApp.getState().threads[payload.threadId];
      return { thread: { ...known, archivedAt: archivedIds.has(payload.threadId) ? ago(0) : null } };
    }
    return { threads: [] };
  };
  t3.dispatch = async (command) => {
    dispatched.push(command);
    if (command.type === "thread.archive") archivedIds.add(command.threadId);
    if (command.type === "thread.unarchive") archivedIds.delete(command.threadId);
    return { sequence: 1 };
  };
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  useApp.setState({
    bots: { atlas: bot, beta },
    threads: structuredClone(chats()),
    archivedThreads: {},
    previews: {},
    selected: "atlas",
    selectedThreadId: null,
    toast: null,
    toastLink: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setImmediate(resolve));
const asleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function Harness({ bot: openBot }) {
  const [switching, setSwitching] = useState(false);
  const title = useRef(null);
  return h(
    "div",
    null,
    h("button", { ref: title, "aria-label": "Switch chat", onClick: () => setSwitching(true) }),
    switching && h(ChatSwitcher, { bot: openBot, returnFocus: title, onClose: () => setSwitching(false) }),
  );
}
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll("button")];
const click = async (el) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    el.click();
    await flush();
  });
};
const open = async () => {
  await act(async () => root.render(h(Harness, { bot })));
  await click(host.querySelector('button[aria-label="Switch chat"]'));
  assert.ok(sheet(), "the sheet opened");
};
/** The swipe wrapper of a chat's row. */
const rowOf = (title: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-swipe")].find((el) => el.textContent.includes(title));
const face = (title: string) => rowOf(title)!.querySelector<HTMLElement>(".kin-swipe-face")!;
const rowButton = (title: string) => rowOf(title)!.querySelector<HTMLElement>(".kin-chat-item")!;
const titles = (scope: ParentNode) => [...scope.querySelectorAll("li .kin-chat-title")].map((el) => el.textContent);
const groupNames = (scope: ParentNode) =>
  [...scope.querySelectorAll("section[aria-label] > h3")].map((el) => el.textContent);
const touch = (target: Element, type: string, x: number, y = 100, id = 1) =>
  act(async () => {
    target.dispatchEvent(
      new window.PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: id,
        button: 0,
        clientX: x,
        clientY: y,
        pointerType: "touch",
      }),
    );
  });
/** A finger that starts at `from` and ends at `to` on a row's face. */
async function drag(title: string, from: number, to: number) {
  const target = face(title);
  await touch(target, "pointerdown", from);
  for (let step = 1; step <= 4; step++) await touch(target, "pointermove", from + ((to - from) * step) / 4);
  await touch(target, "pointerup", to);
}
const press = (name: string, options = {}) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options }),
    );
  });
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === label);
const rightClick = (target: Element) =>
  act(async () => {
    target.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 300 }),
    );
    // The menu ignores taps for a moment after it opens (the finger that held the row is still lifting).
    await new Promise((resolve) => setTimeout(resolve, 380));
  });
const focused = (element: Element | undefined | null) => !!element && document.activeElement === element;

test("the sheet starts with the bot faces, the open bot on its tile with its name", async () => {
  await open();
  const strip = sheet()!.querySelector(".kin-bot-strip")!;
  const faces = buttons(strip);
  assert.deepEqual(
    faces.map((el) => el.getAttribute("aria-label")?.replace(/,.*/, "")),
    ["Atlas", "Beta"],
  );
  assert.equal(faces[0]!.getAttribute("aria-pressed"), "true");
  assert.equal(faces[1]!.getAttribute("aria-pressed"), "false");
  assert.equal(sheet()!.querySelector("h2")!.textContent, "Atlas’s chats");
});

test("Switching bot: a face shows that bot's chats in the sheet, and picking one of them opens it and changes bot", async () => {
  await open();
  assert.equal(sheet()!.querySelector("[data-switching]"), null);
  await click(buttons(sheet()!.querySelector(".kin-bot-strip")!)[1]);
  assert.ok(sheet(), "tapping a face doesn't leave the sheet");
  assert.equal(sheet()!.getAttribute("data-switching"), "true");
  assert.deepEqual(
    titles(sheet()!),
    ["Beta", "Beta field notes"].map((title) => (title === "Beta" ? "Main" : title)),
  );
  assert.equal(sheet()!.querySelector("h2")!.textContent, "Beta’s chats");
  assert.equal(sheet()!.querySelector("input[type=search]")!.getAttribute("placeholder"), "Search Beta chats");
  assert.equal(useApp.getState().selected, "atlas", "nothing changed bot yet");
  assert.ok(!sheet()!.querySelector("[aria-current=page]"), "Beta's Main isn't the open chat: Atlas's is");
  await click(rowButton("Beta field notes"));
  assert.ok(sheet() === null, "picking a chat closes the sheet");
  assert.equal(useApp.getState().selected, "beta");
  assert.equal(useApp.getState().selectedThreadId, "beta-notes");
});

test("the bot's colour follows the face: another bot's sheet is drawn in its colour", async () => {
  await open();
  const before = sheet()!.getAttribute("style");
  await click(buttons(sheet()!.querySelector(".kin-bot-strip")!)[1]);
  assert.notEqual(sheet()!.getAttribute("style"), before);
});

test("a swipe that goes only partway lays the row over Pin, Rename and Archive; a tap elsewhere puts it back", async () => {
  await open();
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"));
  await drag("Choose a monitor", 340, 150);
  assert.ok(rowOf("Choose a monitor")!.hasAttribute("data-open"), "the row rests open");
  assert.match(face("Choose a monitor").getAttribute("style")!, new RegExp(`translateX\\(-${ACTIONS_WIDTH}px\\)`));
  const actions = [...rowOf("Choose a monitor")!.querySelectorAll(".kin-swipe-actions button")].map(
    (el) => el.textContent,
  );
  assert.deepEqual(actions, ["Pin", "Rename", "Archive"]);
  assert.ok(!useApp.getState().selectedThreadId, "the drag didn't pick the chat");
  assert.ok(sheet(), "or close the sheet");
  await touch(sheet()!.querySelector(".kin-sheet-list")!, "pointerdown", 20);
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"));
});

test("only one row's actions are open at a time", async () => {
  await open();
  await drag("Choose a monitor", 340, 150);
  await drag("Compare VPS providers", 340, 150);
  assert.ok(rowOf("Compare VPS providers")!.hasAttribute("data-open"));
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"));
});

test("a vertical drag on a row is a scroll: nothing opens", async () => {
  await open();
  const target = face("Choose a monitor");
  await touch(target, "pointerdown", 200, 100);
  await touch(target, "pointermove", 204, 160);
  await touch(target, "pointerup", 204, 160);
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"));
});

test("the swipe's Pin and Rename do what the menu's do", async () => {
  await open();
  await drag("Choose a monitor", 340, 150);
  await click(buttons(rowOf("Choose a monitor")!).find((el) => el.textContent === "Pin"));
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [["thread.pin", "monitor"]],
  );
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"), "an action puts the row back");
  await drag("Compare VPS providers", 340, 150);
  await click(buttons(rowOf("Compare VPS providers")!).find((el) => el.textContent === "Rename"));
  assert.ok(sheet()!.querySelector("input[name=title]"), "the name is edited in its row");
  assert.ok(sheet()!.querySelector(".kin-chat-renaming .kin-chat-icon"), "which keeps its icon");
});

test("swiping a row all the way archives it and offers Undo; Undo brings the chat back", async () => {
  await open();
  await drag("Choose a monitor", 360, 20);
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [["thread.archive", "monitor"]],
  );
  const toast = sheet()!.querySelector(".kin-sheet-toast")!;
  assert.ok(toast, "the toast is on the sheet");
  assert.match(toast.textContent!, /“Choose a monitor” archived/);
  assert.ok(sheet()!.querySelector('[role="status"].kin-sheet-toast-slot'), "in a status region, so it is announced");
  fetched.length = 0;
  await click(buttons(toast).find((el) => el.textContent!.includes("Undo")));
  assert.deepEqual(asked(), ["POST /api/bots/atlas/chats/monitor/reopen"], "Undo reopens the chat through the gateway");
  assert.equal(sheet()!.querySelector(".kin-sheet-toast"), null, "and the toast goes");
});

test("the menu's Archive offers Undo too, and the toast leaves by itself", async () => {
  await open();
  await rightClick(rowButton("Compare VPS providers"));
  await click(menuItem("Archive"));
  assert.ok(sheet()!.querySelector(".kin-sheet-toast"));
  await act(async () =>
    root.render(
      h(
        "div",
        null,
        h(SheetUndo, {
          message: "x archived",
          onUndo() {},
          onExpire: () => (copied.push("expired"), undefined),
          ms: 20,
        }),
      ),
    ),
  );
  await act(async () => {
    await asleep(60);
  });
  assert.deepEqual(copied, ["expired"], "when the time is up the archive stands");
});

test("closing the sheet with Undo pending hands it to the app's own toast", async () => {
  await open();
  await rightClick(rowButton("Compare VPS providers"));
  await click(menuItem("Archive"));
  await press("Escape");
  assert.ok(sheet() === null);
  const state = useApp.getState();
  assert.match(state.toast!, /“Compare VPS providers” archived/);
  assert.equal(state.toastLink!.label, "Undo");
  fetched.length = 0;
  await act(async () => {
    state.toastLink!.open!();
    await flush();
  });
  assert.deepEqual(asked(), ["POST /api/bots/atlas/chats/vps/reopen"]);
});

test("the long-press menu has Copy link, Mark as read and Delete…, over a lifted row", async () => {
  await open();
  await rightClick(rowButton("Choose a monitor"));
  assert.deepEqual(menuItems(), ["Rename", "Pin to top", "Copy link", "Mark as read", "Archive", "Delete…"]);
  assert.ok(document.querySelector(".kin-lift-layer .kin-lift-scrim"), "the rest of the sheet dims");
  assert.match(document.querySelector(".kin-lift-row")!.textContent!, /Choose a monitor/, "the pressed row is lifted");
  assert.ok(focused(menuItem("Rename")), "focus enters the menu");
  await press("ArrowDown");
  assert.ok(focused(menuItem("Pin to top")), "the arrows move through it");
  await press("End");
  assert.ok(focused(menuItem("Delete…")));
  await press("Tab");
  assert.ok(focused(menuItem("Rename")), "Tab stays in the menu");
  await press("Escape");
  assert.equal(document.querySelectorAll(".kin-lift-layer").length, 0, "the menu's layer is gone");
  assert.ok(sheet(), "Esc closes only the menu");
  assert.ok(focused(rowButton("Choose a monitor")), "and focus goes back to the row");
});

test("Copy link puts the chat's reference link on the clipboard and says so", async () => {
  await open();
  await rightClick(rowButton("Choose a monitor"));
  await click(menuItem("Copy link"));
  // The clipboard answers on its own time.
  for (let tries = 0; useApp.getState().toast !== "Link copied" && tries < 100; tries++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.deepEqual(copied, ["t3-thread://v1/monitor"]);
  assert.equal(useApp.getState().toast, "Link copied");
});

test("Copy link says so when the clipboard refuses", async () => {
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async () => {
        throw new Error("blocked");
      },
    },
  });
  await open();
  await rightClick(rowButton("Choose a monitor"));
  await click(menuItem("Copy link"));
  // The refusal lands a few ticks after the click; on a loaded machine one flush isn't always enough.
  for (let i = 0; i < 100 && useApp.getState().toast === null; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(useApp.getState().toast, "Couldn't copy the link.");
});

test("Mark as read visits an unread chat; a read one is marked as unread, and one never answered has nothing to mark", async () => {
  await open();
  await rightClick(rowButton("Choose a monitor"));
  assert.ok(!(menuItem("Mark as read") as HTMLButtonElement).disabled, "the monitor chat has news");
  await click(menuItem("Mark as read"));
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [["thread.visit", "monitor"]],
  );
  await rightClick(rowButton("Compare VPS providers"));
  assert.ok((menuItem("Mark as unread") as HTMLButtonElement).disabled, "it was never answered");
  await press("Escape");
  const { threads } = useApp.getState();
  const at = "2026-01-01T10:00:00.000Z";
  useApp.setState({
    threads: {
      ...threads,
      vps: { ...threads.vps, latestRunCompletedAt: at, lastVisitedAt: "2026-01-02T10:00:00.000Z" },
    },
  } as never);
  dispatched.length = 0;
  await rightClick(rowButton("Compare VPS providers"));
  await click(menuItem("Mark as unread"));
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [["thread.mark-unread", "vps"]],
  );
});

test("Delete… on an open chat asks first, then archives and deletes it", async () => {
  await open();
  await rightClick(rowButton("Compare VPS providers"));
  await click(menuItem("Delete…"));
  const dialog = document.querySelector("[data-bot-modal]")!;
  assert.match(dialog.textContent!, /Delete “Compare VPS providers” forever\?/);
  assert.deepEqual(dispatched, [], "asking changes nothing");
  await click(buttons(dialog).find((el) => el.textContent!.includes("Delete forever")));
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [
      ["thread.archive", "vps"],
      ["thread.delete", "vps"],
    ],
  );
});

test("Cancel in the delete dialog leaves the chat alone", async () => {
  await open();
  await rightClick(rowButton("Compare VPS providers"));
  await click(menuItem("Delete…"));
  await click(buttons(document.querySelector("[data-bot-modal]")!).find((el) => el.textContent === "Cancel"));
  assert.deepEqual(dispatched, []);
  assert.deepEqual(titles(sheet()!).includes("Compare VPS providers"), true);
});

test("without touch: the arrow keys open a row's actions, and Esc puts the row back before it closes the sheet", async () => {
  await open();
  rowButton("Choose a monitor").focus();
  await press("ArrowLeft");
  assert.ok(rowOf("Choose a monitor")!.hasAttribute("data-open"));
  await act(async () => {
    await asleep(40);
  });
  assert.ok(
    rowOf("Choose a monitor")!.querySelector(".kin-swipe-actions")!.contains(document.activeElement),
    "focus goes to the actions",
  );
  await press("Escape");
  assert.ok(!rowOf("Choose a monitor")!.hasAttribute("data-open"));
  assert.ok(sheet(), "the sheet is still there");
  assert.ok(focused(rowButton("Choose a monitor")));
  await press("Escape");
  assert.ok(sheet() === null, "the next Esc closes the sheet");
});

test("for a screen reader: every chat but Main has an Actions button that opens the same menu", async () => {
  await open();
  const more = buttons(rowOf("Choose a monitor")!).find((el) =>
    el.getAttribute("aria-label")?.startsWith("More actions"),
  )!;
  assert.equal(more.getAttribute("aria-label"), "More actions for Choose a monitor");
  assert.equal(more.getAttribute("aria-haspopup"), "menu");
  assert.ok(
    !buttons(rowOf("Main")!).some((el) => el.getAttribute("aria-label")?.startsWith("More actions")),
    "Main has no menu",
  );
  await click(more);
  assert.ok(menuItem("Archive"));
});

test("the swipe actions of a shut row are skipped by Tab", async () => {
  await open();
  rowButton("Choose a monitor").focus();
  const before = focused(rowButton("Choose a monitor"));
  assert.ok(before);
  await press("Tab");
  const next = document.activeElement as HTMLElement;
  assert.ok(!next.closest(".kin-swipe-actions"), "Tab doesn't land on a hidden action");
});

test("two chats that wait on you are grouped under Needs you, with the counts", async () => {
  const threads = useApp.getState().threads;
  useApp.setState({
    threads: {
      ...threads,
      monitor: { ...threads.monitor, pendingRuntimeRequest: waiting },
      vps: { ...threads.vps, pendingRuntimeRequest: waiting },
    },
  });
  await open();
  assert.deepEqual(groupNames(sheet()!), ["Needs you2", "Pinned2"], "the header's number is the group's count");
  assert.equal(sheet()!.querySelector("h3[data-needs]")!.textContent, "Needs you2");
  assert.deepEqual(titles(sheet()!.querySelector("section[aria-label='Needs you']")!), [
    "Choose a monitor",
    "Compare VPS providers",
  ]);
});

test("a bot with only Main: the lone Main has no header and the home icon, and the invitation starts the chat", async () => {
  const threads = useApp.getState().threads;
  useApp.setState({ threads: { main: threads.main } });
  await open();
  assert.deepEqual(groupNames(sheet()!), []);
  assert.deepEqual(titles(sheet()!), ["Main"]);
  assert.match(sheet()!.textContent!, /Keep topics apart/);
  assert.ok(sheet()!.querySelector("input[type=search]"), "the search is there (frame AdBRU)");
});

test("a tap on the menu in its first moments is the lifting finger's: it picks nothing", async () => {
  await open();
  await act(async () => {
    rowButton("Choose a monitor").dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 300 }),
    );
  });
  await click(menuItem("Delete…"));
  assert.equal(document.querySelector("[data-bot-modal]"), null, "no delete dialog from a tap that came too soon");
  assert.ok(menuItem("Delete…"), "and the menu is still there");
  await act(async () => {
    await asleep(380);
  });
  await click(menuItem("Delete…"));
  assert.ok(document.querySelector("[data-bot-modal]"), "a tap after the moment counts");
});

const pressU = async (target: Element, init: object = {}) => {
  const event = new window.KeyboardEvent("keydown", { key: "u", bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "target", { value: target });
  onUnreadKey(event);
  await flush();
  return event.defaultPrevented;
};

test("U marks as unread the row with the focus, else the chat on screen; in a field it is a letter", async () => {
  const at = "2026-01-01T10:00:00.000Z";
  const read = { latestRunCompletedAt: at, lastVisitedAt: "2026-01-02T10:00:00.000Z" };
  const { threads } = useApp.getState();
  useApp.setState({
    page: null,
    selectedThreadId: "vps",
    threads: { ...threads, vps: { ...threads.vps, ...read }, monitor: { ...threads.monitor, ...read } },
  } as never);
  const focusedRow = document.createElement("div");
  focusedRow.dataset.unreadChat = "monitor";
  focusedRow.innerHTML = "<button></button>";
  const field = document.createElement("textarea");
  const editor = document.createElement("div");
  editor.setAttribute("contenteditable", "true");
  document.body.append(focusedRow, field, editor);
  dispatched.length = 0;
  for (const target of [field, editor]) assert.equal(await pressU(target), false);
  for (const init of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
    { repeat: true },
    { key: "i" },
  ])
    assert.equal(await pressU(document.body, init), false);
  const dialog = document.createElement("div");
  dialog.setAttribute("aria-modal", "true");
  document.body.append(dialog);
  assert.equal(await pressU(document.body), false, "a dialog is over the chat");
  dialog.remove();
  assert.deepEqual(dispatched, []);
  assert.equal(await pressU(focusedRow.firstElementChild!), true);
  assert.equal(await pressU(document.body), true);
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [
      ["thread.mark-unread", "monitor"],
      ["thread.mark-unread", "vps"],
    ],
  );
  for (const element of [focusedRow, field, editor]) element.remove();
});
