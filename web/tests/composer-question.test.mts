import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, passTime } from "./support.mts";
import type { Question } from "../src/lib/runtimeRequests.ts";
import type { RuntimeRequest, TurnItem } from "../src/lib/types.ts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://composer-question.test" }));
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
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);

const src = fileURLToPath(new URL("../src/", import.meta.url));
const chatPath = `${src}components/ChatComposer.tsx`;
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "composer-question-test",
      resolveId: (id) => (id.endsWith("virtual:composer-question") ? "\0composer-question" : undefined),
      load: (id) =>
        id === "\0composer-question"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { ChatComposer as Composer } from ${JSON.stringify(chatPath)};
      export { forgetAsides } from ${JSON.stringify(`${src}lib/kinbot/questionDock.ts`)};
      export { chatDraft } from ${JSON.stringify(`${src}lib/chatDrafts.ts`)};
      export { QuestionCard } from ${JSON.stringify(`${src}components/Cards.tsx`)};
      export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:composer-question", write: false },
});
const entry = entryChunk(bundle);
const directory = await mkdtemp(join(tmpdir(), "bot-composer-question-"));
const filename = join(directory, "components.mjs");
await writeFile(filename, entry.code);
const {
  act,
  buildEntries,
  chatDraft,
  forgetAsides,
  Composer,
  createElement: h,
  createRoot,
  QuestionCard,
  t3,
  useApp,
} = await import(pathToFileURL(filename).href);

const bot = { slug: "example", name: "Example", mainThreadId: "main", color: "teal", shape: "sphere", projectId: null };
const question: Question = {
  id: "example",
  question: "Which example?",
  options: [
    { label: "First", value: "first" },
    { label: "Second", value: "second" },
  ],
  allowCustomAnswer: true,
};
const answer = "A different example";
const at = "2026-11-23T00:00:00Z";
const sent: Record<string, unknown>[] = [];
let host: HTMLElement;
let offlineNow = false;
let root: ReturnType<typeof createRoot>;
let asked = 0;
// every request has an id of its own: what this screen remembers about answers is kept for the visit, as in the app
function ask(name: string, questions: Question[], when = at, capability = "live") {
  const id = `${name}-${++asked}`;
  const request: RuntimeRequest = {
    id,
    kind: "user_input",
    status: "pending",
    responseCapability: { type: capability },
  };
  const item: TurnItem = {
    id: `item-${id}`,
    requestId: id,
    questions,
    type: "user_input_request",
    status: "waiting",
    threadId: bot.mainThreadId,
    runId: "run",
    ordinal: 1,
    title: null,
    parentItemId: null,
    startedAt: when,
    completedAt: null,
    updatedAt: when,
  };
  return { item, request };
}

beforeEach(() => {
  sent.length = 0;
  localStorage.clear();
  forgetAsides();
  offlineNow = false;
  const leftover = chatDraft(bot, bot.mainThreadId); // a draft outlives a test, as it outlives a screen
  leftover
    .getSnapshot()
    .attachments.forEach((item: { attachment: { id: string } }) => leftover.removeAttachment(item.attachment.id));
  leftover.setText("");
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  useApp.setState({ bots: { [bot.slug]: bot }, threads: {}, threadData: {}, offline: false });
  useApp.setState((state: { runtimeFeatures: object }) => ({
    runtimeFeatures: { ...state.runtimeFeatures, questionAttachments: false },
  }));
  t3.dispatch = async (command: Record<string, unknown>) => {
    sent.push(command);
    return { sequence: 1 };
  };
  t3.call = async (method: string) => {
    assert.equal(method, "attachments.createUploadUrl");
    return { attachmentId: "upload-1", relativeUrl: "/upload" };
  };
  globalThis.fetch = async () => Response.json({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

type Asked = ReturnType<typeof ask>;
async function render(...questions: Asked[]) {
  const items = Object.fromEntries(questions.map(({ item }) => [item.id, item]));
  const requests = Object.fromEntries(questions.map(({ request }) => [request.id, request]));
  await act(async () => {
    useApp.setState({ threadData: { [bot.mainThreadId]: { items, requests, loaded: true, runs: {}, subagents: {} } } });
    const cards = buildEntries(Object.values(items), { bot, requests, botsByThread: new Map(), tasks: [] })
      .filter((entry) => entry.kind === "question")
      .map((entry) => h(QuestionCard, { key: entry.id, entry, threadId: bot.mainThreadId, transcript: true }));
    root.render([
      ...cards,
      h(Composer, { key: "composer", bot, threadId: bot.mainThreadId, working: false, offline: offlineNow }),
    ]);
  });
}
const field = () => {
  const text = host.querySelector("textarea");
  assert.ok(text);
  return text;
};
async function write(value: string) {
  const text = field();
  await act(async () => {
    text.focus();
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(text, value);
    text.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
async function press(key: string, target: Element = field(), init: object = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => void target.dispatchEvent(event));
  return event;
}
/** The card goes back behind the composer in about 260 ms: wait for it to be gone. */
const leave = () => act(async () => void (await new Promise((done) => setTimeout(done, 320))));
const card = () => host.querySelector("[data-question-dock]");
const sendButton = () => host.querySelector<HTMLButtonElement>('[title="Send answer"], [title="Send"]');
const messages = () => sent.filter((command) => command.type === "message.dispatch");
const answers = () => sent.filter((command) => command.type === "runtime-request.respond");

test("a waiting question rises from the composer, and the transcript does not draw it twice", async () => {
  await render(ask("pending", [question]));
  assert.ok(card(), "the dock draws the question");
  assert.equal(host.querySelectorAll('[data-question-status="pending"]').length, 0);
  assert.match(card()?.textContent ?? "", /Which example\?/);
  assert.equal(field().placeholder, "Or write another answer…");
  assert.equal(host.querySelector("[data-kin-trusted]"), null, "a bot's question is bot text: no Kinbot seal");
});

test("a question drawn where nothing docks it (Needs you, Home) is still a card of its own", async () => {
  const pending = ask("pending", [question]);
  await act(async () => {
    useApp.setState({
      threadData: {
        [bot.mainThreadId]: {
          items: { [pending.item.id]: pending.item },
          requests: { pending: pending.request },
          loaded: true,
          runs: {},
          subagents: {},
        },
      },
    });
    const [entry] = buildEntries([pending.item], {
      bot,
      requests: { pending: pending.request },
      botsByThread: new Map(),
      tasks: [],
    });
    root.render(h(QuestionCard, { entry, threadId: bot.mainThreadId }));
  });
  assert.equal(host.querySelectorAll('[data-question-status="pending"]').length, 1);
});

test("what is written in the composer is the answer, sent with Enter", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  await write(answer);
  assert.equal(sendButton()?.getAttribute("title"), "Send answer");
  await press("Enter");
  assert.equal(messages().length, 0, "never a message while the question is open");
  assert.deepEqual(
    answers().map(({ type, threadId, requestId, answers }) => ({ type, threadId, requestId, answers })),
    [
      {
        type: "runtime-request.respond",
        threadId: bot.mainThreadId,
        requestId: pending.request.id,
        answers: { [question.id]: answer },
      },
    ],
  );
  const resolved = { ...pending.request, status: "resolved" as const, answers: { [question.id]: answer } };
  await render({ item: { ...pending.item, status: "completed" }, request: resolved });
  await leave();
  assert.equal(card(), null, "the card goes back behind the composer");
  assert.match(host.querySelector('[aria-label="Answered question"]')?.textContent ?? "", /A different example/);
  assert.equal(field().value, "");
});

test("Enter in the first half second holds the text: it is neither an answer nor a message", async () => {
  await render(ask("pending", [question]));
  await write(answer);
  await press("Enter");
  assert.equal(sent.length, 0);
  assert.equal(field().value, answer, "the words stay in the field");
  passTime(600);
  await press("Enter");
  assert.equal(answers().length, 1, "after the half second it answers");
});

test("a digit chooses the option from the empty composer, and never while writing", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  await write("");
  const event = await press("2");
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(
    answers().map((command) => command.answers),
    [{ [question.id]: "second" }],
  );
});

test("a digit typed into a sentence is a digit", async () => {
  await render(ask("pending", [question]));
  passTime(600);
  await write("room 1");
  const event = await press("2");
  assert.equal(event.defaultPrevented, false);
  assert.equal(sent.length, 0);
});

test("a digit pressed in another field, or in the first half second, answers nothing", async () => {
  await render(ask("pending", [question]));
  const other = document.createElement("input");
  host.append(other);
  passTime(600);
  await press("1", other);
  assert.equal(sent.length, 0);
  const second = ask("second", [{ ...question, id: "later" }], "2026-11-23T00:00:05Z");
  await render(second);
  await press("1", document.body);
  assert.equal(sent.length, 0, "the question that just came is deaf for half a second");
  passTime(600);
  await press("1", document.body);
  assert.equal(sent.length, 1);
});

test("a person who is already typing gets the offer, and Enter still sends their message", async () => {
  await render();
  await write("my message");
  await render(ask("pending", [question]));
  assert.match(card()?.textContent ?? "", /Example has a question/);
  assert.match(card()?.textContent ?? "", /See question/);
  assert.equal(field().placeholder, "Ask Example");
  passTime(600);
  await press("Enter");
  assert.equal(answers().length, 0);
  assert.equal(messages()[0]?.text, "my message");
});

test("opening the offered question sets the draft aside and gives it back after the answer", async () => {
  const pending = ask("pending", [question]);
  await render();
  await write("my message");
  await render(pending);
  await act(async () => void host.querySelector<HTMLButtonElement>(".kin-qd-see")?.click());
  assert.equal(field().value, "");
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /my message/);
  assert.match(localStorage.getItem("bot.question.aside.example:main") ?? "", /my message/);
  passTime(600);
  await write(answer);
  await press("Enter");
  assert.equal(messages().length, 0);
  const resolved = { ...pending.request, status: "resolved" as const, answers: { [question.id]: answer } };
  await render({ item: { ...pending.item, status: "completed" }, request: resolved });
  assert.equal(field().value, "my message", "the draft is back, and the answer is not in it");
  assert.equal(localStorage.getItem("bot.question.aside.example:main"), null);
});

test("a question answered somewhere else gives the draft back too, with an unsent answer after it", async () => {
  const pending = ask("pending", [question]);
  await render();
  await write("my message");
  await render(pending);
  await act(async () => void host.querySelector<HTMLButtonElement>(".kin-qd-see")?.click());
  await write("half an answer");
  const resolved = { ...pending.request, status: "resolved" as const, answers: { [question.id]: "second" } };
  await render({ item: { ...pending.item, status: "completed" }, request: resolved });
  assert.equal(field().value, "my message\n\nhalf an answer");
});

test("the draft set aside survives a reload while the question is open", async () => {
  const pending = ask("pending", [question]);
  localStorage.setItem(
    "bot.question.aside.example:main",
    JSON.stringify({ requestId: pending.request.id, text: "kept" }),
  );
  await render(pending);
  assert.ok(card()?.textContent?.includes("Which example?"), "open, not offered: the draft is already aside");
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /kept/);
});

test("Esc folds the question to one line and still answers with what is written, and never stops the run", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  const event = await press("Escape");
  assert.equal(event.defaultPrevented, true);
  assert.equal(card()?.hasAttribute("data-folded"), true);
  assert.equal(field().placeholder, "Your answer to Example…");
  assert.equal(sent.length, 0, "Esc sent no stop");
  await write(answer);
  await press("Enter");
  assert.deepEqual(
    answers().map((command) => command.answers),
    [{ [question.id]: answer }],
  );
});

test("a question with only choices leaves the composer to messages", async () => {
  await render(ask("choice-only", [{ ...question, allowCustomAnswer: false }]));
  passTime(600);
  await write(answer);
  await press("Enter");
  assert.equal(messages()[0]?.text, answer);
  assert.equal(answers().length, 0);
});

test("several questions: Enter answers the step and the next one comes, the last one is sent", async () => {
  const pending = ask("multi", [question, { ...question, id: "second" }]);
  await render(pending);
  passTime(600);
  await write("one");
  await press("Enter");
  assert.equal(sent.length, 0, "the first step only advances");
  await leave();
  assert.match(card()?.textContent ?? "", /2 of 2/);
  passTime(600);
  await write("two");
  await press("Enter");
  assert.deepEqual(
    answers().map((command) => command.answers),
    [{ [question.id]: "one", second: "two" }],
  );
});

test("two waiting: the oldest first, and the other says it is after", async () => {
  const first = ask("first", [question], "2026-11-23T00:00:00Z");
  const second = ask("second", [{ ...question, id: "later", question: "Which later?" }], "2026-11-23T00:00:09Z");
  await render(second, first);
  assert.match(card()?.textContent ?? "", /Which example\?/);
  assert.match(card()?.textContent ?? "", /1 more after/);
});

async function attach() {
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Files"]');
  assert.ok(picker);
  const transfer = new window.DataTransfer();
  transfer.items.add(new window.File(["notes"], "notes.txt", { type: "text/plain" }));
  picker.files = transfer.files;
  await act(async () => picker.dispatchEvent(new window.Event("change", { bubbles: true })));
}
const file = { type: "file", id: "upload-1", name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 };

test("files: a T3 that does not take them with an answer keeps them for the next message, and says so", async () => {
  await render(ask("without", [question]));
  passTime(600);
  await write(answer);
  await attach();
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /Files stay for your next message/);
  await press("Enter");
  assert.equal(answers().length, 1);
  assert.equal(answers()[0]?.attachmentsByQuestionId, undefined);
  assert.equal(chatDraft(bot, bot.mainThreadId).getSnapshot().attachments.length, 1, "the file is still in the draft");
});

test("files: a T3 that takes them gets them with the answer", async () => {
  useApp.setState((state: { runtimeFeatures: object }) => ({
    runtimeFeatures: { ...state.runtimeFeatures, questionAttachments: true },
  }));
  await render(ask("with", [question]));
  passTime(600);
  await write(answer);
  await attach();
  assert.equal(host.querySelector(".kin-qd-notes"), null);
  await press("Enter");
  assert.deepEqual(answers()[0]?.attachmentsByQuestionId, { [question.id]: [file] });
  assert.equal(messages().length, 0);
});

test("offline the question can be read and nothing is sent", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  offlineNow = true;
  await act(async () => useApp.setState({ offline: true }));
  await render(pending);
  assert.match(card()?.textContent ?? "", /No connection/);
  await write(answer);
  await press("Enter");
  await press("1", document.body);
  assert.equal(sent.length, 0);
});

test("composer sends a normal message when no question waits", async () => {
  await render();
  await write(answer);
  await press("Enter");
  assert.equal(messages()[0]?.text, answer);
});
