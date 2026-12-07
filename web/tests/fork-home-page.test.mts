// fork: the Home page (delivery 7), driven the way a person does: the app opening on it, each block drawn from the
// bots' state, the stat cards and rows that lead to other pages, and the composer that starts a chat with the picked
// bot. The gateway and T3 are the boundaries; the store, the Shell and the page are real.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test, mock } from "node:test";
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
const window = domWindow(new Window({ url: "http://home.test", width: 1440, height: 900 }));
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
      name: "fork-home-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-home") ? "\0fork-home" : undefined),
      load: (id) =>
        id === "\0fork-home"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { Shell } from ${JSON.stringify(`${src}App.tsx`)};
             export { useApp, forgetDeviceCopy } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { useHomeBox } from ${JSON.stringify(`${src}lib/fork/homeBox.ts`)};
             export { botColor } from ${JSON.stringify(`${src}lib/character.ts`)};`
          : undefined,
      transform: (code, id) =>
        isModule(id, `${src}App.tsx`) ? { code: `${code}\nexport { Shell };`, map: null } : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-home", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "fork-home-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  Shell,
  useApp,
  forgetDeviceCopy,
  t3,
  useHomeBox,
  botColor,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

// The page reads the clock ("today", "in 38 min"): pinned to noon, a run 38 minutes away is still today, whenever the suite runs.
const noon = new Date();
noon.setHours(12, 0, 0, 0);
mock.timers.enable({ apis: ["Date"], now: noon.getTime() });
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const botOf = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "sphere",
  hidden: false,
  primary: slug === "atlas",
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
  ...extra,
});
const thread = (
  id: string,
  projectId: string,
  title: string,
  minutes: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  projectId,
  title,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(minutes),
  latestVisibleMessage: { id: `${id}-m`, role: "assistant", text: `words of ${title}`, updatedAt: ago(minutes) },
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  status: "idle",
  ...extra,
});
const mains = () => ({
  "atlas-main": thread("atlas-main", "p-atlas", "Atlas", 3000, { tags: [] }),
  "dev-main": thread("dev-main", "p-dev", "Dev", 3000, { tags: [] }),
});
const busy = () => ({
  ...mains(),
  prod: thread("prod", "p-atlas", "Production server", 1, { pendingRuntimeRequest: { id: "r1", kind: "command" } }),
  vps: thread("vps", "p-atlas", "Compare VPS providers", 2, { status: "running", activityRunStatus: "running" }),
  login: thread("login", "p-dev", "Login refactor", 140, { pendingRuntimeRequest: { id: "r2", kind: "user_input" } }),
});
const task = (extra: Record<string, unknown>) => ({
  id: "t",
  title: "Task",
  prompt: "",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "07:30" },
  projectId: "p-atlas",
  threadId: null,
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: null,
  ...extra,
});

let root, host, creations, dispatched;
beforeEach(() => {
  phone = false;
  localStorage.clear();
  history.replaceState(null, "", "/");
  creations = [];
  dispatched = [];
  useHomeBox.setState({ text: "", files: [] });
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async (tag: string) => {
    if (tag === "orchestration.getThreadProjection") return { thread: null };
    return {};
  };
  t3.dispatch = async (command: { type: string; threadId?: string; text?: string; title?: string }) => {
    dispatched.push(command);
    return { sequence: 1 };
  };
  globalThis.fetch = async (url: string, init: RequestInit = {}) => {
    const created = /^\/api\/bots\/([^/]+)\/chats$/.exec(url);
    if (created && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      creations.push({ slug: created[1], ...body });
      const slug = created[1];
      // The shell stream brings the new thread, as T3 does once the gateway has made it.
      useApp.setState((state) => ({
        threads: {
          ...state.threads,
          [body.threadId]: thread(body.threadId, `p-${slug}`, "New chat", 0, { latestVisibleMessage: null }),
        },
      }));
      return Response.json({ threadId: body.threadId }, { status: 201 });
    }
    if (/\/api\/bot-map/.test(url)) return Response.json({ edges: [], unread: [] });
    return Response.json([]);
  };
  useApp.setState({
    bots: { atlas: botOf("atlas", "Atlas"), dev: botOf("dev", "Dev") },
    historicalBots: {},
    threads: busy(),
    archivedThreads: {},
    threadData: {},
    tasks: [],
    tasksTimeZone: null,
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = () =>
  act(async () => {
    root.render(h(Shell));
    await flush();
  });
const update = (patch: Record<string, unknown>) =>
  act(async () => {
    useApp.setState(patch);
    await flush();
  });
const home = () => host.querySelector('section[aria-label="Home"]') as HTMLElement | null;
const page = () => {
  const el = home();
  assert.ok(el, "Home is on screen");
  return el;
};
const buttons = (scope: ParentNode) => [...scope.querySelectorAll("button")];
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const typeInto = async (input: HTMLTextAreaElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
};
const todays = () => page().querySelector<HTMLElement>('section[aria-label^="Today\'s routines"]')!;
const stat = (id: string) => page().querySelector<HTMLElement>(`[data-stat="${id}"]`);
const box = () => page().querySelector<HTMLTextAreaElement>("textarea")!;

test("the desktop app opens on Home when nothing else is selected, not on a bot's chat", async () => {
  await render();
  assert.ok(home());
  assert.equal(useApp.getState().page, "home");
  assert.equal(host.querySelector(".chat-view"), null, "no chat is open");
  assert.equal(history.state.view, "home");
  assert.equal(location.search, "?page=home");
});

test("a bot that is already open stays open: Home doesn't take it over", async () => {
  useApp.setState({ selected: "dev", selectedThreadId: null });
  await render();
  assert.equal(home(), null);
  assert.equal(useApp.getState().page, null);
});

test("Home is the first item of the navigation", async () => {
  await render();
  const row = host.querySelector('aside button[aria-label="Home"]')!;
  assert.ok(row);
  const items = [...row.parentElement!.children].map((el) => el.textContent!);
  assert.equal(items[0], "Home", "Home leads the navigation");
  assert.ok(
    items[1]!.startsWith("Needs you") && items.at(-1)!.startsWith("Bot map"),
    "the rest follows, in the guide's order",
  );
  assert.equal(row.getAttribute("aria-current"), "page");
});

test("every block is drawn from the bots' state", async () => {
  useApp.setState({
    tasks: [
      task({ id: "sweep", title: "Afternoon inbox sweep", nextRunAt: new Date(now + 38 * 60_000).toISOString() }),
      task({
        id: "brief",
        title: "Daily brief",
        lastRunAt: ago(1),
        lastRunStatus: "completed",
        nextRunAt: new Date(now + 86_400_000).toISOString(),
      }),
    ],
  });
  await render();
  const text = page().textContent;
  assert.match(page().querySelector("h1")!.textContent, /^Good (morning|afternoon|evening), Nitoba$/);
  assert.match(text, /1 bot is working and 2 things need you\./);
  assert.match(stat("needs")!.textContent, /2need you/);
  assert.match(stat("working")!.textContent, /1bot working/);
  assert.match(stat("routine")!.textContent, /(37|38) minto Afternoon inbox sweep/);
  assert.match(stat("chats")!.textContent, /5open chats/);
  assert.match(stat("needs")!.className, /bg-warn-bg/, "the Needs you card is amber while something waits");
  const recent = [...page().querySelectorAll("[data-recent]")].map((row) => row.getAttribute("data-recent"));
  assert.deepEqual(recent, ["prod", "vps", "login", "atlas-main"]);
  assert.match(
    page().querySelector('[data-recent="prod"]')!.textContent,
    /Production serverAtlas· Wants your approval/,
  );
  const routines = [...page().querySelectorAll("[data-routine]")].map((row) => row.textContent);
  assert.equal(routines.length, 2);
  assert.match(routines[0]!, /Daily brief/);
  assert.match(routines[1]!, /Afternoon inbox sweepAtlasin (37|38) min/);
  assert.match(page().querySelector('[data-bot="atlas"]')!.textContent, /AtlasWants your approval/);
  assert.match(page().querySelector('[data-bot="dev"]')!.textContent, /DevWaits on your answer/);
});

const badgeKind = (row: Element) => row.querySelector(".kin-face-badge")?.getAttribute("data-kind") ?? null;
test("faces wear the guide's status badge, not a plain dot", async () => {
  await render();
  assert.ok(!page().querySelector("[data-mood]"), "the plain dots are gone");
  const cards = [...page().querySelectorAll("[data-bot]")];
  assert.ok(cards.length >= 2);
  for (const card of cards) {
    const line = card.textContent ?? "";
    if (/Wants your approval|Waits on your answer/.test(line)) assert.equal(badgeKind(card), "waiting", line);
    else if (/Working/.test(line)) assert.equal(badgeKind(card), "working", line);
    else assert.ok(["sleeping", "failed", null].includes(badgeKind(card)), `${line}: nothing it is not`);
  }
  assert.equal(badgeKind(page().querySelector('[data-recent="prod"]')!), "waiting", "a chat row that waits on you");
  assert.equal(
    page().querySelector('[data-bot="atlas"] .kin-face-badge')?.getAttribute("aria-label"),
    "Waiting for you",
  );
});

test("each bot's name is drawn in that bot's colour, and its card is centred", async () => {
  useApp.setState({
    bots: { atlas: botOf("atlas", "Atlas"), dev: botOf("dev", "Dev", { color: "blue" }) },
    tasks: [task({ id: "sweep", title: "Inbox sweep", nextRunAt: new Date(now + 38 * 60_000).toISOString() })],
  });
  await render();
  const names = [...page().querySelectorAll<HTMLElement>("[data-recent], [data-routine], [data-bot]")].flatMap((row) =>
    [...row.querySelectorAll<HTMLElement>(".text-bot-text")].filter((el) => ["Atlas", "Dev"].includes(el.textContent!)),
  );
  assert.ok(names.some((el) => el.textContent === "Dev") && names.some((el) => el.closest("[data-routine]")));
  for (const name of names) {
    const surface = name.closest<HTMLElement>('[style*="--bot-fill"]');
    assert.ok(surface, `${name.textContent} sits on a bot surface`);
    assert.equal(
      surface.style.getPropertyValue("--bot-fill"),
      botColor(name.textContent === "Dev" ? "blue" : "green"),
      `${name.textContent} reads its own bot's colour`,
    );
    assert.equal(name.style.color, "", "no colour written over the bot's token");
  }
  for (const card of page().querySelectorAll<HTMLElement>("[data-bot]")) {
    assert.match(card.className, /\bitems-center\b/, "face, name and status are centred");
    assert.match(card.className, /\btext-center\b/);
  }
});

test("the stat cards lead to the page they count", async () => {
  await render();
  await click(stat("needs"));
  assert.equal(useApp.getState().page, "needs");
  await update({ page: "home" });
  await click(stat("chats"));
  assert.equal(useApp.getState().page, "chats");
  await update({ page: "home" });
  await click(stat("working"));
  assert.equal(useApp.getState().page, "work");
});

test("the next-routine card opens the Routines page on that routine, and See all opens the page", async () => {
  useApp.setState({
    tasks: [
      task({ id: "early", title: "Morning stretch", nextRunAt: new Date(now + 2 * 3_600_000).toISOString() }),
      // Weekly, so the Routines page lists it under the daily one: opening on it is the card's doing.
      task({
        id: "sweep",
        title: "Inbox sweep",
        schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [1] },
        nextRunAt: new Date(now + 600_000).toISOString(),
      }),
    ],
  });
  await render();
  assert.equal(stat("routine")!.tagName, "BUTTON");
  await click(stat("routine"));
  assert.equal(useApp.getState().page, "routines");
  assert.ok(host.querySelector('section[aria-label="Edit Inbox sweep"]'), "the routine it names is open");
  assert.equal(useApp.getState().routineFocus, null, "the page takes the routine once");
  // Back to Home and forward through the browser's history: the page opens as it would from anywhere else.
  await update({ page: "home" });
  await update({ page: "routines" });
  assert.ok(!host.querySelector('section[aria-label="Edit Inbox sweep"]'), "the card's routine isn't reopened");
  await update({ page: "home" });
  const routines = page().querySelector('section[aria-label^="Today\'s routines"]')!;
  await click(buttons(routines).find((el) => el.textContent === "See all"));
  assert.deepEqual([useApp.getState().page, useApp.getState().routineFocus], ["routines", null]);
});

test("Today's routines names the T3 server's zone when it differs from the person's, and not when it is the same", async () => {
  await update({
    settings: { userName: "Nitoba", sections: [], theme: "system", timezone: "America/Fortaleza" },
    tasksTimeZone: "Asia/Tokyo",
  });
  await render();
  // fork: round 6a keeps the note out of the card's body: it is a hint beside See all.
  assert.match(
    todays().querySelector("[data-zone]")!.getAttribute("aria-label")!,
    /Times are in Asia\/Tokyo \(GMT\+9\), the T3 server's time zone\./,
  );
  assert.doesNotMatch(todays().textContent, /Times are in/, "the card's text is only the routines");
  await update({ tasksTimeZone: "America/Fortaleza" });
  assert.ok(!todays().querySelector("[data-zone]"), "one clock is not named");
  assert.doesNotMatch(todays().textContent, /Times are in/);
});

test("a card with no routine to come is left out, not invented", async () => {
  await render();
  assert.equal(stat("routine"), null);
  assert.deepEqual(
    [...page().querySelectorAll("[data-stat]")].map((el) => el.getAttribute("data-stat")),
    ["needs", "working", "chats"],
  );
});

test("a recent chat opens that chat, See all and Bot map open their pages, a bot card opens the bot", async () => {
  await render();
  await click(page().querySelector('[data-recent="login"]'));
  assert.deepEqual(
    [useApp.getState().selected, useApp.getState().selectedThreadId, useApp.getState().page],
    ["dev", "login", null],
  );
  await update({ page: "home", selected: null });
  await click(buttons(page()).find((el) => el.textContent === "See all"));
  assert.equal(useApp.getState().page, "chats");
  await update({ page: "home" });
  await click(buttons(page()).find((el) => el.textContent === "Bot map"));
  assert.equal(useApp.getState().page, "map");
  await update({ page: "home" });
  await click(page().querySelector('[data-bot="dev"]'));
  assert.deepEqual([useApp.getState().selected, useApp.getState().page], ["dev", null]);
});

test("the composer starts a new chat with the picked bot and opens it with the message sent", async () => {
  await render();
  await click(buttons(page()).find((el) => el.getAttribute("aria-label") === "Chat with Atlas"));
  await click([...document.querySelectorAll('[role="option"] button')].find((el) => el.textContent!.includes("Dev")));
  assert.ok(
    buttons(page()).some((el) => el.getAttribute("aria-label") === "Chat with Dev"),
    "the picker now says Dev",
  );
  await typeInto(box(), "Check the login tests");
  await click(page().querySelector('button[aria-label="Send"]'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.equal(creations.length, 1);
  assert.equal(creations[0].slug, "dev");
  const sent = dispatched.find((command) => command.type === "message.dispatch");
  assert.ok(sent, "the message went out");
  assert.equal(sent.text, "Check the login tests");
  assert.equal(sent.threadId, creations[0].threadId, "in the new chat");
  assert.deepEqual(
    [useApp.getState().selected, useApp.getState().selectedThreadId, useApp.getState().page],
    ["dev", creations[0].threadId, null],
  );
  assert.ok(
    dispatched.some(
      (command) => command.type === "thread.metadata.update" && command.title === "Check the login tests",
    ),
  );
});

test("an @Bot at the start picks that bot and is not part of the message", async () => {
  await render();
  await typeInto(box(), "@Dev fix the login");
  assert.ok(
    buttons(page()).some((el) => el.getAttribute("aria-label") === "Chat with Dev"),
    "the picker follows the mention",
  );
  await click(page().querySelector('button[aria-label="Send"]'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.equal(creations[0].slug, "dev");
  assert.equal(dispatched.find((command) => command.type === "message.dispatch").text, "fix the login");
});

test("typing @ offers the bots, and choosing one fills in its name", async () => {
  await render();
  await typeInto(box(), "@d");
  const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
  assert.deepEqual(
    options.map((el) => el.textContent),
    ["Dev"],
  );
  await click(options[0]!.querySelector("button"));
  assert.equal(box().value, "@Dev ");
  assert.ok(buttons(page()).some((el) => el.getAttribute("aria-label") === "Chat with Dev"));
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const send = async () => {
  await click(page().querySelector('button[aria-label="Send"]'));
  await settle();
};
const attach = async (name: string) => {
  const picker = page().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, "files", { configurable: true, value: [new window.File(["x"], name)] });
  await act(async () => {
    picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
  });
};
const uploads = () => {
  const upload = globalThis.fetch;
  t3.call = async (tag: string) => {
    if (tag === "attachments.createUploadUrl") return { attachmentId: "a1", relativeUrl: "/uploads/a1" };
    if (tag === "orchestration.getThreadProjection") return { thread: null };
    return {};
  };
  globalThis.fetch = async (url: string, init: RequestInit = {}) =>
    url === "/uploads/a1" ? new Response(null, { status: 204 }) : upload(url, init);
};
const messages = () => dispatched.filter((command) => command.type === "message.dispatch");
const chatBox = () => host.querySelector("textarea") as HTMLTextAreaElement;

test("an empty message can't be sent, and a chat that can't be made keeps the words and files on Home", async () => {
  await render();
  assert.equal(page().querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.disabled, true);
  globalThis.fetch = async () => Response.json({ error: "T3 did not answer thread.create" }, { status: 502 });
  await attach("notes.txt");
  await typeInto(box(), "Hello");
  await send();
  assert.equal(box().value, "Hello");
  assert.match(page().querySelector('[aria-label="Attachments"]')?.textContent ?? "", /notes\.txt/);
  assert.match(useApp.getState().toast, /T3 did not answer thread.create/);
  assert.ok(home(), "still on Home");
  assert.equal(Object.values(useApp.getState().threads).length, Object.keys(busy()).length, "no chat exists");
  assert.equal(messages().length, 0);
});

test("a first message that fails to send is the new chat's failed draft, and its retry is the same message", async () => {
  uploads();
  let failures = 1;
  const attempts: { messageId: string; commandId: string; threadId: string }[] = [];
  const dispatch = t3.dispatch;
  t3.dispatch = async (command: { type: string; messageId: string; commandId: string; threadId: string }) => {
    if (command.type === "message.dispatch") attempts.push(command);
    // T3 may have taken the message; only its answer was lost.
    if (command.type === "message.dispatch" && failures-- > 0) throw new Error("T3 did not answer message.dispatch");
    return dispatch(command);
  };
  await render();
  await attach("notes.txt");
  await typeInto(box(), "Plan the trip");
  await send();

  assert.equal(creations.length, 1);
  assert.deepEqual([useApp.getState().selectedThreadId, useApp.getState().page], [creations[0].threadId, null]);
  assert.equal(home(), null, "the chat is open");
  assert.equal(chatBox().value, "Plan the trip", "the words wait in the chat's composer");
  assert.match(host.querySelector(".composer-pending")?.textContent ?? "", /notes\.txt/);
  assert.match(useApp.getState().toast, /T3 did not answer message\.dispatch/);

  await update({ page: "home", selected: null, selectedThreadId: null });
  assert.equal(box().value, "", "Home keeps nothing");
  assert.equal(page().querySelector('[aria-label="Attachments"]'), null);

  await update({ page: null, selected: "atlas", selectedThreadId: creations[0].threadId });
  await click(host.querySelector('button[title="Send"]'));
  await settle();
  assert.equal(creations.length, 1, "the retry made no second chat");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1]!.threadId, creations[0].threadId);
  assert.equal(attempts[1]!.messageId, attempts[0]!.messageId, "the retry is the same message, so T3 keeps one");
  assert.equal(attempts[1]!.commandId, attempts[0]!.commandId);
  assert.deepEqual(
    messages()[0].attachments.map((file: { id: string }) => file.id),
    ["a1"],
  );
  assert.equal(chatBox().value, "");
});

test("a send from Home makes one chat with one message", async () => {
  uploads();
  await render();
  await attach("notes.txt");
  await typeInto(box(), "Plan the trip");
  await send();
  assert.equal(creations.length, 1);
  assert.equal(messages().length, 1);
  assert.equal(messages()[0].threadId, creations[0].threadId);
  assert.deepEqual(
    messages()[0].attachments.map((file: { id: string }) => file.id),
    ["a1"],
  );
  assert.deepEqual([useApp.getState().selectedThreadId, useApp.getState().page], [creations[0].threadId, null]);
  assert.equal(chatBox().value, "", "nothing is left in the chat's composer");
});

test("signing out after an offline send from Home leaves nothing of it on the device", async () => {
  await render();
  await update({ offline: true });
  await typeInto(box(), "Plan the trip");
  await send();
  assert.equal(creations.length, 1);
  const queued = JSON.parse(localStorage.getItem("threebot.outbox.v1") ?? "[]");
  assert.deepEqual(
    queued.map((queuedEntry: { text: string; threadId: string }) => [queuedEntry.text, queuedEntry.threadId]),
    [["Plan the trip", creations[0].threadId]],
    "the chat's outbox holds it",
  );
  assert.equal(chatBox().value, "");

  await act(async () => forgetDeviceCopy());
  assert.equal(localStorage.getItem("threebot.outbox.v1"), null, "sign-out empties the outbox");
  await update({ page: "home", selected: null, selectedThreadId: null, offline: false });
  assert.equal(box().value, "", "Home keeps nothing either");
});

test("leaving Home before the chat is made leaves the user there and offers the chat", async () => {
  let made: (() => void) | undefined;
  const create = globalThis.fetch;
  globalThis.fetch = async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/chats")) await new Promise<void>((resolve) => (made = resolve));
    return create(url, init);
  };
  await render();
  await typeInto(box(), "Plan the trip");
  await send();
  await update({ page: "work" });
  await act(async () => {
    made!();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(messages().length, 1, "the message went out");
  assert.deepEqual([useApp.getState().page, useApp.getState().selectedThreadId], ["work", null], "still on Work");
  const link = useApp.getState().toastLink;
  assert.match(useApp.getState().toast, /Atlas/);
  assert.equal(link?.label, "Open");
  await act(async () => link.open());
  assert.deepEqual([useApp.getState().selected, useApp.getState().selectedThreadId], ["atlas", creations[0].threadId]);
});

// Each chat creation waits for the test: `fail()` or `make()` ends the latest one.
const slowCreation = () => {
  const create = globalThis.fetch;
  const pending: { fail?: () => void; make?: () => void } = {};
  globalThis.fetch = async (url: string, init: RequestInit = {}) => {
    if (!url.endsWith("/chats")) return create(url, init);
    const outcome = await new Promise<boolean>((resolve) => {
      pending.fail = () => resolve(false);
      pending.make = () => resolve(true);
    });
    return outcome ? create(url, init) : Response.json({ error: "T3 did not answer thread.create" }, { status: 502 });
  };
  const end = (how: "fail" | "make") =>
    act(async () => {
      pending[how]!();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  return { fail: () => end("fail"), make: () => end("make") };
};
const attachments = () => page().querySelector('[aria-label="Attachments"]')?.textContent ?? "";

test("a chat that can't be made after the user left Home keeps the words and files for their return", async () => {
  const creation = slowCreation();
  await render();
  await attach("notes.txt");
  await typeInto(box(), "Plan the trip");
  await send();
  await update({ page: "work" });
  await creation.fail();
  assert.match(useApp.getState().toast, /T3 did not answer thread\.create/);
  assert.equal(useApp.getState().page, "work", "the user stays where they went");

  await update({ page: "home" });
  assert.equal(box().value, "Plan the trip");
  assert.match(attachments(), /notes\.txt/);
  assert.equal(creations.length, 0, "no chat exists");
});

test("words edited after a failed creation are still there after leaving Home and coming back", async () => {
  const creation = slowCreation();
  await render();
  await typeInto(box(), "Plan the trip");
  await send();
  await update({ page: "work" });
  await creation.fail();
  await update({ page: "home" });
  await typeInto(box(), "Plan the trip to Lisbon");
  await update({ page: "work" });
  await update({ page: "home" });
  assert.equal(box().value, "Plan the trip to Lisbon");
});

test("a send that succeeds empties the box, also when the user left Home before it finished", async () => {
  uploads();
  const creation = slowCreation();
  await render();
  await attach("notes.txt");
  await typeInto(box(), "Plan the trip");
  await send();
  await update({ page: "work" });
  await creation.fail();
  await update({ page: "home" });

  await send();
  await update({ page: "work" });
  await creation.make();
  assert.equal(creations.length, 1);
  assert.equal(messages().length, 1, "the message went out");
  await update({ page: "home" });
  assert.equal(box().value, "");
  assert.ok(!page().querySelector('[aria-label="Attachments"]'), "no file is left on Home");
});

test("coming back to Home while its chat is being made can't start a second chat or lose an edit", async () => {
  const creation = slowCreation();
  await render();
  await typeInto(box(), "Plan the trip");
  await send();
  await update({ page: "work" });
  await update({ page: "home" });
  const sendButton = page().querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  assert.ok(sendButton.disabled, "Send waits for the chat being made");
  assert.ok(box().readOnly, "the words can't change while they are on their way");
  await creation.make();
  assert.equal(creations.length, 1, "one chat");
  assert.equal(messages().length, 1, "one message");
  assert.equal(
    useApp.getState().selectedThreadId,
    creations[0].threadId,
    "still on Home when it was made: the chat opens",
  );
  await update({ page: "home" });
  assert.equal(box().value, "");
  assert.ok(!box().readOnly);
});

test("signing out empties the Home box", async () => {
  await render();
  await attach("notes.txt");
  await typeInto(box(), "Plan the trip");
  await act(async () => forgetDeviceCopy());
  assert.equal(box().value, "");
  assert.ok(!page().querySelector('[aria-label="Attachments"]'), "no file is left on Home");
});

test("all calm: nothing waits and nothing runs", async () => {
  useApp.setState({
    threads: mains(),
    tasks: [task({ id: "brief", title: "Daily brief", nextRunAt: new Date(now + 20 * 3_600_000).toISOString() })],
  });
  await render();
  assert.match(page().textContent, /All quiet\. Nothing needs you and no bot is working\./);
  assert.match(page().textContent, /You're all caught up/);
  assert.match(page().textContent, /Next routine .* \(Daily brief\)/);
  assert.equal(page().querySelector("[data-stat]"), null, "the stat cards give way to the strip");
  assert.ok(page().querySelector('[data-bot="atlas"]'), "the bots are still there");
});

test("first time: no bot yet, and the way to make one", async () => {
  useApp.setState({ bots: {}, threads: {} });
  await render();
  assert.match(page().textContent, /Meet your first bot/);
  // fork: the frame (kIEHC) centres the welcome, in the middle of the page.
  const welcome = page().querySelector("h1")!.parentElement!;
  assert.ok(welcome.className.includes("items-center") && welcome.className.includes("text-center"), "centred");
  assert.ok(welcome.parentElement!.className.includes("justify-center"), "in the middle of the page");
  assert.equal(page().querySelector("textarea"), null);
  await click(buttons(page()).find((el) => el.textContent!.includes("Create Assistant")));
  assert.equal(useApp.getState().dialog, "new-bot");
});

test("a bot with no T3 project yet can't be asked, but still has its card", async () => {
  useApp.setState({ bots: { atlas: botOf("atlas", "Atlas", { projectId: null, mainThreadId: null }) }, threads: {} });
  await render();
  assert.equal(box().disabled, true);
  assert.match(page().querySelector('[data-bot="atlas"]')!.textContent, /Getting ready…/);
});

test("on a phone the sidebar list stays the entry, and Home opens from its navigation with a way back", async () => {
  phone = true;
  await render();
  assert.equal(home(), null, "the phone opens on the list");
  assert.equal(useApp.getState().page, null);
  await click(host.querySelector('aside button[aria-label="Home"]'));
  assert.ok(home());
  assert.ok(page().querySelector('button[aria-label="Back"]'));
  assert.match(page().textContent, /Good (morning|afternoon|evening), Nitoba/);
});

test("a bot card's line is amber when it waits on you, in the bot's colour while it works, quiet otherwise", async () => {
  useApp.setState({ threads: busy() });
  await render();
  const line = (slug: string) => page().querySelector<HTMLElement>(`[data-bot="${slug}"] [data-tone]`)!;
  assert.equal(line("atlas").getAttribute("data-tone"), "warn", "Atlas asks for an approval");
  assert.ok(line("atlas").className.includes("text-warn-text"));
  assert.equal(line("dev").getAttribute("data-tone"), "warn");
  // Without the approval Atlas is working on its VPS chat: green, never the quiet grey.
  useApp.setState({ threads: { ...mains(), vps: busy().vps } });
  await render();
  assert.equal(line("atlas").getAttribute("data-tone"), "live");
  assert.ok(line("atlas").className.includes("kin-bot-live"), "the bot's own colour, as the sidebar draws it");
  assert.ok(page().querySelector<HTMLElement>('[data-bot="atlas"]')!.getAttribute("style")?.includes("--bot-fill"));
  assert.equal(line("dev").getAttribute("data-tone"), "muted", "a bot at rest stays quiet");
  assert.ok(line("dev").className.includes("text-muted"));
});

test("the time zone is a hint beside See all, not two lines inside the card", async () => {
  await update({
    settings: { userName: "Nitoba", sections: [], theme: "system", timezone: "America/Fortaleza" },
    tasksTimeZone: "Asia/Tokyo",
  });
  await render();
  const hint = todays().querySelector<HTMLElement>("[data-zone]");
  assert.ok(hint, "the hint is there");
  assert.match(hint!.getAttribute("aria-label")!, /^Times are in Asia\/Tokyo/);
  assert.ok(!hint!.hasAttribute("title"), "no title-only tooltip: a touch screen could never read it");
  assert.ok(!document.querySelector('[role="tooltip"]'), "closed until asked");
  await click(hint);
  const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
  assert.ok(tip && tip.textContent === hint!.getAttribute("aria-label"), "a tap opens the note");
  assert.ok(tip!.className.includes("kin-zone-tip"), "and it comes in with the motion rule");
  assert.ok(hint!.getAttribute("aria-describedby") === tip!.id);
  await act(async () => {
    document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
  });
  assert.ok(!document.querySelector('[role="tooltip"]'), "a tap elsewhere closes it");
  await act(async () => hint!.focus());
  assert.ok(document.querySelector('[role="tooltip"]'), "focus opens it too");
  assert.ok(!todays().querySelector("p[data-zone]"), "no paragraph of its own");
});
