// What a room draws again, and when: a person types and scrolls while its bots work, so only what changed is drawn.
// The real room and topic over a store filled the way the gateway and T3 fill it; the rows count themselves as they are drawn.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const drawn = { rows: [] as string[], topic: [] as string[], room: 0, did: 0, turns: [] as string[], details: 0 };
(globalThis as any).drawn = drawn;
const COUNTED: [string, string, string][] = [
  ["/RoomRow.tsx", "}) {\n  return (\n    <>\n      {newDay", "drawn.rows.push(row.id);"],
  ["/TopicRow.tsx", "}) {\n  return row.kind", "drawn.topic.push(row.id);"],
  ["/RoomView.tsx", "}) {\n  useLocalCalendar();", "drawn.room++;"],
  ["/WhatIDid.tsx", "}) {\n  const phone = usePhone();\n  const name = identity.name", "drawn.did++;"],
  ["/Details.tsx", "threadId: string | null }) {\n  const threads", "drawn.details++;"],
  ["/WorkLog.tsx", "}) {\n  // The run's first message wears the head", "drawn.turns.push(entryId);"],
];
const env = await moduleEnv(
  "room-drawing",
  (path) => `export { RoomView } from ${path("components/RoomView.tsx")};
export { DiscussionPanel } from ${path("components/kinbot/DiscussionPanel.tsx")};
export { Chat } from ${path("components/Chat.tsx")};
export { Details } from ${path("components/Details.tsx")};
export { useApp, loadRoom } from ${path("store.ts")};
export { t3 } from ${path("lib/t3.ts")};
export { readRoomDraft } from ${path("lib/roomDrafts.ts")};
export { forgetPersonalStorage } from ${path("lib/personalStorage.ts")};
export { noteSeen } from ${path("lib/kinbot/roomUnread.ts")};`,
  undefined,
  (code, file) => {
    for (const [name, at, count] of COUNTED)
      if (file.endsWith(name)) {
        assert.ok(code.includes(at), `${name} is not where it was`);
        return code.replace(at, at.replace("{\n", `{\n  globalThis.${count}\n`));
      }
    return code;
  },
);
const { h, act } = env;
const {
  RoomView,
  Chat,
  Details,
  DiscussionPanel,
  useApp,
  loadRoom,
  t3,
  readRoomDraft,
  forgetPersonalStorage,
  noteSeen,
} = env.mod as any;
after(() => env.close());

const START = Date.parse("2026-06-01T10:00:00.000Z");
const at = (minute: number) => new Date(START + minute * 60_000).toISOString();
const BOTS = ["atlas", "dev"];
const member = (slug: string, room = "room") => ({
  slug,
  name: slug === "atlas" ? "Atlas" : "Dev",
  label: "",
  color: "teal",
  shape: "sphere",
  avatarImage: null,
  threadId: `${room}-${slug}`,
  status: "ready",
  model: null,
  runtimeMode: "auto",
  lastTurnAt: null as string | null,
});
const bot = (slug: string) => ({
  ...member(slug),
  hidden: false,
  mainThreadId: `${slug}-main`,
  projectId: `p-${slug}`,
  workspaceRoot: `/work/${slug}`,
});
const settings = {
  mode: "panel",
  defaultResponder: "lead",
  lead: "atlas",
  model: "inherit",
  mentionPolicy: "anywhere",
  notifications: true,
};
/** `count` messages, each answered by one of the two bots; the last one is still being answered when `running`. */
const roomOf = (id: string, count: number, running = false) => ({
  id,
  name: "infra",
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: at(0),
  settings,
  members: BOTS.map((slug) => member(slug, id)),
  formerMembers: [],
  parentId: null,
  turns: Array.from({ length: count }, (_, n) => {
    const going = running && n === count - 1;
    return {
      id: `t${n}`,
      at: at(n * 2),
      text: `question ${n}`,
      mentions: [],
      replyTo: null,
      status: going ? "running" : "done",
      runs: [{ slug: BOTS[n % 2], runId: `r${n}`, at: at(n * 2 + 1), ...(going ? {} : { status: "replied" }) }],
    };
  }),
});
const item = (threadId: string, n: number, over: object = {}) => ({
  id: `i${n}`,
  threadId,
  runId: `r${n}`,
  type: "assistant_message",
  status: "completed",
  text: `answer ${n}`,
  ordinal: n * 10 + 1,
  startedAt: at(n * 2 + 1),
  completedAt: at(n * 2 + 1),
  updatedAt: at(n * 2 + 1),
  parentItemId: null,
  ...over,
});
const byId = (list: { id: string }[]) => Object.fromEntries(list.map((one) => [one.id, one]));
const threadsOf = (room: ReturnType<typeof roomOf>) =>
  Object.fromEntries(
    room.members.map(({ slug, threadId }) => {
      const turns = room.turns.flatMap((turn, n) => (turn.runs[0]!.slug === slug ? [{ turn, n }] : []));
      const items = turns
        .filter(({ turn }) => turn.status === "done")
        .flatMap(({ n }) => [
          item(threadId, n),
          item(threadId, n, {
            id: `c${n}`,
            type: "command_execution",
            input: "ls",
            output: "a",
            exitCode: 0,
            ordinal: n * 10,
          }),
        ]);
      const runs = turns.map(({ turn, n }) => ({
        id: `r${n}`,
        threadId,
        ordinal: n,
        status: turn.status === "done" ? "completed" : "running",
        requestedAt: at(n * 2),
        completedAt: turn.status === "done" ? at(n * 2 + 1) : null,
      }));
      return [threadId, { items: byId(items), runs: byId(runs), requests: {}, subagents: {}, loaded: true }];
    }),
  );

let reads = 0;
let answers: Record<string, unknown> = {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
globalThis.fetch = (async (input: unknown) => {
  const { pathname } = new URL(String(input), "http://room-drawing.test");
  const id = /^\/api\/rooms\/([^/]+)$/.exec(pathname)?.[1];
  if (id) reads++;
  // A new object each time, as the network gives it.
  if (id && answers[id]) return json({ room: structuredClone(answers[id]) });
  return json({}, 500);
}) as typeof fetch;

const wait = (ms = 5) => act(async () => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const forget = () => Object.assign(drawn, { rows: [], topic: [], room: 0, did: 0, turns: [], details: 0 });
const field = () => document.querySelector("textarea")!;
const button = (label: string) => env.buttonNamed(label)!;
const shownRows = () => document.querySelectorAll('[data-message-body="markdown"], [data-message-body="plain"]').length;

async function open(room: ReturnType<typeof roomOf>, threadData: object = threadsOf(room)) {
  answers = { ...answers, [room.id]: room };
  useApp.setState({
    bots: Object.fromEntries(BOTS.map((slug) => [slug, bot(slug)])),
    settings: { userName: "Nito", timezone: "UTC" },
    auth: "ready",
    page: "room",
    selectedRoom: room.id,
    roomView: room,
    rooms: {},
    threads: {},
    threadData,
  });
  await env.mount(h(RoomView, { roomId: room.id }));
  await wait();
  if (room.turns.length > 1) assert.ok(drawn.rows.length > 0 && drawn.did > 0, "the counters count");
  forget();
}
/** One streamed frame of a thread, as the store applies it. */
const stream = (threadId: string, change: object) =>
  act(async () =>
    useApp.setState((s: any) => {
      const data = s.threadData[threadId] ?? { items: {}, runs: {}, requests: {}, subagents: {}, loaded: true };
      const { id } = change as { id: string };
      return { threadData: { ...s.threadData, [threadId]: { ...data, items: { ...data.items, [id]: change } } } };
    }),
  );

beforeEach(() => {
  localStorage.clear();
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
  t3.call = async () => ({});
});
afterEach(() => env.unmount());

test("the words a member streams draw no row, and its finished answer draws its own", async () => {
  const room = roomOf("room", 6, true);
  await open(room);
  for (let words = 1; words <= 10; words++)
    await stream("room-dev", item("room-dev", 5, { status: "running", streaming: true, text: "word ".repeat(words) }));
  assert.deepEqual(drawn.rows, []);
  assert.deepEqual([drawn.room, drawn.did], [0, 0], "neither the room nor what the bots did before");

  const done = structuredClone(room);
  Object.assign(done.turns[5]!, { status: "done" });
  Object.assign(done.turns[5]!.runs[0]!, { status: "replied" });
  done.members[1]!.lastTurnAt = at(11);
  answers.room = done;
  await stream("room-dev", item("room-dev", 5, { text: "the answer" }));
  await act(async () => loadRoom("room", true));
  await wait();
  assert.deepEqual([...new Set(drawn.rows)].toSorted(), ["reply:r5:i5", "turn:t5"]);
  assert.match(document.body.textContent!, /the answer/);
});

test("another thread's words draw nothing in the room", async () => {
  await open(roomOf("room", 6));
  await stream("elsewhere", item("elsewhere", 1, { status: "running", text: "hello" }));
  await act(async () => useApp.setState((s: any) => ({ threads: { ...s.threads, elsewhere: { id: "elsewhere" } } })));
  assert.deepEqual([drawn.rows.length, drawn.room], [0, 0]);
});

test("typing draws no message, and a read that finds the same room keeps the object", async () => {
  await open(roomOf("room", 6));
  for (const words of ["h", "he", "hel"]) await env.typeInto(field(), words);
  assert.deepEqual([drawn.rows.length, drawn.room], [0, 0]);
  const before = useApp.getState().roomView;
  await act(async () => loadRoom("room", true));
  assert.ok(useApp.getState().roomView === before);
  assert.deepEqual([drawn.rows.length, drawn.room], [0, 0]);
});

test("a draft is kept when the person leaves right after a key, and none comes back after signing out", async () => {
  const key = "kinbot.room.draft.room";
  await open(roomOf("room", 1));
  await env.typeInto(field(), "half a sente");
  assert.equal(localStorage.getItem(key), null, "nothing is written on the key itself");
  await env.unmount();
  assert.equal(JSON.parse(localStorage.getItem(key)!).text, "half a sente");

  await open(roomOf("room", 1));
  assert.equal(field().value, "half a sente");
  await env.typeInto(field(), "closed the page");
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(JSON.parse(localStorage.getItem(key)!).text, "closed the page");
  await env.typeInto(field(), "and more");
  assert.equal(readRoomDraft("room").text, "and more", "who reads it gets the last words");
  await env.typeInto(field(), "someone else's now");
  forgetPersonalStorage();
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(localStorage.getItem(key), null);
});

test("a long room opens on its latest rows and reaches every older one", async () => {
  noteSeen("room", at(4.5));
  await open(roomOf("room", 40));
  assert.equal(shownRows(), 20);
  assert.match(document.body.textContent!, /answer 39/);
  assert.equal(document.querySelectorAll("[data-new-since]").length, 0, "it is further up");
  // Twenty more each time, or a few over: a step is as many rows as this machine draws in a frame.
  while (shownRows() < 80) {
    const rows = Math.min(80, shownRows() + 20);
    await env.click(button("Load earlier messages"));
    for (let i = 0; i < 200 && shownRows() < rows; i++) await wait(10);
    assert.ok(shownRows() >= rows, `${shownRows()} of ${rows}`);
  }
  assert.equal(shownRows(), 80);
  assert.equal(document.querySelectorAll("[data-new-since]").length, 1);
  assert.equal(!!button("Load earlier messages"), false);
});

test("Review goes to a request that is above what is drawn", async () => {
  const room = roomOf("room", 40);
  const threads = threadsOf(room) as any;
  threads["room-atlas"].items.ask = item("room-atlas", 2, {
    id: "ask",
    type: "approval_request",
    status: "waiting",
    requestId: "q",
    requestKind: "command",
    ordinal: 22,
  });
  threads["room-atlas"].requests.q = { id: "q", kind: "command", status: "pending" };
  await open(room, threads);
  const card = "room-card:card:room-atlas:ask";
  assert.equal(document.getElementById(card) === null, true);
  const went: string[] = [];
  env.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    went.push(this.id);
  } as never;
  await env.click(document.querySelector(".room-needs-you"));
  for (let i = 0; i < 300 && !went.length; i++) await wait(10);
  assert.deepEqual(went, [card]);
  assert.equal(document.getElementById(card) !== null, true);
});

test("a topic draws nothing for a read that finds the same, or for words it doesn't show", async () => {
  const topic = roomOf("topic", 4, true);
  await open(roomOf("room", 1));
  answers.topic = topic;
  await env.unmount();
  useApp.setState({ threadData: threadsOf(topic) });
  await env.mount(h(DiscussionPanel, { channel: { id: "room", name: "infra" }, discussionId: "topic" }));
  await wait();
  assert.ok(drawn.topic.length > 0);
  forget();
  const before = reads;
  await wait(2300); // it reads the topic every 2 s while a bot works in it
  await stream("topic-dev", item("topic-dev", 3, { status: "running", text: "word" }));
  await stream("elsewhere", item("elsewhere", 1));
  await env.typeInto(field(), "a reply");
  assert.ok(reads > before, "it was read again");
  assert.deepEqual(drawn.topic, []);
});

const written = (text: string) => item("chat-dev", 5, { status: "running", streaming: true, text });
test("in a bot's chat a streamed word draws the message being written, and no other", async () => {
  const chat = roomOf("chat", 6, true);
  const atlas = { ...bot("dev"), mainThreadId: "chat-dev" };
  const threads = threadsOf(chat) as any;
  threads["chat-dev"].items.i5 = written("one");
  useApp.setState({ bots: { dev: atlas }, page: null, selected: "dev", selectedRoom: null, threadData: threads });
  await env.mount(h(Chat, { bot: atlas, threadId: "chat-dev" }));
  await wait();
  assert.deepEqual([...new Set(drawn.turns)].toSorted(), ["i1", "i3", "i5"]);
  forget();
  for (const text of ["one two", "one two three"]) await stream("chat-dev", written(text));
  assert.deepEqual([...new Set(drawn.turns)], ["i5"]);
  assert.equal(drawn.did, 0);
  forget();
  await env.typeInto(field(), "a message");
  assert.deepEqual(drawn.turns, []);
});

const said = () => document.querySelector(".details-status")!.textContent;
test("the details beside a chat follow how its bot stands, and not its words", async () => {
  const chat = roomOf("chat", 6, true);
  const dev = { ...bot("dev"), mainThreadId: "chat-dev" };
  const shell = { id: "chat-dev", title: "Dev", status: "running", lineage: { parentThreadId: null, rootThreadId: "chat-dev" } };
  useApp.setState({
    bots: { dev },
    page: null,
    selected: "dev",
    selectedRoom: null,
    detailsTab: "details",
    tasks: [],
    threads: { "chat-dev": shell },
    threadData: threadsOf(chat),
  });
  await env.mount(h(Details, { bot: dev, threadId: "chat-dev" }));
  await wait();
  assert.ok(drawn.details > 0);
  forget();
  for (const text of ["one", "one two", "one two three"]) await stream("chat-dev", written(text));
  assert.equal(drawn.details, 0);
  const before = said();
  await act(async () => useApp.setState({ threads: { "chat-dev": { ...shell, status: "failed" } } }));
  assert.notEqual(said(), before);
}); // prettier-ignore
