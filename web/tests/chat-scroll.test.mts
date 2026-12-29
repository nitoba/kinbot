import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

// Real React lifecycle with controlled scroll metrics. Browser geometry and
// native scrolling still require the real fixture comparison.
const window = domWindow(new Window({ url: "http://chat-scroll.test", width: 390, height: 844 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "localStorage",
  "location",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
class FakeResizeObserver {
  callback: (entries: ResizeObserverEntry[]) => void;
  targets = new Set<Element>();
  constructor(callback: (entries: ResizeObserverEntry[]) => void) {
    this.callback = callback;
  }
  observe(target: Element) {
    this.targets.add(target);
    observers.add(this);
  }
  disconnect() {
    observers.delete(this);
  }
}
const observers = new Set<FakeResizeObserver>();
globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
let height = 1000;
let viewportHeight = 300;
/** Every message is this tall, for a test that looks at where one is; `height` is all there is of the others' page. */
let lineHeight = 0;
const entriesOn = () => [...document.querySelectorAll("[data-chat-entry]")];
const pageHeight = () => (lineHeight ? entriesOn().length * lineHeight : height);
const tops = new WeakMap();
Object.defineProperties(window.HTMLElement.prototype, {
  scrollHeight: {
    configurable: true,
    get() {
      return this.classList.contains("chat-scroller") ? pageHeight() : 0;
    },
  },
  clientHeight: {
    configurable: true,
    get() {
      return this.classList.contains("chat-scroller") ? viewportHeight : 0;
    },
  },
  offsetHeight: {
    configurable: true,
    get() {
      return this.clientHeight;
    },
  },
  scrollTop: {
    configurable: true,
    get() {
      return tops.get(this) ?? 0;
    },
    set(value) {
      tops.set(
        this,
        this.classList.contains("chat-scroller") ? Math.max(0, Math.min(value, pageHeight() - viewportHeight)) : value,
      );
    },
  },
});
const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
  const scroller = this.closest(".chat-scroller");
  if (!scroller) return rect(0, 0);
  if (scroller === this) return rect(0, viewportHeight);
  const at = entriesOn().indexOf(this.closest("[data-chat-entry]"));
  if (!lineHeight || at < 0) return rect(0, 0);
  const top = at * lineHeight - scroller.scrollTop;
  return rect(top, lineHeight);
};
/** The browser's turn: it lays the page out and says what changed size. */
const layOut = () =>
  act(async () => {
    for (const observer of observers) observer.callback([]);
  });
// With messages of a known height, each frame ends as the browser's do: what changed height is said before it is drawn.
const frame = globalThis.requestAnimationFrame;
let heightThen = 0;
Object.defineProperty(globalThis, "requestAnimationFrame", {
  configurable: true,
  value: (run: FrameRequestCallback) =>
    frame((at) => {
      run(at);
      if (lineHeight && pageHeight() !== heightThen) for (const observer of observers) observer.callback([]);
      heightThen = pageHeight();
    }),
});
/** Until the messages on the page are as many as asked for, which come in a few at a time. */
async function until(what) {
  for (let i = 0; i < 300 && !what(); i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  assert.ok(what());
}
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "chat-scroll-test",
      enforce: "pre",
      resolveId: (id) => (id.endsWith("virtual:chat-scroll") ? "\0chat-scroll" : undefined),
      load: (id) =>
        id === "\0chat-scroll"
          ? `
      export { Chat } from ${JSON.stringify(src + "components/Chat.tsx")};
      export { useApp } from ${JSON.stringify(src + "store.ts")};
      export { t3 } from ${JSON.stringify(src + "lib/t3.ts")};
      export { createElement, act } from 'react';
      export { createRoot } from 'react-dom/client';`
          : undefined,
      transform: (code, id) =>
        id.replaceAll("\\", "/").endsWith("/components/RichMarkdown.tsx")
          ? code.replace(
              "export function RichMarkdown({ children, bots = [], components, urlTransform, streaming = false }: RichMarkdownProps) {",
              "export function RichMarkdown({ children, bots = [], components, urlTransform, streaming = false }: RichMarkdownProps) { globalThis.markdownParses = (globalThis.markdownParses ?? 0) + 1;",
            )
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:chat-scroll", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const directory = await mkdtemp(join(tmpdir(), "bot-chat-scroll-"));
const filename = join(directory, "components.mjs");
await writeFile(filename, entry.code);
const { Chat, useApp, t3, createElement: h, act, createRoot } = await import(pathToFileURL(filename).href);
let host,
  root,
  alpha,
  beta,
  childId,
  data,
  counter = 0;
const message = (id, ordinal = 1) => ({
  id,
  ordinal,
  type: "assistant_message",
  text: '```js\nconst example = "wide";\n```\n\n| A | B |\n| --- | --- |\n| x | y |',
  status: "completed",
  updatedAt: "2026-01-01T00:00:00Z",
});
const projection = (id) => ({ loaded: true, items: { [id]: message(id) }, requests: {}, runs: {} });
beforeEach(() => {
  const suffix = ++counter;
  alpha = {
    slug: "alpha",
    name: "Alpha",
    mainThreadId: `alpha-${suffix}`,
    workspaceRoot: "/generic/alpha",
    color: "teal",
    shape: "sphere",
    projectId: "project-alpha",
  };
  beta = { ...alpha, slug: "beta", name: "Beta", mainThreadId: `beta-${suffix}` };
  childId = `child-${suffix}`;
  data = {
    [alpha.mainThreadId]: projection(`parent-${suffix}`),
    [beta.mainThreadId]: projection(`beta-${suffix}`),
    [childId]: projection(`child-${suffix}`),
  };
  t3.stream = () => ({ cancel() {}, done: Promise.resolve() });
  t3.call = async () => ({ entries: [], threads: [], sessions: [] });
  globalThis.fetch = async () => {
    throw new Error("Unexpected HTTP");
  };
  useApp.setState({
    bots: { alpha, beta },
    historicalBots: {},
    threads: {},
    threadData: data,
    tasks: [],
    providers: [],
    projects: {},
    selected: "alpha",
    selectedThreadId: null,
    exchangeBotSlug: null,
    detailsOpen: false,
    vault: [],
    settings: { userName: "", sections: [], theme: "system" },
  });
  localStorage.clear();
  height = 1000;
  viewportHeight = 300;
  lineHeight = 0;
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  assert.equal(observers.size, 0, "resize observers released");
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});
const render = async (bot = alpha, threadId = bot.mainThreadId, keyed = false) =>
  act(async () => root.render(h(Chat, { key: keyed ? bot.slug : "chat", bot, threadId })));
const scroller = () => host.querySelector(".chat-scroller");
const position = () => [
  scroller().scrollTop,
  host.querySelector("pre").scrollLeft,
  host.querySelector(".md-table-scroll").scrollLeft,
];
async function scroll(target, top, left = target.scrollLeft) {
  await act(async () => {
    target.scrollTop = top;
    target.scrollLeft = left;
    target.dispatchEvent(new window.Event("scroll"));
  });
}
async function readAt(top, code = 110, table = 70) {
  await scroll(scroller(), top);
  await scroll(host.querySelector("pre"), 0, code);
  await scroll(host.querySelector(".md-table-scroll"), 0, table);
}

test("opening a large child bounds rendered history and earlier messages remain reachable", async () => {
  const items = Object.fromEntries(
    Array.from({ length: 750 }, (_, index) => {
      const value = { ...message(`history-${index}`, index), text: `Message ${index}` };
      return [value.id, value];
    }),
  );
  await act(async () =>
    useApp.setState({ threadData: { ...data, [childId]: { loaded: true, items, runs: {}, requests: {} } } }),
  );
  await render(alpha, childId);
  assert.ok(
    host.querySelectorAll("[data-chat-entry]").length < 40,
    "opening does not mount and parse the entire transcript",
  );
  assert.match(host.textContent, /Message 749/);
  assert.doesNotMatch(host.textContent, /Message 0\b/);
  const earlier = () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent.includes("Load earlier"));
  assert.ok(earlier());
  lineHeight = 100;
  await layOut();
  await scroll(scroller(), 540);
  const reading = host.querySelector('[data-chat-entry="history-740"]');
  const from = reading.getBoundingClientRect().top;
  const opened = entriesOn().length;
  await act(async () => earlier().click());
  await until(() => entriesOn().length > opened);
  assert.ok(entriesOn().length <= opened + 20, "a few at a time");
  // Until enough are ready over the reader: none comes in while the rest is looked at.
  for (let last = 0; last !== entriesOn().length;) {
    last = entriesOn().length;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
  }
  await layOut();
  assert.equal(reading.getBoundingClientRect().top, from, "prepending preserves the reading position");
  const count = host.querySelectorAll("[data-chat-entry]").length;
  await render(beta);
  await render(alpha, childId);
  assert.equal(host.querySelectorAll("[data-chat-entry]").length, count, "return preserves expanded history");
  while (earlier()) {
    const last = host.querySelectorAll("[data-chat-entry]").length;
    await act(async () => earlier().click());
    await until(() => host.querySelectorAll("[data-chat-entry]").length > last);
  }
  assert.equal(host.querySelector('[data-chat-entry="history-0"] [data-message-body]')?.textContent, "Message 0");
  assert.match(host.textContent, /Message 749/);
});

test("an entry that arrives between messages leaves a reader above it where they were", async () => {
  const items = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [
      `mid-${index}`,
      { ...message(`mid-${index}`, index * 2), text: `Message ${index}` },
    ]),
  );
  await act(async () =>
    useApp.setState({ threadData: { ...data, [childId]: { loaded: true, items, runs: {}, requests: {} } } }),
  );
  await render(alpha, childId);
  await scroll(scroller(), 40);
  const inserted = { ...message("mid-between", 9), text: "Between" };
  await act(async () => {
    useApp.setState({
      threadData: {
        ...data,
        [childId]: { loaded: true, items: { ...items, [inserted.id]: inserted }, runs: {}, requests: {} },
      },
    });
    height += 200;
  });
  assert.ok(host.querySelector('[data-chat-entry="mid-between"]'));
  assert.equal(scroller().scrollTop, 40);
});

test("an earlier message from the same day keeps the reader in place though the day divider changes", async () => {
  const day = (id, ordinal, at) => [
    id,
    { ...message(id, ordinal), text: id, createdAt: at, startedAt: at, updatedAt: at },
  ];
  const items = Object.fromEntries(
    Array.from({ length: 15 }, (_, index) => day(`day2-${index}`, 20 + index, "2026-01-03T12:00:00Z")),
  );
  await act(async () =>
    useApp.setState({ threadData: { ...data, [childId]: { loaded: true, items, runs: {}, requests: {} } } }),
  );
  await render(alpha, childId);
  lineHeight = 400;
  await layOut();
  await scroll(scroller(), 4_050);
  assert.equal(
    host.querySelector("[data-chat-entry]")?.getAttribute("data-chat-entry"),
    "date-day2-0",
    "the day divider is the first entry shown",
  );
  const [id, earlier] = day("day2-earlier", 10, "2026-01-03T12:00:00Z");
  await act(async () => {
    useApp.setState({
      threadData: { ...data, [childId]: { loaded: true, items: { ...items, [id]: earlier }, runs: {}, requests: {} } },
    });
  });
  await layOut();
  assert.equal(host.querySelector("[data-chat-entry]")?.getAttribute("data-chat-entry"), "date-day2-earlier");
  assert.equal(scroller().scrollTop, 4_450);
});

test("scrolling up loads earlier messages until one load fails, and the button tries again", async (t) => {
  const seen = new Set<() => void>();
  const install = (value: unknown) =>
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value });
  const original = globalThis.IntersectionObserver;
  t.after(() => install(original));
  install(
    class {
      notify: () => void;
      constructor(callback: IntersectionObserverCallback) {
        this.notify = () =>
          callback(
            [{ isIntersecting: true, target: this.target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      target: Element;
      observe(target: Element) {
        this.target = target;
        seen.add(this.notify);
      }
      unobserve() {}
      disconnect() {
        seen.delete(this.notify);
      }
    },
  );
  const reachTop = () =>
    act(async () => {
      for (const notify of [...seen]) notify();
    });
  const rows = (from, to) =>
    Array.from({ length: to - from }, (_, index) => ({
      ...message(`row-${from + index}`, from + index),
      text: `Message ${from + index}`,
    }));
  await act(async () =>
    useApp.setState({
      threadData: {
        ...data,
        [childId]: {
          loaded: true,
          items: Object.fromEntries(rows(100, 130).map((row) => [row.id, row])),
          runs: {},
          requests: {},
          hasMoreHistory: true,
          historyCursor: "page-1",
        },
      },
    }),
  );
  const requests = [];
  let failing = true;
  globalThis.fetch = async (url) => {
    if (!String(url).includes("/history")) throw new Error("Unexpected HTTP");
    requests.push(url);
    if (failing) throw new Error("Unreachable");
    return new Response(JSON.stringify({ items: rows(90, 100).map((item) => ({ item })), hasMoreHistory: false }));
  };
  const count = () => host.querySelectorAll("[data-chat-entry]").length;
  await render(alpha, childId);
  await reachTop();
  await until(() => count() > 20); // from what is already here
  await reachTop();
  assert.equal(requests.length, 0, "a chat at its latest message asks for nothing by itself");
  await scroll(scroller(), 40);
  await until(() => count() > 30);
  await reachTop();
  await reachTop();
  await reachTop();
  assert.equal(requests.length, 1, "a failed load is not repeated by scrolling");
  failing = false;
  await act(async () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent.includes("Load earlier")).click(),
  );
  await reachTop();
  assert.equal(requests.length, 2);
  await until(() => /Message 90/.test(host.textContent));
});

test("earlier messages that arrive after switching chats leave the new chat at its latest message", async () => {
  const rows = (from, to) =>
    Object.fromEntries(
      Array.from({ length: to - from }, (_, index) => [
        `row-${from + index}`,
        message(`row-${from + index}`, from + index),
      ]),
    );
  const long = { ...projection(alpha.mainThreadId), items: rows(0, 30) };
  await act(async () =>
    useApp.setState({
      threadData: {
        ...data,
        [alpha.mainThreadId]: long,
        [childId]: { ...long, items: rows(100, 110), hasMoreHistory: true, historyCursor: "page-1" },
      },
    }),
  );
  let answer;
  globalThis.fetch = (url) =>
    new Promise<Response>((resolve) => {
      if (String(url).includes("/history")) answer = resolve;
    });
  await render(alpha, childId);
  await act(async () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent.includes("Load earlier")).click(),
  );
  await render(alpha);
  await act(async () => {
    answer(
      new Response(
        JSON.stringify({ items: Object.values(rows(90, 100)).map((item) => ({ item })), hasMoreHistory: false }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve));
  });
  assert.ok(host.querySelectorAll("[data-chat-entry]").length < 31, "the other chat's click opened none here");
  assert.equal(scroller().scrollTop, height - viewportHeight);
});

test("a long chat shows the day of its latest messages before earlier ones are loaded", async () => {
  const items = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => {
      const value = { ...message(`day-${index}`, index), text: `Message ${index}` };
      return [value.id, value];
    }),
  );
  await act(async () =>
    useApp.setState({ threadData: { ...data, [childId]: { loaded: true, items, runs: {}, requests: {} } } }),
  );
  await render(alpha, childId);
  assert.doesNotMatch(host.textContent, /Message 0\b/, "the day's first message is not mounted");
  const dividers = [...host.querySelectorAll("time")].filter((time) => !time.closest("[data-chat-entry]"));
  assert.deepEqual(
    dividers.map((time) => time.dateTime),
    ["2026-01-01T00:00:00Z"],
  );
});

test("reactions on your message sit above its time instead of over it", async () => {
  const sent = {
    id: "sent",
    ordinal: 2,
    type: "user_message",
    messageId: "sent",
    text: "Hello",
    status: "completed",
    startedAt: "2026-01-01T09:30:00Z",
    updatedAt: "2026-01-01T09:30:00Z",
  };
  await act(async () =>
    useApp.setState({
      threadData: { ...data, [alpha.mainThreadId]: { loaded: true, items: { sent }, runs: {}, requests: {} } },
      threadMeta: { [alpha.mainThreadId]: { reactions: { sent: ["👍"] }, voiceCalls: [] } },
    }),
  );
  await render();
  const entry = host.querySelector('[data-chat-entry="sent"]');
  const reactions = entry.querySelector(".chat-reactions"),
    time = entry.querySelector('time[datetime="2026-01-01T09:30:00Z"]');
  assert.ok(reactions && time);
  // Chips pull up over whatever is above them, so the time has to come after them.
  assert.ok(reactions.compareDocumentPosition(time) & window.Node.DOCUMENT_POSITION_FOLLOWING);
});

test("unchanged messages are not reparsed on shell events or identical Bot polling", async () => {
  globalThis.markdownParses = 0;
  await render();
  const parsed = globalThis.markdownParses;
  assert.ok(parsed > 0, "observing the real Markdown renderer");
  await act(async () =>
    useApp.setState({ threads: { other: { id: "other" } }, bots: { alpha: { ...alpha }, beta: { ...beta } } }),
  );
  assert.equal(globalThis.markdownParses, parsed);
  await act(async () => useApp.setState({ bots: { alpha: { ...alpha, name: "Renamed" }, beta } }));
  assert.ok(globalThis.markdownParses > parsed, "changed mention names invalidate Markdown");
});

for (const keyed of [false, true])
  test(`return to a Bot restores transcript and code/table positions (${keyed ? "remount" : "reuse"})`, async () => {
    await render(alpha, alpha.mainThreadId, keyed);
    await readAt(40);
    await render(beta, beta.mainThreadId, keyed);
    await readAt(90, 25, 15);
    await render(alpha, alpha.mainThreadId, keyed);
    assert.deepEqual(position(), [40, 110, 70]);
    await render(beta, beta.mainThreadId, keyed);
    assert.deepEqual(position(), [90, 25, 15]);
  });

test("parent and child retain independent scroll positions in the same Chat", async () => {
  await render();
  const original = scroller();
  await readAt(40);
  await render(alpha, childId);
  assert.equal(scroller(), original);
  await readAt(250, 55, 35);
  await render();
  assert.deepEqual(position(), [40, 110, 70]);
  await render(alpha, childId);
  assert.deepEqual(position(), [250, 55, 35]);
});

test("return waits for the transcript and does not overwrite saved positions with loading scroll events", async () => {
  await render();
  await readAt(400);
  await render(beta);
  await act(async () =>
    useApp.setState({
      threadData: { ...data, [alpha.mainThreadId]: { loaded: false, items: {}, runs: {}, requests: {} } },
    }),
  );
  await render();
  await scroll(scroller(), 0);
  await act(async () => useApp.setState({ threadData: data }));
  assert.deepEqual(position(), [400, 110, 70]);
});

test("a word that arrives as someone leaves the end doesn't put them back", async () => {
  await render();
  assert.equal(scroller().scrollTop, 700);
  // Page Up, and the bot's next word before the next frame.
  await act(async () => {
    scroller().scrollTop = 400;
    scroller().dispatchEvent(new window.Event("scroll"));
    const thread = data[alpha.mainThreadId];
    useApp.setState({
      threadData: {
        ...data,
        [alpha.mainThreadId]: { ...thread, items: { ...thread.items, more: message("more", 2) } },
      },
    });
    height = 1200;
  });
  assert.equal(scroller().scrollTop, 400);
});

test("new content follows the bottom only while the reader is following latest", async () => {
  await render();
  assert.equal(scroller().scrollTop, 700);
  await readAt(40);
  height = 1200;
  const next = {
    ...data[alpha.mainThreadId],
    items: { ...data[alpha.mainThreadId].items, extra: message("extra", 2) },
  };
  await act(async () => useApp.setState({ threadData: { ...data, [alpha.mainThreadId]: next } }));
  assert.equal(scroller().scrollTop, 40);
  assert.ok(host.querySelector('[aria-label="Scroll to latest"]'));
  await scroll(scroller(), 900);
  height = 1400;
  await act(async () =>
    useApp.setState({
      threadData: { ...data, [alpha.mainThreadId]: { ...next, items: { ...next.items, last: message("last", 3) } } },
    }),
  );
  assert.equal(scroller().scrollTop, 1100);
});

test("delayed content restores a clamped position without mistaking programmatic scroll for reader input", async () => {
  await render();
  await readAt(400);
  await render(beta);
  height = 320;
  await render();
  assert.equal(scroller().scrollTop, 20);
  await act(async () => scroller().dispatchEvent(new window.Event("scroll")));
  height = 1000;
  await act(async () => {
    for (const observer of observers) observer.callback([]);
  });
  assert.deepEqual(position(), [400, 110, 70]);
  await scroll(scroller(), 8);
  height = 1200;
  await act(async () => {
    for (const observer of observers) observer.callback([]);
  });
  assert.equal(scroller().scrollTop, 8, "later content does not undo the reader scroll");
});

test("a genuine near-bottom reading offset survives return and new content", async () => {
  await render();
  await readAt(660);
  await render(beta);
  await render();
  assert.deepEqual(position(), [660, 110, 70]);
  height = 1200;
  const next = {
    ...data[alpha.mainThreadId],
    items: { ...data[alpha.mainThreadId].items, extra: message("extra", 2) },
  };
  await act(async () => useApp.setState({ threadData: { ...data, [alpha.mainThreadId]: next } }));
  assert.equal(scroller().scrollTop, 660);
});

test("viewport-only height changes keep bottom followers at latest and leave readers in place", async () => {
  await render();
  assert.equal(scroller().scrollTop, 700);
  const resizeViewport = async (height) =>
    act(async () => {
      viewportHeight = height;
      // A viewport resize does not resize the intrinsic transcript contents.
      for (const observer of observers) if (observer.targets.has(scroller())) observer.callback([]);
    });
  await resizeViewport(200);
  assert.equal(scroller().scrollTop, 800);
  await readAt(40);
  await resizeViewport(100);
  assert.equal(scroller().scrollTop, 40);
});

test("a layout clamp before ResizeObserver delivery cannot replace the saved reading position", async () => {
  await render();
  await readAt(660);
  await render(beta);
  await render();
  height = 900;
  await scroll(scroller(), 660); // Browser clamps to600 before notifying resize.
  height = 1000;
  await act(async () => {
    for (const observer of observers) observer.callback([]);
  });
  assert.deepEqual(position(), [660, 110, 70]);
});

test("explicit wheel input cancels pending restoration even during a layout change", async () => {
  await render();
  await readAt(660);
  await render(beta);
  await render();
  height = 900;
  await act(async () => scroller().dispatchEvent(new window.Event("wheel", { bubbles: true })));
  await scroll(scroller(), 500);
  height = 1000;
  await act(async () => {
    for (const observer of observers) observer.callback([]);
  });
  assert.equal(scroller().scrollTop, 500);
});

test("focusing the chat after changing time zone updates labels and their day groups together", async () => {
  const previousZone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const early = { ...message("early", 1), updatedAt: "2026-01-01T05:00:00Z" };
  const late = { ...message("late", 2), updatedAt: "2026-01-01T09:00:00Z" };
  const dayDividers = () => [...host.querySelectorAll("div > time")].map((time) => time.dateTime);
  const earlyTime = () => host.querySelector('[data-chat-entry="early"] button > time');
  const expected = () =>
    new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).format(new Date(early.updatedAt));
  try {
    process.env.TZ = "Europe/Madrid";
    await act(async () =>
      useApp.setState({
        threadData: { ...data, [alpha.mainThreadId]: { loaded: true, items: { early, late }, runs: {}, requests: {} } },
      }),
    );
    await render();
    assert.deepEqual(dayDividers(), [early.updatedAt]);
    assert.equal(earlyTime().textContent, expected());

    process.env.TZ = "America/Los_Angeles";
    await act(async () => window.dispatchEvent(new window.Event("focus")));
    assert.deepEqual(dayDividers(), [early.updatedAt, late.updatedAt]);
    assert.equal(earlyTime().textContent, expected());
  } finally {
    // Back to the zone in force before, by name: on Windows, deleting TZ leaves Node on the last zone set.
    process.env.TZ = previousZone;
  }
});

test("jump to a quoted message reveals its exact hidden origin and moves focus", async () => {
  const origin = { threadId: childId, itemId: "target-0", replyPart: true };
  const items = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => {
      const value = { ...message(`target-${index}`, index), text: "Repeated text" };
      return [value.id, value];
    }),
  );
  items.answer = {
    ...message("answer", 40),
    type: "user_message",
    text: `<reply-context data-origin="${encodeURIComponent(JSON.stringify(origin))}">\nRepeated text\n</reply-context>\n\nAnswer`,
  };
  useApp.setState({ threadData: { ...data, [childId]: { loaded: true, items, runs: {}, requests: {} } } });
  const seen = [];
  const previous = window.HTMLElement.prototype.scrollIntoView;
  window.HTMLElement.prototype.scrollIntoView = function () {
    seen.push(this.dataset.chatEntry);
  };
  try {
    await render(alpha, childId);
    assert.equal(Boolean(host.querySelector('[data-chat-entry="target-0"]')), false);
    const jump = host.querySelector('[aria-description="Jump to quoted message"]');
    assert.ok(jump);
    await act(async () => {
      jump.click();
      await Promise.resolve();
    });
    await until(() => seen.length > 0);
    assert.deepEqual(seen, ["target-0"]);
    assert.equal(document.activeElement?.getAttribute("data-chat-entry"), "target-0");
    assert.match(host.textContent, /Original message reached/);
  } finally {
    window.HTMLElement.prototype.scrollIntoView = previous;
  }
});

test("a jump result clears itself so the next identical result is announced again", async () => {
  const answer = {
    ...message("answer", 60),
    type: "user_message",
    text: `<reply-context data-origin="${encodeURIComponent(JSON.stringify({ threadId: childId, itemId: "deleted", replyPart: true }))}">\nGone words\n</reply-context>\n\nAnswer`,
  };
  useApp.setState({
    threadData: {
      ...data,
      [childId]: { loaded: true, items: { answer }, runs: {}, requests: {}, hasMoreHistory: false },
    },
  });
  await render(alpha, childId);
  const chip = host.querySelector('[aria-description="Jump to quoted message"]');
  assert.ok(chip);
  await act(async () => {
    chip.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.match(host.textContent, /Original message unavailable/);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  assert.doesNotMatch(host.textContent, /Original message unavailable/, "the settled status clears for the next jump");
  await act(async () => {
    chip.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.match(host.textContent, /Original message unavailable/, "the repeated result is announced again");
});

test("jump loads older pages by identity and announces an unavailable origin", async () => {
  const quote = (itemId) =>
    `<reply-context data-origin="${encodeURIComponent(JSON.stringify({ threadId: childId, itemId, replyPart: true }))}">\nSame words\n</reply-context>\n\nAnswer`;
  const answer = { ...message("answer", 50), type: "user_message", text: quote("older-target") };
  const missing = { ...message("missing-answer", 51), type: "user_message", text: quote("deleted") };
  useApp.setState({
    threadData: {
      ...data,
      [childId]: {
        loaded: true,
        items: { answer, "missing-answer": missing },
        runs: {},
        requests: {},
        hasMoreHistory: true,
        historyCursor: "older",
      },
    },
  });
  let requests = 0;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/history/);
    requests++;
    return new Response(
      JSON.stringify({
        items: [{ item: { ...message("older-target", 1), text: "Same words" } }],
        hasMoreHistory: false,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const previous = window.HTMLElement.prototype.scrollIntoView;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  try {
    await render(alpha, childId);
    const buttons = [...host.querySelectorAll('[aria-description="Jump to quoted message"]')];
    assert.equal(buttons.length, 2);
    await act(async () => {
      buttons[0].click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.equal(requests, 1);
    assert.equal(document.activeElement?.getAttribute("data-chat-entry"), "older-target");
    await act(async () => {
      buttons[1].click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.match(host.textContent, /Original message unavailable/);
  } finally {
    window.HTMLElement.prototype.scrollIntoView = previous;
  }
});
