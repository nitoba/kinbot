// fork: round 6a of the visual audit, the Needs you page (frames g9JD5T, Uu6TU, aH5JU, Mb3DK, PVCls). Driven as a
// person does it: the page mounted in happy-dom with the Work overview's rows handed in and T3 answered by the test.
// No assertion compares a DOM element itself (a failing one once used 12 GB); they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Mod = {
  NeedsYouPage: unknown;
  WorkRows: { Provider: unknown };
  useApp: { setState: (patch: object) => void; getState: () => { page: string } };
  t3: { call: unknown; dispatch: unknown; stream: unknown };
};
const env = await forkEnv<Mod>(
  "needs-you-page",
  (path) => `export { NeedsYouPage } from ${path("components/fork/NeedsYou.tsx")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useApp } from ${path("store.ts")};
             export { t3 } from ${path("lib/t3.ts")};`,
);
const { h, mod } = env;
after(async () => {
  await env.close();
});

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const botOf = (slug: string, name: string, color: string) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color,
  shape: "ball",
});
const atlas = botOf("atlas", "Atlas", "green");
const dev = botOf("dev", "Dev", "blue");

const needs = (id: string, title: string, bot: typeof atlas, kind: "approval" | "question", minutes: number) => ({
  id,
  title,
  bot,
  inApp: true,
  group: "needs",
  status: "Needs you",
  request: { kind: "inline", id: `${id}-request` },
  requestKind: kind,
  at: ago(minutes),
});
const failed = (id: string, title: string, bot: typeof atlas, minutes: number) => ({
  id,
  title,
  bot,
  inApp: true,
  group: "done",
  status: "Failed",
  at: ago(minutes),
  archived: false,
});
const rows = [
  needs("prod", "Production server", atlas, "approval", 1),
  needs("login", "Login refactor", dev, "question", 30),
  failed("backups", "Backups", atlas, 90),
];

const message = (id: string, ordinal: number, type: string, text: string) => ({
  id,
  threadId: "prod",
  runId: "run",
  ordinal,
  status: "completed",
  title: null,
  type,
  text,
  startedAt: null,
  completedAt: null,
  updatedAt: ago(2),
  parentItemId: null,
});
const prodData = {
  loaded: true,
  runs: {},
  subagents: {},
  items: {
    ask: message("ask", 1, "user_message", "Why is the app slow?"),
    said: message("said", 2, "assistant_message", "Found it. The pool went from 20 to 5 connections."),
    "prod-item": {
      id: "prod-item",
      threadId: "prod",
      runId: "run",
      ordinal: 3,
      status: "waiting",
      title: "Run a command on prod",
      reason: "Reverts only the pool line.",
      prompt: "git revert a3f9c21 --no-edit && deploy --hot prod",
      type: "approval_request",
      requestKind: "command",
      requestId: "prod-request",
      startedAt: null,
      completedAt: null,
      updatedAt: ago(1),
      parentItemId: null,
    },
  },
  requests: {
    "prod-request": {
      id: "prod-request",
      kind: "command",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: "s" },
    },
  },
};
const shell = (id: string, bot: typeof atlas, title: string) => ({
  id,
  projectId: bot.projectId,
  title,
  status: "idle",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(1),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
});

const dispatched: { type: string; [key: string]: unknown }[] = [];
function stubT3() {
  dispatched.length = 0;
  const t3 = mod.t3 as { call: unknown; dispatch: unknown; stream: unknown };
  t3.call = async () => ({ sequence: 1 });
  t3.dispatch = async (command: { type: string }) => {
    dispatched.push(command);
    return { sequence: 1 };
  };
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}) });
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  stubT3();
  globalThis.fetch = (async () => Response.json([])) as typeof fetch;
  mod.useApp.setState({
    bots: { atlas, dev },
    threads: {
      prod: shell("prod", atlas, "Production server"),
      login: shell("login", dev, "Login refactor"),
      backups: shell("backups", atlas, "Backups"),
    },
    threadData: { prod: prodData },
    archivedThreads: {},
    rooms: [],
    toast: null,
  });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

const mountPage = (narrow = false, list: unknown[] = rows) =>
  env.mount(h(mod.WorkRows.Provider, { value: list }, h(mod.NeedsYouPage, { narrow, onBack: () => {} })));
const press = (key: string, target: EventTarget = document.body) =>
  env.mod.act(async () => {
    target.dispatchEvent(new env.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await env.flush();
  });
const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
const optionIds = () =>
  [...document.querySelectorAll('[aria-label="Waiting on you"] [role="option"]')].map((el) => el.id);
const hints = () => document.querySelector("footer")?.textContent ?? "";

test("the header has the amber hand and says how many things wait", async () => {
  await mountPage();
  assert.ok(document.querySelector(".kin-hand-tile"), "the hand tile");
  assert.match(document.querySelector("header")!.textContent!, /Needs you\s*3 things are waiting on you/);
});

test("the filters are one segmented row with the counts, and choosing one filters the list", async () => {
  await mountPage();
  assert.equal(document.querySelectorAll('[role="tablist"]').length, 1, "one control, not two rows of chips");
  assert.deepEqual(
    tabs().map((tab) => tab.textContent),
    ["All3", "Approvals1", "Questions1", "Failed1"],
  );
  assert.deepEqual(
    tabs().map((tab) => tab.getAttribute("aria-selected")),
    ["true", "false", "false", "false"],
  );
  await env.click(tabs()[2]);
  assert.deepEqual(optionIds(), ["needs-login"]);
  assert.equal(tabs()[2].getAttribute("aria-selected"), "true");
  assert.equal(tabs()[2].getAttribute("tabindex"), "0");
  assert.equal(tabs()[0].getAttribute("tabindex"), "-1", "only the chosen tab is in the tab order");
  // The arrow keys move between tabs.
  await press("ArrowRight", tabs()[2]);
  assert.equal(tabs()[3].getAttribute("aria-selected"), "true");
  assert.deepEqual(optionIds(), ["needs-backups"]);
});

test("a row says the kind on the bot's face, the bot in its colour and the command in mono", async () => {
  await mountPage();
  const kinds = [...document.querySelectorAll('[role="option"]')].map((el) =>
    el.querySelector(".kin-kind-badge")?.getAttribute("data-kind"),
  );
  assert.deepEqual(kinds, ["approval", "question", "failed"]);
  const prod = document.getElementById("needs-prod")!;
  assert.ok(prod.querySelector(".text-bot-text")!.textContent === "Atlas", "the name carries the bot's colour");
  assert.ok(!prod.textContent!.includes("Approval Approval"), "the kind is not a coloured word beside the badge");
  assert.ok(prod.querySelector(".sr-only")!.textContent!.startsWith("Approval"), "a screen reader still hears it");
  const mono = [...prod.querySelectorAll(".font-mono")].map((el) => el.textContent);
  assert.deepEqual(mono, ["git revert a3f9c21 --no-edit && deploy --hot prod"]);
});

test("the detail has the context, the bot's last message, the amber approval card and the reply box", async () => {
  await mountPage();
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.match(pane.textContent!, /Atlas · Production server · asked 1m ago/);
  assert.ok(pane.textContent!.includes("Earlier messages hidden"), "the user's message came before it");
  assert.ok(pane.textContent!.includes("Found it. The pool went from 20 to 5 connections."));
  const card = pane.querySelector(".kin-approval");
  assert.ok(card && card.getAttribute("data-state") === "pending");
  const approve = env.buttonNamed(/^Approve and run/, card!);
  assert.ok(approve!.className.includes("bg-warn"), "amber");
  assert.equal(approve!.querySelector(".kin-approval-key")?.textContent, "↵", "the key is on the button");
  assert.ok(pane.querySelector('textarea[aria-label="Reply to Atlas instead"]'), "the reply box");
  assert.equal(pane.querySelector("button[aria-label='Next']")?.hasAttribute("disabled"), false);
  assert.equal(pane.querySelector("button[aria-label='Previous']")?.hasAttribute("disabled"), true, "at the top");
  assert.match(pane.textContent!, /1 of 3/);
  assert.ok(env.buttonNamed("Open chat", pane), "Open chat");
});

test("the footer claims only keys that work: ↵ approve and Esc decline for an approval, else open and back", async () => {
  await mountPage();
  assert.match(hints(), /J\s*next\s*K\s*previous\s*↵\s*approve\s*Esc\s*decline/);
  await press("j");
  assert.match(document.querySelector('section[aria-label="Selected request"]')!.textContent!, /2 of 3/);
  assert.match(hints(), /↵\s*open\s*Esc\s*back/, "a question is answered in its card: ↵ opens, Esc goes back");
  await press("k");
  assert.match(hints(), /↵\s*approve\s*Esc\s*decline/);
});

test("↵ approves and Esc declines the approval on screen, through the card's own decisions", async () => {
  await mountPage();
  await press("Enter", document.getElementById("needs-prod")!);
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision, command.threadId]),
    [["runtime-request.respond", "accept", "prod"]],
  );
});

test("Esc declines", async () => {
  await mountPage();
  await press("Escape");
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision]),
    [["runtime-request.respond", "decline"]],
  );
});

test("Esc does not decline while typing in the reply box, or with a menu or dialog open", async () => {
  await mountPage();
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to Atlas instead"]')!;
  box.focus();
  await press("Escape", box);
  assert.equal(dispatched.length, 0, "typing: Esc only leaves the box");
  assert.ok(document.activeElement !== box, "and it leaves it");
  await press("Enter", box);
  assert.equal(dispatched.length, 0, "an empty reply sends nothing and ↵ does not approve from the box");

  for (const markup of ['<div role="menu"></div>', '<div role="dialog"></div>', "<div data-bot-modal></div>"]) {
    const overlay = document.createElement("div");
    overlay.innerHTML = markup;
    document.body.append(overlay);
    await press("Escape");
    await press("Enter");
    overlay.remove();
  }
  assert.equal(dispatched.length, 0, "an open menu or dialog keeps the keys");
});

test("R goes to the reply box, and sending a reply declines the approval first, then sends the words", async () => {
  await mountPage();
  await press("r");
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to Atlas instead"]')!;
  assert.ok(document.activeElement === box, "R focuses the reply box");
  await env.typeInto(box, "first show me the diff");
  assert.ok(document.body.textContent!.includes("↵ sends it and declines this request."), "it says what sending does");
  await press("Enter", box);
  assert.equal(dispatched[0]?.type, "runtime-request.respond");
  assert.equal(dispatched[0]?.decision, "decline", "the request is declined first");
  assert.ok(dispatched.length > 1, "then the message goes to the chat");
});

test("a question has no reply box, and J and K cross-fade the detail (it is a new node each time)", async () => {
  await mountPage();
  const before = document.querySelector('section[aria-label="Selected request"] .kin-swap');
  assert.ok(before);
  const marker = "kin-moved";
  before!.setAttribute(marker, "1");
  await press("j");
  const current = document.querySelector('section[aria-label="Selected request"] .kin-swap');
  assert.ok(current && !current.hasAttribute(marker), "the pane's content is remounted so it fades in");
  assert.ok(!document.querySelector('textarea[aria-label^="Reply to"]'), "a question is answered in its card");
});

test("nothing waiting: the header says so, the counts are zero and the page offers what the bots do", async () => {
  await mountPage(false, []);
  assert.match(document.querySelector("header")!.textContent!, /Nothing is waiting on you/);
  assert.deepEqual(
    tabs().map((tab) => tab.textContent),
    ["All0", "Approvals0", "Questions0", "Failed0"],
  );
  assert.ok(document.body.textContent!.includes("Nothing needs you"));
});

test("on a phone the detail has back, the hand, '1 of 3' and the arrows, and the context opens the chat", async () => {
  await mountPage(true);
  await env.click(document.getElementById("needs-prod"));
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.ok(pane.querySelector(".kin-hand-tile"));
  assert.match(pane.textContent!, /Needs you\s*1 of 3/);
  assert.ok(pane.querySelector("button[aria-label='Back to the list']"));
  assert.ok(pane.querySelector("button[aria-label^='Open chat']"), "the context bar is the way to the chat");
  assert.ok(!pane.querySelector(".kin-approval-key"), "no key hints on a phone");
  assert.ok(!pane.querySelector("textarea"), "the phone frame has no reply box");
});
