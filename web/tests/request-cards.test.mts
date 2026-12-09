// The rich request cards (board 27 · Requests): the Kinbot request seal, the receipt every card becomes once answered, the
// disclosure that keeps the command or the question one click away, and the box that eases between the two.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
} as typeof MessageChannel;
const window = domWindow(new Window({ url: "http://request-cards.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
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
      name: "request-cards-test-entry",
      resolveId: (id) => (id.endsWith("virtual:request-cards-tests") ? "\0request-cards-tests" : undefined),
      load: (id) =>
        id === "\0request-cards-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { ApprovalCard, QuestionCard, SecretCard } from ${JSON.stringify(`${src}components/Cards.tsx`)};
      export { McpSignInCard } from ${JSON.stringify(`${src}components/McpServers.tsx`)};
      export { Settle } from ${JSON.stringify(`${src}components/kinbot/RichCard.tsx`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { useApprovalRules } from ${JSON.stringify(`${src}lib/kinbot/approvalRules.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:request-cards-tests", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const testDir = await mkdtemp(join(tmpdir(), "bot-request-cards-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const m: any = await import(pathToFileURL(testEntry).href);
const {
  createElement: h,
  act,
  createRoot,
  ApprovalCard,
  QuestionCard,
  SecretCard,
  McpSignInCard,
  Settle,
  useApp,
  useApprovalRules,
} = m;
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await (window as any).happyDOM.close();
  await rm(testDir, { recursive: true });
});

let root: any, host: HTMLElement;
beforeEach(() => {
  m.t3.call = () => new Promise(() => {});
  globalThis.fetch = (() => Promise.reject(new Error("HTTP is outside this test"))) as typeof fetch;
  useApp.setState({
    bots: {
      atlas: { slug: "atlas", name: "Atlas", projectId: "p", mainThreadId: "main", shape: "sphere", color: "green" },
    },
    threads: { t: { id: "t", projectId: "p", title: "t", status: "waiting", updatedAt: "2026-01-01T00:00:00Z" } },
    threadData: {},
    toast: null,
    offline: false,
  });
  useApprovalRules.setState({ rules: {}, decisions: {}, loaded: true });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const item = (type: string, extra: Record<string, unknown> = {}) => ({
  id: "card-1",
  threadId: "t",
  runId: "run-1",
  ordinal: 1,
  status: "waiting",
  title: null,
  type,
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  updatedAt: "2026-01-01T00:00:00Z",
  requestId: "request-1",
  ...extra,
});
const request = (extra: Record<string, unknown> = {}) => ({
  id: "request-1",
  kind: "command",
  status: "pending",
  responseCapability: { type: "live", providerSessionId: "s" },
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});
const question = { id: "q", question: "When do I switch?", options: [{ label: "Now" }, { label: "Tonight" }] };
const approval = (state: "pending" | "approved" | "declined" | "expired") =>
  ({
    kind: "approval",
    id: "card-1",
    item: item("approval_request", {
      requestKind: "command",
      prompt: "git revert a3f9c21 --no-edit",
      status: state === "pending" ? "waiting" : "completed",
    }),
    request: request(
      state === "pending"
        ? {}
        : {
            status: state === "expired" ? "expired" : "resolved",
            decision: state === "declined" ? "decline" : "accept",
          },
    ),
  }) as const;
const mount = async (card: any, value: any) => act(async () => root.render(h(card, { entry: value, threadId: "t" })));
const seals = () => [...document.querySelectorAll("[data-kin-seal]")];
const toggle = () => document.querySelector<HTMLButtonElement>("button[aria-expanded]");

test("the seal is on the approval, the secret and the sign-in, and on nothing else", async () => {
  await mount(ApprovalCard, approval("pending"));
  assert.ok(seals().length >= 1, "an approval wears it");
  assert.equal(seals()[0].textContent, "Kinbot request");
  assert.ok(seals()[0].getAttribute("title"), "and says why");
  const secret = {
    kind: "secret",
    id: "card-1",
    item: item("secret_request", { secretStatus: "pending", label: "Key" }),
  };
  await mount(SecretCard, secret);
  assert.ok(seals().length >= 1, "a secret wears it");
  await act(async () => root.render(h(McpSignInCard, { notice: { server: "calendar" } })));
  assert.ok(seals().length >= 1, "a sign-in wears it");
  await mount(QuestionCard, {
    kind: "question",
    id: "card-1",
    item: item("user_input_request", { questions: [question] }),
    request: request({ kind: "user_input" }),
  });
  assert.equal(seals().length, 0, "a question is the bot asking: no seal");
  // Once answered, none of them is a request any more.
  await mount(ApprovalCard, approval("approved"));
  assert.equal(seals().length, 0, "a receipt has no seal");
  await mount(SecretCard, { ...secret, item: { ...secret.item, secretStatus: "saved" } });
  assert.equal(seals().length, 0);
});

test("an answered approval is one receipt row and the command is one click away, by keyboard too", async () => {
  await mount(ApprovalCard, approval("pending"));
  assert.ok(document.querySelector(".kin-approval-command"), "while it waits the command is on the card");
  await mount(ApprovalCard, approval("approved"));
  const card = document.querySelector(".kin-approval")!;
  assert.equal(card.getAttribute("data-state"), "resolved");
  assert.match(card.textContent!, /Command approved/);
  assert.equal(document.querySelector(".kin-approval-command"), null, "the command is folded");
  assert.equal(card.querySelectorAll("button[data-decision]").length, 0, "no decision left to press");
  const button = toggle()!;
  assert.equal(button.tagName, "BUTTON", "a real button: focusable, Enter and Space press it");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.match(button.getAttribute("aria-label")!, /Show: Command approved/);
  await act(async () => button.click());
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(
    button.getAttribute("aria-controls"),
    document.querySelector(".kin-approval-command")!.closest("[id]")!.id,
  );
  assert.match(document.querySelector(".kin-approval-command")!.textContent!, /git revert a3f9c21 --no-edit/);
  await act(async () => button.click());
  assert.equal(document.querySelector(".kin-approval-command"), null, "and it folds again");
});

test("each way a request can end says so in its own words", async () => {
  for (const [state, words] of [
    ["approved", /Command approved/],
    ["declined", /Command declined/],
    ["expired", /Request expired/],
  ] as const) {
    await mount(ApprovalCard, approval(state));
    assert.match(document.querySelector(".kin-approval")!.textContent!, words);
  }
});

test("an answered question is one receipt with the answer; what was asked is behind Show", async () => {
  const value = {
    kind: "question",
    id: "card-1",
    item: item("user_input_request", { status: "completed", questions: [question] }),
    request: request({ kind: "user_input", status: "resolved", answers: { q: "Tonight" } }),
  };
  await mount(QuestionCard, value);
  const card = document.querySelector('[aria-label="Answered question"]')!;
  assert.match(card.textContent!, /Tonight/);
  assert.match(card.textContent!, /When do I switch\?/, "the question stays as the line under it");
  await act(async () => toggle()!.click());
  assert.equal(card.querySelectorAll(".rich-option").length, 1, "only the chosen answer, not the whole list");
});

test("a saved secret is a receipt that never holds the value", async () => {
  const value = {
    kind: "secret",
    id: "card-1",
    item: item("secret_request", { secretStatus: "saved", label: "Stripe key" }),
  };
  await mount(SecretCard, value);
  assert.match(document.body.textContent!, /Stripe key/);
  assert.match(document.body.textContent!, /Saved securely and kept private/);
  assert.equal(document.querySelectorAll("input").length, 0);
  assert.equal(toggle(), null, "nothing behind it to show");
});

test("the box between a card and its receipt eases from the old height to the new one, unless motion is reduced", async () => {
  const animations: any[] = [];
  const proto = (window as any).HTMLElement.prototype;
  const realRect = proto.getBoundingClientRect;
  const realAnimate = proto.animate;
  let height = 200;
  proto.getBoundingClientRect = () => ({ height, width: 600, top: 0, left: 0, right: 600, bottom: height, x: 0, y: 0 });
  proto.animate = (frames: unknown, options: unknown) => animations.push({ frames, options });
  const reduced = { matches: false };
  const realMatch = (window as any).matchMedia;
  (window as any).matchMedia = () => reduced;
  try {
    await act(async () => root.render(h(Settle, { stateKey: "pending" }, "card")));
    assert.equal(animations.length, 0, "the first draw has nothing to ease from");
    height = 72;
    await act(async () => root.render(h(Settle, { stateKey: "resolved" }, "receipt")));
    assert.equal(animations.length, 1);
    assert.deepEqual(
      animations[0].frames.map((frame: any) => frame.height),
      ["200px", "72px"],
    );
    assert.ok(animations[0].options.duration <= 200, "a short ease");
    height = 200;
    reduced.matches = true;
    await act(async () => root.render(h(Settle, { stateKey: "pending" }, "card")));
    assert.equal(animations.length, 1, "reduced motion swaps at once");
  } finally {
    proto.getBoundingClientRect = realRect;
    proto.animate = realAnimate;
    (window as any).matchMedia = realMatch;
  }
});

test("the request cards speak both languages, and Portuguese follows the glossary", async () => {
  const { CATALOG } = await import("../../shared/i18n/catalog.mts");
  const requests = Object.keys(CATALOG.en).filter((key) =>
    /^(seal|receipt|request|signin|secret|question)\./.test(key),
  );
  assert.ok(requests.length > 30, "the cards' words are in the catalogs");
  for (const key of requests) {
    assert.ok(CATALOG["pt-BR"][key as keyof typeof CATALOG.en], `${key} has its Portuguese`);
    assert.notEqual(CATALOG["pt-BR"][key as keyof typeof CATALOG.en], "", key);
  }
  assert.equal(CATALOG.en["seal.label"], "Kinbot request");
  assert.equal(CATALOG["pt-BR"]["seal.label"], "Pedido do Kinbot");
  // The glossary wins over the boards: "executar", never "rodar"; "Entrar" for signing in.
  assert.doesNotMatch(
    requests.map((key) => CATALOG["pt-BR"][key as keyof typeof CATALOG.en]).join(" "),
    /\brodar\b|\brodando\b/i,
  );
  assert.equal(CATALOG["pt-BR"]["signin.action.signIn"], "Entrar");
});
