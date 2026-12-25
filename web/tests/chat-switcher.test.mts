// The phone's chat switcher (delivery 2, "02 · Switch chat"). On a 390 px screen a button in the chat's header opens
// a bottom sheet with the bot's chats; these tests drive it the way a person does and assert what they see: which chats
// are listed and in what order, what picking one or starting one does, and how the sheet closes and gives focus back.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { swipeDismisses, trapTarget } from "../src/lib/kinbot/sheetGestures.ts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// React act's browser fallback creates Node message ports in this bundled test; close them after the suite.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://chat-switcher.test", width: 390, height: 844 }));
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
      name: "chat-switcher-entry",
      resolveId: (id) => (id.endsWith("virtual:chat-switcher") ? "\0chat-switcher" : undefined),
      load: (id) =>
        id === "\0chat-switcher"
          ? `export { createElement, act, useRef, useState } from "react";
             export { createRoot } from "react-dom/client";
             export { ChatSwitcher } from ${JSON.stringify(`${src}components/kinbot/ChatSwitcher.tsx`)};
             export { ChatList } from ${JSON.stringify(`${src}components/kinbot/ChatList.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:chat-switcher", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "chat-switcher-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  useRef,
  useState,
  createRoot,
  ChatSwitcher,
  ChatList,
  useApp,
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

/** The chat's title and the sheet it opens: Chat.tsx's wiring, without the whole chat. */
function Harness({ bot }) {
  const [switching, setSwitching] = useState(false);
  const title = useRef(null);
  return h(
    "div",
    null,
    h("button", {
      ref: title,
      "aria-label": "Switch chat",
      "aria-expanded": switching,
      onClick: () => setSwitching(true),
    }),
    switching && h(ChatSwitcher, { bot, returnFocus: title, onClose: () => setSwitching(false) }),
  );
}

const bot = { slug: "atlas", name: "Atlas", projectId: "project-alpha", mainThreadId: "main", color: "green" };
// The chats are grouped by the local day, so the clock reads noon today: a chat from 90 minutes ago stays in
// Today at any hour the suite runs. It keeps ticking, for the code that measures time.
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
const thread = (id: string, title: string, extra = {}) => ({
  id,
  projectId: "project-alpha",
  title,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(30),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  ...extra,
});
const main = thread("main", "Atlas", { tags: [] });
const chats = {
  main,
  monitor: thread("monitor", "Choose a monitor", { updatedAt: ago(5) }),
  vps: thread("vps", "Compare VPS providers", { updatedAt: ago(90) }),
  budget: thread("budget", "Kitchen budget", { pinnedAt: ago(1000), updatedAt: ago(60 * 24 * 3) }),
};
const archivedChat = thread("old", "Gift ideas for Ana", {
  archivedAt: ago(60 * 24 * 20),
  updatedAt: ago(60 * 24 * 20),
});

let root, host, requests, createAnswer, archivedSnapshot, rpcCalls, dispatched;
beforeEach(() => {
  requests = [];
  rpcCalls = [];
  dispatched = [];
  archivedSnapshot = [];
  // The gateway makes the chat and T3 then reports the new thread, as the real pair does.
  createAnswer = (id) => {
    useApp.setState((state) => ({
      threads: { ...state.threads, [id]: thread(id, "New chat", { updatedAt: ago(0) }) },
    }));
    return Response.json({ threadId: id }, { status: 201 });
  };
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url === "/api/bots/atlas/chats" && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      return createAnswer(body.threadId);
    }
    return Response.json([]);
  };
  t3.call = async (tag) => {
    rpcCalls.push(tag);
    return tag === "orchestration.getArchivedShellSnapshot"
      ? { threads: archivedSnapshot, projects: [] }
      : { threads: [] };
  };
  t3.dispatch = async (command) => {
    dispatched.push(command);
    return { sequence: 1 };
  };
  useApp.setState({
    bots: { atlas: bot },
    threads: structuredClone(chats),
    archivedThreads: {},
    selected: "atlas",
    selectedThreadId: null,
    toast: null,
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
const render = (component = Harness) => act(async () => root.render(h(component, { bot })));
const trigger = () => host.querySelector('button[aria-label="Switch chat"]');
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll("button")];
const byText = (text: string, scope: ParentNode = document) =>
  buttons(scope).find((el) => el.textContent.includes(text));
const click = async (el) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    el.click();
    await flush();
  });
};
const open = async () => {
  await render();
  await click(trigger());
  assert.ok(sheet(), "the sheet opened");
};
const press = (key: string, options = {}) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
    );
  });
const pointer = (target: Element, type: string, clientY: number, pointerId = 1) =>
  act(async () => {
    target.dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId, button: 0, clientY }),
    );
  });
/** The chat titles in the order a list shows them (a row's first line). */
const titles = (scope: ParentNode) =>
  [...scope.querySelectorAll("li .kin-chat-title")].map((title) => title.textContent);
const groups = (scope: ParentNode) =>
  [...scope.querySelectorAll("section[aria-label] > h3")].map((el) => el.textContent);
const closed = () => sheet() === null;
/** Whether `element` has focus. Compare with a boolean: when assert.equal fails on two DOM nodes, node prints both
 * object graphs, and happy-dom's runs to gigabytes (it took a whole machine's memory). */
const focused = (element: Element | undefined) => document.activeElement === element;

test("the header button opens a sheet that lists the bot's chats, with the open chat marked", async () => {
  await render();
  assert.equal(sheet(), null, "nothing is open until the button is pressed");
  assert.equal(trigger().getAttribute("aria-expanded"), "false");
  await click(trigger());
  assert.equal(trigger().getAttribute("aria-expanded"), "true");
  const panel = sheet();
  assert.equal(panel.getAttribute("aria-modal"), "true");
  assert.match(panel.textContent, /Atlas’s chats/);
  assert.deepEqual(titles(panel), ["Main", "Kitchen budget", "Choose a monitor", "Compare VPS providers"]);
  assert.equal(byText("Main", panel).getAttribute("aria-current"), "page", "Main is the chat you are in");
  assert.equal(byText("Choose a monitor", panel).getAttribute("aria-current"), null);
  assert.ok(byText("New chat", panel), "and a way to start another");
});

test("it lists the same chats in the same order as the desktop column", async () => {
  await render(ChatList);
  const column = titles(host);
  await act(async () => root.render(h(Harness, { bot })));
  await click(trigger());
  assert.deepEqual(titles(sheet()), column);
  assert.deepEqual(column, ["Main", "Kitchen budget", "Choose a monitor", "Compare VPS providers"]);
  assert.deepEqual(groups(sheet()), ["Pinned", "Today"]);
});

test("a chat that isn't open is marked when you're in it", async () => {
  useApp.setState({ selectedThreadId: "vps" });
  await open();
  assert.equal(byText("Compare VPS providers", sheet()).getAttribute("aria-current"), "page");
  assert.equal(byText("Main", sheet()).getAttribute("aria-current"), null);
});

test("archived chats stay out of the way until Archived is opened, and open like any chat", async () => {
  archivedSnapshot = [archivedChat];
  await open();
  const archived = byText("Archived", sheet());
  assert.ok(archived, "the archived count is there");
  assert.match(archived.textContent, /1/);
  assert.equal(archived.getAttribute("aria-expanded"), "false");
  assert.equal(byText("Gift ideas for Ana", sheet()), undefined, "the archived chat isn't listed yet");
  await click(archived);
  assert.equal(archived.getAttribute("aria-expanded"), "true");
  await click(byText("Gift ideas for Ana", sheet()));
  assert.equal(useApp.getState().selectedThreadId, "old");
  assert.ok(closed());
});

test("picking a chat goes to it, closes the sheet and puts focus back on the button", async () => {
  await open();
  await click(byText("Choose a monitor", sheet()));
  assert.equal(useApp.getState().selectedThreadId, "monitor", "the chat is now the open one");
  assert.ok(closed());
  assert.ok(focused(trigger()));
});

test("picking the main chat goes back to Bot's main conversation", async () => {
  useApp.setState({ selectedThreadId: "vps" });
  await open();
  await click(byText("Main", sheet()));
  assert.equal(useApp.getState().selectedThreadId, null, "no chat is picked: the bot's own conversation");
  assert.ok(closed());
});

test("New chat makes a chat, opens it and closes the sheet", async () => {
  await open();
  await click(byText("New chat", sheet()));
  assert.equal(requests.length, 1, "one chat was asked for");
  const created = useApp.getState().selectedThreadId;
  assert.ok(created && created in useApp.getState().threads, "the new chat is the open one");
  assert.equal(requests[0].threadId, created);
  assert.ok(closed());
  assert.ok(focused(trigger()));
});

test("New chat can't be pressed twice while it is starting", async () => {
  let release;
  createAnswer = (id) =>
    new Promise((resolve) => {
      release = () => {
        useApp.setState((state) => ({ threads: { ...state.threads, [id]: thread(id, "New chat") } }));
        resolve(Response.json({ threadId: id }, { status: 201 }));
      };
    });
  await open();
  const button = byText("New chat", sheet());
  await click(button);
  assert.equal(button.disabled, true, "pressing it again does nothing while the first is on its way");
  await click(button);
  assert.equal(requests.length, 1);
  await act(async () => {
    release();
    await flush();
  });
  assert.ok(closed());
});

test("when the chat can't be made the sheet stays and says so", async () => {
  createAnswer = () => Response.json({ error: "T3 Code is not reachable." }, { status: 502 });
  await open();
  await click(byText("New chat", sheet()));
  assert.ok(sheet(), "the sheet is still open to try again");
  assert.equal(useApp.getState().selectedThreadId, null, "and no chat was opened");
  assert.match(useApp.getState().toast, /T3 Code is not reachable/);
  assert.equal(byText("New chat", sheet()).disabled, false);
});

test("a bot with no T3 project yet can't start a chat", async () => {
  await act(async () => root.render(h(Harness, { bot: { ...bot, projectId: null } })));
  await click(trigger());
  assert.equal(byText("New chat", sheet()).disabled, true);
});

test("a bot with only its main conversation is invited to start a chat, and the column keeps its one-line hint", async () => {
  useApp.setState({ threads: { main } });
  await open();
  assert.deepEqual(titles(sheet()), ["Main"]);
  assert.match(sheet().textContent, /Keep topics apart/);
  assert.match(sheet().textContent, /Start a new chat for each topic\. Atlas remembers you in all of them/);
  assert.equal(
    buttons(sheet()).filter((el) => el.textContent.includes("New chat")).length,
    1,
    "one way to start, not two",
  );
  await click(byText("New chat", sheet()));
  assert.equal(requests.length, 1);
  assert.ok(closed());
  useApp.setState({ threads: { main } });
  await render(ChatList);
  assert.match(host.textContent, /Start a new chat for each topic\. Atlas remembers you in all of them\./);
});

const typeSearch = async (value: string) => {
  const input = sheet().querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(input, "the search box");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
};

test("the sheet has a search box that narrows the chats by title, blind to case and accents", async () => {
  await open();
  assert.equal(sheet().querySelector('input[type="search"]').getAttribute("placeholder"), "Search Atlas chats");
  await typeSearch("MONITOR");
  assert.deepEqual(titles(sheet()), ["Choose a monitor"]);
  await typeSearch("");
  assert.deepEqual(titles(sheet()), ["Main", "Kitchen budget", "Choose a monitor", "Compare VPS providers"]);
});

test("a search that finds nothing says so, keeps New chat, and does not show the first-chat invite", async () => {
  await open();
  await typeSearch("kubernetes");
  assert.deepEqual(titles(sheet()), []);
  assert.match(sheet().textContent, /No chats match “kubernetes”\./);
  assert.ok(!/Keep topics apart/.test(sheet().textContent), "the invite is for a bot with one chat, not for no match");
  assert.ok(byText("New chat", sheet()), "a new chat is still one tap away");
});

test("words that match only an archived chat open the Archived part on it, and say nothing about no match", async () => {
  archivedSnapshot = [archivedChat];
  await open();
  await typeSearch("gift");
  const archived = byText("Archived", sheet());
  assert.ok(archived, "the archived part is there");
  assert.equal(archived.getAttribute("aria-expanded"), "true", "opened on the match");
  assert.ok(byText("Gift ideas for Ana", sheet()), "the match is in view");
  assert.ok(!/No chats match/.test(sheet().textContent), "something matched");
  await click(archived);
  assert.equal(archived.getAttribute("aria-expanded"), "false", "closing it is kept while the words stay");
});

test("words that match only Main show Main and no 'No chats match'", async () => {
  await open();
  await typeSearch("main");
  assert.deepEqual(titles(sheet()), ["Main"]);
  assert.ok(!/No chats match/.test(sheet().textContent));
});

test("'No chats match' is said in a status region that was there before the words, so it is announced", async () => {
  await open();
  const status = sheet().querySelector('nav [role="status"]');
  assert.ok(status, "the live region is mounted before any search");
  assert.equal(status.textContent, "");
  await typeSearch("kubernetes");
  assert.ok(sheet().querySelector('nav [role="status"]') === status, "the same region, filled");
  assert.equal(status.textContent, "No chats match “kubernetes”.");
  await typeSearch("");
  assert.equal(status.textContent, "");
});

test("a bot with only its main conversation still has the search box, and no New beside it (the invite has it)", async () => {
  useApp.setState({ threads: { main } });
  await open();
  assert.ok(sheet().querySelector('input[type="search"]'), "frame AdBRU draws the search over a lone Main");
  assert.equal(buttons(sheet().querySelector(".kin-sheet-find")).length, 0, "no New in the search row");
  assert.equal(groups(sheet()).length, 0, "and no Pinned header over a lone Main");
});

test("Esc closes the sheet and focus returns to the button", async () => {
  await open();
  await press("Escape");
  assert.ok(closed());
  assert.ok(focused(trigger()));
});

test("tapping the backdrop closes it; tapping inside the sheet doesn't", async () => {
  await open();
  await pointer(sheet(), "pointerdown", 400);
  assert.ok(sheet(), "a tap on the sheet itself leaves it open");
  await pointer(byText("Choose a monitor", sheet()), "pointerdown", 400);
  assert.ok(sheet(), "so does a tap on a chat (the click picks it)");
  await pointer(document.querySelector(".kin-sheet-backdrop"), "pointerdown", 20);
  assert.ok(closed());
  assert.equal(useApp.getState().selectedThreadId, null, "closing by the backdrop picks nothing");
});

test("swiping the sheet down closes it; a short drag springs back", async () => {
  await open();
  const head = document.querySelector(".kin-sheet-head");
  await pointer(head, "pointerdown", 300);
  await pointer(head, "pointermove", 320);
  await pointer(head, "pointerup", 320);
  assert.ok(sheet(), "20 px isn't enough to close it");
  assert.equal(sheet().style.transform, "", "and it is back where it was");
  await pointer(head, "pointerdown", 300);
  await pointer(head, "pointermove", 360);
  assert.match(sheet().style.transform, /translateY\(60px\)/, "the sheet follows the finger");
  await pointer(head, "pointermove", 460);
  await pointer(head, "pointerup", 460);
  assert.ok(closed(), "160 px down closes it");
  assert.ok(focused(trigger()));
});

test("a second finger on the heading mid-drag doesn't move the start, so a short drag still springs back", async () => {
  await open();
  const head = document.querySelector(".kin-sheet-head");
  await pointer(head, "pointerdown", 300);
  await pointer(head, "pointerdown", 200, 2);
  await pointer(head, "pointermove", 320);
  await pointer(head, "pointerup", 200, 2);
  assert.match(sheet().style.transform, /translateY\(20px\)/, "lifting the second finger doesn't end the drag");
  await pointer(head, "pointerup", 320);
  assert.ok(sheet(), "the first finger moved 20 px, not enough to close it");
});

test("a drag whose pointer capture is lost springs back and stops following", async () => {
  await open();
  const head = document.querySelector(".kin-sheet-head");
  await pointer(head, "pointerdown", 300);
  await pointer(head, "pointermove", 360);
  await pointer(head, "lostpointercapture", 360);
  assert.equal(sheet().style.transform, "", "the sheet is back in place");
  await pointer(head, "pointermove", 460);
  assert.equal(sheet().style.transform, "", "and no longer follows that pointer");
});

test("a swipe that starts on New chat doesn't drag the sheet", async () => {
  await open();
  await pointer(byText("New chat", sheet()), "pointerdown", 300);
  await pointer(byText("New chat", sheet()), "pointermove", 500);
  assert.equal(sheet().style.transform, "");
});

test("focus moves into the sheet, stays there on Tab and Shift+Tab, and comes back on close", async () => {
  await render();
  trigger().focus();
  assert.ok(focused(trigger()));
  await click(trigger());
  const panel = sheet();
  // What Tab can reach: not the sr-only "More actions" buttons, and not the swipe actions of rows that are shut.
  const controls = buttons(panel).filter((el) => el.tabIndex !== -1 && !el.closest(".kin-swipe-actions"));
  assert.ok(panel.contains(document.activeElement), "focus is inside the sheet");
  assert.ok(focused(controls[0]));
  controls.at(-1).focus();
  await press("Tab");
  assert.ok(focused(controls[0]), "Tab on the last control wraps to the first");
  await press("Tab", { shiftKey: true });
  assert.ok(focused(controls.at(-1)), "Shift+Tab on the first wraps to the last");
  trigger().focus();
  await press("Tab");
  assert.ok(panel.contains(document.activeElement), "focus that got out is pulled back in");
  await press("Escape");
  assert.ok(focused(trigger()));
});

const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
const menuItem = (label: string) =>
  [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === label);
const rightClick = (target: Element) =>
  act(async () => {
    target.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 300 }),
    );
    // The menu ignores taps for a moment after it opens (the finger that held the row is still lifting).
    await new Promise((resolve) => setTimeout(resolve, 380));
  });
const asleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a long press on a chat opens its menu without opening the chat", async () => {
  await open();
  const row = byText("Choose a monitor", sheet());
  await act(async () => {
    row.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 2,
        pointerType: "touch",
        button: 0,
        clientX: 80,
        clientY: 300,
      }),
    );
    await asleep(560);
  });
  assert.deepEqual(menuItems(), ["Rename", "Pin to top", "Copy link", "Mark as unread", "Archive", "Delete…"]);
  await click(row);
  assert.equal(useApp.getState().selectedThreadId, null, "the tap that ends a long press doesn't pick the chat");
  assert.ok(sheet(), "and the sheet stays open under its menu");
});

test("the menu's Pin to top and Archive do what the column's do", async () => {
  await open();
  await rightClick(byText("Choose a monitor", sheet()));
  await click(menuItem("Pin to top"));
  await rightClick(byText("Compare VPS providers", sheet()));
  await click(menuItem("Archive"));
  assert.deepEqual(
    dispatched.map(({ type, threadId }) => [type, threadId]),
    [
      ["thread.pin", "monitor"],
      ["thread.archive", "vps"],
    ],
  );
  assert.ok(sheet(), "the sheet stays open: you may want to tidy more than one chat");
});

test("a pinned chat offers Unpin, an archived one Reopen and Delete, and Main only its read state", async () => {
  archivedSnapshot = [archivedChat];
  await open();
  await rightClick(byText("Kitchen budget", sheet()));
  assert.deepEqual(menuItems(), ["Rename", "Unpin", "Copy link", "Mark as unread", "Archive", "Delete…"]);
  await click(menuItem("Unpin"));
  await click(byText("Archived", sheet()));
  await rightClick(byText("Gift ideas for Ana", sheet()));
  assert.deepEqual(menuItems(), ["Reopen", "Copy link", "Delete…"]);
  await click(menuItem("Delete…"));
  const confirm = document.querySelector("[data-bot-modal]");
  assert.match(confirm.textContent, /Delete “Gift ideas for Ana” forever\?/);
  await press("Escape");
  assert.equal(document.querySelector("[data-bot-modal]"), null, "Esc closes the dialog");
  assert.ok(sheet(), "and only the dialog");
  await rightClick(byText("Main", sheet()));
  assert.deepEqual(menuItems(), ["Mark as unread"], "the main conversation can't be renamed, archived or pinned away");
});

test("Rename edits the title in its row; Esc cancels it without closing the sheet", async () => {
  await open();
  await rightClick(byText("Choose a monitor", sheet()));
  await click(menuItem("Rename"));
  const input = sheet().querySelector<HTMLInputElement>('input[name="title"]');
  assert.ok(input && focused(input), "the name is in an input with focus");
  assert.equal(input.value, "Choose a monitor");
  await press("Escape");
  assert.ok(sheet(), "Esc stops the rename and leaves the sheet open");
  assert.ok(!sheet().querySelector('input[name="title"]'), "the name field is gone");
  assert.deepEqual(dispatched, []);
  await rightClick(byText("Choose a monitor", sheet()));
  await click(menuItem("Rename"));
  const again = sheet().querySelector<HTMLInputElement>('input[name="title"]');
  again.value = "Pick a monitor";
  await act(async () => {
    again.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  assert.deepEqual(
    dispatched.map(({ type, threadId, title }) => [type, threadId, title]),
    [["thread.metadata.update", "monitor", "Pick a monitor"]],
  );
});

test("with a menu open, Esc and a tap on the backdrop close only the menu", async () => {
  await open();
  await rightClick(byText("Choose a monitor", sheet()));
  assert.ok(document.querySelector('[role="menu"]'));
  await press("Escape");
  assert.equal(document.querySelector('[role="menu"]'), null, "Esc closes the menu");
  assert.ok(sheet(), "not the sheet");
  await rightClick(byText("Choose a monitor", sheet()));
  await pointer(document.querySelector(".kin-sheet-backdrop"), "pointerdown", 20);
  assert.ok(sheet(), "a tap beside the menu leaves the sheet where it is");
  await act(async () => {
    window.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
  });
  assert.equal(document.querySelector('[role="menu"]'), null);
  await press("Escape");
  assert.ok(closed(), "with nothing else open, Esc closes the sheet");
});

test("swipeDismisses: far enough, or a quick flick, closes; a slow short drag doesn't", () => {
  assert.equal(swipeDismisses(96, 2000), true);
  assert.equal(swipeDismisses(60, 2000), false);
  assert.equal(swipeDismisses(50, 60), true, "a quick flick");
  assert.equal(swipeDismisses(20, 10), false, "too small to be intended");
  assert.equal(swipeDismisses(-200, 100), false, "upwards never closes");
});

test("trapTarget wraps Tab at both ends and pulls stray focus back in", () => {
  const items = ["a", "b", "c"];
  assert.equal(trapTarget(items, "c", false, "box"), "a");
  assert.equal(trapTarget(items, "a", true, "box"), "c");
  assert.equal(trapTarget(items, "b", false, "box"), null, "in the middle the browser decides");
  assert.equal(trapTarget(items, null, false, "box"), "a");
  assert.equal(trapTarget(items, null, true, "box"), "c");
  assert.equal(trapTarget(items, "box", false, "box"), "a", "the container itself counts as outside");
  assert.equal(trapTarget([], null, false, "box"), "box", "nothing focusable: keep focus on the sheet");
});

test("the sheet animates only when motion is welcome, and keeps clear of the screen's edges", () => {
  const withoutMotionRule = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g, "");
  const sheetCss = withoutMotionRule.slice(withoutMotionRule.indexOf(".kin-sheet-backdrop {"));
  assert.doesNotMatch(sheetCss, /animation:|transition:/, "every sheet animation sits behind no-preference");
  assert.match(css, /prefers-reduced-motion: no-preference\) \{\s*\.kin-sheet-backdrop \{\s*animation/);
  assert.match(css, /padding-bottom: max\(16px, env\(safe-area-inset-bottom\)\)/, "the home indicator");
  assert.match(css, /var\(--screen-h\) - max\(44px, env\(safe-area-inset-top\)\)/, "the status bar");
  assert.match(css, /\.kin-sheet \.kin-chat-item \{\s*min-height: 62px/, "rows are taller than the 44 px touch target");
  assert.match(
    css,
    /no-preference\) \{[^@]*\.kin-sheet-search \{\s*transition:\s*border-color 140ms[^;]*,\s*box-shadow 140ms/,
    "the search box eases into its focus ring",
  );
  assert.match(css, /\.kin-sheet-search:focus-within \{\s*box-shadow:/);
});
