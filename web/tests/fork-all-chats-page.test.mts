// fork: the All chats page (delivery 5). Driven the way a person does on a phone-width screen (no preview panel): which
// chats are listed, how the filters and the search change them, what several selected chats can be told to do, and what
// a failing source does to the rest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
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
const window = domWindow(new Window({ url: "http://all-chats.test", width: 390, height: 844 }));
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
      name: "fork-all-chats-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-all-chats") ? "\0fork-all-chats" : undefined),
      load: (id) =>
        id === "\0fork-all-chats"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { AllChatsPage } from ${JSON.stringify(`${src}components/fork/AllChats.tsx`)};
             export { SearchDialog } from ${JSON.stringify(`${src}components/SearchDialog.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { shortcutLabel } from ${JSON.stringify(`${src}lib/fork/searchActions.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-all-chats", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "fork-all-chats-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  AllChatsPage,
  SearchDialog,
  useApp,
  t3,
  shortcutLabel,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const botOf = (slug: string, name: string) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  workspaceRoot: `/bots/${slug}`,
});
const thread = (id: string, projectId: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId,
  title,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(30),
  latestVisibleMessage: {
    id: `${id}-m`,
    role: "assistant",
    text: `last words of ${title}`,
    updatedAt: (extra.updatedAt as string) ?? ago(30),
  },
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  status: "idle",
  ...extra,
});
const world = () => ({
  "atlas-main": thread("atlas-main", "p-atlas", "Atlas", { tags: [], updatedAt: ago(200) }),
  monitor: thread("monitor", "p-atlas", "Choose a monitor", { updatedAt: ago(5) }),
  prod: thread("prod", "p-atlas", "Production server", { updatedAt: ago(90) }),
  "dev-main": thread("dev-main", "p-dev", "Dev", { tags: [], updatedAt: ago(300) }),
  login: thread("login", "p-dev", "Login refactor", { updatedAt: ago(60 * 24 * 3) }),
  routine: thread("routine", "p-atlas", "Daily digest", { tags: [] }),
  old: thread("old", "p-dev", "Black Friday traffic prep", {
    archivedAt: ago(60 * 24 * 19),
    updatedAt: ago(60 * 24 * 20),
  }),
});

let root, host, db, dispatched, reopened, searchAnswer, failFiles;
beforeEach(() => {
  db = world();
  dispatched = [];
  reopened = [];
  failFiles = null;
  searchAnswer = { matches: [] };
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    const reopen = /\/chats\/([^/]+)\/reopen$/.exec(String(url));
    if (reopen && init.method === "POST") {
      reopened.push(reopen[1]);
      db[reopen[1]] = { ...db[reopen[1]], archivedAt: null, updatedAt: ago(0) };
      return Response.json({ ok: true });
    }
    return Response.json([]);
  };
  t3.call = async (tag, payload) => {
    if (tag === "orchestration.getArchivedShellSnapshot")
      return { threads: Object.values(db).filter((t: { archivedAt: string | null }) => t.archivedAt), projects: [] };
    if (tag === "orchestration.getThreadProjection") return { thread: db[payload.threadId] };
    if (tag === "orchestration.searchThreads") return searchAnswer;
    if (tag === "projects.searchEntries") {
      if (failFiles === payload.cwd) throw new Error("T3 timed out");
      return { entries: [], truncated: false };
    }
    if (tag === "projects.searchContents") {
      if (failFiles === payload.cwd) throw new Error("T3 timed out");
      return { matches: [], truncated: false };
    }
    return {};
  };
  t3.dispatch = async (command) => {
    dispatched.push(command);
    if (command.type === "thread.archive") db[command.threadId] = { ...db[command.threadId], archivedAt: ago(0) };
    if (command.type === "thread.delete") delete db[command.threadId];
    useApp.setState({
      threads: Object.fromEntries(
        Object.entries(db).filter(([, t]: [string, { archivedAt: string | null }]) => !t.archivedAt),
      ),
    });
    return { sequence: 1 };
  };
  useApp.setState({
    bots: { atlas: botOf("atlas", "Atlas"), dev: botOf("dev", "Dev") },
    threads: Object.fromEntries(
      Object.entries(db).filter(([, t]: [string, { archivedAt: string | null }]) => !t.archivedAt),
    ),
    archivedThreads: {},
    selected: null,
    selectedThreadId: null,
    page: "chats",
    toast: null,
    offline: false,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async (ms = 0) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const render = () =>
  act(async () => {
    root.render(h(AllChatsPage, { narrow: true, onBack: () => {} }));
    await flush();
  });
const page = () => host.querySelector('section[aria-label="All chats"]') as HTMLElement;
const rowEls = () => [...page().querySelectorAll<HTMLElement>("[data-chat-row]")];
/** The chats shown, "title (bot)" in order. */
const shown = () => rowEls().map((row) => row.querySelector("[data-row]").getAttribute("aria-label"));
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll("button")];
const byText = (text: string, scope: ParentNode = document) =>
  buttons(scope).find((el) => el.textContent.trim() === text);
const click = async (el: Element | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const chooseFilter = async (name: string, value: string) => {
  await click(buttons(page()).find((el) => el.getAttribute("aria-label")?.startsWith(`${name}:`)));
  await click([...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === value));
};
const typeSearch = async (text: string) => typeInto(page().querySelector<HTMLInputElement>("input"), text);
const typeInto = async (input: HTMLInputElement, text: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle(350);
};
const pickRows = async (...titles: string[]) => {
  for (const title of titles) await click(page().querySelector(`[role=checkbox][aria-label="Select ${title}"]`));
};
const toolbar = () => document.querySelector('[role="toolbar"]');
const toastText = () => useApp.getState().toast;

test("every bot's main conversation and chats are listed, newest first, without routines", async () => {
  await render();
  assert.deepEqual(shown(), [
    "Choose a monitor, Atlas",
    "Production server, Atlas",
    "Main, Atlas",
    "Main, Dev",
    "Login refactor, Dev",
  ]);
  assert.match(page().textContent, /5 chats across 2 bots · 1 archived/);
  assert.ok(![...page().querySelectorAll("section h2")].some((el) => /Daily digest/.test(el.textContent)));
  assert.ok(!page().textContent.includes("Daily digest"), "a routine is not a chat");
  assert.ok(!page().textContent.includes("Black Friday"), "archived chats wait behind the State filter");
});

const badgeOf = (title: string) =>
  rowEls()
    .find((row) => row.querySelector("[data-row]")?.getAttribute("aria-label")?.startsWith(`${title},`))
    ?.querySelector(".kin-face-badge")
    ?.getAttribute("data-kind") ?? null;
test("a chat's face wears the badge of its state: the hand, the dots, the cross, and none when it is quiet", async () => {
  db = {
    ...db,
    monitor: { ...db.monitor, status: "running", activityRunStatus: "running" },
    prod: { ...db.prod, pendingRuntimeRequest: { kind: "command_approval" } },
    login: { ...db.login, status: "failed" },
  };
  useApp.setState({ threads: db });
  await render();
  assert.equal(badgeOf("Choose a monitor"), "working");
  assert.equal(badgeOf("Production server"), "waiting");
  assert.equal(badgeOf("Login refactor"), "failed");
  assert.equal(badgeOf("Main"), null, "a quiet chat wears none");
});

test("the State and Bot filters show archived chats and one bot's chats", async () => {
  await render();
  await chooseFilter("State", "Archived");
  assert.deepEqual(shown(), ["Black Friday traffic prep, Dev"]);
  assert.ok(page().textContent.includes("Archived · "), "archived chats group by month");
  await chooseFilter("State", "All");
  await chooseFilter("Bot", "Atlas");
  assert.deepEqual(shown(), ["Choose a monitor, Atlas", "Production server, Atlas", "Main, Atlas"]);
});

test("a search looks in archived chats too (State switches to All), lights up the words and counts the matches", async () => {
  searchAnswer = {
    matches: [
      {
        threadId: "prod",
        projectId: "p-atlas",
        messageId: "m1",
        snippet: "Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections.",
      },
      { threadId: "prod", projectId: "p-atlas", messageId: "m2", snippet: "database.yml pool: 5" },
      { threadId: "old", projectId: "p-dev", messageId: "m3", snippet: "Raised the Postgres pool to 20." },
      { threadId: "routine", projectId: "p-atlas", messageId: "m4", snippet: "the pool is healthy" },
    ],
  };
  await render();
  await typeSearch("postgres pool");
  assert.deepEqual(
    shown(),
    ["Production server, Atlas", "Black Friday traffic prep, Dev"],
    "only chats, archived included",
  );
  assert.equal(
    [...page().querySelectorAll("mark")].map((m) => m.textContent).join("|"),
    "Postgres pool|pool|Postgres pool",
    "the match is lit",
  );
  assert.ok(page().textContent.includes("2 matches"));
  assert.match(page().textContent, /3 results in 2 chats · archived included/);
  assert.match(page().textContent, /State\s*All/, "the State filter says All while searching");
  assert.ok(page().querySelector("[data-state='archived']"), "the archived result wears its chip");
  assert.ok(page().querySelector("svg.lucide-message-square"), "each match line has the message icon");
  await chooseFilter("State", "Open");
  assert.deepEqual(shown(), ["Production server, Atlas"], "picking Open while searching keeps archived out");
  assert.match(page().textContent, /2 results in 1 chat · archived not searched/);
});

test("a search with no chat says where it looked", async () => {
  await render();
  await typeSearch("kubernetes");
  assert.deepEqual(shown(), []);
  assert.match(page().textContent, /No chats match “kubernetes”/);
  assert.ok(!page().textContent.includes("in Open"), "archived chats were searched too");
  await chooseFilter("State", "Open");
  assert.match(page().textContent, /No chats match “kubernetes” in Open/);
  assert.ok(page().textContent.includes("Archived chats weren't searched."));
  await click(byText("Search archived too", page()));
  assert.ok(!page().textContent.includes("in Open"));
});

test("a bot whose files can't be searched is named, with a way to retry, and the rest still shows", async () => {
  failFiles = "/bots/dev";
  searchAnswer = { matches: [{ threadId: "prod", projectId: "p-atlas", messageId: "m1", snippet: "the pool" }] };
  await render();
  await typeSearch("pool");
  assert.deepEqual(shown(), ["Production server, Atlas"]);
  const alert = page().querySelector('[role="alert"]');
  assert.match(alert.textContent, /Couldn't search Dev's files · T3 timed out · other bots loaded/);
  assert.ok(byText("Retry", alert));
});

test("selecting chats opens a bar; archiving archives them all and Undo brings them back", async () => {
  await render();
  await click(byText("Select", page()));
  await pickRows("Choose a monitor", "Production server");
  assert.match(toolbar().textContent, /2 selected/);
  assert.ok(
    byText("Archive", toolbar()) && !byText("Reopen", toolbar()) && !byText("Delete forever", toolbar()),
    "open chats can be archived, not deleted",
  );
  await click(buttons(toolbar()).find((el) => el.textContent.trim().startsWith("Archive")));
  assert.deepEqual(
    dispatched
      .filter((c) => c.type === "thread.archive")
      .map((c) => c.threadId)
      .toSorted(),
    ["monitor", "prod"],
  );
  assert.deepEqual(shown(), ["Main, Atlas", "Main, Dev", "Login refactor, Dev"]);
  assert.equal(toolbar(), null, "the bar goes with the selection");
  assert.match(toastText(), /Archived 2 chats/);
  const undo = useApp.getState().toastLink;
  assert.equal(undo.label, "Undo");
  await act(async () => {
    undo.open();
    await flush();
  });
  assert.deepEqual(reopened.toSorted(), ["monitor", "prod"], "undo reopens through the gateway");
  assert.ok(shown().includes("Choose a monitor, Atlas") && shown().includes("Production server, Atlas"));
});

test("main conversations can't be archived from the bar, and archived chats are deleted only after a confirmation", async () => {
  await render();
  await click(byText("Select", page()));
  await pickRows("Main");
  assert.ok(!byText("Archive", toolbar()), "nothing to archive in a main conversation");
  await click(page().querySelector('button[aria-label="Clear selection"]') ?? byText("Clear selection", document));
  await chooseFilter("State", "Archived");
  await click(byText("Select", page()));
  await pickRows("Black Friday traffic prep");
  assert.ok(byText("Reopen", toolbar()));
  await click(byText("Delete forever", toolbar()));
  const confirm = document.querySelector("[data-bot-modal]");
  assert.match(confirm.textContent, /Delete “Black Friday traffic prep” forever\?/);
  // Frame I6YFw: a red-tinted trash tile and the question in the body, no title row with a ×.
  assert.ok(confirm.querySelector(".bg-danger-bg svg.lucide-trash-2"), "the red trash tile");
  assert.equal(confirm.querySelector("h2")?.textContent, "Delete “Black Friday traffic prep” forever?");
  assert.equal(
    dispatched.some((c) => c.type === "thread.delete"),
    false,
    "nothing is deleted before the confirmation",
  );
  await click(byText("Delete forever", confirm));
  assert.deepEqual(
    dispatched.filter((c) => c.type === "thread.delete").map((c) => c.threadId),
    ["old"],
  );
  assert.deepEqual(shown(), []);
});

test("selected rows are a neutral grey, not tinted with the bot's colour (frame MmbSe)", async () => {
  await render();
  await click(byText("Select", page()));
  await pickRows("Choose a monitor");
  const row = page().querySelector('[data-chat-row] [role=checkbox][aria-checked="true"]').closest("[data-chat-row]");
  assert.ok(row.className.includes("bg-active"), row.className);
  assert.ok(!row.className.includes("--bot-bg"), "no bot tint");
});

test("offline, the page says so and Archive and Delete are off", async () => {
  useApp.setState({ offline: true });
  await render();
  assert.match(page().textContent, /Offline · showing chats from/);
  await click(byText("Select", page()));
  await pickRows("Choose a monitor");
  assert.ok(byText("Archive", toolbar()).disabled, "Archive is disabled");
});

test("the first time, when every bot has only its main conversation, the page invites a first chat", async () => {
  db = { "atlas-main": db["atlas-main"], "dev-main": db["dev-main"] };
  useApp.setState({ threads: db });
  await render();
  assert.match(page().textContent, /2 bots, one chat each/);
  assert.ok(byText("New chat", page()));
});

test("⌘K keeps a hit in a routine out of Chats: it comes after the chats, under Messages", async () => {
  searchAnswer = {
    matches: [
      { threadId: "routine", projectId: "p-atlas", messageId: "m4", snippet: "the pool is healthy" },
      { threadId: "prod", projectId: "p-atlas", messageId: "m1", snippet: "database.yml pool: 5" },
    ],
  };
  useApp.setState({ searchSession: { query: "", filter: "All", index: 0, scrollTop: 0 }, dialog: "search" });
  await act(async () => root.render(h(SearchDialog)));
  await typeInto(document.querySelector<HTMLInputElement>(".search-dialog input"), "pool");
  const dialog = document.querySelector<HTMLElement>(".search-dialog");
  const results = [...dialog.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.textContent);
  assert.match(results[0], /Production server/, "the chat comes first");
  assert.match(results[1], /Daily digest/, "the routine's message after it");
  const text = dialog.textContent;
  assert.ok(
    text.lastIndexOf("Messages") > text.indexOf("Production server"),
    "under its own Messages heading, past the filter chip",
  );
  useApp.setState({ dialog: null });
});

test("⌘K groups its results, shows a chat once with its match count and lights up the words", async () => {
  searchAnswer = {
    matches: [
      {
        threadId: "prod",
        projectId: "p-atlas",
        messageId: "m1",
        snippet: "Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections.",
      },
      { threadId: "prod", projectId: "p-atlas", messageId: "m2", snippet: "database.yml pool: 5" },
      { threadId: "old", projectId: "p-dev", messageId: "m3", snippet: "Raised the Postgres pool to 20." },
    ],
  };
  useApp.setState({ searchSession: { query: "", filter: "All", index: 0, scrollTop: 0 }, dialog: "search" });
  await act(async () => root.render(h(SearchDialog)));
  await typeInto(document.querySelector<HTMLInputElement>(".search-dialog input"), "pool");
  const dialog = document.querySelector<HTMLElement>(".search-dialog");
  const results = [...dialog.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.textContent);
  assert.equal(results.length, 2, "one result per chat, not one per message");
  assert.match(results[0], /Production server.*Atlas.*Postgres pool.*2 matches/);
  assert.match(results[1], /Black Friday traffic prep.*Dev.*archived · 1 match/);
  assert.ok(
    [...dialog.querySelectorAll("mark")].some((m) => m.textContent === "pool"),
    "the word is lit",
  );
  assert.ok(dialog.textContent.includes("Chats"), "under a Chats heading");
  assert.ok(
    dialog.textContent.includes("move") && dialog.textContent.includes("Searching 2 bots"),
    "with the keys and what is searched",
  );
  useApp.setState({ dialog: null });
});

test("⌘K with nothing found says what was asked and searched, and offers to clear it", async () => {
  searchAnswer = { matches: [] };
  const dialog = await openSearch("zzzqq");
  assert.equal(options(dialog).length, 0);
  assert.ok(dialog.textContent!.includes("Nothing matches “zzzqq”"), "the words asked");
  assert.ok(dialog.textContent!.includes("Searched chat titles and messages, files, bots, rooms, routines and apps."));
  const clear = [...dialog.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent === "Clear search")!;
  assert.ok(clear, "Clear search");
  assert.ok(
    ![...dialog.querySelectorAll("button")].some((el) => el.textContent === "Search everything"),
    "not narrowed",
  );
  await act(async () => clear.click());
  assert.equal(document.querySelector<HTMLInputElement>(".search-dialog input")!.value, "", "the words are gone");
  useApp.setState({ dialog: null });
});

test("⌘K narrowed to one kind says so when empty, and Search everything widens it", async () => {
  searchAnswer = { matches: [] };
  const dialog = await openSearch("zzzqq");
  const chip = [...dialog.querySelectorAll<HTMLElement>('[role="group"] button')].find(
    (el) => el.textContent === "Rooms",
  )!;
  await act(async () => chip.click());
  assert.ok(dialog.textContent!.includes("Only rooms were searched."));
  const widen = [...dialog.querySelectorAll<HTMLElement>("button")].find(
    (el) => el.textContent === "Search everything",
  )!;
  assert.ok(widen, "Search everything");
  await act(async () => widen.click());
  const all = [...dialog.querySelectorAll('[role="group"] button')].find((el) => el.textContent === "All")!;
  assert.equal(all.getAttribute("aria-pressed"), "true");
  useApp.setState({ dialog: null });
});

test("⌘K's empty state sits outside the results listbox, and ↓ from the field reaches its buttons, ↑ goes back", async () => {
  searchAnswer = { matches: [] };
  const dialog = await openSearch("zzzqq");
  const listbox = dialog.querySelector('[role="listbox"]')!;
  assert.ok(!listbox.querySelector("button"), "a listbox holds options, not buttons");
  const clear = [...dialog.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent === "Clear search")!;
  assert.ok(clear && !clear.closest('[role="listbox"]'), "Clear search is outside it");
  const input = dialog.querySelector<HTMLInputElement>("input")!;
  input.focus();
  const down = await key(input, "ArrowDown");
  assert.ok(down.defaultPrevented);
  assert.ok(document.activeElement === clear, "↓ goes to Clear search");
  await key(clear, "ArrowUp");
  assert.ok(document.activeElement === input, "↑ goes back to the words");
  useApp.setState({ dialog: null });
});

// ---- Round 6b: ⌘K to its frame (07 · Search) ----

const openSearch = async (query = "") => {
  useApp.setState({ searchSession: { query: "", filter: "All", index: 0, scrollTop: 0 }, dialog: "search" });
  await act(async () => root.render(h(SearchDialog)));
  if (query) await typeInto(document.querySelector<HTMLInputElement>(".search-dialog input"), query);
  return document.querySelector<HTMLElement>(".search-dialog")!;
};
const options = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('[role="option"]')];
const key = async (input: Element, name: string, init: Record<string, unknown> = {}) => {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    input.dispatchEvent(event);
  });
  return event;
};
const pressedFilter = (dialog: HTMLElement) => dialog.querySelector(".search-filters [aria-pressed=true]")!.textContent;

test("⌘K shows one line per result, with the ↵ key on the lit row only", async () => {
  searchAnswer = {
    matches: [
      { threadId: "prod", projectId: "p-atlas", messageId: "m1", snippet: "Postgres pool from 20 to 5" },
      { threadId: "old", projectId: "p-dev", messageId: "m3", snippet: "Raised the Postgres pool to 20." },
    ],
  };
  const dialog = await openSearch("pool");
  const [first, second] = options(dialog);
  const line = first.querySelector<HTMLElement>("span:nth-of-type(1)")!;
  assert.ok(first.classList.contains("kin-search-row"), "a result is one row");
  assert.match(
    first.textContent!,
    /Production server.*Atlas.*“.*pool.*”.*1 match/s,
    "title, bot, excerpt and count together",
  );
  assert.ok(first.querySelector(".kin-enter-hint"), "the lit row carries the key that opens it");
  assert.ok(!second.querySelector(".kin-enter-hint"), "no other row does");
  assert.ok(line, "the row's text sits in one line block");
  await act(async () => second.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true })));
  await act(async () => second.dispatchEvent(new window.MouseEvent("mouseenter", { bubbles: false })));
  assert.ok(options(dialog)[1].querySelector(".kin-enter-hint"), "the hint follows the lit row");
  assert.ok(!options(dialog)[0].querySelector(".kin-enter-hint"));
  useApp.setState({ dialog: null });
});

test("⌘K lists its Actions with the shortcuts the app really binds, and a key the app lacks is not shown", async () => {
  useApp.setState({ selected: "atlas" });
  const dialog = await openSearch();
  assert.ok(dialog.textContent!.includes("Actions"), "an Actions group, even before a query");
  const action = (title: string) => options(dialog).find((el) => el.textContent!.includes(title))!;
  assert.ok(action("New chat with Atlas"), "New chat starts in the bot that is open");
  assert.ok(
    !action("New chat with Atlas").querySelector("kbd:not(.kin-enter-hint)"),
    "no key is bound to it, so no chip",
  );
  const mac = /mac/i.test(navigator.platform);
  const newBotKey = action("Create New Bot").querySelector("kbd:not(.kin-enter-hint)");
  if (mac) assert.equal(newBotKey?.textContent, "⌘N");
  else assert.ok(!newBotKey, "Ctrl N belongs to the browser off a Mac, so no chip promises it");
  assert.match(action("Open Settings").querySelector("kbd")!.textContent!, /^(⌘,|Ctrl ,)$/);
  const permissions = action("Permissions");
  assert.match(permissions.textContent!, /Permissions\s*Settings/);
  assert.ok(!/\bG P\b/.test(dialog.textContent!), "no invented G P shortcut");
  await click(permissions);
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().settingsSection, "permissions");
  useApp.setState({ dialog: null });
});

test("a shortcut chip says only what the app receives: Ctrl N off a Mac only in an installed app", () => {
  assert.equal(shortcutLabel("N", { platform: "MacIntel", installed: false }), "⌘N");
  assert.equal(
    shortcutLabel("N", { platform: "Linux x86_64", installed: false }),
    null,
    "a browser tab opens a window",
  );
  assert.equal(shortcutLabel("N", { platform: "Win32", installed: false }), null);
  assert.equal(shortcutLabel("N", { platform: "Linux x86_64", installed: true }), "Ctrl N", "an installed app gets it");
  assert.equal(shortcutLabel(",", { platform: "Linux x86_64", installed: false }), "Ctrl ,");
  assert.equal(shortcutLabel(",", { platform: "MacIntel", installed: false }), "⌘,");
});

test("⌘K's Actions narrow with the query", async () => {
  useApp.setState({ selected: "atlas" });
  const dialog = await openSearch("settings");
  const titles = options(dialog).map((el) => el.textContent!);
  assert.ok(titles.some((text) => text.includes("Open Settings")));
  assert.ok(titles.some((text) => text.includes("Permissions")));
  assert.ok(!titles.some((text) => text.includes("Create New Bot")), "only what matches");
  useApp.setState({ dialog: null });
});

test("⌘K opens quiet: nothing is said about the filter until it moves", async () => {
  const dialog = await openSearch("pool");
  assert.equal(dialog.querySelector(".search-field [role=status]")!.textContent, "");
  useApp.setState({ dialog: null });
});

test("Tab steps through the filters from the input, Shift+Tab goes back, and focus stays where it was", async () => {
  const dialog = await openSearch("pool");
  const input = dialog.querySelector<HTMLInputElement>("input")!;
  await act(async () => input.focus());
  assert.equal(pressedFilter(dialog), "All");
  const forward = await key(input, "Tab");
  assert.ok(forward.defaultPrevented, "Tab doesn't leave the input");
  assert.equal(pressedFilter(dialog), "Messages");
  await key(input, "Tab");
  assert.equal(pressedFilter(dialog), "Bots");
  await key(input, "Tab", { shiftKey: true });
  assert.equal(pressedFilter(dialog), "Messages");
  await key(input, "Tab", { shiftKey: true });
  await key(input, "Tab", { shiftKey: true });
  assert.equal(pressedFilter(dialog), "Apps", "backwards from All wraps to the last");
  const status = () => dialog.querySelector(".search-field [role=status]")!.textContent;
  assert.equal(status(), "Showing Apps");
  await key(input, "Tab");
  assert.equal(pressedFilter(dialog), "All");
  assert.equal(status(), "Showing All", "coming back to All is said too");
  assert.ok(document.activeElement === input, "the typing stays in the input");
  await click(buttons(dialog).find((el) => el.textContent === "Files"));
  assert.equal(pressedFilter(dialog), "Files", "the chips still work for the mouse");
  useApp.setState({ dialog: null });
});

test("⌘K's footer names the keys it has: move, open, Tab filter, Esc; and an Esc chip sits at the input", async () => {
  const dialog = await openSearch();
  const foot = dialog.querySelector(".search-foot")!.textContent!.replace(/\s+/g, " ");
  assert.match(foot, /↑↓ move/);
  assert.match(foot, /↵ open/);
  assert.match(foot, /Tab filter/);
  assert.match(foot, /Esc close/);
  assert.ok(!/new tab/i.test(foot), "there is no open-in-new-tab action, so no hint for it");
  assert.equal(dialog.querySelector(".search-field .kin-esc-chip")!.textContent, "Esc");
  useApp.setState({ dialog: null });
});

test("⌘K sits on a blurred, dimmed backdrop and arrives with the dialog entrance", async () => {
  await openSearch();
  const backdrop = document.querySelector(".bot-modal-backdrop")!;
  assert.ok(backdrop.classList.contains("kin-search-backdrop"), "the stylesheet blurs and dims this one");
  assert.ok(backdrop.querySelector(".search-dialog.pop-in"), "and the panel carries the pop-in entrance");
  useApp.setState({ dialog: null });
});

test("a room member's framed message shows only the person's words in ⌘K, never the room frame", async () => {
  const frame =
    "[Room \"#infra\" · with Beta] You are Alpha, in a room with the user and Beta. This is a shared conversation. The user's message: Compare the pool sizes It's your turn, Alpha.";
  searchAnswer = {
    matches: [{ threadId: "prod", projectId: "p-atlas", messageId: "m1", source: "user", snippet: frame }],
  };
  useApp.setState({
    rooms: { room: { id: "room", name: "infra", description: "", members: [], threadIds: ["prod"] } },
  });
  const dialog = await openSearch("pool");
  const row = options(dialog).find((el) => el.textContent!.includes("Production server"))!;
  assert.ok(row, "the chat is found");
  assert.ok(!/\[Room|You are Alpha|shared conversation/.test(row.textContent!), "no frame in the snippet");
  assert.match(row.textContent!, /Compare the pool sizes/);
  useApp.setState({ dialog: null, rooms: {} });
});

// ---- round 6a: the wide page (frames w5OeK, MmbSe): no row lit until picked, chips with icons, hover actions ----
const renderWide = () =>
  act(async () => {
    root.render(h(AllChatsPage, { narrow: false, onBack: () => {} }));
    await flush();
  });
const press = (name: string) =>
  act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    await flush();
  });
const rowOf = (title: string) =>
  rowEls().find((row) => row.querySelector("[data-row]")?.getAttribute("aria-label")?.startsWith(`${title},`))!;
const withState = (id: string, patch: Record<string, unknown>) => {
  db[id] = { ...db[id], ...patch };
  useApp.setState({
    threads: Object.fromEntries(
      Object.entries(db).filter(([, t]: [string, { archivedAt: string | null }]) => !t.archivedAt),
    ),
  });
};

test("on a wide screen no row is lit and no preview is open until the person picks a chat", async () => {
  await renderWide();
  assert.equal(page().querySelectorAll('[data-row][aria-current="true"]').length, 0, "nothing is picked");
  assert.equal(page().querySelectorAll("aside").length, 0, "so there is no preview to show");
  await press("j");
  const picked = page().querySelectorAll('[data-row][aria-current="true"]');
  assert.equal(picked.length, 1, "J picks the first chat");
  assert.equal(picked[0].getAttribute("aria-label"), "Choose a monitor, Atlas");
  const preview = page().querySelector("aside")!;
  assert.ok(preview, "and opens its preview");
  assert.ok(preview.querySelector("header .kin-face"), "with the bot's face in the header");
  assert.match(preview.querySelector("header")!.textContent!, /Choose a monitor\s*Atlas/);
});

test("a state chip has an icon and a tint, sits before the time, and a new state is a new chip", async () => {
  withState("prod", { pendingRuntimeRequest: { id: "r1", kind: "command", blocking: true } });
  withState("login", { status: "failed" });
  withState("monitor", { activityRunStatus: "running", status: "running" });
  await renderWide();
  const chip = (title: string) => rowOf(title).querySelector<HTMLElement>(".kin-state-chip");
  assert.equal(chip("Production server")?.getAttribute("data-state"), "approval");
  assert.ok(chip("Production server")!.className.includes("bg-warn-bg"), "amber");
  assert.ok(chip("Production server")!.querySelector("svg"), "with the hand");
  assert.equal(chip("Login refactor")?.getAttribute("data-state"), "failed");
  assert.ok(chip("Login refactor")!.className.includes("bg-danger-bg"), "red");
  assert.ok(chip("Login refactor")!.querySelector("svg"), "with the warning");
  assert.equal(chip("Choose a monitor")?.getAttribute("data-state"), "running");
  assert.ok(chip("Choose a monitor")!.className.includes("bg-success-bg"), "green");
  assert.ok(chip("Choose a monitor")!.querySelector(".kin-live-dot"), "with the live dot");
  const order = [...rowOf("Production server").querySelectorAll(".kin-state-chip, .kin-row-time")].map((el) =>
    el.classList.contains("kin-state-chip") ? "chip" : "time",
  );
  assert.deepEqual(order, ["chip", "time"], "the chip is next to its time");
  const before = chip("Production server");
  before!.setAttribute("data-was", "1");
  withState("prod", { pendingRuntimeRequest: null, status: "failed" });
  await renderWide();
  assert.equal(chip("Production server")?.getAttribute("data-state"), "failed");
  assert.ok(!chip("Production server")!.hasAttribute("data-was"), "a changed state is a new chip, so it pops in");
});

test("a row's hover buttons rename, pin and archive; the main conversation has none; a phone has none", async () => {
  await renderWide();
  const actions = (title: string) =>
    [...rowOf(title).querySelectorAll<HTMLElement>(".kin-row-actions button")].map((el) =>
      el.getAttribute("aria-label"),
    );
  assert.deepEqual(actions("Production server"), [
    "Rename: Production server",
    "Pin to top: Production server",
    "Archive: Production server",
  ]);
  assert.deepEqual(actions("Main"), [], "the main conversation can't be renamed, pinned or archived");
  await click(rowOf("Production server").querySelector('button[aria-label="Archive: Production server"]')!);
  assert.deepEqual(
    dispatched.filter((command) => command.type === "thread.archive").map((command) => command.threadId),
    ["prod"],
  );
  await click(rowOf("Login refactor").querySelector('button[aria-label^="Rename"]')!);
  assert.ok(page().querySelector('input[aria-label="Chat name"]'), "Rename opens the name field in the row");
  await act(async () => root.render(h(AllChatsPage, { narrow: true, onBack: () => {} })));
  assert.equal(page().querySelectorAll(".kin-row-actions").length, 0, "no hover on a phone");
});

test("only a row with buttons gives its time up on hover: the main chat, Select mode and a phone keep it", async () => {
  const css = readFileSync(fileURLToPath(new URL("../src/fork-lists.css", import.meta.url)), "utf8");
  assert.ok(!/\.kin-all-row:hover \.kin-row-time/.test(css), "no rule hides every row's time on hover");
  assert.ok(
    css.includes(".kin-all-row:has(.kin-row-actions):hover .kin-row-time"),
    "only a row whose buttons are there",
  );
  await renderWide();
  assert.ok(!rowOf("Main").querySelector(".kin-row-actions"), "the main chat has no buttons, so it keeps its time");
  assert.ok(rowOf("Production server").querySelector(".kin-row-actions"));
  await click(byText("Select", page()));
  assert.equal(page().querySelectorAll(".kin-row-actions").length, 0, "Select mode has none either");
});

test("the chats are a plain list: no listbox holding buttons, the row the keys are on is aria-current", async () => {
  await renderWide();
  assert.ok(!page().querySelector('[role="listbox"]'), "no listbox (its rows hold a checkbox and buttons)");
  assert.ok(!page().querySelector('[role="option"]'), "so no options either");
  assert.ok(!page().querySelector('li[role="presentation"]'), "each chat is a list item");
  const row = rowOf("Production server").querySelector<HTMLElement>("[data-row]")!;
  assert.ok(row.tagName === "BUTTON" && row.getAttribute("aria-label") === "Production server, Atlas");
  await press("j");
  const current = page().querySelectorAll("[data-row][aria-current]");
  assert.equal(current.length, 1, "J marks one row");
});

test("the filters have their icons, Sort is a quiet control, and Select steps aside while a bar ends the selection", async () => {
  await renderWide();
  const filter = (name: string) => buttons(page()).find((el) => el.getAttribute("aria-label")?.startsWith(`${name}:`))!;
  assert.ok(filter("State").querySelector("svg.lucide-circle-dot"), "State has its icon");
  assert.ok(filter("Period").querySelector("svg.lucide-calendar-days"), "Period has its calendar");
  assert.ok(filter("Sort").className.includes("border-transparent"), "Sort has no border");
  assert.ok(filter("Sort").querySelector("svg.lucide-arrow-up-down"), "and ends in the arrows");
  assert.ok(byText("Select", page()), "Select stays: a keyboard or touch user has no hover to find the checkbox");
  await click(rowOf("Production server").querySelector('[role="checkbox"]')!);
  assert.match(toolbar()!.textContent!, /1 selected/);
  assert.ok(!byText("Select", page()), "with the bar up, its ✕ ends the selection");
  assert.ok(rowOf("Production server").querySelector('[role="checkbox"]'), "the checkbox is the way in");
  assert.ok(rowOf("Production server").querySelector(".kin-face"), "and the face stays beside it");
});
