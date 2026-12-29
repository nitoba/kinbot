// The lines of a conversation that are on the page (lib/kinbot/lineWindow.ts), the same for a room, a topic and a bot's chat: they come
// in ahead of the reader and a few at a time, nothing moves what is being read, and an old line can be gone to. The real room and
// topic, over a page where every line is 100 px tall; the browser's own scrolling needs the real app.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const LINE = 100;
const WINDOW = 400;
const env = await moduleEnv(
  "line-window",
  (path) => `export { RoomView } from ${path("components/RoomView.tsx")};
export { DiscussionPanel } from ${path("components/kinbot/DiscussionPanel.tsx")};
export { useApp } from ${path("store.ts")};
export { t3 } from ${path("lib/t3.ts")};
export { windowStart } from ${path("lib/kinbot/lineWindow.ts")};`,
);
const { h, act } = env;
const { RoomView, DiscussionPanel, useApp, t3, windowStart } = env.mod as any;
after(() => env.close());

// ---- A page with sizes ----
const html = env.window.HTMLElement.prototype;
const scroller = () => document.querySelector<HTMLElement>("[data-keep-place]")!;
const lines = (within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(".kin-line")];
const tops = new WeakMap<Element, number>();
const isScroller = (element: Element) => element.hasAttribute("data-keep-place");
/** Taller lines than the others: something in them opened or arrived. */
const taller = new Map<string, number>();
const heightOf = (line: Element) =>
  LINE + (taller.get(line.textContent!.match(/(question|answer) \d+/)?.[0] ?? "") ?? 0);
const heightOver = (line: Element) => {
  let height = 0;
  for (const one of lines())
    if (one === line) return height;
    else height += heightOf(one);
  return height;
};
Object.defineProperties(html, {
  clientHeight: { configurable: true, get: function (this: Element) { return isScroller(this) ? WINDOW : 0; } }, // prettier-ignore
  offsetHeight: { configurable: true, get: function (this: Element) { return isScroller(this) ? WINDOW : 0; } }, // prettier-ignore
  scrollHeight: { configurable: true, get: function (this: Element) { return isScroller(this) ? lines(this).reduce((sum, line) => sum + heightOf(line), 0) : 0; } }, // prettier-ignore
  scrollTop: {
    configurable: true,
    get: function (this: Element) { return tops.get(this) ?? 0; }, // prettier-ignore
    set: function (this: Element, top: number) { tops.set(this, Math.max(0, Math.min(top, this.scrollHeight - WINDOW))); }, // prettier-ignore
  },
});
html.getBoundingClientRect = function (this: HTMLElement) {
  if (isScroller(this)) return { top: 0, bottom: WINDOW, height: WINDOW } as DOMRect;
  const held = this.matches(".kin-line") ? [this] : lines(this);
  if (!held.length) return { top: 0, bottom: 0, height: 0 } as DOMRect;
  const top = heightOver(held[0]!) - scroller().scrollTop;
  const height = held.reduce((sum, line) => sum + heightOf(line), 0);
  return { top, bottom: top + height, height } as DOMRect;
};
/** What each observer was told to look at; `resized` and `seen` are the browser's turn. */
const sizes = new Set<() => void>();
const sights = new Set<{
  tell: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  targets: Set<Element>;
}>();
const observers = {
  ResizeObserver: class {
    tell: () => void;
    constructor(tell: () => void) { this.tell = tell; } // prettier-ignore
    observe() { sizes.add(this.tell); } // prettier-ignore
    unobserve() {}
    disconnect() { sizes.delete(this.tell); } // prettier-ignore
  },
  IntersectionObserver: class {
    targets = new Set<Element>();
    tell: (entries: { target: Element; isIntersecting: boolean }[]) => void;
    constructor(tell: () => void) { this.tell = tell; sights.add(this); } // prettier-ignore
    observe(target: Element) { this.targets.add(target); } // prettier-ignore
    unobserve(target: Element) { this.targets.delete(target); } // prettier-ignore
    disconnect() { sights.delete(this); } // prettier-ignore
  },
};
for (const [name, value] of Object.entries(observers))
  Object.defineProperty(globalThis, name, { configurable: true, value });
const tellSizes = () => [...sizes].forEach((tell) => tell());
// A frame, in the browser's order: what asked for it, then what changed height.
let heightThen = 0;
const nextFrame = (run: FrameRequestCallback) =>
  setTimeout(() => {
    run(performance.now());
    const now = scroller()?.scrollHeight ?? 0;
    if (now !== heightThen) tellSizes();
    heightThen = now;
  }, 8);
for (const [name, value] of Object.entries({ requestAnimationFrame: nextFrame, cancelAnimationFrame: clearTimeout }))
  Object.defineProperty(globalThis, name, { configurable: true, value });
const resized = () => act(async () => tellSizes());

// ---- A room of `count` messages, each answered ----
const at = (minute: number) => new Date(Date.parse("2026-06-01T10:00:00Z") + minute * 60_000).toISOString();
const member = { slug: "dev", name: "Dev", label: "", color: "teal", shape: "sphere", avatarImage: null, threadId: "dev-room", status: "ready", model: null, runtimeMode: "auto", lastTurnAt: null }; // prettier-ignore
const roomOf = (count: number) => ({
  id: "room",
  name: "infra",
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: at(0),
  settings: { mode: "panel", defaultResponder: "lead", lead: "dev", model: "inherit", mentionPolicy: "anywhere", notifications: true },
  members: [member],
  formerMembers: [],
  parentId: null,
  turns: Array.from({ length: count }, (_, n) => ({
    id: `t${n}`,
    at: at(n * 2),
    text: `question ${n}`,
    mentions: [],
    replyTo: null,
    status: "done",
    runs: [{ slug: "dev", runId: `r${n}`, at: at(n * 2 + 1), status: "replied" }],
  })),
}); // prettier-ignore
const answer = (n: number, over: object = {}) => ({
  id: `i${n}`,
  threadId: "dev-room",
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
const threadOf = (count: number, more: object[] = []) => ({
  items: Object.fromEntries([...Array.from({ length: count }, (_, n) => answer(n)), ...more].map((one: any) => [one.id, one])),
  runs: Object.fromEntries(Array.from({ length: count }, (_, n) => [`r${n}`, { id: `r${n}`, threadId: "dev-room", ordinal: n, status: "completed", requestedAt: at(n * 2), completedAt: at(n * 2 + 1) }])),
  requests: {} as Record<string, object>,
  subagents: {},
  loaded: true,
}); // prettier-ignore

let room: ReturnType<typeof roomOf>;
globalThis.fetch = (async (input: unknown) =>
  /\/api\/rooms\/[^/]+$/.test(String(input))
    ? Response.json({ room: structuredClone(room) })
    : Response.json({}, { status: 500 })) as typeof fetch;
const wait = (ms = 20) => act(async () => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function until(what: () => boolean, message: string) {
  for (let i = 0; i < 200 && !what(); i++) await wait(20);
  assert.ok(what(), message);
}
/** The page is left alone until nothing comes in any more. */
async function rest() {
  for (let same = 0, count = -1; same < 8;) {
    await wait(30);
    same = lines().length === count ? same + 1 : 0;
    count = lines().length;
  }
}
async function open(count: number, threadData: object = { "dev-room": threadOf(count) }) {
  room = roomOf(count);
  useApp.setState({
    bots: { dev: { ...member, hidden: false, mainThreadId: "dev-main", projectId: "p", workspaceRoot: "/work" } },
    settings: { userName: "Nito", timezone: "UTC" },
    auth: "ready",
    page: "room",
    selectedRoom: "room",
    roomView: room,
    rooms: {},
    threads: {},
    threadData,
  });
  await env.mount(h(RoomView, { roomId: "room" }));
}
const scrollTo = (top: number) =>
  act(async () => {
    scroller().scrollTop = top;
    scroller().dispatchEvent(new env.window.Event("wheel") as unknown as Event);
    scroller().dispatchEvent(new env.window.Event("scroll"));
  });
const lineAt = (name: string) => lines().find((line) => new RegExp(`${name}\\b`).test(line.textContent!))!;
/** Where a line is in the window. */
const sight = (name: string) => lineAt(name).getBoundingClientRect().top;
/** One more message in the room, from the network. */
const another = (count: number) =>
  act(async () => {
    room = roomOf(count);
    useApp.setState({ roomView: room, threadData: { "dev-room": threadOf(count) } });
  });

beforeEach(() => {
  localStorage.clear();
  taller.clear();
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
  t3.call = async () => ({});
});
afterEach(() => env.unmount());

test("older lines come in by themselves, a few at a time, until several screens are ready over the reader", async () => {
  await open(100);
  assert.equal(lines().length, 20, "it opens on the latest");
  const counts = [20];
  const watch = new env.window.MutationObserver(() => counts.push(lines().length));
  watch.observe(scroller() as never, { childList: true, subtree: true });
  await rest();
  watch.disconnect();
  const steps = counts.slice(1).map((count, i) => count - counts[i]!).filter((step) => step > 0); // prettier-ignore
  assert.ok(steps.length > 2, "not in one go");
  assert.equal(steps[0], 1, "it starts with one, to see how long it takes");
  const over = scroller().scrollTop / WINDOW;
  assert.ok(over >= 8 && over < 14, `${over} screens are ready`);
  assert.ok(lines().length < 200, "and not the whole room");
  assert.equal(scroller().scrollTop, scroller().scrollHeight - WINDOW, "still at the latest message");
});

test("going up brings more before they are reached, and what is read stays where it is", async () => {
  await open(100);
  await rest();
  await scrollTo(3 * WINDOW + 30);
  const first = lines()[0]!.textContent!;
  const reading = lines().find((line) => line.getBoundingClientRect().bottom > 0)!;
  const was = reading.getBoundingClientRect().top;
  const count = lines().length;
  await until(() => lines().length > count, "more came");
  await rest();
  await resized();
  assert.notEqual(lines()[0]!.textContent, first);
  assert.equal(reading.getBoundingClientRect().top, was);
  assert.ok(scroller().scrollTop >= 8 * WINDOW);
});

test("a line over the reader that grows, and one that arrives under them, don't move them", async () => {
  await open(60);
  await rest();
  await scrollTo(2000);
  await rest();
  await resized();
  const reading = lines().find((line) => line.getBoundingClientRect().top >= 0)!;
  const was = reading.getBoundingClientRect().top;
  taller.set(lines()[3]!.textContent!.match(/(question|answer) \d+/)![0], 260);
  await resized();
  assert.equal(reading.getBoundingClientRect().top, was, "what is over them grew");
  const top = scroller().scrollTop;
  await another(61);
  await resized();
  assert.ok(lineAt("answer 60"), "the new one is there");
  assert.equal(scroller().scrollTop, top);
  assert.equal(reading.getBoundingClientRect().top, was);
});

test("what comes in while the page is still finding its heights never counts as leaving the latest message", async () => {
  await open(30);
  await rest();
  await resized();
  const end = () => scroller().scrollHeight - WINDOW;
  assert.equal(scroller().scrollTop, end());
  // A line over the end shrinks and the browser goes up with it; in the same frame a picture opens under it.
  await act(async () => {
    taller.set("answer 29", 400);
    scroller().scrollTop -= 120;
    scroller().dispatchEvent(new env.window.Event("scroll") as unknown as Event);
  });
  await resized();
  assert.equal(scroller().scrollTop, end());
  await another(31);
  await resized();
  assert.equal(scroller().scrollTop, end(), "and what comes next is followed");
});

test("at the latest message a new one keeps the end in sight, and one who just left it is not put back", async () => {
  await open(30);
  await rest();
  const count = lines().length;
  await another(31);
  assert.equal(scroller().scrollTop, scroller().scrollHeight - WINDOW);
  await rest();
  assert.ok(lines().length <= count + 2, "the oldest leave as others come");
  // The key and the message are in the same frame: where they went is read as it is said.
  await act(async () => {
    scroller().scrollTop -= WINDOW;
    scroller().dispatchEvent(new env.window.Event("scroll"));
    room = roomOf(32);
    useApp.setState({ roomView: room, threadData: { "dev-room": threadOf(32) } });
  });
  assert.ok(sight("answer 30") > 0 && scroller().scrollTop < scroller().scrollHeight - WINDOW);
});

test("a room whose answers come after it draws its latest lines, not all of them", async () => {
  await open(42, {});
  await scrollTo(0); // its messages alone are short: all twenty are in sight
  await wait(300);
  assert.equal(lines().length, 20, "nothing is added before the answers are in");
  await act(async () => useApp.setState({ threadData: { "dev-room": threadOf(42) } }));
  assert.ok(lines().length <= 21, `${lines().length} lines are on the page`);
  assert.ok(lineAt("answer 41"));
  await rest();
  assert.ok(lines().length > 21, "and now they come in ahead");
});

test("a conversation that can't be read holds nothing back", async () => {
  await open(42, { "dev-room": { ...threadOf(0), loadError: "gone" } });
  await rest();
  assert.ok(lines().length > 20);
});

test("Review reaches a request far up, a few lines at a time", async () => {
  room = roomOf(90);
  const thread = threadOf(90, [answer(2, { id: "ask", type: "approval_request", status: "waiting", requestId: "q", requestKind: "command", ordinal: 22 })]); // prettier-ignore
  thread.requests.q = { id: "q", kind: "command", status: "pending" };
  await open(90, { "dev-room": thread });
  const went: string[] = [];
  html.scrollIntoView = function (this: HTMLElement) {
    went.push(this.id);
  } as never;
  const counts: number[] = [];
  const watch = new env.window.MutationObserver(() => counts.push(lines().length));
  watch.observe(scroller() as never, { childList: true, subtree: true });
  await env.click(document.querySelector(".room-needs-you"));
  await until(() => went.length > 0, "it got there");
  watch.disconnect();
  assert.deepEqual(went, ["room-card:card:dev-room:ask"]);
  assert.ok(Math.max(...counts.slice(1).map((count, i) => count - counts[i]!)) <= 20, "never all of them at once");
});

test("a line far from the screen isn't drawn, and comes back without its entrance", async () => {
  await open(40);
  await rest();
  const [line] = lines();
  const near = [...sights].find((one) => one.targets.has(line!))!;
  near.tell([{ target: line!, isIntersecting: false }]);
  assert.ok(line!.hasAttribute("data-far") && line!.hasAttribute("data-still"));
  near.tell([{ target: line!, isIntersecting: true }]);
  assert.ok(!line!.hasAttribute("data-far") && line!.hasAttribute("data-still"));
  assert.ok(!lineAt("answer 39").hasAttribute("data-still"), "a latest one comes in");
});

test("a topic opens on its latest lines too, and stays where it is read", async () => {
  room = { ...roomOf(80), id: "topic" };
  useApp.setState({ settings: { userName: "Nito" }, bots: {}, rooms: {}, threads: {}, threadData: { "dev-room": threadOf(80) } });
  await env.mount(h(DiscussionPanel, { channel: { id: "room", name: "infra" }, discussionId: "topic" }));
  await until(() => lines().length > 0, "it loaded");
  assert.ok(lines().length <= 24, `${lines().length} lines`);
  await rest();
  assert.ok(scroller().scrollTop >= 8 * WINDOW, "with others ready");
  await scrollTo(1000);
  await rest();
  await resized();
  const reading = lines().find((line) => line.getBoundingClientRect().top >= 0)!;
  const was = reading.getBoundingClientRect().top;
  await act(async () => useApp.setState({ threadData: { "dev-room": threadOf(80, [answer(79, { id: "late", ordinal: 999 })]) } }));
  await resized();
  assert.equal(reading.getBoundingClientRect().top, was);
}); // prettier-ignore

test("where the lines begin: at the reader's, at the next by time when it is gone, or counted from the end", () => {
  const list = Array.from({ length: 50 }, (_, n) => ({ id: `l${n}`, at: at(n) }));
  assert.equal(windowStart(list, { from: null, count: 20 }), 30);
  assert.equal(windowStart(list, { from: { id: "l7", at: at(7) }, count: 43 }), 7);
  assert.equal(windowStart(list.toSpliced(7, 1), { from: { id: "l7", at: at(7) }, count: 43 }), 7);
  assert.equal(windowStart(list, { from: { id: "gone" }, count: 20 }), 30);
  assert.equal(windowStart(list.slice(0, 5), { from: null, count: 20 }), 0);
});

test("no rule makes the browser style a whole conversation again for one line", () => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".css")) continue;
    const css = readFileSync(new URL(file, src), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [selector] of css.matchAll(/[^{};]+(?=\{)/g)) {
      const one = selector.trim().replace(/\s+/g, " ");
      // What the view holds, looked for with a part of it after: `.chat-view:has(…) .part`.
      assert.doesNotMatch(one, /(^|[ ,(])(html|body|\.kin-shell|\.chat-(view|scroller|messages))(\[[^\]]*\])*:has\((?:[^()]|\([^()]*\))*\) [^,{]/, `${file}: ${one}`); // prettier-ignore
      // One that goes over every message to find what it asks for.
      assert.doesNotMatch(one, /\.chat-(view|scroller|messages):has\((?!~|>)/, `${file}: ${one}`);
      // Any element after any other.
      if (file !== "index.css") assert.doesNotMatch(one, /[>( ]\* [+~] \*/, `${file}: ${one}`);
    }
  }
});
