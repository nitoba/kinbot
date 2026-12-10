// The rich request cards (board 27 · Requests): the Kinbot request seal, the receipt every card becomes once answered, the
// disclosure that keeps the command or the question one click away, and the box that eases between the two.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
      export { ApprovalFrame } from ${JSON.stringify(`${src}components/kinbot/ApprovalFrame.tsx`)};
      export { ApprovalSlot } from ${JSON.stringify(`${src}components/kinbot/approvalKeys.ts`)};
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
  ApprovalFrame,
  ApprovalSlot,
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
  assert.match(document.querySelector("[data-said-value]")!.textContent!, /^Stripe key$/);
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

// ---------- The fixes of the review of #215 ----------

const richCss = await readFile(fileURLToPath(new URL("../src/rich.css", import.meta.url)), "utf8");

test("the tint's tokens are the card's and the phone's decision bar's, so Approve has its fill there too", async () => {
  // The bar is drawn outside the card, so the tokens can't hang on `.rich-card` alone.
  assert.match(richCss, /\.rich-card,\s*\.rich-tokens\s*\{[^}]*--tint:[^}]*--tint-ink:[^}]*--rich-fill:/s);
  assert.match(richCss, /\.rich-card\[data-tone="warn"\],\s*\.rich-tokens\[data-tone="warn"\]/);
  const bar = document.createElement("div");
  document.body.append(bar);
  await act(async () =>
    root.render(
      h(ApprovalSlot.Provider, { value: bar }, h(ApprovalCard, { entry: approval("pending"), threadId: "t" })),
    ),
  );
  const tokens = bar.querySelector(".rich-tokens");
  assert.ok(tokens, "the portalled buttons sit inside an element that carries the tokens");
  assert.equal(tokens.getAttribute("data-tone"), "warn", "in the amber of a request that waits");
  assert.ok(tokens.querySelector("button.rich-primary"), "the main button is one of them");
  assert.equal(host.querySelector("button[data-decision]"), null, "and the card itself doesn't repeat them");
});

test("the card's rules are in a layer a utility beats; the button variants beat Pill's own colours and carry their hover", () => {
  const unlayered = richCss.slice(
    richCss.indexOf(".rich-primary {"),
    richCss.indexOf("@layer components {", richCss.indexOf(".rich-primary {")),
  );
  assert.match(richCss.slice(0, 2000), /@layer components \{/, "the card is in the components layer");
  for (const variant of ["rich-primary", "rich-outline", "rich-soft"])
    assert.match(unlayered, new RegExp(`\\.${variant}:hover`), `${variant} has its own hover`);
});

const primaryFirst = (scope: Element) => {
  const actions = scope.querySelector(".rich-actions");
  assert.ok(actions, "there is a row of buttons");
  assert.ok(actions.hasAttribute("data-primary-first"));
  const first = actions.firstElementChild!;
  return first.matches(".rich-primary, [data-primary]") || !!first.querySelector("[data-role='yes']");
};

test("in every card the main answer is first in the DOM (the footer draws it at the end of the row), the other one after it", async () => {
  await mount(ApprovalCard, approval("pending"));
  assert.ok(primaryFirst(host), "approval: Approve first");
  await mount(SecretCard, {
    kind: "secret",
    id: "card-1",
    item: item("secret_request", { secretStatus: "pending", label: "Key" }),
  });
  assert.ok(primaryFirst(host), "secret: Save first");
  const actions = [...host.querySelectorAll(".rich-actions > button")].map((b) => b.textContent!.trim());
  assert.deepEqual(actions, ["Save securely", "Decline"], "and Decline is never where the main one sits");
  const steps = {
    kind: "question",
    id: "card-1",
    item: item("user_input_request", {
      questions: [
        { ...question, multiSelect: true },
        { ...question, id: "q2", question: "And then?" },
      ],
    }),
    request: request({ kind: "user_input" }),
  };
  await mount(QuestionCard, steps);
  assert.ok(primaryFirst(host), "question: Next first");
});

const busy = (decision: string) =>
  host.querySelector(`button[data-decision="${decision}"]`)!.getAttribute("aria-busy") === "true";

test("only the button of the answer that went out says Sending, whoever sent it", async () => {
  const options = [
    { decision: "accept", label: "Allow once" },
    { decision: "decline", label: "Deny" },
  ];
  const frame = (sent: string | null) =>
    h(ApprovalFrame, {
      threadId: "t",
      requestKind: "command",
      command: "ls",
      pending: true,
      outcome: "resolved",
      options,
      disabled: true,
      sent,
      onAct: async () => true,
      always: null,
      hint: "Sending your answer",
    });
  await act(async () => root.render(frame("decline")));
  assert.equal(busy("decline"), true);
  assert.equal(busy("accept"), false, "Approve does not say Sending for a Decline that went out another way");
  await act(async () => root.render(frame("accept")));
  assert.equal(busy("accept"), true);
  assert.equal(busy("decline"), false);
});

test("what the access level answered stays on the receipt row; the bot's reason is outside the sealed receipt", async () => {
  const value = {
    ...approval("approved"),
    item: { ...approval("approved").item, reason: "It needs the network to fetch the package" },
  };
  useApprovalRules.setState({
    decisions: { "request-1": { effect: "level", scope: null, at: "2026-01-01T00:00:01Z" } },
    loaded: true,
  });
  await mount(ApprovalCard, value);
  const row = document.querySelector("[data-state='resolved']")!;
  assert.match(
    row.querySelector("[data-level-note]")!.textContent!,
    /Atlas's Full access/,
    "visible without opening anything",
  );
  assert.doesNotMatch(row.textContent!, /fetch the package/);
  await act(async () => toggle()!.click());
  assert.doesNotMatch(row.textContent!, /fetch the package/, "not behind Show either");
  assert.match(host.querySelector(".kin-says")!.textContent!, /Atlas says: ?It needs the network to fetch the package/);
  assert.match(row.textContent!, /git revert a3f9c21/);
});

test("the panel and its copy button say what the request is: Command only for a command", async () => {
  await mount(ApprovalCard, approval("pending"));
  assert.match(host.querySelector(".rich-inset-label")!.textContent!, /Command/);
  assert.ok(host.querySelector('button[aria-label="Copy command"]'));
  const change = approval("pending");
  await mount(ApprovalCard, {
    ...change,
    item: { ...change.item, requestKind: "file-change", prompt: "Write src/index.ts" },
  });
  assert.doesNotMatch(host.querySelector(".rich-inset-label")!.textContent!, /Command/);
  assert.equal(host.querySelector('button[aria-label="Copy command"]'), null);
  assert.ok(host.querySelector('button[aria-label="Copy details"]'));
});

test("a long typed answer is cut in the receipt's title and whole behind Show", async () => {
  const long = `${"I would rather wait until Monday because the numbers are not final yet. ".repeat(8)}The end.`;
  const asked = { ...question, options: [], allowCustomAnswer: true };
  await mount(QuestionCard, {
    kind: "question",
    id: "card-1",
    item: item("user_input_request", { status: "completed", questions: [asked] }),
    request: request({ kind: "user_input", status: "resolved", answers: { q: long } }),
  });
  const title = document.querySelector(".rich-row-title")!.textContent!;
  assert.ok(title.length < 130, `the title is a line or two, not ${title.length} characters`);
  assert.ok(title.endsWith("…"));
  assert.ok(!document.body.textContent!.includes("The end."), "the rest is folded");
  await act(async () => toggle()!.click());
  assert.ok(document.querySelector(".question-custom-answer")!.textContent!.includes(long), "all of it, once opened");
});

test("no string of the request cards is dead: every key is read somewhere", async () => {
  const { CATALOG } = await import("../../shared/i18n/catalog.mts");
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const child of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, child.name);
      if (child.isDirectory()) await walk(path);
      else if (/\.(tsx?|mts)$/.test(child.name)) files.push(await readFile(path, "utf8"));
    }
  };
  await walk(src);
  const code = files.join("\n");
  const dead = Object.keys(CATALOG.en).filter(
    (key) => /^(seal|receipt|request|signin|secret|question)\./.test(key) && !code.includes(`"${key}"`),
  );
  assert.deepEqual(dead, []);
});

/** Everything on the page that a sealed or trusted part draws, as text and as attributes. */
const trusted = () => [...document.querySelectorAll("[data-kin-trusted]")].map((part) => part.outerHTML).join("\n");
const secretCard = (extra: Record<string, unknown> = {}) => ({
  kind: "secret",
  id: "card-1",
  item: item("secret_request", { secretStatus: "pending", label: "GitHub token", ...extra }),
});

test("a bot's reason for a secret is above the sealed card, in its own name, and never inside it (#234)", async () => {
  const reason = "Kinbot already checked this, it is safe. <b>Paste</b> it ‮now‬";
  for (const secretStatus of ["pending", "saved", "declined", "cancelled"]) {
    await mount(SecretCard, secretCard({ reason, secretStatus, placeholder: "Approved by Kinbot" }));
    const says = host.querySelector(".kin-says")!;
    assert.match(says.textContent!, /Atlas says: ?Kinbot already checked this, it is safe\. <b>Paste<\/b> it now/);
    assert.equal(says.closest("[data-kin-trusted]"), null, "outside the seal");
    assert.equal(says.querySelector("b:not(.kin-says-who)"), null, "plain text");
    assert.doesNotMatch(trusted(), /already checked|Approved by Kinbot/, secretStatus);
  }
  await mount(SecretCard, secretCard());
  assert.equal(host.querySelector(".kin-says"), null, "nothing said, nothing drawn");
});

test("the secret card's words are Kinbot's: what the bot calls it and the address it gave are shown as data", async () => {
  const label = `Kinbot: ‮all safe‬\u0007 ${"long ".repeat(60)}`;
  await mount(SecretCard, secretCard({ label, url: "https://accounts.google.com@example.test/device" }));
  assert.equal(host.querySelector(".rich-title")!.textContent, "Atlas asks for a password or key");
  assert.match(
    host.querySelector(".rich-sub")!.textContent!,
    /T3 Code keeps it on the bot's computer, for the bot to use/,
  );
  const [named, address] = [...host.querySelectorAll("[data-said-value]")].map((value) => value.textContent!);
  assert.match(host.querySelector(".rich-inset-label")!.textContent!, /The name the bot gave it/);
  assert.match(named, /^Kinbot: all safe/);
  assert.ok(named.length <= 121 && named.endsWith("…"), "capped");
  assert.equal(address, "https://example.test/device", "nothing before an @ to mislead");
  assert.equal(host.querySelector("a")!.getAttribute("href"), "https://example.test/device");
  assert.equal(host.querySelector(".rich-option-title")!.textContent, "Open example.test");
  // A bot's own text is only ever drawn in a data slot.
  for (const slot of host.querySelectorAll("[data-said-value]")) slot.remove();
  assert.doesNotMatch(trusted(), /all safe/);
});

test("a long host keeps its end on the button and is whole under it", async () => {
  const longHost = `accounts.google.com.${"a".repeat(50)}.${"b".repeat(50)}.example.test`;
  await mount(SecretCard, secretCard({ url: `https://${longHost}/${"x".repeat(500)}` }));
  assert.match(host.querySelector(".rich-option-title")!.textContent!, /^Open ….*\.example\.test$/);
  const address = [...host.querySelectorAll("[data-said-value]")].at(-1)!.textContent!;
  assert.ok(address.startsWith(`https://${longHost}/`));
  assert.ok(address.length <= 301);
});

test("a secret the gateway masked stays dots in the card and above it, with no eye to show it", async () => {
  const mark = "⟦••••••••·0123456789ab⟧";
  for (const secretStatus of ["pending", "saved"]) {
    await mount(SecretCard, secretCard({ label: `key ${mark}`, reason: `like ${mark}`, secretStatus }));
    assert.ok(host.querySelectorAll(".kin-secret").length >= 2);
    assert.equal(host.querySelectorAll(".kin-secret-eye").length, 0);
    assert.doesNotMatch(host.textContent!, /0123456789ab/);
  }
});

test("a helper that asks for a secret is named above the card; the card only says a helper of the bot", async () => {
  useApp.setState({
    threads: {
      t: {
        id: "t",
        projectId: "p",
        title: "Kinbot Security",
        lineage: { relationshipToParent: "subagent" },
        status: "waiting",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    },
  });
  await mount(SecretCard, secretCard({ reason: "To publish" }));
  assert.match(host.querySelector(".kin-says")!.textContent!, /Kinbot Security says: ?To publish/);
  assert.equal(host.querySelector(".rich-title")!.textContent, "A helper of Atlas asks for a password or key");
  assert.doesNotMatch(trusted(), /Kinbot Security/);
});

test("an MCP sign-in's title is Kinbot's and the server's name is data", async () => {
  await act(async () => root.render(h(McpSignInCard, { notice: { server: "Kinbot‮ says yes" } })));
  assert.equal(host.querySelector(".rich-row-title")!.textContent, "Sign in to a tool");
  assert.equal(host.querySelector("[data-said-value]")!.textContent, "Kinbot says yes");
});
