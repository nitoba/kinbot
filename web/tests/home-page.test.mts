// The Home page (delivery 7), driven the way a person does: the app opening on it, each block drawn from the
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
import { buildOnce, domWindow, entryChunk, isModule, passTime } from "./support.mts";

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
      name: "home-entry",
      resolveId: (id) => (id.endsWith("virtual:home") ? "\0home" : undefined),
      load: (id) =>
        id === "\0home"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { Shell } from ${JSON.stringify(`${src}App.tsx`)};
             export { useApp, forgetDeviceCopy } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { useHomeBox } from ${JSON.stringify(`${src}lib/kinbot/homeBox.ts`)};
             export { renewalText } from ${JSON.stringify(`${src}components/kinbot/HomeUsage.tsx`)};
             export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};
             export { resetResolvedForTest } from ${JSON.stringify(`${src}lib/kinbot/resolvedToday.ts`)};
             export { botColor } from ${JSON.stringify(`${src}lib/character.ts`)};`
          : undefined,
      transform: (code, id) =>
        isModule(id, `${src}App.tsx`) ? { code: `${code}\nexport { Shell };`, map: null } : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:home", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "home-"));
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
  resetResolvedForTest,
  renewalText,
  setLocale,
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
  resetResolvedForTest();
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
  passTime(1_000); // someone who has read the page: a card drops the presses that land as it appears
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
const todays = () => page().querySelector<HTMLElement>("[data-home-today]")!;
const needsPanel = () => page().querySelector<HTMLElement>("[data-home-needs]")!;
const workingPanel = () => page().querySelector<HTMLElement>("[data-home-working]")!;
const recentPanel = () => page().querySelector<HTMLElement>('section[aria-label="Pick up where you left off"]')!;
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
  assert.equal(needsPanel().getAttribute("data-home-needs"), "2", "Needs you counts what the badge counts");
  assert.equal(workingPanel().getAttribute("data-home-working"), "1");
  assert.match(workingPanel().querySelector('[data-working="atlas"]')!.textContent!, /AtlasCompare VPS providers/);
  assert.ok(needsPanel().querySelector('[data-home-featured="prod"]'), "the newest request is the full card");
  assert.deepEqual(
    [...needsPanel().querySelectorAll("[data-need-row]")].map((row) => row.getAttribute("data-need-row")),
    ["question"],
    "the next ones are rows",
  );
  const recent = [...page().querySelectorAll("[data-recent]")].map((row) => row.getAttribute("data-recent"));
  assert.deepEqual(recent, ["prod", "vps", "login", "atlas-main"]);
  assert.match(
    page().querySelector('[data-recent="prod"]')!.textContent,
    /Production serverAtlas· Wants your approval/,
  );
  const routines = [...page().querySelectorAll("[data-routine]")].map((row) => row.textContent);
  assert.equal(routines.length, 2);
  assert.match(routines[0]!, /Daily brief/);
  assert.match(routines[1]!, /Afternoon inbox sweepAtlas · in (37|38) min/);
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
  for (const card of page().querySelectorAll<HTMLElement>("[data-bot]")) assert.match(card.className, /\bhome-bot\b/);
});

test("the panels lead to the page they show: See all, a request's row, a bot at work", async () => {
  await render();
  await click(buttons(needsPanel()).find((el) => el.textContent === "See all"));
  assert.equal(useApp.getState().page, "needs");
  assert.equal(useApp.getState().needsFocus, null, "See all opens the list, on no request in particular");
  await update({ page: "home" });
  await click(needsPanel().querySelector('[data-need-row="question"] button'));
  assert.equal(useApp.getState().page, "needs");
  assert.equal(
    document.getElementById("needs-login")?.getAttribute("aria-selected"),
    "true",
    "a row opens the page on its request",
  );
  assert.equal(useApp.getState().needsFocus, null, "the page takes it once");
  await update({ page: "home", needsFocus: null });
  await click(workingPanel().querySelector('[data-working="atlas"] button'));
  assert.deepEqual(
    [useApp.getState().selected, useApp.getState().selectedThreadId],
    ["atlas", "vps"],
    "a bot at work opens its chat",
  );
});

test("See routines opens the Routines page, and the new-routine invitation opens it on a blank one", async () => {
  useApp.setState({
    tasks: [task({ id: "sweep", title: "Inbox sweep", nextRunAt: new Date(now + 600_000).toISOString() })],
  });
  await render();
  await click(buttons(todays()).find((el) => el.textContent === "See routines"));
  assert.deepEqual([useApp.getState().page, useApp.getState().routineFocus], ["routines", null]);
  await update({ page: "home", tasks: [], tasksLoaded: true });
  assert.match(todays().textContent!, /Nothing scheduled for today/);
  await click(buttons(todays()).find((el) => el.textContent === "New routine"));
  assert.equal(useApp.getState().page, "routines");
  assert.equal(useApp.getState().routineFocus, null, "the page takes it once");
  assert.ok(host.querySelector('section[aria-label="New routine"]'), "a blank routine is open");
});

test("Today's routines names the T3 server's zone when it differs from the person's, and not when it is the same", async () => {
  await update({
    settings: { userName: "Nitoba", sections: [], theme: "system", timezone: "America/Fortaleza" },
    tasksTimeZone: "Asia/Tokyo",
  });
  await render();
  // Round 6a keeps the note out of the card's body: it is a hint beside See all.
  assert.match(
    todays().querySelector("[data-zone]")!.getAttribute("aria-label")!,
    /Times are in Asia\/Tokyo \(GMT\+9\), the Kinbot server's time zone\./,
  );
  assert.doesNotMatch(todays().textContent, /Times are in/, "the card's text is only the routines");
  await update({ tasksTimeZone: "America/Fortaleza" });
  assert.ok(!todays().querySelector("[data-zone]"), "one clock is not named");
  assert.doesNotMatch(todays().textContent, /Times are in/);
});

test("a day with no routine shows the invitation, not an empty line", async () => {
  await render();
  assert.equal(todays().querySelector("[data-routine]"), null);
  assert.match(todays().textContent!, /Nothing scheduled for today/);
});

test("a recent chat opens that chat, See all and Bot map open their pages, a bot card opens the bot", async () => {
  await render();
  await click(page().querySelector('[data-recent="login"]'));
  assert.deepEqual(
    [useApp.getState().selected, useApp.getState().selectedThreadId, useApp.getState().page],
    ["dev", "login", null],
  );
  await update({ page: "home", selected: null });
  await click(buttons(recentPanel()).find((el) => el.textContent === "See all"));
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

test("the box is the conversation's composer: it lights, its bot rises and Send lights while someone writes", async () => {
  await render();
  const composer = page().querySelector<HTMLElement>(".chat-composer")!;
  assert.ok(composer.querySelector(".kin-cmp > .composer-shell > .kin-cmp-in .kin-cmp-field > textarea"), "the frame");
  assert.ok(composer.querySelector(".kin-cmp-tray .kin-send"), "Send in the tray");
  assert.equal(composer.querySelector(".kin-cmp-peek"), null, "no bot at rest");
  assert.ok(!composer.hasAttribute("data-lit"));
  assert.match(composer.querySelector(".kin-cmp-idea")?.textContent ?? "", /Ask anyone/, "the hint, then a few ideas");
  const sendButton = page().querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  assert.ok(!sendButton.hasAttribute("data-ready"));

  await typeInto(box(), "Plan the trip");
  assert.ok(composer.hasAttribute("data-lit"), "it lights");
  assert.ok(composer.querySelector(".kin-cmp-peek .kin-cmp-peek-face"), "the picked bot rises behind it");
  assert.ok(sendButton.hasAttribute("data-ready") && !sendButton.disabled, "Send lights");
  assert.equal(composer.querySelector(".kin-cmp-idea"), null, "the ideas give way to the words");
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
  const queued = JSON.parse(localStorage.getItem("kinbot.outbox.v1") ?? "[]");
  assert.deepEqual(
    queued.map((queuedEntry: { text: string; threadId: string }) => [queuedEntry.text, queuedEntry.threadId]),
    [["Plan the trip", creations[0].threadId]],
    "the chat's outbox holds it",
  );
  assert.equal(chatBox().value, "");

  await act(async () => forgetDeviceCopy());
  assert.equal(localStorage.getItem("kinbot.outbox.v1"), null, "sign-out empties the outbox");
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
  assert.match(page().textContent!, /All quiet\. Nothing needs you and no bot is working\./);
  assert.match(needsPanel().textContent!, /All clear/);
  assert.match(workingPanel().textContent!, /Everyone is resting/);
  assert.equal(needsPanel().getAttribute("data-home-needs"), "0");
  assert.ok(page().querySelector('[data-bot="atlas"]'), "the bots are still there");
});

const COMMAND = `git revert a3f9c21 --no-edit && deploy --hot prod ${"--flag ".repeat(60)}`.trim();
const approvalData = () => ({
  loaded: true,
  runs: {},
  subagents: {},
  items: {
    "prod-item": {
      id: "prod-item",
      threadId: "prod",
      runId: "run",
      ordinal: 3,
      status: "waiting",
      title: "Run a command on prod",
      reason: "Reverts only the pool line.",
      prompt: COMMAND,
      type: "approval_request",
      requestKind: "command",
      requestId: "r1",
      startedAt: null,
      completedAt: null,
      updatedAt: ago(1),
      parentItemId: null,
    },
  },
  requests: {
    r1: { id: "r1", kind: "command", status: "pending", responseCapability: { type: "live", providerSessionId: "s" } },
  },
});
const press = (key: string, target: Element = document.body) =>
  act(async () => {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await flush();
  });

test("a request can be answered from Home: the whole command is above Approve, and ↵ and Esc answer nothing here", async () => {
  useApp.setState({ threadData: { prod: approvalData() } });
  await render();
  const card = needsPanel().querySelector<HTMLElement>('[data-home-featured="prod"] .kin-approval')!;
  assert.equal(card.getAttribute("data-state"), "pending", "the newest request is the full card");
  assert.ok(
    card.querySelector("[data-kin-seal]"),
    "it carries the seal: Kinbot draws it, the bot's words never reach inside",
  );
  const command = card.querySelector("pre")!;
  assert.equal(command.textContent, COMMAND, "the command, whole, not cut");
  const approve = card.querySelector<HTMLElement>('[data-decision="accept"]')!;
  assert.ok(approve, "Approve is there");
  assert.ok(
    command.compareDocumentPosition(approve) & window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the command comes before Approve",
  );
  assert.ok(!card.querySelector(".kin-approval-key"), "no ↵ badge: Home gives the card no key");
  await new Promise((resolve) => setTimeout(resolve, 0));
  await press("Enter", box());
  await press("Enter");
  await press("Escape");
  assert.equal(dispatched.length, 0, "no key answers a request on Home");
  await click(approve);
  assert.deepEqual(
    dispatched.map((sent) => [sent.type, sent.decision, sent.threadId]),
    [["runtime-request.respond", "accept", "prod"]],
    "only a press on the button does",
  );
});

test("an answered request stays a receipt for a moment on Home, and the next one rises under it", async () => {
  useApp.setState({ threadData: { prod: approvalData() } });
  await render();
  // The request is answered elsewhere: it leaves Needs you, and its thread says how it ended.
  const done = approvalData();
  Object.assign(done.requests.r1, { status: "resolved", decision: "accept" });
  (done.items["prod-item"] as Record<string, unknown>).status = "completed";
  await update({
    threadData: { prod: done },
    threads: { ...busy(), prod: thread("prod", "p-atlas", "Production server", 1) },
  });
  const receipt = needsPanel().querySelector("[data-home-receipt]");
  assert.ok(receipt, "the answered card is a receipt row");
  assert.match(receipt!.textContent!, /Approved/);
  assert.ok(!needsPanel().querySelector("[data-home-featured]"), "the next request is a row while the receipt shows");
});

const FEATURE_WAIT = 700;
const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
const featuredId = () => needsPanel().querySelector("[data-home-featured]")?.getAttribute("data-home-featured") ?? null;
const acceptButton = () => needsPanel().querySelector<HTMLElement>('[data-home-featured] [data-decision="accept"]');
const rawClick = (el: Element) =>
  act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
/** A thread with a command waiting on approval, and its data. */
const asking = (id: string, projectId: string, requestId: string, minutes = 0) => {
  const data = approvalData();
  return {
    thread: thread(id, projectId, `Chat ${id}`, minutes, { pendingRuntimeRequest: { id: requestId, kind: "command" } }),
    data: {
      ...data,
      items: { [`${id}-item`]: { ...data.items["prod-item"], id: `${id}-item`, threadId: id, requestId } },
      requests: { [requestId]: { ...data.requests.r1, id: requestId } },
    },
  };
};
/** prod's request, answered: its thread says how, and the list no longer has it. */
const answered = (decision?: string, status = "resolved", extra: Record<string, unknown> = {}) => {
  const done = approvalData();
  Object.assign(done.requests.r1, { status, ...(decision ? { decision } : {}) });
  return {
    threadData: { prod: done, ...(extra.threadData as object | undefined) },
    threads: {
      ...busy(),
      prod: thread("prod", "p-atlas", "Production server", 1),
      ...(extra.threads as object | undefined),
    },
  };
};
const enter = (type: "over" | "out", el: Element) =>
  act(async () => {
    el.dispatchEvent(
      new window.PointerEvent(`pointer${type}`, { bubbles: true, pointerType: "mouse", relatedTarget: document.body }),
    );
    await flush();
  });

test("another bot's newer request becomes a row: the card under the pointer stays the one that was read", async () => {
  useApp.setState({ threadData: { prod: approvalData() } });
  await render();
  assert.equal(featuredId(), "prod");
  const other = asking("fresh", "p-dev", "r9");
  await update({
    threads: { ...busy(), fresh: other.thread },
    threadData: { prod: approvalData(), fresh: other.data },
  });
  assert.equal(featuredId(), "prod", "the pinned request keeps the card");
  assert.ok(needsPanel().querySelector('[data-need-row="approval"]'), "the newer one is a row");
  await click(acceptButton());
  assert.deepEqual(
    dispatched.map((sent) => sent.threadId),
    ["prod"],
  );
});

test("the same chat asking again is another request: it doesn't slide under the pointer, and its first moment answers nothing", async () => {
  useApp.setState({ threads: { ...mains(), prod: busy().prod }, threadData: { prod: approvalData() } });
  await render();
  await enter("over", acceptButton()!);
  const again = asking("prod", "p-atlas", "r2b");
  await update({ threads: { ...mains(), prod: again.thread }, threadData: { prod: again.data } });
  assert.equal(featuredId(), null, "the pointer is in the panel: the new request waits as a row");
  await wait(FEATURE_WAIT);
  assert.equal(featuredId(), null, "for as long as it is there");
  await enter("out", needsPanel());
  await wait(FEATURE_WAIT);
  assert.equal(featuredId(), "prod", "once it left, the card rises");
  await rawClick(acceptButton()!);
  assert.equal(dispatched.length, 0, "a press in its first moment answers nothing");
  await click(acceptButton());
  assert.equal(dispatched.length, 1, "a press after that does");
});

test("after the receipt the next request rises, and a double click on Approve never answers it", async () => {
  const other = asking("next", "p-dev", "r7", 30);
  const two = { prod: busy().prod, next: other.thread };
  useApp.setState({ threads: { ...mains(), ...two }, threadData: { prod: approvalData(), next: other.data } });
  await render();
  const approve = acceptButton()!;
  await click(approve);
  await rawClick(approve);
  assert.equal(dispatched.length, 1, "the second press of a double click sends nothing");
  const gone = answered("accept");
  await update({
    threads: { ...mains(), prod: gone.threads.prod, next: other.thread },
    threadData: { prod: gone.threadData.prod, next: other.data },
  });
  assert.match(needsPanel().querySelector("[data-home-receipt]")!.textContent!, /Approved/);
  assert.equal(featuredId(), null, "the receipt has the place; the next one is a row");
  await wait(5_100);
  await wait(500);
  assert.ok(!needsPanel().querySelector("[data-home-receipt]"));
  assert.equal(featuredId(), "next");
  await rawClick(acceptButton()!);
  assert.equal(dispatched.length, 1, "the press that lands as the card rises answers nothing");
});

test("another request's receipt leaves the card, and the focus in it, where they are", async () => {
  const other = asking("side", "p-dev", "r8", 30);
  useApp.setState({
    threads: { ...mains(), prod: busy().prod, side: other.thread },
    threadData: { prod: approvalData(), side: other.data },
  });
  await render();
  acceptButton()!.focus();
  const before = acceptButton();
  Object.assign(other.data.requests.r8!, { status: "resolved", decision: "decline" });
  await update({
    threads: { ...mains(), prod: busy().prod, side: thread("side", "p-dev", "Chat side", 30) },
    threadData: { prod: approvalData(), side: { ...other.data, requests: { ...other.data.requests } } },
  });
  assert.match(needsPanel().querySelector("[data-home-receipt]")!.textContent!, /Declined/);
  assert.equal(featuredId(), "prod", "the card that waits stays");
  assert.ok(document.activeElement === before && before === acceptButton(), "and so does the focus in it");
  const order = needsPanel().querySelector("[data-home-featured]")!;
  assert.ok(
    order.compareDocumentPosition(needsPanel().querySelector("[data-home-receipt]")!) &
      window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the receipt is under the card, so it moves no button",
  );
});

test("only an accept is Approved: an expired or cancelled request, or one nobody says the end of, is not green", async () => {
  for (const [status, decision, words] of [
    ["expired", undefined, /Expired/],
    ["cancelled", undefined, /Cancelled/],
    ["resolved", undefined, /Resolved/],
    ["resolved", "decline", /Declined/],
  ] as const) {
    useApp.setState({ threads: busy(), threadData: { prod: approvalData() } });
    await render();
    await update(answered(decision, status));
    const receipt = needsPanel().querySelector("[data-home-receipt]")!;
    assert.match(receipt.textContent!, words);
    assert.doesNotMatch(receipt.textContent!, /Approved/);
    assert.equal(receipt.querySelector(".rich-tile")?.getAttribute("data-tint"), "neutral");
    await act(async () => root.unmount());
    root = createRoot(host);
    resetResolvedForTest();
  }
});

test("a request whose thread still calls it pending has no receipt until the thread says how it ended", async () => {
  useApp.setState({ threadData: { prod: approvalData() } });
  await render();
  const { threads, threadData } = answered("accept");
  await update({ threads });
  assert.ok(!needsPanel().querySelector("[data-home-receipt]"), "nothing is claimed yet");
  await update({ threadData });
  assert.match(needsPanel().querySelector("[data-home-receipt]")!.textContent!, /Approved/);
});

test("the full card is the first request that can be answered, not a newer failure", async () => {
  useApp.setState({
    threads: {
      ...mains(),
      prod: busy().prod,
      broke: thread("broke", "p-dev", "Broken", 0, {
        status: "failed",
        latestRunId: "x",
        latestRunCompletedAt: ago(0),
        activityRunStatus: "failed",
      }),
    },
    threadData: { prod: approvalData() },
  });
  await render();
  assert.ok(needsPanel().querySelector('[data-need-row="failed"]'), "the failure is listed");
  assert.equal(featuredId(), "prod");
});

test("a routine of Today opens that routine", async () => {
  useApp.setState({
    tasks: [task({ id: "sweep", title: "Inbox sweep", nextRunAt: new Date(now + 600_000).toISOString() })],
  });
  await render();
  await click(page().querySelector("[data-routine] button"));
  assert.equal(useApp.getState().page, "routines");
  assert.ok(host.querySelector('section[aria-label*="Inbox sweep"]') || /Inbox sweep/.test(host.textContent!));
});

test("on a phone a request's row of Home opens that request, not the list", async () => {
  phone = true;
  window.happyDOM.setViewport({ width: 390, height: 844 });
  try {
    useApp.setState({ page: "home" });
    await render();
    await click(needsPanel().querySelector('[data-need-row="question"] button'));
    assert.equal(useApp.getState().page, "needs");
    const pane = host.querySelector('section[aria-label="Selected request"]');
    assert.ok(pane, "the request is on screen");
    assert.match(pane!.textContent!, /Login refactor/);
  } finally {
    window.happyDOM.setViewport({ width: 1440, height: 900 });
  }
});

test("a bot at work that also waits on you shows its work in Working now, with no badge of the wait", async () => {
  await render();
  const row = workingPanel().querySelector('[data-working="atlas"]')!;
  assert.equal(row.querySelector("[data-avatar-state]")?.getAttribute("data-avatar-state"), "working");
  assert.equal(badgeKind(row), null);
});

test("first time: no bot yet, and the way to make one", async () => {
  useApp.setState({ bots: {}, threads: {} });
  await render();
  assert.match(page().textContent, /Meet your first bot/);
  // The frame (kIEHC) centres the welcome, in the middle of the page.
  const welcome = page().querySelector("h1")!.parentElement!;
  assert.ok(welcome.parentElement!.classList.contains("kin-scene-page"), "over the scene that fills the page");
  assert.equal(page().querySelector("textarea"), null);
  await click(buttons(page()).find((el) => el.textContent!.includes("Create my bot")));
  assert.equal(useApp.getState().dialog, "new-bot");
});

test("a bot with no Project yet can't be asked, but still has its card", async () => {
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

const dayAt = (days: number, hour: number) => {
  const when = new Date(now);
  when.setDate(when.getDate() + days);
  when.setHours(hour, 30, 0, 0);
  return when;
};

test("when an account renews follows the glossary's clock, and names the date once a weekday would mislead", async () => {
  await act(async () => setLocale("pt-BR"));
  try {
    assert.equal(renewalText(dayAt(0, 17).toISOString(), now), "Renova hoje às 17:30");
    assert.equal(renewalText(dayAt(1, 7).toISOString(), now), "Renova amanhã às 7:30", "no leading zero");
    const far = dayAt(9, 7);
    const date = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" }).format(far);
    assert.equal(renewalText(far.toISOString(), now), `Renova em ${date} às 7:30`);
  } finally {
    await act(async () => setLocale("en"));
  }
});
