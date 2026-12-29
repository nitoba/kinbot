// Rooms with discussions (delivery 6), driven the way a person does: the channel, its panel and the discussion's
// panel mounted for real in happy-dom, the store filled the way the gateway's lists fill it, and only the gateway's
// HTTP routes and T3's streams answered by the test.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://room-discussions.test/", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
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
window.HTMLElement.prototype.scrollIntoView = () => {};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "room-discussions-entry",
      resolveId: (id) => (id.endsWith("virtual:room-discussions") ? "\0room-discussions" : undefined),
      load: (id) =>
        id === "\0room-discussions"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { RoomWorkspace } from ${JSON.stringify(`${src}components/kinbot/RoomWorkspace.tsx`)};
             export { useApp, selectRoom, showRoom } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { closeDiscussionPanel } from ${JSON.stringify(`${src}lib/kinbot/discussionPanel.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:room-discussions", write: false },
});
const entry = entryChunk(bundle);
const dir = await mkdtemp(join(tmpdir(), "room-discussions-"));
const file = join(dir, "components.mjs");
await writeFile(file, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  RoomWorkspace,
  useApp,
  selectRoom,
  showRoom,
  t3,
  closeDiscussionPanel,
} = await import(pathToFileURL(file).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(dir, { recursive: true });
});

const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const member = (slug, name, color, shape, threadId) => ({
  slug,
  name,
  label: "",
  color,
  shape,
  avatarImage: null,
  threadId,
  status: "ready",
  model: null,
  runtimeMode: "auto",
  lastTurnAt: null,
});
const atlas = member("atlas", "Atlas", "green", "sphere", "ch-atlas");
const dev = member("dev", "Dev", "blue", "blob", "ch-dev");
const botOf = (slug, name, color, shape, over: { label?: string; adopted?: boolean } = {}) => ({
  slug,
  name,
  label: over.label ?? "",
  color,
  shape,
  hidden: false,
  primary: false,
  pinned: false,
  mainThreadId: `${slug}-main`,
  projectId: `p-${slug}`,
  avatarImage: null,
  ...over,
});
const bots = {
  atlas: botOf("atlas", "Atlas", "green", "sphere"),
  dev: botOf("dev", "Dev", "blue", "blob"),
  pesquisa: botOf("pesquisa", "Pesquisa", "violet", "blob", { label: "Research and papers" }),
  adotado: botOf("adotado", "Adotado", "gray", "sphere", { adopted: true }),
};
const settings = {
  mode: "roundtable",
  defaultResponder: "lead",
  lead: "atlas",
  model: "inherit",
  mentionPolicy: "anywhere",
  allowCrossMentions: true,
  maxWaves: 3,
  maxReplies: 10,
  memberTimeoutMin: 10,
  turnDeadlineMin: 20,
  notifications: true,
};
const channelRoom = (over = {}) => ({
  id: "room-1",
  name: "infra",
  description: "Servers, deploys and home backups",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: at(600),
  settings,
  members: [atlas, dev],
  formerMembers: [],
  parentId: null,
  turns: [
    {
      id: "t1",
      at: at(30),
      text: "@Atlas upgrade Debian tonight",
      mentions: ["atlas"],
      replyTo: null,
      status: "done",
      runs: [{ slug: "atlas", runId: "run-1", status: "replied", at: at(29) }],
    },
  ],
  ...over,
});
const childRoom = (id, over = {}) => ({
  ...channelRoom({
    id,
    name: `infra › ${id}`,
    description: "",
    parentId: "room-1",
    members: [
      { ...atlas, threadId: `${id}-atlas` },
      { ...dev, threadId: `${id}-dev` },
    ],
  }),
  turns: [
    {
      id: "c1",
      at: at(28),
      text: "@Atlas upgrade Debian on the server tonight…",
      mentions: ["atlas"],
      replyTo: null,
      status: "done",
      runs: [],
    },
  ],
  ...over,
});
const discussion = (id, title, over = {}) => ({
  id,
  title,
  state: { state: "active", reopenedAt: null },
  follow: "following",
  anchor: null,
  openedBy: { kind: "user" },
  openedAt: at(28),
  members: [
    { slug: "atlas", threadId: `${id}-atlas` },
    { slug: "dev", threadId: `${id}-dev` },
  ],
  replies: 3,
  lastActivityAt: at(4),
  running: false,
  ...over,
});
const resolvedState = {
  state: "resolved",
  by: { kind: "bot", slug: "atlas" },
  at: at(1500),
  summary: "Renewed 4 certificates, next renewal Feb 28",
};
const shell = (id, over = {}) => ({
  id,
  projectId: "p",
  title: id,
  status: "idle",
  activityRunStatus: null,
  activeRunId: null,
  latestRunId: null,
  pendingRuntimeRequest: null,
  ...over,
});

let root, host, calls, gateway;
const text = () => host.textContent.replace(/\s+/g, " ");
const find = (selector) => host.querySelector(selector);
const all = (selector) => [...host.querySelectorAll(selector)];
const buttonWith = (words) => all("button").find((element) => element.textContent.includes(words));
const button = (label) =>
  all("button").find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent).trim() === label ||
      element.textContent.trim() === label,
  );
const click = async (element) => {
  assert.ok(element, "the element to click exists");
  await act(async () => void element.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await settle();
};
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
};
/** A panel on its way out stays for its leave (190 ms), then goes. */
const leave = () => act(async () => new Promise((resolve) => setTimeout(resolve, 260)));
const type = async (element, value) => {
  const setter = Object.getOwnPropertyDescriptor(
    element instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype,
    "value",
  ).set;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
    element.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};

/** What the gateway answers; a test changes `gateway` to change what a list or a room says. */
const reset = (over: { rooms?: Record<string, unknown> } = {}) => {
  gateway = {
    rooms: { "room-1": channelRoom(), ...over.rooms },
    listing: [
      {
        id: "room-1",
        name: "infra",
        description: "Servers",
        members: [atlas, dev],
        discussions: [],
        joins: [],
        running: false,
      },
    ],
    ...over,
  };
  calls = [];
};
const list = () => gateway.listing;
const json = (value, status = 200) => Response.json(value, { status });
globalThis.fetch = async (input, init: { method?: string; body?: string } = {}) => {
  const url = new URL(String(input), "http://room-discussions.test");
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method, path: url.pathname, body });
  if (method === "GET" && url.pathname === "/api/rooms") return json({ rooms: list() });
  const roomMatch = /^\/api\/rooms\/([^/]+)$/.exec(url.pathname);
  if (method === "GET" && roomMatch && gateway.broken?.includes(roomMatch[1]))
    return json({ error: "the gateway failed" }, 500);
  if (method === "GET" && roomMatch)
    return gateway.rooms[roomMatch[1]]
      ? json({ room: gateway.rooms[roomMatch[1]] })
      : json({ error: "no such room" }, 404);
  const reply = gateway.reply?.(method, url.pathname, body);
  if (reply) return reply;
  return json({}, 500);
};

beforeEach(async () => {
  localStorage.clear();
  closeDiscussionPanel();
  reset();
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async () => ({});
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** The channel opened as the app opens it: the list first, then the room. */
const mount = async ({
  room = gateway.rooms["room-1"],
  summary = list()[0],
  threads = {},
  selected = "room-1",
} = {}) => {
  useApp.setState({
    bots,
    settings: { userName: "Nito", timezone: "UTC" },
    offline: false,
    auth: "ready",
    page: "room",
    selectedRoom: selected,
    roomView: room,
    roomStale: false,
    roomMissing: false,
    roomGone: false,
    roomError: null,
    rooms: { [summary.id]: summary },
    threads,
    threadData: {},
  });
  const Harness = () => h(RoomWorkspace, { roomId: useApp((state) => state.selectedRoom) });
  await act(async () => root.render(h(Harness)));
  await settle();
};

test("a room with no discussions says what they are and offers to start one; its welcome offers three ways to begin", async () => {
  reset({ rooms: { "room-1": channelRoom({ turns: [], description: "" }) } });
  await mount();
  assert.match(find("[data-room-panel]").textContent, /No discussions yet/);
  assert.match(
    find("[data-room-panel]").textContent,
    /When a bot's work takes more than one message, it opens a discussion here\./,
  );
  assert.ok(button("New discussion"));
  assert.match(text(), /Welcome to #infra/);
  assert.match(text(), /@Atlas when should I plant tomatoes\?/);
  assert.match(text(), /Add Pesquisa/, "a bot outside the room is offered, an adopted project is not");
  assert.doesNotMatch(text(), /Adotado/);
  assert.match(text(), /Set the room topic/);
  assert.equal(find("textarea").getAttribute("placeholder"), "Message #infra · @ to call a bot");
  await click(buttonWith("@Atlas when should I plant tomatoes?"));
  assert.equal(find("textarea").value, "@Atlas ", "a suggestion puts its words in the composer");
});

test("the panel lists discussions as Needs you, Working and Not working, and a pending approval in a discussion puts it first", async () => {
  const disc = [
    discussion("ask", "Free up backup disk", { lastActivityAt: at(60) }),
    discussion("live", "Server update", { replies: 12, running: true }),
    discussion("quiet", "Backup failure", { follow: "muted", lastActivityAt: at(5) }),
    discussion("done", "Renew TLS certificates", { state: resolvedState }),
  ];
  const summary = { ...list()[0], discussions: disc };
  await mount({
    summary,
    threads: { "ask-dev": shell("ask-dev", { pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }) },
  });
  const groups = all("[data-discussion-group]").map((group) => [
    group.getAttribute("data-discussion-group"),
    all("[data-discussion-row]")
      .filter((row) => group.contains(row))
      .map((row) => row.getAttribute("data-discussion-row")),
  ]);
  assert.deepEqual(groups, [
    ["needs-you", ["ask"]],
    ["working", ["live"]],
    ["stopped", ["quiet", "done"]],
  ]);
  const row = (id) => find(`[data-discussion-row="${id}"]`).textContent;
  assert.match(row("ask"), /Dev is waiting for your OK/);
  assert.match(row("live"), /Working…/);
  assert.ok(find('[data-discussion-row="quiet"] [aria-label="Muted"]'), "a muted discussion shows its icon");
  assert.match(row("done"), /Renewed 4 certificates/);
  assert.match(text(), /Needs you1/);
});

test("a room with a project folder says it under its name, and a topic shows who passed it to whom and opens the files a reply names", async () => {
  const folder = { path: "/home/ana/Documentos/video", usable: true, members: [] };
  const said = (id, thread, words, minutes) => ({
    id,
    threadId: thread,
    runId: `run-${id}`,
    type: "assistant_message",
    status: "completed",
    text: words,
    ordinal: 2,
    updatedAt: at(minutes),
    startedAt: at(minutes),
    completedAt: at(minutes),
  });
  gateway.rooms["room-1"] = channelRoom({ folder });
  gateway.rooms["d1"] = childRoom("d1", {
    folder,
    turns: [
      {
        ...childRoom("d1").turns[0],
        runs: [
          { slug: "atlas", runId: "run-a", status: "replied", at: at(20) },
          { slug: "dev", runId: "run-b", status: "replied", at: at(10), viaBot: true },
        ],
      },
    ],
  });
  const asked = [];
  const answer = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://room-discussions.test");
    if (url.pathname !== "/api/rooms/d1/folder/files") return answer(input, init);
    asked.push(url.searchParams.getAll("path"));
    return Response.json({
      files: [
        { asked: "x", path: "cenas/roteiro.md", kind: "text", size: 2048, url: "/api/rooms/d1/folder/file?path=x" },
      ],
    });
  };
  try {
    await mount({
      room: gateway.rooms["room-1"],
      summary: { ...list()[0], discussions: [discussion("d1", "Bocejo")] },
    });
    assert.match(find("[data-room-panel]").textContent, /videoEveryone uses this folder/);
    await click(find('[data-discussion-row="d1"]'));
    await act(async () =>
      useApp.setState({
        threadData: {
          "d1-atlas": {
            items: { a: said("a", "d1-atlas", "Está em `cenas/roteiro.md`. @Dev, é com você.", 20) },
            runs: {},
            requests: {},
            subagents: {},
          },
          "d1-dev": { items: { b: said("b", "d1-dev", "Pronto.", 10) }, runs: {}, requests: {}, subagents: {} },
        },
      }),
    );
    await settle();
    const panel = () => find('[data-discussion-panel="d1"]').textContent;
    assert.match(panel(), /Está em[\s\S]*Atlas passed it to Dev[\s\S]*Pronto\./, "between the two replies");
    assert.equal(all("[data-handoff]").length, 1);
    assert.deepEqual(asked, [["cenas/roteiro.md"]], "a reply that names no file asks nothing");
    assert.match(find(".kin-room-file").textContent, /roteiro\.mdcenas\s·\s2\skBOpen/);
  } finally {
    globalThis.fetch = answer;
  }
});

const left = (id, startedAt) => ({ id, item: "i", threadId: "x", what: "Render", startedAt });
test("while only a command runs, the room and the topic have their Stop, and a bot that didn't go on says why", async () => {
  const turn = (room, work, more = {}) => ({
    ...room,
    turns: [
      { ...room.turns[0], runs: [{ slug: "atlas", runId: "run-1", status: "replied", at: at(20), work }], ...more },
    ],
  });
  gateway.rooms["room-1"] = turn(channelRoom(), [left("w1", at(20))]);
  gateway.rooms["d1"] = turn(childRoom("d1"), [left("w2", at(12))], {
    skipped: [{ slug: "dev", reasons: ["room-folder"] }],
  });
  gateway.reply = () => json({ ok: true });
  const work = [{ id: "w2", slug: "atlas", what: "Render", startedAt: at(12) }];
  gateway.listing = [{ ...list()[0], discussions: [discussion("d1", "Bocejo", { work })] }];
  await mount({ room: gateway.rooms["room-1"] });
  const row = find('[data-discussion-row="d1"]');
  assert.deepEqual(
    [row.getAttribute("data-group"), /A command of Atlas's.*12 min/u.test(row.textContent)],
    ["working", true],
  );
  await click(find(".kin-send[data-stop]"));
  assert.ok(calls.some(({ method, path }) => method === "POST" && path === "/api/rooms/room-1/stop"));
  await click(find('[data-discussion-row="d1"]'));
  assert.match(
    find('[data-discussion-panel="d1"]').textContent,
    /Dev didn't go on: the room no longer uses the same folder/,
  );
  await click(button("Stop the discussion"));
  assert.ok(calls.some(({ method, path }) => method === "POST" && path === "/api/rooms/d1/stop"));
});

test("a discussion's card sits under the reply it hangs from, and opens its panel with the quoted message and the replies", async () => {
  const reply = {
    id: "m1",
    threadId: "ch-atlas",
    runId: "run-1",
    type: "assistant_message",
    status: "completed",
    text: "On it. This takes a few steps, so I opened a discussion for it.",
    ordinal: 2,
    updatedAt: at(29),
    startedAt: at(29),
    completedAt: at(29),
  };
  const disc = discussion("d1", "Server update", { anchor: { turnId: "t1", slug: "atlas" }, replies: 12 });
  gateway.rooms["d1"] = childRoom("d1");
  const summary = { ...list()[0], discussions: [disc] };
  await mount({ summary, threads: { "d1-atlas": shell("d1-atlas") } });
  await act(async () =>
    useApp.setState({ threadData: { "ch-atlas": { items: { m1: reply }, runs: {}, requests: {}, subagents: {} } } }),
  );
  await settle();
  const card = find('[data-discussion-card="d1"]');
  assert.ok(card, "the card is in the channel");
  assert.match(card.textContent, /Server update/);
  assert.match(card.textContent, /12 replies · last 4 min ago/);
  const bubble = all("[data-message-body=markdown]").find((element) => /opened a discussion/.test(element.textContent));
  assert.ok(bubble.closest(".items-start").nextElementSibling?.contains(card), "right under the bot's own reply");
  assert.ok(!find("[data-discussion-panel]"), "nothing is open yet");
  await click(card);
  const panel = find('[data-discussion-panel="d1"]');
  assert.ok(panel, "the card opens the panel");
  assert.match(panel.textContent, /Server update/);
  assert.match(panel.textContent, /#infra · Atlas and Dev/);
  assert.match(find("[data-origin-quote]").textContent, /@Atlas upgrade Debian on the server tonight…/);
  assert.ok(panel.querySelector("textarea[aria-label='Reply here…']"), "the composer says where it replies");
  assert.ok(
    calls.some((call) => call.method === "GET" && call.path === "/api/rooms/d1"),
    "its room was loaded like any room",
  );
  await click(button("Close the discussion"));
  assert.ok(find("[data-discussion-panel][data-leaving]"), "it slides away first");
  await leave();
  assert.ok(!find("[data-discussion-panel]"), "and then it is gone");
});

test("every discussion card starts where the bot replies do, under a shown reply or alone in the channel", async () => {
  const reply = {
    id: "m1",
    threadId: "ch-atlas",
    runId: "run-1",
    type: "assistant_message",
    status: "completed",
    text: "On it, I opened a discussion for it.",
    ordinal: 2,
    updatedAt: at(29),
    startedAt: at(29),
    completedAt: at(29),
  };
  const anchored = discussion("d1", "Server update", { anchor: { turnId: "t1", slug: "atlas" } });
  const alone = discussion("d2", "Backup failure");
  const waiting = discussion("d3", "Free up backup disk");
  await mount({
    summary: { ...list()[0], discussions: [anchored, alone, waiting] },
    threads: { "d3-atlas": shell("d3-atlas", { pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }) },
  });
  await act(async () =>
    useApp.setState({ threadData: { "ch-atlas": { items: { m1: reply }, runs: {}, requests: {}, subagents: {} } } }),
  );
  await settle();
  const bubble = all("[data-message-body=markdown]").find((element) => /opened a discussion/.test(element.textContent));
  assert.ok(bubble, "the anchor reply is shown");
  const cards = ["d1", "d2", "d3"].map((id) => find(`[data-discussion-card="${id}"]`));
  assert.ok(cards.every(Boolean), "all three cards are in the channel");
  assert.ok(find('[data-discussion-card="d3"][data-waiting]'), "the third is the approval card");
  const timeline = find(".chat-messages");
  /** The classes between a card and the channel's timeline: what decides where the card starts. */
  const placement = (card) => {
    const chain = [];
    for (let element = card.parentElement; element && element !== timeline; element = element.parentElement)
      chain.push(element.className);
    return chain.join(" > ");
  };
  const [underReply, ...elsewhere] = cards.map(placement);
  for (const other of elsewhere) assert.equal(other, underReply, "one placement for every card");
});

test("a reply in the panel goes to the discussion's room, with the participants it @mentions", async () => {
  const disc = discussion("d1", "Server update");
  gateway.rooms["d1"] = childRoom("d1");
  gateway.reply = (method, path) =>
    method === "POST" && path === "/api/rooms/d1/messages"
      ? Response.json({ turn: { id: "c2" } }, { status: 202 })
      : null;
  await mount({ summary: { ...list()[0], discussions: [disc] } });
  await click(find('[data-discussion-row="d1"]'));
  await type(find("[data-discussion-panel] textarea"), "@Dev check the containers");
  await click(button("Send reply"));
  const sent = calls.find((call) => call.method === "POST" && call.path === "/api/rooms/d1/messages");
  assert.deepEqual(sent.body, { text: "@Dev check the containers", mentions: ["dev"] });
  assert.equal(find("[data-discussion-panel] textarea").value, "", "the composer empties once it is sent");
});

test("the follow menu changes how the user follows it; approvals always break through mute", async () => {
  gateway.rooms["d1"] = childRoom("d1");
  gateway.reply = (method, path, body) =>
    method === "PATCH" && path === "/api/rooms/room-1/discussions/d1"
      ? Response.json({ discussion: discussion("d1", "Server update", { follow: body.follow }) })
      : null;
  await mount({ summary: { ...list()[0], discussions: [discussion("d1", "Server update")] } });
  await click(find('[data-discussion-row="d1"]'));
  const trigger = button("Following");
  assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
  await click(trigger);
  const items = all('[role="menuitemradio"]');
  assert.deepEqual(
    items.map((item) => item.textContent.replace(/\s+/g, " ").trim()),
    ["FollowingNotify on every reply", "Only mentionsNotify when a bot needs you", "MutedNo unread, no notifications"],
  );
  assert.equal(items[0].getAttribute("aria-checked"), "true");
  assert.match(find('[role="menu"]').textContent, /Approvals always break through mute/);
  gateway.listing = [{ ...list()[0], discussions: [discussion("d1", "Server update", { follow: "muted" })] }];
  await click(items[2]);
  const patch = calls.find((call) => call.method === "PATCH");
  assert.deepEqual(patch.body, { follow: "muted" });
  assert.ok(!find('[role="menu"]'), "the menu closes");
  assert.ok(button("Muted"), "the button shows the level it is now");
  assert.ok(find('[data-discussion-row="d1"] [aria-label="Muted"]'), "and so does the panel's row");
});

test("the user resolves a discussion, and a resolved one says by whom and offers Reopen instead of a composer", async () => {
  gateway.rooms["d1"] = childRoom("d1");
  const states = [];
  gateway.reply = (method, path, body) => {
    if (method !== "PATCH" || path !== "/api/rooms/room-1/discussions/d1") return null;
    states.push(body);
    const state =
      body.state === "resolved"
        ? { state: "resolved", by: { kind: "user" }, at: at(0), summary: "Marked as resolved." }
        : { state: "active", reopenedAt: at(0) };
    gateway.listing = [{ ...list()[0], discussions: [discussion("d1", "Server update", { state })] }];
    return Response.json({ discussion: gateway.listing[0].discussions[0] });
  };
  await mount({ summary: { ...list()[0], discussions: [discussion("d1", "Server update")] } });
  await click(find('[data-discussion-row="d1"]'));
  await click(button("Mark as resolved"));
  assert.deepEqual(states, [{ state: "resolved" }]);
  assert.match(find("[data-resolved-bar]").textContent, /Resolved by you/);
  assert.ok(!find("[data-discussion-panel] textarea"), "the composer is gone");
  assert.equal(
    find('[data-discussion-row="d1"]').closest("[data-discussion-group]").getAttribute("data-discussion-group"),
    "stopped",
  );
  await click(find("[data-resolved-bar] button"));
  assert.deepEqual(states, [{ state: "resolved" }, { state: "active" }]);
  assert.ok(!find("[data-resolved-bar]"));
  assert.ok(find("[data-discussion-panel] textarea"), "reopened, it can be answered again");
  assert.equal(
    find('[data-discussion-row="d1"]').closest("[data-discussion-group]").getAttribute("data-discussion-group"),
    "stopped",
  );
  assert.doesNotMatch(find('[data-discussion-row="d1"]').textContent, /Resolved/);
});

test("a resolved discussion by a bot reads 'Resolved by Atlas' with its summary, and 'Reopen to reply' stands where the composer was", async () => {
  gateway.rooms["d1"] = childRoom("d1");
  gateway.reply = (method) =>
    method === "PATCH"
      ? Response.json({
          discussion: discussion("d1", "Renew TLS certificates", { state: { state: "active", reopenedAt: at(0) } }),
        })
      : null;
  await mount({
    summary: { ...list()[0], discussions: [discussion("d1", "Renew TLS certificates", { state: resolvedState })] },
  });
  await click(find('[data-discussion-row="d1"]'));
  assert.match(find("[data-resolved-bar]").textContent, /Resolved by Atlas · [A-Z][a-z]{2} \d{1,2}:\d{2}\s?(AM|PM)/);
  assert.match(find("[data-resolved-bar]").textContent, /Renewed 4 certificates, next renewal Feb 28/);
  await click(button("Reopen to reply"));
  assert.deepEqual(calls.find((call) => call.method === "PATCH").body, { state: "active" });
});

test("New discussion opens one in the channel and its panel", async () => {
  const opened = discussion("d9", "Plan the trip", { replies: 0 });
  gateway.rooms["d9"] = childRoom("d9", { name: "infra › Plan the trip" });
  gateway.reply = (method, path) => {
    if (method === "POST" && path === "/api/rooms/room-1/discussions") {
      gateway.listing = [{ ...list()[0], discussions: [opened] }];
      return Response.json({ discussion: opened }, { status: 201 });
    }
    return null;
  };
  await mount();
  await click(button("New discussion"));
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog, "a form asks for a title");
  const submit = [...dialog.querySelectorAll("button")].find((element) =>
    element.textContent.includes("Open discussion"),
  );
  assert.equal(submit.disabled, true, "a title is required");
  await type(dialog.querySelector("input[type=text], input:not([type])"), "Plan the trip");
  await type(dialog.querySelector("textarea"), "@Dev book it");
  await click(
    [...dialog.querySelectorAll("input[type=checkbox]")].find((box) =>
      box.closest("label").textContent.includes("Dev"),
    ),
  );
  await click(submit);
  const post = calls.find((call) => call.method === "POST" && call.path === "/api/rooms/room-1/discussions");
  assert.deepEqual(post.body, { title: "Plan the trip", members: ["atlas"], text: "@Dev book it" });
  assert.ok(!document.querySelector('[role="dialog"]'), "the form closes");
  assert.ok(find('[data-discussion-panel="d9"]'), "and the new discussion opens");
  assert.ok(find('[data-discussion-row="d9"]'), "and is listed");
});

test("an @ lists the bots in the room and the ones outside it, sending adds the outside one with a line to Undo, and Undo calls the route", async () => {
  const sent = [];
  gateway.reply = (method, path, body) => {
    if (method === "POST" && path === "/api/rooms/room-1/messages") {
      sent.push(body);
      gateway.rooms["room-1"] = channelRoom({
        members: [atlas, dev, member("pesquisa", "Pesquisa", "violet", "blob", "ch-pesquisa")],
        turns: [
          ...gateway.rooms["room-1"].turns,
          { id: "t2", at: at(0), text: body.text, mentions: body.mentions, replyTo: null, status: "running", runs: [] },
        ],
      });
      gateway.listing = [
        {
          ...list()[0],
          members: gateway.rooms["room-1"].members,
          joins: [
            { id: "j1", roomId: "room-1", slug: "pesquisa", at: at(0), turnId: "t2", undoneAt: null, canUndo: true },
          ],
        },
      ];
      return Response.json({ turn: { id: "t2" } }, { status: 202 });
    }
    if (method === "POST" && path === "/api/rooms/room-1/joins/j1/undo") {
      gateway.rooms["room-1"] = channelRoom({
        turns: gateway.rooms["room-1"].turns,
        formerMembers: [member("pesquisa", "Pesquisa", "violet", "blob", "ch-pesquisa")],
      });
      gateway.listing = [
        {
          ...list()[0],
          members: [atlas, dev],
          joins: [
            { id: "j1", roomId: "room-1", slug: "pesquisa", at: at(0), turnId: "t2", undoneAt: at(0), canUndo: false },
          ],
        },
      ];
      return Response.json({ join: gateway.listing[0].joins[0] });
    }
    return null;
  };
  await mount();
  const composer = find("textarea");
  await type(composer, "@");
  const menu = find('[role="listbox"]');
  assert.ok(menu, "the picker opens");
  const labels = all('[role="presentation"]').map((label) => label.textContent);
  assert.deepEqual(labels, ["In #infra", "Not in #infra"]);
  const options = all('[role="option"]').map((option) => [
    option.getAttribute("aria-label"),
    option.hasAttribute("data-outside"),
  ]);
  assert.deepEqual(
    options,
    [
      ["Atlas", false],
      ["Dev", false],
      ["Pesquisa, adds to room", true],
    ],
    'the room\'s bots first, then the ones outside, and no "all" row',
  );
  assert.match(menu.textContent, /Research and papers/);
  assert.match(menu.textContent, /Adds to room/);
  assert.doesNotMatch(menu.textContent, /Adotado/, "an adopted project cannot join a room");
  await act(
    async () =>
      void find('[role="option"][data-outside]').dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })),
  );
  assert.equal(find("textarea").value, "@Pesquisa ");
  await type(find("textarea"), "@Pesquisa any Debian 13 notes that could break Docker?");
  await act(
    async () =>
      void find("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await settle();
  assert.deepEqual(sent, [
    {
      text: "@Pesquisa any Debian 13 notes that could break Docker?",
      mentions: ["pesquisa"],
      replyTo: null,
      attachments: [],
    },
  ]);
  const line = find("[data-join-line=j1]");
  assert.ok(line, "the channel says what happened");
  assert.match(line.textContent, /You added Pesquisa to #infra · it can read this channel from now on/);
  await click([...line.querySelectorAll("button")].find((element) => element.textContent === "Undo"));
  assert.ok(
    calls.some((call) => call.method === "POST" && call.path === "/api/rooms/room-1/joins/j1/undo"),
    "Undo calls the route",
  );
  assert.ok(!find("[data-join-line]"), "a join taken back leaves no line");
});

test("only a pick from the outside section adds a bot; a typed @Name or a pick whose text was deleted does not", async () => {
  const sent = [];
  gateway.reply = (method, path, body) => {
    if (method === "POST" && path === "/api/rooms/room-1/messages") {
      sent.push(body.mentions);
      return Response.json({ turn: { id: `t${sent.length + 1}` } }, { status: 202 });
    }
    return null;
  };
  await mount();
  const enter = async () => {
    await act(
      async () =>
        void find("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await settle();
  };
  const pickOutside = async () => {
    await type(find("textarea"), "@");
    await act(
      async () =>
        void find('[role="option"][data-outside]').dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })),
    );
  };

  await type(find("textarea"), "@Pesquisa and @Atlas, any Debian notes?");
  await enter();
  await pickOutside();
  await type(find("textarea"), "@Pesquisa any Debian notes?");
  await enter();
  await pickOutside();
  await type(find("textarea"), "@Atlas any Debian notes?");
  await enter();
  await type(find("textarea"), "@Pesquisa typed again after the last send");
  await enter();

  assert.deepEqual(sent, [["atlas"], ["pesquisa"], ["atlas"], []]);
});

test("a join that can no longer be undone has no Undo", async () => {
  const summary = {
    ...list()[0],
    joins: [{ id: "j1", roomId: "room-1", slug: "dev", at: at(5), turnId: "t1", undoneAt: null, canUndo: false }],
  };
  await mount({ summary });
  const line = find("[data-join-line=j1]");
  assert.ok(line);
  assert.equal([...line.querySelectorAll("button")].length, 0);
});

test("the strip above the composer says who is at work and on what, one row each when several are", async () => {
  const disc = discussion("d1", "Server update");
  const summary = { ...list()[0], discussions: [disc] };
  const running = (over = {}) =>
    shell("x", { status: "running", activityRunStatus: "running", activityRunStartedAt: at(4), ...over });
  await mount({ summary, threads: { "d1-atlas": running(), "ch-dev": running({ activityRunStartedAt: at(0.3) }) } });
  const rows = all("[data-room-activity] li").map((row) => row.textContent.replace(/\s+/g, " ").trim());
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^Dev · answering in #infra\s?\d+ s$/, "the channel's work first");
  assert.match(rows[1], /^Atlas · working in “Server update”\s?\d+ min$/);
  const chips = all("[data-room-activity] li .kin-face-badge");
  assert.deepEqual(
    chips.map((chip) => chip.getAttribute("data-kind")),
    ["working", "working"],
    "each face in the strip says it is working",
  );
  await act(async () => useApp.setState({ threads: { "d1-atlas": running() } }));
  await settle();
  assert.ok(!find("[data-room-activity] li"), "one at work is a sentence");
  assert.equal(find("[data-room-activity]").textContent.trim(), "Atlas is working in “Server update” · Dev is idle");
  await act(async () => useApp.setState({ threads: {} }));
  await settle();
  assert.equal(find("[data-room-activity]").textContent.trim(), "Atlas and Dev are here and ready");
});

test("an approval waiting in a discussion shows in the channel as a card that opens it", async () => {
  const disc = discussion("d1", "Free up backup disk");
  gateway.rooms["d1"] = childRoom("d1");
  await mount({
    summary: { ...list()[0], discussions: [disc] },
    threads: { "d1-atlas": shell("d1-atlas", { pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }) },
  });
  const card = find('[data-discussion-card="d1"]');
  assert.match(card.textContent, /Approval waiting in “Free up backup disk”/);
  assert.match(card.textContent, /Review/);
  await click(card);
  assert.ok(find('[data-discussion-panel="d1"]'), "Review opens the discussion");
});

test("opening a discussion's own link opens its channel with the panel", async () => {
  gateway.rooms["d1"] = childRoom("d1");
  gateway.listing = [{ ...list()[0], discussions: [discussion("d1", "Server update")] }];
  // `?room=<discussion>` is what a push notification carries: the app selects that room first.
  useApp.setState({
    bots,
    settings: { userName: "Nito", timezone: "UTC" },
    offline: false,
    auth: "ready",
    rooms: { "room-1": gateway.listing[0] },
    threads: {},
    threadData: {},
  });
  selectRoom("d1");
  const Harness = () => h(RoomWorkspace, { roomId: useApp((state) => state.selectedRoom) });
  await act(async () => root.render(h(Harness)));
  await settle();
  await settle();
  assert.equal(useApp.getState().selectedRoom, "room-1", "the channel is the page");
  assert.ok(find('[data-discussion-panel="d1"]'), "and the discussion is open beside it");
  assert.ok(find("[data-room-panel]"));
  assert.match(find("[data-room-panel]").textContent, /Server update/);
});

test("a discussion that cannot be loaded says so and tries again; one that was deleted says it is gone", async () => {
  const disc = discussion("d1", "Server update");
  gateway.broken = ["d1"];
  await mount({ summary: { ...list()[0], discussions: [disc] } });
  await click(find('[data-discussion-row="d1"]'));
  assert.match(find("[data-discussion-panel]").textContent, /Couldn't load this discussion/);
  gateway.broken = [];
  gateway.rooms["d1"] = childRoom("d1");
  await click(button("Try again"));
  assert.match(find("[data-discussion-panel]").textContent, /@Atlas upgrade Debian on the server tonight…/);
  delete gateway.rooms["d1"];
  await click(button("Close the discussion"));
  await leave();
  await click(find('[data-discussion-row="d1"]'));
  assert.match(find("[data-discussion-panel]").textContent, /This discussion no longer exists/);
});

// ---- Round 6b: the channel's header and layout (frames 03 · Room) ----

const botReply = {
  id: "m1",
  threadId: "ch-atlas",
  runId: "run-1",
  type: "assistant_message",
  status: "completed",
  text: "On it. This takes a few steps, so I opened a discussion for it.",
  ordinal: 2,
  updatedAt: at(29),
  startedAt: at(29),
  completedAt: at(29),
};
const withReply = () =>
  act(async () =>
    useApp.setState({ threadData: { "ch-atlas": { items: { m1: botReply }, runs: {}, requests: {}, subagents: {} } } }),
  );

test("the header reads '# infra · channel' on the left, with the members' faces and count and a search button", async () => {
  await mount();
  const header = find("[data-room-header]");
  assert.ok(header, "the channel has its header");
  assert.match(header.textContent.replace(/\s+/g, " "), /infra\s*· channel/);
  assert.ok(!/Panel|Roundtable/.test(header.textContent), "the mode is not part of the title any more");
  assert.ok(!header.className.includes("justify-center"), "left-aligned, not a centred pill");
  assert.ok(header.querySelector("h1"), "the title is the page's heading");
  const faces = button("2 bots, room details and member threads");
  assert.ok(faces, "the faces say how many bots are in the room");
  assert.match(faces.textContent, /2 bots/);
  assert.match(faces.getAttribute("title"), /Roundtable/, "the mode is in the tooltip");
  await click(faces);
  assert.match(text(), /Room details|Left the room|Ready/, "the faces open the member list");
  const search = header.querySelector('button[aria-label="Search"]');
  assert.ok(search, "a search button");
  await click(search);
  assert.equal(useApp.getState().dialog, "search", "it opens ⌘K");
});

const line = (element) => element.closest(".items-start").parentElement;
test("in a room everyone sits on the left: You has an avatar and a name and time header, nobody is right-aligned", async () => {
  await mount();
  await withReply();
  await settle();
  const mine = find('[data-room-author="you"]');
  assert.ok(mine, "your message is a channel message");
  assert.match(mine.textContent, /You/);
  assert.match(mine.textContent, /Atlas upgrade Debian tonight/);
  assert.ok(mine.querySelector("time"), "with the time in its header");
  assert.equal(mine.textContent.includes("N"), true, "your initial is the avatar");
  const timeline = find(".chat-messages");
  assert.ok(!timeline.querySelector(".items-end"), "no right-aligned bubble anywhere in the channel");
  assert.ok(find("[data-message-body=markdown]"), "the bot's reply is there too");
  assert.ok(
    line(mine) !== line(find("[data-message-body=markdown]")) &&
      timeline.contains(line(mine)) &&
      line(mine).className === line(find("[data-message-body=markdown]")).className,
    "you and the bot are lines of the same column",
  );
});

/** The channel opened the way the app opens it (sidebar, Needs you, `?room=`, ⌘K), not by setting the store. */
const openRoom = async (open: (id: string) => void, threadData = {}) => {
  useApp.setState({
    bots,
    settings: { userName: "Nito", timezone: "UTC" },
    offline: false,
    auth: "ready",
    rooms: { "room-1": list()[0] },
    threads: {},
    threadData,
  });
  await act(async () => open("room-1"));
  const Harness = () => {
    const id = useApp((state) => state.selectedRoom);
    return id ? h(RoomWorkspace, { roomId: id }) : null;
  };
  await act(async () => root.render(h(Harness)));
  await settle();
  await act(async () => useApp.setState({ threadData }));
  await settle();
};
const leaveRoom = async () => {
  await act(async () => selectRoom(null));
  await settle();
};
const atlasThread = { "ch-atlas": { items: { m1: botReply }, runs: {}, requests: {}, subagents: {} } };

test("in a room a bot's message is plain text under its author line, and yours is on the right in a bubble", async () => {
  const css = document.createElement("style");
  css.textContent = [
    await readFile(new URL("../src/kinbot.css", import.meta.url), "utf8"),
    await readFile(new URL("../src/conversation.css", import.meta.url), "utf8"),
    await readFile(new URL("../src/chat-width.css", import.meta.url), "utf8"),
  ].join("\n");
  document.head.append(css);
  try {
    await mount();
    await withReply();
    await settle();
    const mine = find('[data-room-author="you"] [data-message-body=plain]');
    const style = window.getComputedStyle(find("[data-message-body=markdown]"));
    assert.equal(style.boxShadow, "none", "no ring");
    assert.equal(style.borderBottomLeftRadius, "0px", "no tail");
    assert.equal(style.paddingLeft, "0px", "flush with the author line");
    assert.equal(style.fontSize, "14px", "the boards' 14 px");
    assert.ok(["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor), "no fill");
    const row = find('[data-room-author="you"]');
    assert.ok(row.hasAttribute("data-yours"));
    assert.equal(window.getComputedStyle(row).flexDirection, "row-reverse", "yours is on the right");
    assert.equal(window.getComputedStyle(mine).paddingLeft, "14px", "in a bubble");
  } finally {
    css.remove();
  }
});

test("a mention in a room is the bot's face and name on its colour, and reads @Name when copied", async () => {
  await mount();
  await withReply();
  await settle();
  const mentions = all('[data-room-author="you"] .bot-mention');
  assert.ok(mentions.length > 0, "the person's message mentions a bot");
  for (const mention of mentions) {
    assert.match(mention.textContent, /^@\w+$/, "the text reads @Name");
    assert.ok(mention.classList.contains("kin-called"), "marked");
    assert.ok(mention.querySelector("svg"), "with its face");
  }
});

test("the room's composer has + @ / and a mic, and @ opens the bot picker", async () => {
  await mount();
  const labels = all(".chat-composer .composer-controls button").map((control) => control.getAttribute("aria-label"));
  for (const label of ["Composer actions", "Mention a bot or a chat", "Commands", "Dictate"])
    assert.ok(labels.includes(label), `the composer has ${label}`);
  assert.ok(
    find(".composer-controls").className.includes("kin-composer-wide"),
    "the input on its own row, the tools under it",
  );
  await click(find('button[aria-label="Mention a bot or a chat"]'));
  await settle();
  assert.equal(find("textarea").value, "@", "@ types the @");
  assert.ok(find('[role="listbox"]'), "and the picker opens");
});

test("'New since' goes where the first unseen message from someone else starts, and stays for the visit", async () => {
  useApp.setState({ roomSeen: { "room-1": at(40) } });
  await openRoom(selectRoom, atlasThread);
  const divider = find("[data-new-since]");
  assert.ok(divider, "the bot's reply came after the room was last seen");
  assert.match(divider.textContent, /^New since \d{1,2}:\d{2}/);
  assert.equal(divider.getAttribute("role"), "separator");
  const order = [
    ...find(".chat-messages").querySelectorAll("[data-room-author], [data-new-since], [data-message-body=markdown]"),
  ];
  assert.ok(
    order.indexOf(find('[data-room-author="you"]')) < order.indexOf(divider) &&
      order.indexOf(divider) < order.indexOf(find("[data-message-body=markdown]")),
    "your message, then the divider, then what is new",
  );
  assert.ok(Date.parse(useApp.getState().roomSeen["room-1"]) > Date.now() - 5000, "opening the room marked it seen");
  await act(async () => selectRoom("room-1"));
  await settle();
  assert.ok(find("[data-new-since]"), "the divider stays while the room is open, even when it is picked again");
  await leaveRoom();
});

test("leaving a room and coming back through ⌘K puts 'New since' above what someone else wrote meanwhile", async () => {
  useApp.setState({ roomSeen: {} });
  await openRoom(selectRoom, atlasThread);
  assert.ok(!find("[data-new-since]"), "a first visit has nothing to be new since");
  await leaveRoom();
  const later = new Date(Date.now() + 60_000).toISOString();
  gateway.rooms["room-1"] = channelRoom({
    turns: [
      ...channelRoom().turns,
      {
        id: "t2",
        at: later,
        text: "@Dev check the backups",
        mentions: ["dev"],
        replyTo: null,
        status: "done",
        runs: [{ slug: "dev", runId: "run-2", status: "replied", at: later }],
      },
    ],
  });
  const devReply = {
    ...botReply,
    id: "m2",
    threadId: "ch-dev",
    runId: "run-2",
    text: "Backups are fine.",
    updatedAt: later,
    startedAt: later,
    completedAt: later,
  };
  await openRoom(showRoom, {
    ...atlasThread,
    "ch-dev": { items: { m2: devReply }, runs: {}, requests: {}, subagents: {} },
  });
  const divider = find("[data-new-since]");
  assert.ok(divider, "Dev answered after the last visit");
  const order = [...find(".chat-messages").querySelectorAll("[data-new-since], [data-message-body=markdown]")];
  const replies = order.filter((element) => element !== divider);
  assert.match(replies[0].textContent, /On it/);
  assert.match(replies.at(-1).textContent, /Backups are fine/);
  assert.ok(
    order.indexOf(replies[0]) < order.indexOf(divider) && order.indexOf(divider) < order.indexOf(replies.at(-1)),
    "Atlas's reply was seen; the divider sits above Dev's",
  );
  await leaveRoom();
});

test("no 'New since' when nothing came after the last visit", async () => {
  useApp.setState({ roomSeen: { "room-1": at(10) } });
  await openRoom(selectRoom, atlasThread);
  assert.ok(!find("[data-new-since]"), "the reply was seen at the last visit");
  await leaveRoom();
});

test("a discussion's card ends in a chevron, and an approval waiting is a pill with a hand and a chevron", async () => {
  const disc = discussion("d1", "Server update", { replies: 12 });
  const needs = discussion("d2", "Free up backup disk");
  gateway.rooms["d1"] = childRoom("d1");
  gateway.rooms["d2"] = childRoom("d2");
  await mount({
    summary: { ...list()[0], discussions: [disc, needs] },
    threads: { "d2-atlas": shell("d2-atlas", { pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }) },
  });
  const plain = find('[data-discussion-card="d1"]');
  assert.ok(plain.querySelector(".kin-disc-chevron"), "the card says it opens");
  assert.ok(plain.querySelector("svg[data-icon=chevron-right]"), "a right chevron");
  const waiting = find('[data-discussion-card="d2"]');
  assert.ok(waiting.querySelector(".kin-disc-hand"), "the approval pill carries the hand");
  assert.ok(waiting.querySelector(".kin-disc-chevron"), "and a chevron");
  assert.match(waiting.textContent, /Approval waiting in “Free up backup disk”/);
});

test("the room panel's ⋯ menu is the room row's own: edit, pin, move, copy the link, delete", async () => {
  await mount({ summary: { ...list()[0], pinned: false, section: null } });
  const more = find('[data-room-panel] button[aria-label="More about infra"]');
  assert.ok(more, "the panel's header has a menu");
  await click(more);
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim());
  assert.deepEqual(items.slice(0, 2), ["Open", "Edit room"]);
  assert.ok(items.includes("Pin to top") && items.includes("Copy link") && items.includes("Delete room"));
});

test("a discussion's panel slides in, and when it is closed it slides away before it goes", async () => {
  const disc = discussion("d1", "Server update");
  gateway.rooms["d1"] = childRoom("d1");
  await mount({ summary: { ...list()[0], discussions: [disc] } });
  await click(find('[data-discussion-card="d1"]'));
  const panel = find('[data-discussion-panel="d1"]');
  assert.ok(panel && !panel.hasAttribute("data-leaving"));
  await click(button("Close the discussion"));
  assert.ok(find("[data-discussion-panel][data-leaving]"), "on its way out");
  await leave();
  assert.ok(!find("[data-discussion-panel]"), "gone after its leave");
});

test("a member at work shows its status in its own colour, and one that is idle stays quiet", async () => {
  const running = shell("x", { status: "running", activityRunStatus: "running", activityRunStartedAt: at(4) });
  await mount({ threads: { "ch-atlas": running } });
  const rows = all("[data-room-panel] ul[aria-label=Members] li");
  const working = rows.find((row) => row.textContent.includes("Atlas"));
  const idle = rows.find((row) => row.textContent.includes("Dev"));
  assert.ok(working.querySelector(".kin-bot-live"), "the live status wears the bot's colour");
  assert.ok(working.getAttribute("style")?.includes("--bot"), "from the bot's own tokens");
  assert.ok(!idle.querySelector(".kin-bot-live"), "an idle member's line is plain");
});
