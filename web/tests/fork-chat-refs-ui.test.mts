import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, isModule } from "./support.mts";
import { fileURLToPath } from "node:url";

const channels: any[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
} as any;

const window = domWindow(new Window({ url: "http://chat-refs.test", width: 800, height: 600 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "ResizeObserver",
  "IntersectionObserver",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "chat-refs-test",
      resolveId: (id) => (id.endsWith("virtual:chat-refs") ? "\0chat-refs" : undefined),
      load: (id) =>
        id === "\0chat-refs"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { Composer } from ${JSON.stringify(`${src}components/Chat.tsx`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { MessageChatRefs } from ${JSON.stringify(`${src}components/fork/ChatRefs.tsx`)};
      export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};`
          : undefined,
      transform: (code, id) =>
        isModule(id, `${src}components/Chat.tsx`) ? { code: `${code}\nexport { Composer };`, map: null } : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:chat-refs", write: false },
});

const entry = entryChunk(bundle);
assert.ok(entry);
const directory = await mkdtemp(join(tmpdir(), "bot-chat-refs-"));
const filename = join(directory, "components.mjs");
await writeFile(filename, entry.code);

let runtime: any,
  root: any,
  host: HTMLElement,
  bot: any,
  beta: any,
  sends: any[] = [],
  serial = 0;
const load = () => import(`${pathToFileURL(filename).href}?instance=${serial++}`);
const deferred = () => {
  let resolve: any, reject: any;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const shell = (id: string, title: string, extra: any = {}) => ({
  id,
  projectId: bot.projectId,
  title,
  status: "idle",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: "2026-01-10T12:00:00.000Z",
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  ...extra,
});

beforeEach(async () => {
  localStorage.clear();
  sends = [];
  bot = {
    slug: `atlas-${serial}`,
    name: "Atlas",
    mainThreadId: `main-${serial}`,
    color: "green",
    shape: "sphere",
    projectId: `project-${serial}`,
  };
  beta = {
    slug: `beta-${serial}`,
    name: "Beta",
    mainThreadId: `beta-main-${serial}`,
    color: "blue",
    shape: "cloud",
    projectId: `project-beta-${serial}`,
  };
  runtime = await load();
  runtime.useApp.setState({
    bots: { [bot.slug]: bot, [beta.slug]: beta },
    threads: {
      [bot.mainThreadId]: shell(bot.mainThreadId, "Atlas", { tags: [] }),
      current: shell("current", "This chat"),
      monitor: shell("monitor", "Choose a monitor", { updatedAt: "2026-01-10T14:00:00.000Z" }),
      budget: shell("budget", "Budget for março"),
      old: shell("old", "Old monitor", { archivedAt: "2026-01-02T00:00:00.000Z" }),
      other: { ...shell("other", "Beta monitor"), projectId: beta.projectId },
    },
    archivedThreads: {},
    projects: {},
    runtimeFeatures: { sideChats: false },
    offline: false,
  });
  runtime.t3.dispatch = (command: any) => {
    const res = deferred();
    sends.push({ command, ...res });
    return res.promise;
  };
  host = document.createElement("main");
  document.body.append(host);
  root = runtime.createRoot(host);
});

afterEach(async () => {
  await runtime.act(async () => root.unmount());
  document.body.replaceChildren();
});

after(async () => {
  for (const ch of channels) {
    ch.port1.close();
    ch.port2.close();
  }
  await (window as any).happyDOM.close();
  await rm(directory, { recursive: true });
});

const render = async () =>
  runtime.act(async () => {
    root.render(
      runtime.createElement(runtime.Composer, {
        bot,
        threadId: "current",
        working: false,
        embedded: false,
        inVoiceChat: false,
        onVoiceChat: () => {},
      }),
    );
  });
const textarea = () => host.querySelector("textarea") as HTMLTextAreaElement;
const options = () => Array.from(host.querySelectorAll('[role="option"]')) as HTMLElement[];
const conversations = () => options().filter((option) => option.dataset.conversation);
const chips = () => Array.from(host.querySelectorAll("[data-chat-ref]")) as HTMLElement[];
const type = async (value: string) => {
  await runtime.act(async () => {
    const el = textarea();
    el.focus();
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set.call(el, value);
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const keyDown = async (key: string) => {
  await runtime.act(async () => {
    textarea().dispatchEvent(new (window as any).KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
};
const pick = async (threadId: string) => {
  await runtime.act(async () => {
    const option = conversations().find((item) => item.dataset.conversation === threadId);
    assert.ok(option, `${threadId} is offered`);
    option.dispatchEvent(new (window as any).MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
};
const resolveSend = async (index = 0) => runtime.act(async () => sends[index].resolve({ sequence: 1 }));
const blocks = (text: string) => text.match(/<chat-reference /g)?.length ?? 0;

test("@ lists this bot's other conversations under the bots, never another bot's, archived or the open one", async () => {
  await render();
  await type("Compare with @");
  assert.ok(host.querySelector('[role="listbox"]'));
  assert.deepEqual(
    conversations().map((option) => option.dataset.conversation),
    [bot.mainThreadId, "monitor", "budget"],
  );
  assert.ok(host.textContent?.includes("Conversations"));
  // the other bot is still a bot option, listed first
  assert.equal(options()[0].getAttribute("aria-label"), "Beta");
});

test("a title search narrows the conversations", async () => {
  await render();
  await type("Compare with @MON");
  assert.deepEqual(
    conversations().map((option) => option.dataset.conversation),
    ["monitor"],
  );
  await type("Compare with @marco");
  assert.deepEqual(
    conversations().map((option) => option.dataset.conversation),
    ["budget"],
  );
});

test("picking a conversation adds a chip in the bot's colour and takes the typed @ out of the text", async () => {
  await render();
  await type("Compare with @mon");
  await pick("monitor");
  assert.equal(textarea().value, "Compare with");
  assert.equal(chips().length, 1);
  assert.equal(chips()[0].textContent?.includes("@Choose a monitor"), true);
  assert.ok(chips()[0].className.includes("bg-bot-bg") && chips()[0].className.includes("text-bot-text"));
  assert.ok(host.querySelector('[style*="--bot-fill"]'));
  assert.equal(host.querySelector('[role="listbox"]') === null, true);
  // a chosen conversation is not offered twice
  await type("Compare with @");
  assert.ok(!conversations().some((option) => option.dataset.conversation === "monitor"));
});

test("Enter on a conversation picks it and does not send", async () => {
  await render();
  await type("@budg");
  await keyDown("Enter");
  assert.equal(chips().length, 1);
  assert.equal(sends.length, 0);
  assert.equal(textarea().value, "");
});

test("removing the chip removes the reference from what is sent", async () => {
  await render();
  await type("Compare with @mon");
  await pick("monitor");
  await runtime.act(async () => (host.querySelector('[aria-label="Remove Choose a monitor"]') as HTMLElement).click());
  assert.equal(chips().length, 0);
  await type("Compare with nothing");
  await keyDown("Enter");
  assert.equal(sends.length, 1);
  assert.equal(blocks(sends[0].command.text), 0);
  assert.equal(sends[0].command.text, "Compare with nothing");
});

test("send carries the reference once, and a failed send retried carries it once", async () => {
  await render();
  await type("Compare with @mon");
  await pick("monitor");
  await type("Compare with the monitor thread and tell me which one fits");
  await keyDown("Enter");
  assert.equal(sends.length, 1);
  const text = sends[0].command.text as string;
  assert.equal(blocks(text), 1);
  assert.ok(
    text.includes('thread="monitor"') && text.includes("t3-thread://v1/monitor") && text.includes("t3_thread_read"),
  );
  assert.ok(text.endsWith("Compare with the monitor thread and tell me which one fits"));
  assert.equal(chips().length, 0, "the draft's chips went with the message");

  // delivery fails: the draft comes back with its chip and its text, and sending again still carries one block
  await runtime.act(async () => sends[0].reject(new Error("Offline")));
  assert.equal(chips().length, 1);
  assert.equal(textarea().value, "Compare with the monitor thread and tell me which one fits");
  await keyDown("Enter");
  assert.equal(sends.length, 2);
  assert.equal(blocks(sends[1].command.text), 1);
  assert.equal(sends[1].command.messageId, sends[0].command.messageId, "the same message id, so T3 never doubles it");
  await resolveSend(1);
});

test("offline, the queued message carries the reference once", async () => {
  runtime.useApp.setState({ offline: true });
  await render();
  await type("Compare @mon");
  await pick("monitor");
  await type("Compare with the monitor thread");
  await keyDown("Enter");
  // the store queues the message in the outbox; the same text, with its one block, is what replays on reconnect
  const queued = JSON.parse(localStorage.getItem("threebot.outbox.v1") ?? "[]");
  assert.equal(queued.length, 1);
  assert.equal(blocks(queued[0].text), 1);
  assert.ok(queued[0].text.includes('thread="monitor"'));
  assert.equal(sends.length, 0);
  assert.equal(chips().length, 0);
});

test("a conversation archived or deleted before send shows an error on the chip and nothing is sent", async () => {
  await render();
  await type("@mon");
  await pick("monitor");
  await type("Compare with the monitor thread");
  await runtime.act(async () => {
    const state = runtime.useApp.getState();
    runtime.useApp.setState({
      threads: { ...state.threads, monitor: { ...state.threads.monitor, archivedAt: "2026-01-11T00:00:00.000Z" } },
    });
  });
  assert.equal(chips()[0].dataset.status, "archived");
  assert.ok(chips()[0].textContent?.includes("Archived"));
  await keyDown("Enter");
  assert.equal(sends.length, 0, "the send is held, not sent without it");
  assert.equal(chips().length, 1, "the chip stays so the person can see and remove it");

  await runtime.act(async () => {
    const { monitor: _gone, ...rest } = runtime.useApp.getState().threads;
    runtime.useApp.setState({ threads: rest });
  });
  assert.equal(chips()[0].dataset.status, "deleted");
  assert.ok(chips()[0].textContent?.includes("Deleted"));
  await keyDown("Enter");
  assert.equal(sends.length, 0);

  await runtime.act(async () => (host.querySelector('[aria-label="Remove Choose a monitor"]') as HTMLElement).click());
  await keyDown("Enter");
  assert.equal(sends.length, 1);
  assert.equal(blocks(sends[0].command.text), 0);
});

test("a sent message draws the chip and hides the block", async () => {
  const text =
    '<chat-reference thread="monitor" title="Choose a monitor">\nThe person points you at another conversation of yours\n</chat-reference>\n\nCompare with the monitor thread';
  const item = {
    id: "m1",
    type: "user_message",
    messageId: "m1",
    runId: "r1",
    ordinal: 1,
    startedAt: "2026-11-02T10:00:00Z",
    updatedAt: "2026-11-02T10:00:00Z",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    text,
  };
  const built = runtime.buildEntries([item], { bot, botsByThread: new Map(), tasks: [], requests: {} });
  const user = built.find((candidate: any) => candidate.kind === "user");
  assert.equal(user.text, "Compare with the monitor thread");
  assert.deepEqual(user.chatRefs, [{ threadId: "monitor", title: "Choose a monitor" }]);
  await runtime.act(async () =>
    root.render(runtime.createElement(runtime.MessageChatRefs, { bot, refs: user.chatRefs })),
  );
  assert.equal(chips().length, 1);
  assert.equal(chips()[0].textContent, "@Choose a monitor");
  assert.ok(!host.textContent?.includes("chat-reference"));
});
