// The composer's life (docs/design/motion/composer.html): when the bot behind it is up, what the one main button does, the
// model in its tray, talking by voice from "+", a file dropped on the page, giving up a dictation. No assertion compares a
// DOM element itself (a failing one once used 12 GB).
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Mod = {
  ChatComposer: unknown;
  useApp: { getState: () => { runtimeFeatures: object }; setState: (patch: object) => void };
  chatDraft: (
    bot: object,
    threadId: string,
  ) => {
    setText(text: string): void;
    getSnapshot(): { text: string; attachments: { attachment: { name: string } }[] };
  };
  t3: { call: unknown; stream: unknown };
  answering: typeof import("../src/lib/kinbot/roomAnswering.ts").answering;
  isAtWork: typeof import("../src/lib/kinbot/roomAnswering.ts").isAtWork;
  justSent: typeof import("../src/lib/kinbot/justSent.ts");
  loudness: typeof import("../src/lib/kinbot/micLevel.ts").loudness;
  micLevel: typeof import("../src/lib/kinbot/micLevel.ts").micLevel;
};
const env = await moduleEnv<Mod>(
  "composer-life",
  (path) => `export { ChatComposer } from ${path("components/ChatComposer.tsx")};
             export { useApp } from ${path("store.ts")};
             export { chatDraft } from ${path("lib/chatDrafts.ts")};
             export { t3 } from ${path("lib/t3.ts")};
             export { answering, isAtWork } from ${path("lib/kinbot/roomAnswering.ts")};
             export * as justSent from ${path("lib/kinbot/justSent.ts")};
             export { loudness, micLevel } from ${path("lib/kinbot/micLevel.ts")};`,
);
const { h, mod } = env;
const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  await env.close();
});

type SpeechWindow = { SpeechRecognition?: unknown; speechSynthesis?: unknown };
const speech = window as unknown as SpeechWindow;
const bot = { slug: "atlas", name: "Atlas", projectId: "p1", mainThreadId: "main", color: "teal", shape: "sphere" };
let calls: string[] = [];

const composer = (props: object = {}) =>
  h(
    "section",
    { className: "chat-view" },
    h(mod.ChatComposer, {
      bot,
      threadId: "prod",
      working: false,
      embedded: false,
      offline: false,
      inVoiceChat: false,
      onVoiceChat: () => calls.push("talk"),
      ...props,
    }),
    h("button", { id: "elsewhere" }, "elsewhere"),
  );
const field = () => document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
const main = () => document.querySelector<HTMLButtonElement>(".kin-send")!;
const bots = () => document.querySelectorAll(".kin-cmp-peek:not([data-leaving]) .kin-cmp-peek-face").length;
const menu = () => [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent!.trim());
const wait = (ms: number) => env.act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const write = (text: string) => env.typeInto(field(), text);
const fire = (target: Element, type: string, init: object = {}) =>
  env.act(async () => {
    const event = new env.window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, init);
    target.dispatchEvent(event as unknown as Event);
  });

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  mod.t3.call = async (tag: string) => {
    calls.push(String(tag));
    return { sequence: 1 };
  };
  mod.t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
  mod.useApp.setState({
    bots: { atlas: bot },
    threads: {
      prod: {
        id: "prod",
        projectId: "p1",
        title: "Production",
        status: "idle",
        archivedAt: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "prod" },
        tags: ["kinbot:chat"],
        modelSelection: { instanceId: "claude", model: "opus", options: [{ id: "reasoningEffort", value: "medium" }] },
      },
    },
    threadData: {},
    providers: [
      {
        instanceId: "claude",
        driver: "claudeAgent",
        displayName: "Claude",
        models: [{ slug: "opus", name: "Opus 5.5" }],
      },
    ],
    offline: false,
    selected: "atlas",
    selectedThreadId: "prod",
  });
  mod.chatDraft(bot, "prod").setText("");
});
afterEach(async () => {
  await env.unmount();
  delete speech.SpeechRecognition;
});

// ---- the bot behind it ----

test("a chat that opens puts the caret in its composer and nothing rises until someone writes", async () => {
  await env.mount(composer());
  assert.ok(document.activeElement === field(), "the caret is there");
  assert.equal(bots(), 0, "and the bot isn't");
  await write("hello");
  assert.equal(bots(), 1, "it rises to look at what is written");
  assert.ok(document.querySelector(".chat-view")!.hasAttribute("data-composer-up"), "and what floats over it moves up");
});

test("the bot goes back down when the field is left empty, and stays while something is written", async () => {
  await env.mount(composer());
  await fire(field(), "pointerdown");
  assert.equal(bots(), 1, "a tap on the field brings it");
  await env.act(async () => document.querySelector<HTMLElement>("#elsewhere")!.focus());
  assert.equal(bots(), 0, "left with nothing written");
  assert.ok(!document.querySelector(".chat-view")!.hasAttribute("data-composer-up"));
  await env.act(async () => field().focus());
  await write("a draft");
  await env.act(async () => document.querySelector<HTMLElement>("#elsewhere")!.focus());
  assert.equal(bots(), 1, "left with a draft");
});

test("the buttons of the tray don't send the bot away", async () => {
  await env.mount(composer());
  await fire(field(), "pointerdown");
  await env.act(async () => document.querySelector<HTMLElement>("[data-composer-plus]")!.focus());
  assert.equal(bots(), 1);
});

test("while the bot works it is up by itself, and the light goes round", async () => {
  await env.mount(composer({ working: true }));
  assert.equal(bots(), 1);
  assert.equal(document.querySelector(".chat-composer")!.getAttribute("data-tone"), "working");
});

// ---- the main button ----

test("Send is always there: quiet with nothing written, lit with something, Stop while the bot works", async () => {
  await env.mount(composer());
  assert.equal(main().getAttribute("aria-label"), "Send");
  assert.equal(main().disabled, true);
  await write("go");
  assert.equal(main().disabled, false);
  assert.ok(main().hasAttribute("data-ready"));
  await env.unmount();
  mod.chatDraft(bot, "prod").setText("");
  await env.mount(composer({ working: true }));
  assert.equal(document.querySelectorAll(".kin-send").length, 1);
  assert.equal(main().getAttribute("aria-label"), "Stop");
  assert.equal(main().disabled, false);
});

// ---- voice: "+" talks, the microphone dictates ----

test('the "+" talks by voice where the browser can, and the tray has one sound button', async () => {
  speech.SpeechRecognition = () => {};
  speech.speechSynthesis ??= {};
  await env.mount(composer());
  assert.equal(document.querySelectorAll(".kin-cmp-tray .composer-dictate").length, 1);
  assert.equal(document.querySelector(".composer-dictate")!.getAttribute("title"), "Dictate");
  await env.click(document.querySelector("[data-composer-plus]"));
  assert.deepEqual(menu().slice(0, 3), ["Attach files", "Photo or Video", "Talk by voice"]);
  await env.click([...document.querySelectorAll('[role="menuitem"]')].find((item) => /Talk/.test(item.textContent!)));
  assert.deepEqual(calls, ["talk"]);
});

test("a browser that can't talk, and a side chat, offer no voice conversation", async () => {
  await env.mount(composer());
  await env.click(document.querySelector("[data-composer-plus]"));
  assert.ok(!menu().includes("Talk by voice"));
  await env.unmount();
  speech.SpeechRecognition = () => {};
  speech.speechSynthesis ??= {};
  await env.mount(composer({ embedded: true }));
  await env.click(document.querySelector("[data-composer-plus]"));
  assert.ok(!menu().includes("Talk by voice"));
});

test("Esc gives the dictation up: the draft is as it was, and nothing is sent or stopped", async () => {
  type Recognition = { onend?: () => void; onresult?: (event: object) => void };
  let last: Recognition | undefined;
  speech.SpeechRecognition = function (this: Recognition) {
    const made: Recognition = { onend: undefined, onresult: undefined };
    last = made;
    return Object.assign(made, { start() {}, stop() {}, abort: () => made.onend?.() });
  };
  await env.mount(composer());
  await write("Note:");
  await env.click(document.querySelector(".composer-dictate"));
  await wait(20);
  assert.equal(document.querySelector(".composer-dictate")!.getAttribute("aria-pressed"), "true");
  assert.ok(document.querySelector(".kin-cmp-wave"), "the field shows the wave");
  await env.act(async () => last?.onresult?.({ results: [[{ transcript: "ship it" }]] }));
  assert.match(field().value, /ship it/);
  await fire(field(), "keydown", { key: "Escape" });
  assert.equal(field().value, "Note:");
  assert.ok(!document.querySelector(".kin-cmp-wave"), "and it is over");
  assert.deepEqual(
    calls.filter((call) => /dispatch/i.test(call)),
    [],
  );
});

// ---- the model ----

test("the model and its effort are in the tray, and open the picker; a side chat has none", async () => {
  await env.mount(composer());
  const chip = document.querySelector<HTMLButtonElement>(".kin-cmp-tray .kin-cmp-model")!;
  assert.equal(chip.textContent!.trim(), "Opus 5.5 · medium");
  assert.equal(chip.getAttribute("aria-label"), "Model: Opus 5.5 · medium. Change it");
  await env.click(chip);
  assert.match(document.body.textContent!, /Choose a model for Atlas/);
  await env.unmount();
  await env.mount(composer({ embedded: true }));
  assert.ok(!document.querySelector(".kin-cmp-model"));
});

// ---- a file over the page ----

const dragged = (files: File[]) => ({ dataTransfer: { types: ["Files"], files } });

test("a file over the conversation makes the composer the place to drop it, and one dropped is attached", async () => {
  await env.mount(composer());
  const view = document.querySelector(".chat-view")!;
  await fire(view, "dragover", dragged([]));
  assert.ok(document.querySelector(".chat-composer")!.hasAttribute("data-drop"));
  assert.equal(bots(), 1, "the bot looks");
  assert.match(document.querySelector(".kin-cmp-drop")!.textContent!, /Drop it here/);
  await fire(
    view,
    "drop",
    dragged([new env.window.File(["x"], "notes.txt", { type: "text/plain" }) as unknown as File]),
  );
  assert.ok(!document.querySelector(".chat-composer")!.hasAttribute("data-drop"));
  assert.deepEqual(
    mod
      .chatDraft(bot, "prod")
      .getSnapshot()
      .attachments.map((item) => item.attachment.name),
    ["notes.txt"],
  );
});

test("words dragged over the conversation are not a file", async () => {
  await env.mount(composer());
  await fire(document.querySelector(".chat-view")!, "dragover", { dataTransfer: { types: ["text/plain"], files: [] } });
  assert.ok(!document.querySelector(".chat-composer")!.hasAttribute("data-drop"));
});

test("a file that leaves the page puts the composer back", async () => {
  await env.mount(composer());
  await fire(document.querySelector(".chat-view")!, "dragover", dragged([]));
  await wait(520);
  assert.ok(!document.querySelector(".chat-composer")!.hasAttribute("data-drop"));
});

// ---- the pieces ----

const member = (slug: string, name: string) => ({
  slug,
  name,
  shape: "sphere",
  color: "teal",
  avatarImage: null,
  threadId: `${slug}-thread`,
});
const atlas = member("atlas", "Atlas");
const iris = member("iris", "Iris");
const room = { members: [atlas, iris], outside: [], named: [], working: [], responder: "lead", lead: "iris" } as const;
const slugs = (given: Parameters<Mod["answering"]>[0]) => mod.answering(given).map((face) => face.slug);

test("behind a room's composer stands whoever answers: the lead, the named, the ones at work", () => {
  assert.deepEqual(slugs(room), ["iris"]);
  assert.deepEqual(slugs({ ...room, named: ["atlas"] }), ["atlas"]);
  assert.deepEqual(slugs({ ...room, named: ["everyone"] }), ["atlas", "iris"]);
  assert.deepEqual(slugs({ ...room, working: [atlas] }), ["atlas"]);
  assert.deepEqual(slugs({ ...room, named: ["iris"], working: [atlas] }), ["iris"], "who is named comes first");
  assert.deepEqual(slugs({ ...room, responder: "mentions" }), [], "nobody answers without an @");
  assert.deepEqual(slugs({ ...room, responder: "everyone" }), ["atlas", "iris"]);
  assert.deepEqual(slugs({ ...room, named: ["nova"], outside: [{ slug: "nova", name: "Nova", label: "" }] }), ["nova"]);
  assert.equal(mod.isAtWork({ status: "running" } as never), true);
  assert.equal(mod.isAtWork(undefined), false);
});

test("only the message just sent lifts out of the composer, and only once", () => {
  const { noteSent, claimSent } = mod.justSent;
  assert.equal(claimSent("prod"), false);
  noteSent("prod");
  assert.equal(claimSent("other"), false);
  assert.equal(claimSent("prod"), true);
  assert.equal(claimSent("prod"), false);
  noteSent("prod");
  assert.equal(claimSent("prod", Date.now() + 10_000), false, "too long ago");
});

test("the wave is silent in silence, never past its top, and says when nobody measures", () => {
  assert.equal(mod.loudness(0.001), 0);
  assert.ok(mod.loudness(0.05) > 0.2);
  assert.equal(mod.loudness(1), 1);
  assert.equal(mod.micLevel(), null);
});
