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
      export { forgetRecords } from ${JSON.stringify(`${src}lib/kinbot/composerField.ts`)};
      export { deleteChat } from ${JSON.stringify(`${src}lib/kinbot/chatActions.ts`)};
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
  forgetRecords,
  deleteChat,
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
  forgetRecords();
  offlineNow = false;
  const leftover = chatDraft(bot, bot.mainThreadId); // a draft outlives a test, as it outlives a screen
  leftover
    .getSnapshot()
    .attachments.forEach((item: { attachment: { id: string } }) => leftover.removeAttachment(item.attachment.id));
  leftover.setText("");
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  useApp.setState({ bots: { [bot.slug]: bot }, threads: {}, archivedThreads: {}, threadData: {}, offline: false });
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
  assert.ok(card()?.querySelector(".kin-qd-card")?.hasAttribute("data-kin-trusted"), "a theme's CSS never reaches it");
  assert.ok(!card()?.querySelector(".rich-seal"), "a bot's question is bot text: no Kinbot seal");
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
  assert.ok(!card(), "the card goes back behind the composer");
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
  await leave();
  await press("1", document.body);
  assert.equal(sent.length, 0, "the question that just came is deaf for half a second");
  passTime(600);
  await press("1", document.body);
  assert.equal(sent.length, 1);
});

test("with a question up the bot is on the card, not behind the composer too, and the status is a line inside", async () => {
  await render();
  await write("hello");
  assert.equal(host.querySelectorAll(".kin-cmp-peek").length, 1, "the bot looks on while someone writes");
  await write("");
  await render(ask("pending", [question]));
  await leave();
  assert.ok(card(), "the question is up");
  assert.equal(host.querySelectorAll(".kin-cmp-peek").length, 0);
  assert.equal(host.querySelectorAll(".kin-cmp > .kin-composer-status").length, 0, "no tab behind the card");
});

test("a person who is already typing gets the offer, and Enter still sends their message", async () => {
  await render();
  await write("my message");
  await render(ask("pending", [question]));
  assert.match(card()?.textContent ?? "", /Example has a question/);
  assert.match(card()?.textContent ?? "", /See question/);
  assert.equal(field().placeholder, "Message Example…");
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
  await leave();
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
  await leave();
  await write("half an answer");
  const resolved = { ...pending.request, status: "resolved" as const, answers: { [question.id]: "second" } };
  await render({ item: { ...pending.item, status: "completed" }, request: resolved });
  assert.equal(field().value, "my message\n\nhalf an answer");
});

test("the draft set aside survives a reload while the question is open", async () => {
  const pending = ask("pending", [question]);
  localStorage.setItem(
    "bot.question.aside.example:main",
    JSON.stringify({
      threadId: "main",
      requestId: pending.request.id,
      step: 0,
      owner: "answer",
      aside: "kept",
      given: "",
      sent: "",
    }),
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

async function attach(chosen = new window.File(["notes"], "notes.txt", { type: "text/plain" })) {
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Files"]');
  assert.ok(picker);
  const transfer = new window.DataTransfer();
  transfer.items.add(chosen);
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
  assert.ok(!host.querySelector(".kin-qd-notes"));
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

// ---- The review of #233: one test per finding ----

const see = async () => {
  await act(async () => void host.querySelector<HTMLButtonElement>(".kin-qd-see")?.click());
  await leave();
};
const option = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>(".kin-qd-option")].find((row) => row.textContent?.includes(label));
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (one) => one.textContent?.trim() === label || one.getAttribute("aria-label") === label,
  );
const click = (element: Element | null | undefined) => {
  assert.ok(element, "the button is on screen");
  return act(
    async () => void element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })),
  );
};
const done = (one: Asked, status = "completed"): Asked => ({
  item: { ...one.item, status },
  request: { ...one.request, status: "resolved" },
});
const data = (...list: Asked[]) => ({
  [bot.mainThreadId]: {
    items: Object.fromEntries(list.map(({ item }) => [item.id, item])),
    requests: Object.fromEntries(list.map(({ request }) => [request.id, request])),
    loaded: true,
    runs: {},
    subagents: {},
  },
});
const choices: Question = { ...question, id: "choices", question: "Pick one", allowCustomAnswer: false };
const boxes: Question = { ...question, id: "boxes", question: "Pick some", multiSelect: true };
const withFiles = () =>
  useApp.setState((state: { runtimeFeatures: object }) => ({
    runtimeFeatures: { ...state.runtimeFeatures, questionAttachments: true },
  }));

test("P1: the draft stays when T3 says the question is resolved before it answers the command", async () => {
  const pending = ask("pending", [question]);
  let answerRpc = () => {};
  t3.dispatch = async (command: Record<string, unknown>) => {
    sent.push(command);
    await new Promise<void>((resolve) => (answerRpc = resolve));
    return { sequence: 1 };
  };
  await render();
  await write("my message");
  await render(pending);
  await see();
  passTime(600);
  await write(answer);
  await press("Enter");
  assert.equal(field().value, "", "the answer is on its way");
  await act(async () => useApp.setState({ threadData: data(done(pending)) }));
  assert.equal(field().value, "my message");
  await act(async () => answerRpc());
  assert.equal(field().value, "my message", "the command's answer takes nothing from the field");
  assert.equal(answers().length, 1);
});

test("P1: a message written under choices is not lost with the tap that answers", async () => {
  const pending = ask("pending", [choices]);
  await render(pending);
  passTime(600);
  await write("a message");
  await click(option("Second"));
  assert.deepEqual(answers()[0]?.answers, { choices: "second" });
  await render(done(pending));
  assert.equal(field().value, "a message");
});

test("P1: a message written under choices waits through the step that takes text", async () => {
  const pending = ask("pending", [choices, question]);
  await render(pending);
  passTime(600);
  await write("a message");
  await click(option("First"));
  await leave();
  passTime(600);
  assert.equal(field().value, "");
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /a message/);
  await write(answer);
  await press("Enter");
  assert.deepEqual(answers()[0]?.answers, { choices: "first", [question.id]: answer });
  await render(done(pending));
  assert.equal(field().value, "a message");
});

test("P1: an answer never becomes a message when the next step, or Back, has only choices", async () => {
  await render(ask("pending", [choices, question, { ...choices, id: "last" }]));
  passTime(600);
  await click(option("First"));
  await leave();
  passTime(600);
  await write("answer two");
  await click(button("Back"));
  assert.equal(field().value, "", "Back");
  await press("Enter");
  await leave();
  passTime(600);
  await click(button("Next"));
  await leave();
  passTime(600);
  assert.equal(field().value, "answer two", "its step brings it back");
  await press("Enter");
  assert.equal(field().value, "", "Next");
  await press("Enter");
  assert.equal(messages().length, 0);
  assert.equal(sent.length, 0);
});

test("P1: an Enter in the first half second of a choices step never sends the draft that came back", async () => {
  await render();
  await write("my draft");
  await render(ask("pending", [question, choices]));
  await see();
  passTime(600);
  await write("one");
  await press("Enter");
  assert.equal(field().value, "my draft");
  await press("Enter");
  assert.equal(messages().length, 0);
});

test("P1: Try again sends what is chosen now", async () => {
  t3.dispatch = async (command: Record<string, unknown>) => {
    sent.push(command);
    if (sent.length === 1) throw new Error("offline");
    return { sequence: 1 };
  };
  await render(ask("pending", [boxes]));
  passTime(600);
  await click(option("First"));
  await click(option("Second"));
  await click(button("Answer"));
  await click(option("First"));
  await click(button("Retry"));
  assert.deepEqual(
    answers().map((command) => command.answers),
    [{ boxes: ["first", "second"] }, { boxes: ["second"] }],
  );
});

test("P1: Try again still works after a chat switch, and a failed text is back in the field", async () => {
  const pending = ask("pending", [question]);
  t3.dispatch = async (command: Record<string, unknown>) => {
    sent.push(command);
    if (sent.length === 1) throw new Error("offline");
    return { sequence: 1 };
  };
  await render(pending);
  passTime(600);
  await write(answer);
  await press("Enter");
  assert.equal(field().value, answer);
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(pending);
  passTime(600);
  assert.equal(field().value, answer);
  await click(button("Retry"));
  assert.deepEqual(
    answers().map((command) => command.answers),
    [{ [question.id]: answer }, { [question.id]: answer }],
  );
});

test("P1: the × of a card that is leaving never dismisses the next question", async () => {
  const first = ask("first", [question], "2026-11-23T00:00:00Z", "message");
  const second = ask("second", [{ ...question, question: "Next?" }], "2026-11-23T00:00:09Z", "message");
  await render(first, second);
  passTime(600);
  await act(async () => useApp.setState({ threadData: data(done(first), second) }));
  assert.ok(card()?.hasAttribute("inert"), "the card that leaves takes no click and no focus");
  await click(button("Dismiss the question"));
  assert.equal(sent.length, 0);
  await leave();
  await click(button("Dismiss the question"));
  assert.equal(sent.length, 0, "deaf for its first half second");
  passTime(600);
  await click(button("Dismiss the question"));
  assert.deepEqual(
    sent.map(({ type, requestId }) => ({ type, requestId })),
    [{ type: "thread.user-input.dismiss", requestId: second.request.id }],
  );
});

test("P1: an older question that loads later never writes over the draft put aside", async () => {
  const newer = ask("newer", [question], "2026-11-23T00:00:09Z");
  const older = ask("older", [{ ...question, question: "Older?" }], "2026-11-23T00:00:00Z");
  await render();
  await write("my draft");
  await render(newer);
  await see();
  await render(older, newer);
  await leave();
  assert.match(card()?.textContent ?? "", /Older\?/, "nothing was started on the newer one: the oldest first");
  passTime(600);
  await write(answer);
  await press("Enter");
  assert.equal(answers()[0]?.requestId, older.request.id);
  await render(done(older), done(newer));
  assert.equal(field().value, "my draft");
});

test("a question the person started on is never swapped for an older one", async () => {
  const newer = ask("newer", [question], "2026-11-23T00:00:09Z");
  await render(newer);
  passTime(600);
  await write("half");
  await render(ask("older", [{ ...question, question: "Older?" }]), newer);
  await leave();
  assert.match(card()?.textContent ?? "", /Which example\?/);
  await press("Enter");
  assert.equal(answers()[0]?.requestId, newer.request.id);
});

test("P2: a file, a quote, a chip or 'start fresh' is a message on its way: the question waits behind the offer", async () => {
  const draft = chatDraft(bot, bot.mainThreadId);
  for (const [start, stop] of [
    [() => draft.setReply({ author: "Example", text: "earlier" }), () => draft.setReply(null)],
    [() => draft.addRef({ threadId: "other", title: "Other" }), () => draft.removeRef("other")],
    [() => draft.setFresh(true), () => draft.setFresh(false)],
  ]) {
    await render();
    await act(async () => start());
    await render(ask("pending", [question]));
    assert.ok(host.querySelector(".kin-qd-see"));
    await act(async () => stop());
    await render();
    await leave();
  }
  await attach();
  await render(ask("pending", [question]));
  assert.ok(host.querySelector(".kin-qd-see"));
});

test("P2: a dictation is a message on its way: a question that arrives in the middle of it waits", async () => {
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [] }) },
  });
  const speaking = window as typeof window & { SpeechRecognition?: new () => unknown };
  speaking.SpeechRecognition = class {
    start() {}
    stop() {}
    abort() {}
    addEventListener() {}
  };
  try {
    await render();
    await click(host.querySelector(".composer-dictate"));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    assert.equal(host.querySelector(".composer-dictate")?.getAttribute("aria-pressed"), "true");
    await render(ask("pending", [question]));
    assert.ok(host.querySelector(".kin-qd-see"));
  } finally {
    Reflect.deleteProperty(window.navigator, "mediaDevices");
    delete speaking.SpeechRecognition;
  }
});

test("P2: 'Send anyway' on a picture the model can't see sends the answer, not a message", async () => {
  withFiles();
  const modelSelection = { instanceId: "claude", model: "haiku" };
  useApp.setState({
    threads: { main: { id: "main", projectId: null, modelSelection } },
    providers: [
      {
        instanceId: "claude",
        driver: "claude",
        displayName: "Claude",
        models: [{ slug: "haiku", name: "Haiku 3", capabilities: { inputModalities: ["text"] } }],
      },
    ],
  });
  await render(ask("pending", [question]));
  passTime(600);
  await write(answer);
  const makeUrl = URL.createObjectURL;
  URL.createObjectURL = () => "blob:photo"; // happy-dom's File is not a Node Blob
  await attach(new window.File(["x"], "photo.png", { type: "image/png" }));
  URL.createObjectURL = makeUrl;
  await press("Enter");
  assert.equal(sent.length, 0, "the first Enter says the model can't see it");
  await click(button("Send anyway"));
  assert.equal(messages().length, 0);
  assert.equal(answers().length, 1);
  useApp.setState({ providers: [] });
});

test("P2: a command is a command and a quoted text is a message, with a question open", async () => {
  await render(ask("pending", [question]));
  passTime(600);
  await write("/clear");
  assert.equal(sendButton()?.getAttribute("title"), "Send");
  await press("Enter");
  await write("/side hello");
  await press("Enter");
  assert.equal(answers().length, 0);
  await write("a reply");
  await act(async () => chatDraft(bot, bot.mainThreadId).setReply({ author: "Example", text: "earlier" }));
  await press("Enter");
  assert.equal(answers().length, 0);
  assert.equal(messages().length, 1);
  assert.match(String(messages()[0]?.text), /a reply/);
});

test("P2: the half second starts when the card is on screen, not while the last one leaves", async () => {
  await render(ask("pending", [question, choices]));
  passTime(600);
  await write("one");
  await press("Enter");
  passTime(600);
  await press("1", document.body);
  assert.equal(sent.length, 0, "the next step is not drawn yet");
  await leave();
  await press("1", document.body);
  assert.equal(sent.length, 0, "nor armed");
  passTime(600);
  await press("1", document.body);
  assert.equal(answers().length, 1);
});

test("P2: Enter at the moment the question goes away does not send the answer as a message", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  await write("half an answer");
  await render(done(pending));
  await press("Enter");
  assert.equal(sent.length, 0);
  assert.equal(field().value, "half an answer");
  passTime(600);
  await press("Enter");
  assert.equal(messages().length, 1, "after that it is the message it looks like");
});

test("P2: one choice is sent as one, also after Back and Next", async () => {
  await render(ask("pending", [question, { ...question, id: "second" }]));
  passTime(600);
  await click(option("First"));
  await leave();
  passTime(600);
  await click(button("Back"));
  await leave();
  passTime(600);
  await click(button("Next"));
  await leave();
  passTime(600);
  await click(option("Second"));
  assert.deepEqual(answers()[0]?.answers, { [question.id]: "first", second: "second" });
});

test("P2: the question's own starting text is in the field, and is not left there as a message", async () => {
  const pending = ask("pending", [{ ...question, options: [], initialAnswer: "Hi Ana," }]);
  await render(pending);
  assert.equal(field().value, "Hi Ana,");
  await render(done(pending));
  assert.equal(field().value, "");
});

test("P2: what was typed in Needs you is in the field when the chat opens", async () => {
  const pending = ask("pending", [question]);
  await act(async () => {
    useApp.setState({ threadData: data(pending) });
    const [entry] = buildEntries([pending.item], {
      bot,
      requests: { [pending.request.id]: pending.request },
      botsByThread: new Map(),
      tasks: [],
    });
    root.render(h(QuestionCard, { entry, threadId: bot.mainThreadId }));
  });
  await click(host.querySelector(".question-custom-trigger"));
  const input = host.querySelector("input");
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, "from Needs you");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await render(pending);
  assert.equal(field().value, "from Needs you");
});

test("P2: a file still going up holds the answer, and goes with it", async () => {
  withFiles();
  let finish = () => {};
  globalThis.fetch = async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return Response.json({});
  };
  await render(ask("pending", [question]));
  passTime(600);
  await write(answer);
  await attach();
  await press("Enter");
  assert.equal(sent.length, 0);
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /finish uploading/);
  await act(async () => finish());
  await act(async () => {});
  await press("Enter");
  assert.deepEqual(answers()[0]?.attachmentsByQuestionId, { [question.id]: [file] });
  assert.equal(chatDraft(bot, bot.mainThreadId).getSnapshot().attachments.length, 0);
});

test("P2: a file with no words says what it waits for, and Send is off", async () => {
  withFiles();
  await render(ask("pending", [question]));
  passTime(600);
  await attach();
  assert.equal(sendButton()?.disabled, true);
  assert.match(host.querySelector(".kin-qd-notes")?.textContent ?? "", /Write or choose an answer/);
});

test("P2: Stop is at the composer while the question is an offer or folded, and Esc never stops the run", async () => {
  const pending = ask("pending", [question]);
  const shell = {
    id: "main",
    projectId: null,
    status: "running",
    pendingRuntimeRequest: { id: pending.request.id, kind: "user_input" },
  };
  useApp.setState({ threads: { main: shell } });
  await render(pending);
  assert.equal(host.querySelectorAll(".kin-composer-status").length, 0, "the open card has its own");
  passTime(600);
  await press("Escape");
  assert.equal(host.querySelectorAll(".kin-composer-status .kin-stop").length, 1);
  await press("Escape");
  assert.equal(sent.length, 0);
  await click(host.querySelector(".kin-composer-status .kin-stop"));
  assert.equal(sent[0]?.type, "thread.stop");
});

test("P2: the card that leaves is the last one drawn, with the row chosen", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  passTime(600);
  await click(option("Second"));
  await render(done(pending));
  assert.ok(card()?.hasAttribute("data-leaving"));
  assert.ok(option("Second")?.hasAttribute("data-selected"));
});

test("P3: deleting the chat deletes the draft put aside for it", async () => {
  useApp.setState({ archivedThreads: { main: { id: "main", archivedAt: at } } });
  await render();
  await write("a secret draft");
  await render(ask("pending", [question]));
  await see();
  assert.ok(localStorage.getItem("bot.question.aside.example:main"));
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => void (await deleteChat(bot, "main")));
  assert.equal(localStorage.getItem("bot.question.aside.example:main"), null);
});

test("P3: a tab with nothing aside writes nothing over the draft another tab keeps", async () => {
  const pending = ask("pending", [question]);
  await render(pending);
  localStorage.setItem("bot.draft.example", "the other tab's draft");
  await render(done(pending));
  assert.equal(localStorage.getItem("bot.draft.example"), "the other tab's draft");
});

test("P3: what is typed while the answer goes out is kept", async () => {
  const pending = ask("pending", [question]);
  t3.dispatch = async (command: Record<string, unknown>) => {
    sent.push(command);
    await new Promise(() => {});
  };
  await render(pending);
  passTime(600);
  await click(option("First"));
  await write("a thought");
  assert.equal(field().value, "a thought");
  await press("Enter");
  assert.equal(messages().length, 0, "held until the answer is in");
  await render(done(pending));
  assert.equal(field().value, "a thought");
});

test("P3: the offer is said to a screen reader, in a region that was there before its words", async () => {
  await render();
  const region = host.querySelector(".chat-composer .sr-only[role=status]");
  assert.equal(region?.textContent, "");
  await write("my message");
  await render(ask("pending", [question]));
  assert.equal(region?.textContent, "Example has a question");
});
