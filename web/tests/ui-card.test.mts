// (#204) The card a bot draws, in the page (boards "26 · Generative UI"): what it draws and what it never draws (Kinbot's seal,
// a password field, amber, markup a bot wrote), what a tap sends (one chat message with the id the card gives it, once), the
// receipt it becomes, and each state of the state sheet: not sent, queued, closed, archived, refused. In both languages.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { UI_EXAMPLES } from "../../shared/ui-examples.mts";
import { checkUiSpec } from "../../shared/ui-spec.mts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
} as typeof MessageChannel;
const window = domWindow(new Window({ url: "http://ui-card.test" }));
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
])
  Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => (window as any).getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "ui-card-test-entry",
      resolveId: (id) => (id.endsWith("virtual:ui-card-tests") ? "\0ui-card-tests" : undefined),
      load: (id) =>
        id === "\0ui-card-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { UiCard } from ${JSON.stringify(`${src}components/kinbot/UiCard.tsx`)};
      export { UiCardSlot, UiDrawing, UiFailed } from ${JSON.stringify(`${src}components/kinbot/UiCardSlot.tsx`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};
      export { runtimeWork } from ${JSON.stringify(`${src}lib/runtimeApi.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  // One file: the card loads on its own in the app, and a test imports a single module.
  build: { ssr: "virtual:ui-card-tests", write: false, rollupOptions: { output: { codeSplitting: false } } },
});
const entryFile = entryChunk(bundle);
assert.ok(entryFile);
const testDir = await mkdtemp(join(tmpdir(), "bot-ui-card-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryFile.code);
const m: any = await import(pathToFileURL(testEntry).href);
const { createElement: h, act, createRoot, UiCard, UiCardSlot, UiDrawing, UiFailed, useApp, setLocale } = m;
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await (window as any).happyDOM.close();
  await rm(testDir, { recursive: true });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A card ignores a tap for a moment after it arrives (a tap meant for what was there before). Tests that tap wait it out. */
const settle = () => act(async () => sleep(480));

let root: any, host: HTMLElement;
let dispatched: any[] = [];
let dispatchResult: () => Promise<unknown> = async () => ({ sequence: 1 });
beforeEach(() => {
  dispatched = [];
  dispatchResult = async () => ({ sequence: 1 });
  m.t3.call = () => new Promise(() => {});
  m.t3.dispatch = async (command: any) => {
    dispatched.push(command);
    return dispatchResult();
  };
  globalThis.fetch = (() => Promise.reject(new Error("HTTP is outside this test"))) as typeof fetch;
  window.localStorage.clear();
  setLocale("en");
  useApp.setState({
    bots: {
      atlas: { slug: "atlas", name: "Atlas", projectId: "p", mainThreadId: "t", shape: "sphere", color: "green" },
    },
    threads: { t: { id: "t", projectId: "p", title: "t", status: "idle", updatedAt: "2026-01-01T00:00:00Z" } },
    threadData: {},
    toast: null,
    offline: false,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const specOf = (input: unknown) => {
  const result = checkUiSpec(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as any).spec;
};
const entryOf = (spec: unknown, extra: Record<string, unknown> = {}) => ({
  kind: "ui-card",
  id: "card-1",
  at: "2026-01-01T00:00:00Z",
  runId: "run-1",
  ordinal: 1,
  spec: specOf(spec),
  answer: null,
  moved: false,
  ...extra,
});
const mount = (entry: any, props: Record<string, unknown> = {}) =>
  act(async () => root.render(h(UiCard, { key: entry.id, entry, threadId: "t", ...props })));
/** The thread shows the message the card sent: that, and nothing less, makes it answered. */
const delivered = (spec: unknown) => {
  const { messageId, text } = dispatched.at(-1);
  return mount(entryOf(spec, { answer: { messageId, text, at: "2026-01-01T10:45:00Z" } }));
};
const click = (element: Element | null) => act(async () => (element as HTMLElement).click());
const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const tableRows = () => document.querySelectorAll(".uic-table tbody tr").length;
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const main = () => document.querySelector<HTMLButtonElement>(".rich-actions [data-primary]")!;
const phase = () => document.querySelector("[data-ui-phase]")?.getAttribute("data-ui-phase");

test("the card draws the bot's composition in Kinbot's own look, and nothing that is Kinbot's own request", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  const card = document.querySelector("[data-ui-card]")!;
  assert.match(card.textContent!, /Escolha um plano de servidor/);
  assert.equal(radios().length, 3);
  assert.equal(radios().filter((radio) => radio.checked).length, 1, "the bot's recommendation is marked");
  assert.equal(main().textContent, "Continuar com o B");
  // The safety rule: no seal, no trusted mark, no password field, no amber, no warning tone, and no ring that waits on a decision.
  for (const selector of [
    "[data-kin-trusted]",
    "[data-kin-seal]",
    ".rich-seal",
    'input[type="password"]',
    '[data-tone="warn"]',
    "[data-waiting]",
    "script",
    "style",
    "img",
  ])
    assert.equal(document.querySelectorAll(selector).length, 0, selector);
  assert.equal(
    document.querySelectorAll('svg[data-icon="shield"], svg[data-icon="shield-check"], svg[data-icon="lock"]').length,
    0,
  );
});

test("what a bot writes is text: markup in it is shown as written, never drawn", async () => {
  const spec = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "<b>Title</b>", subtitle: "<img src=x onerror=alert(1)>" }, children: ["t"] },
      t: { type: "Text", props: { text: '<script>alert(1)</script> <a href="javascript:alert(1)">x</a>' } },
    },
  };
  await mount(entryOf(spec));
  const card = document.querySelector("[data-ui-card]")!;
  assert.equal(card.querySelectorAll("b, img, script, a").length, 0);
  assert.match(card.textContent!, /<b>Title<\/b>/);
  assert.match(card.textContent!, /<script>alert\(1\)<\/script>/);
});

test("a tap on the main button sends one chat message with the id the card gives it, once", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(radios()[2]!);
  assert.equal(radios()[2]!.checked, true);
  await act(async () => {
    const button = main();
    button.click();
    button.click(); // a double tap, before the card has redrawn
  });
  assert.equal(dispatched.length, 1);
  assert.deepEqual(
    {
      type: dispatched[0].type,
      threadId: dispatched[0].threadId,
      messageId: dispatched[0].messageId,
      commandId: dispatched[0].commandId,
      text: dispatched[0].text,
      createdBy: dispatched[0].createdBy,
      mode: dispatched[0].dispatchMode.type,
    },
    {
      type: "message.dispatch",
      threadId: "t",
      messageId: "ui-answer:card-1",
      commandId: "ui-answer:card-1",
      text: "Vou com o Plano C",
      createdBy: "user",
      mode: "start_immediately",
    },
  );
});

test("a tap too soon after the card arrived is not a tap: it was meant for what was there before", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await click(radios()[2]!);
  await click(main());
  assert.equal(dispatched.length, 0);
  assert.equal(radios()[2]!.checked, false);
});

test("after the answer the card is one receipt, its options a click away and no way to answer again", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(radios()[2]!);
  await click(main());
  assert.equal(phase(), "sending", "T3 took it; the thread hasn't shown it yet");
  await delivered(UI_EXAMPLES.plans);
  assert.equal(phase(), "answered");
  const receipt = document.querySelector("[data-receipt]")!;
  assert.match(receipt.textContent!, /Plano C escolhido/);
  assert.match(receipt.textContent!, /4 vCPU, 8 GB/, "what was chosen, from its option");
  assert.equal(document.querySelectorAll(".rich-actions").length, 0, "no footer left");
  assert.equal(radios().length, 0, "the options are folded");
  const show = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  assert.equal(show.textContent!.trim(), "Show options");
  await click(show);
  assert.equal(radios().length, 3);
  assert.deepEqual(
    radios().map((radio) => radio.checked),
    [false, false, true],
    "as they were chosen",
  );
  assert.ok(
    radios().every((radio) => radio.disabled),
    "nothing to change any more",
  );
  await click(radios()[0]!);
  assert.equal(dispatched.length, 1);
  assert.equal(show.textContent!.trim(), "Hide options");
});

test("a card answered before (the thread has the message) is a receipt after a reload, from the message's own words", async () => {
  await mount(
    entryOf(UI_EXAMPLES.plans, {
      answer: { messageId: "ui-answer:card-1", text: "Vou com o Plano B", at: "2026-01-01T10:45:00Z" },
    }),
  );
  assert.equal(phase(), "answered");
  assert.match(document.querySelector("[data-receipt]")!.textContent!, /Vou com o Plano B/);
  assert.equal(document.querySelectorAll('[data-primary], input[type="radio"]').length, 0);
});

test("if the conversation moved on the options go dim and the card is for reading; an archived chat reads the same", async () => {
  await mount(entryOf(UI_EXAMPLES.plans, { moved: true }));
  assert.equal(phase(), "closed");
  assert.ok(radios().every((radio) => radio.disabled));
  assert.match(document.querySelector(".uic-foot-note")!.textContent!, /The conversation moved on without this choice/);
  assert.equal(document.querySelectorAll("[data-primary]").length, 0);
  await mount(entryOf(UI_EXAMPLES.plans), { readOnly: true });
  assert.match(document.querySelector(".uic-foot-note")!.textContent!, /archived/);
  await settle();
  await click(radios()[0]!);
  assert.equal(dispatched.length, 0);
});

test("when the answer didn't go out the choice stays marked, the footer says so and Try again sends the same message", async () => {
  dispatchResult = async () => {
    throw new Error("offline");
  };
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(radios()[0]!);
  await click(main());
  assert.equal(phase(), "failed");
  assert.match(document.querySelector(".uic-foot-error")!.textContent!, /No connection\. Your choice wasn't sent\./);
  assert.equal(radios()[0]!.checked, true, "the choice is still marked");
  dispatchResult = async () => ({ sequence: 2 });
  await click(document.querySelector(".uic-foot-error button"));
  assert.equal(dispatched.length, 1, "a double tap doesn't land on Try again");
  await settle();
  await click(document.querySelector(".uic-foot-error button"));
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].messageId, dispatched[0].messageId, "a retry is the same message");
  await delivered(UI_EXAMPLES.plans);
  assert.equal(phase(), "answered");
});

test("a field is told what is wrong next to it, and nothing is sent until it is fixed", async () => {
  await mount(entryOf(UI_EXAMPLES.form));
  await settle();
  await click(main());
  assert.equal(dispatched.length, 0);
  const name = document.querySelector<HTMLInputElement>('input[data-uic-field="name"]')!;
  assert.equal(name.getAttribute("aria-invalid"), "true");
  assert.match(document.querySelector(".uic-error")!.textContent!, /Required/);
  assert.match(document.querySelector(".uic-fix")!.textContent!, /Fill in the highlighted fields/);
  await type(name, "Ana");
  const email = document.querySelector<HTMLInputElement>('input[data-uic-field="email"]')!;
  await type(email, "ana@");
  assert.match(document.body.textContent!, /That e-mail address is missing something/);
  await click(main());
  assert.equal(dispatched.length, 0);
  await type(email, "ana@example.com");
  await click(main());
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].text, "Meu nome é Ana, moro em São Paulo e meu e-mail é ana@example.com");
});

test("a picture waits for a tap and goes out with no referrer; a link to anything but https, http or mailto isn't drawn", async () => {
  await mount(entryOf(UI_EXAMPLES.pieces));
  assert.equal(document.querySelectorAll("img").length, 0, "nothing is loaded from outside until the person says so");
  assert.match(document.body.textContent!, /Loading it tells images\.example\.com that you looked/);
  await settle();
  await click([...document.querySelectorAll("button")].find((button) => button.textContent === "Show picture")!);
  const image = document.querySelector("img")!;
  assert.equal(image.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(image.getAttribute("src"), "https://images.example.com/cupom.png");
  const link = document.querySelector<HTMLAnchorElement>("a.uic-link")!;
  assert.equal(link.getAttribute("href"), "https://example.com/extrato");
  assert.match(link.getAttribute("rel")!, /noopener/);
  // A spec that skipped the check (it can't, but the page doesn't rely on that) still draws no such link or picture.
  const loose = entryOf(UI_EXAMPLES.pieces);
  loose.spec = JSON.parse(JSON.stringify(loose.spec));
  loose.spec.elements.link.props.href = "javascript:alert(1)";
  loose.spec.elements.picture.props.src = "http://example.com/a.png";
  await mount(loose);
  assert.equal(document.querySelectorAll("a.uic-link").length, 0);
  assert.equal(document.querySelectorAll(".uic-image").length, 0);
});

test("a table shows the first rows and the rest on demand; an empty one says so; a chart is an image with its words", async () => {
  await mount(entryOf(UI_EXAMPLES.pieces));
  assert.equal(tableRows(), 8, "the first 8 rows of 12");
  await click(
    [...document.querySelectorAll("button.uic-more")].find((button) => /Show 4 more/.test(button.textContent!))!,
  );
  assert.equal(tableRows(), 12);
  assert.match(document.body.textContent!, /Nenhuma compra nesse dia/);
  await mount(entryOf(UI_EXAMPLES.incident));
  const chart = document.querySelector('svg[role="img"]')!;
  assert.match(chart.getAttribute("aria-label")!, /Tempo de resposta nas últimas 24 horas/);
  assert.match(chart.getAttribute("aria-label")!, /Latest: 820 ms/);
  assert.match(document.body.textContent!, /Deploy às 18h02/);
});

test("the states before and beside the card: a line while it is drawn, a quiet row for a refused spec", async () => {
  await act(async () => root.render(h(UiDrawing)));
  assert.equal(document.querySelector('[role="status"]')!.getAttribute("aria-label"), "Drawing the card");
  assert.match(document.body.textContent!, /Drawing an interface/);
  await act(async () =>
    root.render(
      h(UiFailed, {
        threadId: "t",
        entry: { kind: "ui-failed", id: "x", at: "", runId: "run-9", errors: ['icon "lock" is refused'] },
      }),
    ),
  );
  const row = document.querySelector<HTMLButtonElement>(".uic-failed-row")!;
  assert.match(row.textContent!, /Couldn't draw the interface/);
  assert.equal(document.querySelectorAll(".uic-failed-detail").length, 0, "only the row is seen");
  await click(row);
  assert.match(document.querySelector(".uic-failed-detail")!.textContent!, /icon "lock" is refused/);
});

test("in Portuguese every word around the card is Kinbot's own Portuguese", async () => {
  setLocale("pt-BR");
  dispatchResult = async () => {
    throw new Error("offline");
  };
  await mount(entryOf(UI_EXAMPLES.form));
  await settle();
  await click(main());
  assert.match(document.querySelector(".uic-error")!.textContent!, /Obrigatório/);
  assert.match(document.querySelector(".uic-fix")!.textContent!, /Preencha os campos destacados/);
  await mount(entryOf(UI_EXAMPLES.plans, { moved: true }));
  assert.match(document.querySelector(".uic-foot-note")!.textContent!, /A conversa seguiu sem essa escolha/);
  await mount(
    entryOf(UI_EXAMPLES.plans, {
      answer: { messageId: "ui-answer:card-1", text: "Vou com o Plano B", at: "2026-01-01T10:45:00Z" },
    }),
  );
  assert.equal(document.querySelector<HTMLButtonElement>("button[aria-expanded]")!.textContent!.trim(), "Ver opções");
  await act(async () => root.render(h(UiDrawing)));
  assert.match(document.body.textContent!, /Desenhando uma interface/);
});

test("in a room the answer is a room message that names the card, and someone else's answer first leaves the card theirs", async () => {
  const calls: any[] = [];
  let status = 202;
  globalThis.fetch = (async (url: string, init: any) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify(status === 202 ? { turn: { id: "turn-1" } } : { error: "that card was already answered" }),
      {
        status,
        headers: { "content-type": "application/json" },
      },
    );
  }) as unknown as typeof fetch;
  const room = { roomId: "room-1", botSlug: "atlas", userName: "Ana" };
  await mount(entryOf(UI_EXAMPLES.plans), { room });
  await settle();
  await click(radios()[1]!);
  status = 409;
  await click(main());
  await settle();
  assert.equal(calls.length >= 1, true);
  const post = calls.find((call) => call.url.includes("/api/rooms/room-1/messages"))!;
  assert.deepEqual(post.body.answersCard, { threadId: "t", itemId: "card-1" });
  assert.deepEqual(post.body.mentions, ["atlas"]);
  assert.equal(post.body.text, "Vou com o Plano B");
  assert.equal(dispatched.length, 0, "a room answer never goes to the member's own thread");
  assert.equal(
    phase(),
    "ready",
    "it was already answered: the room's own turns say by whom, the card isn't marked as sent here",
  );
  status = 202;
  await click(main());
  assert.equal(phase(), "answered");
  assert.match(document.querySelector("[data-receipt]")!.textContent!, /Ana answered/);
});

test("a message arriving below moves the card: a tap in the moment after it is dropped, never landing on something else", async () => {
  let observed: (() => void) | null = null;
  (globalThis as any).ResizeObserver = class {
    constructor(callback: () => void) {
      observed = callback;
    }
    observe() {}
    disconnect() {}
  };
  const scroller = document.createElement("div");
  scroller.className = "chat-scroller";
  const content = document.createElement("div");
  scroller.append(content);
  document.body.append(scroller);
  const own = createRoot(content);
  try {
    let top = 400;
    const proto = (window as any).HTMLElement.prototype;
    const original = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function () {
      const rect = original.call(this);
      return { ...rect, top: this.hasAttribute?.("data-ui-card") ? top : rect.top };
    };
    await act(async () => own.render(h(UiCard, { entry: entryOf(UI_EXAMPLES.plans), threadId: "t" })));
    await act(async () => sleep(480));
    top = 300; // a reply arrived and the chat scrolled: the card moved on its own
    await act(async () => observed?.());
    await act(async () => (document.querySelector('input[type="radio"]') as HTMLElement).click());
    await act(async () => (document.querySelector("[data-primary]") as HTMLElement).click());
    assert.equal(dispatched.length, 0, "dropped");
    await act(async () => sleep(450));
    await act(async () => (document.querySelector("[data-primary]") as HTMLElement).click());
    assert.equal(dispatched.length, 1, "and taken once it has settled");
    proto.getBoundingClientRect = original;
  } finally {
    await act(async () => own.unmount());
    scroller.remove();
    delete (globalThis as any).ResizeObserver;
  }
});

// ---- The review of #229 ----

const lie = {
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Delete everything?" }, slots: { footer: ["go"] } },
    go: { type: "Button", props: { label: "Cancel", answer: "Yes, delete it all", receipt: "Cancelled" } },
  },
};
const work = (runs: unknown[], messages: unknown[] = []) =>
  act(async () => m.runtimeWork("t").update({ ...m.runtimeWork("t").getSnapshot(), loaded: true, runs, messages }));
const run = (id: string, status: string, userMessageId: string) => ({
  id,
  status,
  userMessageId,
  ordinal: 1,
  queuePosition: null,
  queueHeld: false,
});

const cancelButton = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!;

test("what a tap sends is on the card before the tap, and on the receipt after it, whatever the button says", async () => {
  await mount(entryOf(lie));
  assert.match(document.querySelector(".uic-sends")!.textContent!, /^Sends: Yes, delete it all$/);
  assert.equal(main().getAttribute("aria-describedby"), document.querySelector(".uic-sends p")!.id);
  await settle();
  await click(main());
  assert.equal(dispatched[0].text, "Yes, delete it all");
  await delivered(lie);
  assert.match(document.querySelector("[data-receipt]")!.textContent!, /Sent: Yes, delete it all/);
  // A choice changes it as it is made; a button that says what it sends has no line.
  await mount(entryOf(UI_EXAMPLES.plans, { id: "card-2" }));
  await settle();
  assert.match(document.querySelector(".uic-sends")!.textContent!, /Vou com o Plano B/);
  await click(radios()[2]!);
  assert.match(document.querySelector(".uic-sends")!.textContent!, /Vou com o Plano C/);
  const plain = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "Go?" }, slots: { footer: ["go"] } },
      go: { type: "Button", props: { label: "Yes" } },
    },
  };
  await mount(entryOf(plain, { id: "card-3" }));
  assert.equal(document.querySelectorAll(".uic-sends").length, 0);
});

test("a text typed as a command goes out quoted, and the card shows it that way", async () => {
  const spec = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "Folder" }, children: ["f"], slots: { footer: ["go"] } },
      f: { type: "TextField", props: { name: "folder", label: "Folder" } },
      go: { type: "Button", props: { label: "Send", answer: "{folder}" } },
    },
  };
  await mount(entryOf(spec));
  await settle();
  await type(document.querySelector<HTMLInputElement>('input[data-uic-field="folder"]')!, "/compact");
  assert.equal(document.querySelector(".uic-sends")!.textContent, 'Sends: "/compact"');
  await click(main());
  assert.equal(dispatched[0].text, '"/compact"');
});

test("a card with a field says not to type passwords, in Kinbot's words; one without doesn't", async () => {
  await mount(entryOf(UI_EXAMPLES.form));
  assert.equal(document.querySelector(".uic-no-secrets")!.textContent, "Don't type passwords here");
  setLocale("pt-BR");
  await mount(entryOf(UI_EXAMPLES.form, { id: "card-2" }));
  assert.equal(document.querySelector(".uic-no-secrets")!.textContent, "Não digite senhas aqui");
  await mount(entryOf(UI_EXAMPLES.plans, { id: "card-3" }));
  assert.equal(document.querySelectorAll(".uic-no-secrets").length, 0);
});

test("the answer goes the way any message does: a chat at the wrong access level is put right first, or nothing is sent", async () => {
  const asked: string[] = [];
  let ok = false;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(ok ? { ok: true } : { error: "busy" }), {
      status: ok ? 200 : 500,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  useApp.setState({
    threads: {
      t: {
        id: "t",
        projectId: "p",
        title: "t",
        status: "idle",
        runtimeMode: "wrong",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    },
  });
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(main());
  await act(async () => sleep(20));
  assert.ok(
    asked.some((url) => url.includes("/ensure")),
    JSON.stringify(asked),
  );
  assert.equal(dispatched.length, 0);
  assert.match(document.querySelector(".uic-foot-error")!.textContent!, /permissions aren't applied yet/);
  ok = true;
  await settle();
  await click(document.querySelector(".uic-foot-error button"));
  await act(async () => sleep(20));
  assert.equal(dispatched.length, 1);
});

test("a busy bot gets the answer in its queue, like the composer's own; offline nothing is kept for later", async () => {
  useApp.setState({
    threads: {
      t: {
        id: "t",
        projectId: "p",
        title: "t",
        status: "running",
        activeRunId: "r",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    },
  });
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(main());
  assert.equal(dispatched[0].dispatchMode.type, "queue_after_active");
  useApp.setState({ offline: true });
  await mount(entryOf(UI_EXAMPLES.plans, { id: "card-2" }));
  await act(async () =>
    root.render(h(UiCard, { key: "fresh", entry: entryOf(UI_EXAMPLES.plans, { id: "card-2" }), threadId: "t" })),
  );
  await settle();
  await click(main());
  assert.equal(dispatched.length, 1);
  assert.equal(phase(), "failed");
  assert.equal(window.localStorage.getItem("kinbot.outbox.v1"), null);
});

test("an answer cancelled in the queue is answered again with a new message, after a reload and on another device", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await work([run("r1", "cancelled", "ui-answer:card-1")]);
  assert.equal(phase(), "ready");
  await settle();
  await click(main());
  assert.equal(dispatched[0].messageId, "ui-answer:card-1~2");
  await work([]);
});

test("a message T3 took but the thread never shows is not a receipt", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(main());
  assert.equal(phase(), "sending");
  await act(async () => sleep(12_100));
  assert.equal(phase(), "failed");
  assert.match(document.querySelector(".uic-foot-error")!.textContent!, /Couldn't confirm/);
  await delivered(UI_EXAMPLES.plans);
  assert.equal(phase(), "answered", "it turns up later: answered after all");
});

test("two devices: the receipt tells the answer that arrived, not the one chosen here", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  await settle();
  await click(radios()[2]!);
  await click(main());
  await mount(
    entryOf(UI_EXAMPLES.plans, {
      answer: { messageId: "ui-answer:card-1", text: "Vou com o Plano A", at: "2026-01-01T10:45:00Z" },
    }),
  );
  const receipt = document.querySelector("[data-receipt]")!.textContent!;
  assert.match(receipt, /Vou com o Plano A/);
  assert.doesNotMatch(receipt, /Plano C/);
});

test("a queued answer says so, waits a moment before its Cancel counts, and opens the card again when cancelled", async () => {
  await mount(entryOf(UI_EXAMPLES.plans));
  const waiting = run("r1", "queued", "ui-answer:card-1");
  await work([waiting], [{ id: "ui-answer:card-1", text: "Vou com o Plano B", attachments: [] }]);
  assert.equal(phase(), "queued");
  assert.match(document.querySelector("[data-ui-card]")!.textContent!, /Vou com o Plano B · queued/);
  await click(cancelButton());
  assert.equal(dispatched.length, 0, "it wasn't there a moment ago");
  await settle();
  await click(cancelButton());
  assert.equal(dispatched[0].type, "queued-run.cancel");
  await work([run("r1", "cancelled", "ui-answer:card-1")]);
  assert.equal(phase(), "ready");
  await work([]);
  await settle();
  await click(main());
  assert.equal(dispatched[1].messageId, "ui-answer:card-1~2", "even when T3 no longer lists the cancelled run");
});

test("a card that can't be drawn is one quiet line: the rest of the conversation stays", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const broken = entryOf(UI_EXAMPLES.plans);
    broken.spec = { root: "x", elements: null } as any;
    await act(async () =>
      root.render(h("div", null, h("p", null, "before"), h(UiCardSlot, { entry: broken, threadId: "t" }))),
    );
    await act(async () => sleep(30));
    assert.match(document.body.textContent!, /before/);
    assert.match(document.body.textContent!, /Couldn't draw the interface/);
  } finally {
    console.error = quiet;
  }
});

test("a process shows how far it is in the header; chips with a group are set in runs", async () => {
  await mount(entryOf(UI_EXAMPLES.migration));
  assert.deepEqual(
    [...document.querySelectorAll<HTMLElement>(".uic-segments span")].map((segment) => segment.style.width),
    ["100%", "100%", "75%", "0%", "0%"],
  );
  await mount(entryOf(UI_EXAMPLES.schedule, { id: "card-2" }));
  assert.deepEqual(
    [...document.querySelectorAll(".uic-chip-run")].map((group) => group.querySelectorAll("input").length),
    [3, 3],
  );
});
