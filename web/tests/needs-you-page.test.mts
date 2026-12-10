// Round 6a of the visual audit, the Needs you page (frames g9JD5T, Uu6TU, aH5JU, Mb3DK, PVCls). Driven as a
// person does it: the page mounted in happy-dom with the Work overview's rows handed in and T3 answered by the test.
// No assertion compares a DOM element itself (a failing one once used 12 GB); they read text, attributes and counts.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before as beforeAll, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { createDismissedRoutes, createDismissedStore } from "../../server/needs-dismissed.mts";

type Mod = {
  NeedsYouPage: unknown;
  APPROVAL_ARM_MS: number;
  chatDraft: (
    bot: { slug: string; mainThreadId: string },
    threadId: string,
  ) => { setText: (text: string) => void; getSnapshot: () => { text: string } };
  WorkRows: { Provider: unknown };
  useApp: { setState: (patch: object) => void; getState: () => { page: string } };
  useDismissed: { setState: (patch: object) => void };
  useRoutineHealth: { setState: (patch: object) => void };
  receiveDismissed: (list: unknown) => void;
  t3: { call: unknown; dispatch: unknown; stream: unknown };
};
const env = await moduleEnv<Mod>(
  "needs-you-page",
  (path) => `export { NeedsYouPage } from ${path("components/kinbot/NeedsYou.tsx")};
             export { APPROVAL_ARM_MS } from ${path("lib/kinbot/needsYou.ts")};
             export { chatDraft } from ${path("lib/chatDrafts.ts")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useDismissed } from ${path("lib/kinbot/needsDismissed.ts")};
             export { useRoutineHealth } from ${path("lib/kinbot/routineHealthStore.ts")};
             export { receiveDismissed } from ${path("lib/kinbot/needsDismissedSync.ts")};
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

// The dismissed failures live on the gateway: the page talks to the gateway's own store and routes over real HTTP, so what one
// client dismisses is what the next client that loads finds. `gatewayDown` makes it refuse, like a gateway that can't save.
const folder = mkdtempSync(join(tmpdir(), "needs-page-"));
let gatewayStore = createDismissedStore({ file: join(folder, "a", "needs-dismissed.json") });
let gatewayDown = false;
let gatewayBase = "";
const sendJson = (response: http.ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const readJson = async (request: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
};
const gateway = http.createServer((req, res) => {
  if (gatewayDown) return sendJson(res, 500, { error: "disk full" });
  const routes = createDismissedRoutes({
    store: gatewayStore,
    send: sendJson,
    readBody: readJson,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  void routes
    .handle(req, res, new URL(req.url ?? "/", "http://x"))
    .then((handled) => handled || sendJson(res, 404, {}));
});
beforeAll(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  gatewayBase = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});
after(() => {
  gateway.close();
  rmSync(folder, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
let gatewayCalls: string[] = [];
/** What the gateway says about each routine's runs (#58); `missed` is the slot that waits on the person. */
let healthBody: Record<string, { dots: unknown[]; missed: string | null; missedCount?: number }> = {};
/** What the gateway's watchdog says (`GET /api/watchdog`, #57): thread id → the stuck run. */
let watchdogBody: Record<string, unknown> = {};
beforeEach(() => {
  healthBody = {};
  watchdogBody = {};
  stubT3();
  gatewayDown = false;
  gatewayCalls = [];
  gatewayStore = createDismissedStore({ file: join(folder, String(Math.random()), "needs-dismissed.json") });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/needs/dismissed")) {
      gatewayCalls.push(`${init?.method ?? "GET"} ${url}`);
      return realFetch(gatewayBase + url, init);
    }
    if (url.startsWith("/api/routine-history/health")) return Response.json({ tasks: healthBody });
    if (url.startsWith("/api/watchdog")) return Response.json(watchdogBody);
    return Response.json([]);
  }) as typeof fetch;
  mod.useRoutineHealth.setState({ tasks: {}, loaded: false });
  mod.useApp.setState({
    tasks: [],
    routineAlerts: {},
    routineFocus: null,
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
    offline: false,
  });
  mod.useDismissed.setState({ dismissed: {}, loaded: false });
  mod.receiveDismissed({});
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

const mountPage = (narrow = false, list: unknown[] = rows) =>
  env.mount(h(mod.WorkRows.Provider, { value: list }, h(mod.NeedsYouPage, { narrow, onBack: () => {} })));
const press = (key: string, target: EventTarget = document.body, repeat = false) =>
  env.mod.act(async () => {
    target.dispatchEvent(new env.window.KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
    await env.flush();
  });
/** Waits until the card on screen takes ↵ and Esc. */
const armed = () =>
  env.mod.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, mod.APPROVAL_ARM_MS + 60));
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

test("a row says the kind on the bot's face, the bot in its colour with no fourth line", async () => {
  await mountPage();
  const kinds = [...document.querySelectorAll('[role="option"]')].map((el) =>
    el.querySelector(".kin-kind-badge")?.getAttribute("data-kind"),
  );
  assert.deepEqual(kinds, ["approval", "question", "failed"]);
  const prod = document.getElementById("needs-prod")!;
  assert.ok(prod.querySelector(".text-bot-text")!.textContent === "Atlas", "the name carries the bot's colour");
  assert.ok(!prod.textContent!.includes("Approval Approval"), "the kind is not a coloured word beside the badge");
  assert.ok(prod.querySelector(".sr-only")!.textContent!.startsWith("Approval"), "a screen reader still hears it");
  assert.ok(!prod.textContent!.includes("git revert"), "the command is in the card, whole, not cut in the row");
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
  assert.ok(approve!.className.includes("rich-primary"), "the one main button");
  assert.equal(card!.getAttribute("data-tone"), "warn", "in amber");
  assert.ok(approve!.querySelector(".kin-approval-key")?.textContent === "↵", "the key is on the button");
  assert.ok(pane.querySelector('textarea[aria-label="Reply to Atlas instead"]'), "the reply box");
  assert.equal(pane.querySelector("button[aria-label='Next']")?.hasAttribute("disabled"), false);
  assert.equal(pane.querySelector("button[aria-label='Previous']")?.hasAttribute("disabled"), true, "at the top");
  assert.match(pane.textContent!, /1 of 3/);
  assert.ok(env.buttonNamed("Open chat", pane), "Open chat");
});

test("the footer claims only keys that work, on one line: ↵ approve and Esc in the card's word, else open and back", async () => {
  await mountPage();
  assert.match(
    hints(),
    /J\s*next\s*K\s*previous\s*↵\s*approve\s*Esc\s*decline/,
    "the card's no is Decline, so the footer says decline",
  );
  assert.ok(document.querySelector("footer")!.className.includes("whitespace-nowrap"), "one line");
  assert.ok(!document.querySelector("footer")!.className.includes("flex-wrap"), "it never wraps");
  await press("j");
  assert.match(document.querySelector('section[aria-label="Selected request"]')!.textContent!, /2 of 3/);
  assert.match(hints(), /↵\s*open\s*Esc\s*back/, "a question is answered in its card: ↵ opens, Esc goes back");
  await press("k");
  assert.match(hints(), /↵\s*approve\s*Esc\s*decline/);
});

test("a request without a no has no ↵ on its button, since ↵ doesn't approve it here", async () => {
  const only = { ...prodData.items["prod-item"], options: [{ decision: "accept", label: "Allow once" }] };
  mod.useApp.setState({ threadData: { prod: { ...prodData, items: { ...prodData.items, "prod-item": only } } } });
  await mountPage();
  const card = document.querySelector(".kin-approval")!;
  assert.ok(card.getAttribute("data-state") === "pending");
  assert.ok(!card.querySelector(".kin-approval-key"), "no ↵ badge");
  assert.match(hints(), /↵\s*open\s*Esc\s*back/, "and the footer says what ↵ does instead");
});

test("↵ does not approve a card that just appeared, nor a held ↵; it does once the card has been seen", async () => {
  await mountPage();
  await press("Enter", document.getElementById("needs-prod")!);
  assert.equal(dispatched.length, 0, "the press that opened the page answers nothing");
  await press("Escape");
  assert.equal(dispatched.length, 0, "nor does Esc");
  await armed();
  await press("Enter", document.body, true);
  assert.equal(dispatched.length, 0, "a held ↵ answers nothing");
  await press("Enter", document.getElementById("needs-prod")!);
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision]),
    [["runtime-request.respond", "accept"]],
  );
});

test("↵ approves and Esc declines the approval on screen, through the card's own decisions", async () => {
  await mountPage();
  await armed();
  await press("Enter", document.getElementById("needs-prod")!);
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision, command.threadId]),
    [["runtime-request.respond", "accept", "prod"]],
  );
});

test("Esc declines", async () => {
  await mountPage();
  await armed();
  await press("Escape");
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision]),
    [["runtime-request.respond", "decline"]],
  );
});

test("Esc does not decline while typing in the reply box, or with a menu or dialog open", async () => {
  await mountPage();
  await armed();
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

const replyBox = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to Atlas instead"]')!;
const card = () => document.querySelector(".kin-approval")!;

test("R goes to the reply box; a reply goes out as its own message first, then the card declines the request", async () => {
  const draft = mod.chatDraft(atlas, "prod");
  draft.setText("my half-written composer draft");
  await mountPage();
  await press("r");
  assert.ok(document.activeElement === replyBox(), "R focuses the reply box");
  await env.typeInto(replyBox(), "first show me the diff");
  assert.ok(
    document.body.textContent!.includes("↵ sends it, then answers Decline to this request."),
    "it says what sending does",
  );
  await press("Enter", replyBox());
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.text ?? command.decision]),
    [
      ["message.dispatch", "first show me the diff"],
      ["runtime-request.respond", "decline"],
    ],
    "the words first, then the decline",
  );
  assert.ok(replyBox().value === "", "the box empties once sent");
  assert.ok(draft.getSnapshot().text === "my half-written composer draft", "the chat's own draft is untouched");
  assert.match(String((mod.useApp.getState() as { toast?: unknown }).toast ?? ""), /Sent to Atlas/);
  draft.setText("");
});

test("a reply that fails to send keeps the words, declines nothing, and Retry sends the same message", async () => {
  await mountPage();
  const t3 = mod.t3 as { dispatch: (command: { type: string }) => Promise<unknown> };
  const real = t3.dispatch;
  const tried: unknown[] = [];
  t3.dispatch = async (command) => {
    if (command.type === "message.dispatch") {
      tried.push((command as { messageId?: unknown }).messageId);
      throw new Error("down");
    }
    return real(command);
  };
  await env.typeInto(replyBox(), "first show me the diff");
  await press("Enter", replyBox());
  assert.equal(dispatched.length, 0, "nothing was declined");
  assert.ok(replyBox().value === "first show me the diff", "the words stay in the box");
  assert.match(
    document.querySelector('[role="alert"]')?.textContent ?? "",
    /Couldn't send your reply, and the request is untouched/,
  );
  assert.ok(!String((mod.useApp.getState() as { toast?: unknown }).toast ?? "").includes("Sent"), "no Sent");
  assert.ok(card().getAttribute("data-state") === "pending", "the request still waits");
  t3.dispatch = real;
  const retry = env.buttonNamed("Retry");
  assert.ok(retry, "a Retry button");
  await env.click(retry!);
  assert.deepEqual(
    dispatched.map((command) => command.type),
    ["message.dispatch", "runtime-request.respond"],
  );
  assert.ok(tried[0] && dispatched[0].messageId === tried[0], "the retry is the same message, not a second one");
});

test("while the reply declines through the card, the card's buttons wait; a request answered elsewhere is done", async () => {
  await mountPage();
  const t3 = mod.t3 as { dispatch: (command: { type: string }) => Promise<unknown> };
  const real = t3.dispatch;
  let release: ((value: unknown) => void) | undefined;
  t3.dispatch = async (command) => {
    if (command.type === "runtime-request.respond") {
      dispatched.push(command);
      return new Promise((resolve) => (release = resolve));
    }
    return real(command);
  };
  await env.typeInto(replyBox(), "no, show me first");
  await press("Enter", replyBox());
  const approve = env.buttonNamed(/^Approve and run/, card());
  assert.ok(approve?.hasAttribute("disabled"), "Approve can't send a second, contrary answer meanwhile");
  await env.mod.act(async () => {
    release?.({ sequence: 1 });
    await env.flush();
  });
  t3.dispatch = real;

  // Answered elsewhere: the decline fails, and the thread's copy says the request is no longer waiting.
  mod.useApp.setState({ threadData: { prod: prodData } });
  await env.unmount();
  await mountPage();
  t3.dispatch = async (command) => {
    if (command.type !== "runtime-request.respond") return real(command);
    mod.useApp.setState({
      threadData: {
        prod: {
          ...prodData,
          requests: { "prod-request": { ...prodData.requests["prod-request"], status: "resolved" } },
        },
      },
    });
    throw new Error("already resolved");
  };
  await env.typeInto(replyBox(), "never mind");
  await press("Enter", replyBox());
  t3.dispatch = real;
  assert.ok(!document.querySelector('[role="alert"]'), "not an error");
  assert.ok(!document.body.textContent!.includes("still waits"), "and nothing says it still waits");
  assert.match(String((mod.useApp.getState() as { toast?: unknown }).toast ?? ""), /Sent to Atlas/);
});

test("unsent words stay with their request when the person moves to another item and back", async () => {
  await mountPage();
  await env.typeInto(replyBox(), "half a thought");
  await press("j");
  assert.ok(!document.querySelector('textarea[aria-label^="Reply to"]'), "a question has no reply box");
  await press("k");
  assert.ok(replyBox().value === "half a thought", "the words came back with the request");
  await env.typeInto(replyBox(), "");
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

test("the all-clear page lists what the bots do in their colour, with how long each has been at it", async () => {
  const working = {
    id: "papers",
    title: "Reading 12 papers",
    bot: atlas,
    inApp: true,
    group: "working",
    status: "Running",
    facts: { startedAt: ago(8) },
    at: ago(8),
    archived: false,
  };
  await mountPage(false, [working]);
  const item = [...document.querySelectorAll("li")].find((el) => el.textContent!.includes("Reading 12 papers"))!;
  assert.ok(item, "the working chat is listed");
  assert.ok(item.getAttribute("style")!.includes("--bot"), "in the bot's colour tokens");
  assert.ok(item.querySelector(".text-bot-text")!.textContent === "Atlas", "the name wears the colour");
  assert.ok(/8 min/.test(item.textContent!), `the time it has been at it: ${item.textContent}`);
});

test("on a phone the detail has back, the bot's face, the chat with '1 of 3' and when it asked, and the way to the chat", async () => {
  await mountPage(true);
  await env.click(document.getElementById("needs-prod"));
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.ok(pane.querySelector("header .kin-face"), "the bot that asks");
  assert.match(pane.querySelector("header")!.textContent!, /^Production server1 of 3 · asked 1m ago$/);
  assert.ok(pane.querySelector("button[aria-label='Back to the list']"));
  assert.ok(pane.querySelector("button[aria-label^='Open chat']"), "the arrow is the way to the chat");
  assert.ok(!pane.querySelector(".kin-approval-key"), "no key hints on a phone");
  assert.ok(!pane.querySelector("textarea"), "the phone frame has no reply box");
});

// ---- front 3 of the design audit: the red failed state, the 720 column, the Always menu, Resolved today, the phone bar ----
const routineFailed = {
  ...failed("backups", "Backups", atlas, 90),
  facts: { kind: "routine", taskId: "task-backups" },
};

const kindOf = (id: string) => document.getElementById(id)!.querySelector(".needs-kind")?.getAttribute("data-kind");

test("a failed run is red in the list and, for a routine, the detail has Try again and Open", async () => {
  const calls: [string, unknown][] = [];
  (mod.t3 as { call: unknown }).call = async (tag: string, payload: unknown) => {
    calls.push([tag, payload]);
    return {};
  };
  await mountPage(false, [rows[0], routineFailed]);
  const option = document.getElementById("needs-backups")!;
  assert.equal(kindOf("needs-backups"), "failed", "the row's label is the red one, apart from the amber asks");
  assert.equal(kindOf("needs-prod"), "approval");
  await env.click(option);
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.ok(env.buttonNamed(/^Open/, pane), "Open");
  const again = env.buttonNamed(/^Try again/, pane);
  assert.ok(again, "Try again, because a routine opened this run");
  await env.click(again);
  assert.deepEqual(calls, [["scheduledTasks.runNow", { id: "task-backups" }]], "the same call as Run now");
});

test("a failed run that no routine opened has Open but no Try again", async () => {
  await mountPage(false, [failed("backups", "Backups", atlas, 90)]);
  await env.click(document.getElementById("needs-backups"));
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.ok(env.buttonNamed(/^Open/, pane));
  assert.ok(!env.buttonNamed(/^Try again/, pane));
});

test("the detail column is 720 wide and the approval card fills it", async () => {
  await mountPage();
  await env.click(document.getElementById("needs-prod"));
  const column = document.querySelector('section[aria-label="Selected request"] .kin-swap > div')!;
  assert.ok(column.className.includes("max-w-[720px]"), column.className);
  assert.ok(
    column.className.includes("[&_.kin-approval]:max-w-none"),
    "the card is not held to the conversation's 560",
  );
  assert.ok(document.querySelector("textarea")!.parentElement!.parentElement!.className.includes("max-w-[720px]"));
});

test("the Always menu has two-line choices with icons: allow once, then full access in amber", async () => {
  await mountPage();
  await env.click(document.getElementById("needs-prod"));
  await env.click(document.querySelector('button[aria-haspopup="menu"]'));
  const menu = document.querySelector('[data-always-menu][role="menu"]')!;
  assert.ok(menu, "the menu opens");
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.equal(items.length >= 2, true);
  assert.match(items[0]!.textContent!, /Allow this once\s*Same as Approve/);
  assert.ok(items[0]!.querySelector("svg"), "an icon on each choice");
  const last = items.at(-1)!;
  assert.match(
    last.textContent!,
    /Give Atlas full access…\s*Atlas stops asking\. A Never rule still blocks what it names\./,
  );
  assert.ok(last.querySelector(".text-warn-text"), "full access is amber");
});

test("on a phone the approval's decisions sit in a bar at the bottom, Approve first and full width", async () => {
  await mountPage(true);
  await env.click(document.getElementById("needs-prod"));
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  const approvalCard = pane.querySelector(".kin-approval")!;
  assert.ok(!env.buttonNamed(/^Approve and run/, approvalCard), "not in the card");
  const bar = pane.lastElementChild!;
  const approve = env.buttonNamed(/^Approve and run/, bar);
  assert.ok(approve, "in the bar");
  assert.ok(approve!.querySelector("svg[data-icon=check]"), "with the check");
  assert.ok(
    env.buttonNamed(/^Decline/, bar) && bar.querySelector('button[aria-haspopup="menu"]'),
    "Decline and Always beside each other",
  );
  assert.ok(pane.querySelector("p[aria-label$='last message']"), "the message is plain text, with no face column");
});

test("all clear: what was resolved today comes first, with how each ended", async () => {
  const prod = { ...prodData.items["prod-item"], status: "completed" };
  await mountPage();
  // The request is answered: it leaves the list while the page is open.
  mod.useApp.setState({
    threadData: {
      prod: {
        ...prodData,
        items: { ...prodData.items, "prod-item": { ...prod, decision: "decline" } },
        requests: { "prod-request": { ...prodData.requests["prod-request"], status: "resolved", decision: "decline" } },
      },
    },
  });
  const page = (list: unknown[]) =>
    h(mod.WorkRows.Provider, { value: list }, h(mod.NeedsYouPage, { narrow: false, onBack: () => {} }));
  await env.render(page([rows[1]]));
  await env.render(page([]));
  const resolved = document.querySelector('section[aria-label="Resolved today"]')!;
  assert.ok(resolved, "the list says what was resolved");
  assert.match(resolved.textContent!, /Run a command on prod\s*Declined/);
  assert.ok(!document.body.textContent!.includes("Nothing needs you."), "the plain line gives way to the list");
  assert.equal(document.querySelector("footer"), null, "no key hints when nothing is left to move through");
});

/** Lets a request to the gateway and the page's answer to it finish. */
const settleGateway = () =>
  env.mod.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
const detail = () => document.querySelector('section[aria-label="Selected request"]')!;

test("a Failed item has Dismiss; dismissing it empties the list, and the chat's other actions stay", async () => {
  await mountPage(false, [failed("backups", "Backups", atlas, 90)]);
  assert.match(detail().textContent!, /Atlas's run failed/);
  assert.ok(env.buttonNamed("Open chat", detail()), "Open chat is still there");
  const dismiss = env.buttonNamed("Dismiss", detail());
  assert.ok(dismiss, "a failure can be dismissed");
  await env.click(dismiss);
  await settleGateway();
  assert.match(document.querySelector("header")!.textContent!, /Nothing is waiting on you/);
  assert.deepEqual(
    tabs().map((tab) => tab.textContent),
    ["All0", "Approvals0", "Questions0", "Failed0"],
  );
});

test("an approval has no Dismiss: it leaves by being answered", async () => {
  await mountPage();
  assert.ok(!env.buttonNamed("Dismiss", detail()), "the first item is the approval");
});

test("Dismiss goes to the gateway, keyed by the chat and the time it failed", async () => {
  const run = failed("backups", "Backups", atlas, 90);
  await mountPage(false, [run]);
  await env.click(env.buttonNamed("Dismiss", detail()));
  await settleGateway();
  assert.ok(gatewayCalls.includes("POST /api/needs/dismissed"), `the gateway was told: ${gatewayCalls.join(", ")}`);
  assert.deepEqual(await gatewayStore.get(), { backups: run.at });
});

test("the item leaves on another client after it reloads: a phone's dismiss empties the desktop's list", async () => {
  const run = failed("backups", "Backups", atlas, 90);
  await mountPage(false, [run]);
  await env.click(env.buttonNamed("Dismiss", detail()));
  await settleGateway();
  await env.unmount();
  // Another device: nothing in memory, the same work rows, the page loads and asks the gateway.
  mod.useDismissed.setState({ dismissed: {}, loaded: false });
  mod.receiveDismissed({});
  await mountPage(false, [run]);
  await settleGateway();
  assert.ok(!document.getElementById("needs-backups"), "it is not listed on the other client");
  assert.match(document.querySelector("header")!.textContent!, /Nothing is waiting on you/);
});

test("a dismissal from another device that arrives while the page is open takes the item off at once", async () => {
  const run = failed("backups", "Backups", atlas, 90);
  await mountPage(false, [run]);
  assert.ok(document.getElementById("needs-backups"));
  await env.mod.act(async () => {
    mod.receiveDismissed({ backups: run.at });
    await env.flush();
  });
  assert.ok(!document.getElementById("needs-backups"));
});

test("a gateway that can't save puts the item back and says so", async () => {
  await mountPage(false, [failed("backups", "Backups", atlas, 90)]);
  gatewayDown = true;
  await env.click(env.buttonNamed("Dismiss", detail()));
  await settleGateway();
  assert.ok(document.getElementById("needs-backups"), "still listed: nothing was saved");
  assert.match(
    String((mod.useApp as unknown as { getState: () => { toast: string } }).getState().toast),
    /Couldn't dismiss/,
  );
});

test("a failure that was dismissed comes back when the chat fails again", async () => {
  const first = failed("backups", "Backups", atlas, 90);
  await mountPage(false, [first]);
  await env.click(env.buttonNamed("Dismiss", detail()));
  await settleGateway();
  assert.ok(!document.getElementById("needs-backups"), "dismissed");
  await env.unmount();
  await mountPage(false, [{ ...first, at: ago(1) }]);
  await settleGateway();
  assert.ok(document.getElementById("needs-backups"), "a newer failure is a new item");
});

test("offline, the approval can't be answered: Approve and Decline are off, with the reason, and ↵ does nothing", async () => {
  mod.useApp.setState({ offline: true });
  await mountPage();
  const approval = detail().querySelector(".kin-approval")!;
  const approve = env.buttonNamed(/^Approve and run/, approval) as HTMLButtonElement;
  assert.ok(approve.disabled, "Approve is off");
  const decide = [...approval.querySelectorAll<HTMLButtonElement>("button[data-decision]")];
  assert.ok(decide.length >= 2 && decide.every((button) => button.disabled), "every decision is off");
  assert.match(approval.textContent!, /Can't reach T3 Code\. Approve when it's back/, "and it says why");
  await armed();
  await press("Enter", document.getElementById("needs-prod")!);
  await press("Escape");
  assert.equal(dispatched.length, 0, "nothing is sent, and nothing is queued");
});

test("back online, the same approval answers again and the reason goes", async () => {
  mod.useApp.setState({ offline: true });
  await mountPage();
  await env.mod.act(async () => {
    mod.useApp.setState({ offline: false });
    await env.flush();
  });
  const approval = detail().querySelector(".kin-approval")!;
  assert.ok(!(env.buttonNamed(/^Approve and run/, approval) as HTMLButtonElement).disabled);
  assert.ok(!approval.textContent!.includes("Can't reach T3 Code"));
});

// ---- #58: a routine's missed run waits on you, like a failed one ----
const routine = (id: string, title: string, bot: typeof atlas) => ({
  id,
  title,
  prompt: title,
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "07:30" },
  projectId: bot.projectId,
  threadId: null,
  threadMode: "new_thread",
  nextRunAt: new Date(now + 3_600_000).toISOString(),
  lastRunAt: ago(24 * 60),
  runCount: 4,
});
/** The gateway found 07:30's slot missed; the page reads it as the routine's health. */
const selectedPane = () => document.querySelector('section[aria-label="Selected request"]')!;
const missAt = (minutes: number, taskId = "task-brief") => {
  healthBody = { [taskId]: { dots: [{ id: "m", at: ago(minutes), state: "missed" }], missed: ago(minutes) } };
  mod.useRoutineHealth.setState({ tasks: healthBody, loaded: true });
};

test("a missed run is a row of its own: counted, in the Missed filter, dashed and amber, with the calendar badge", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  await mountPage(false, [rows[0]]);
  assert.match(document.querySelector("header")!.textContent!, /2 things are waiting on you/, "it counts");
  assert.deepEqual(
    tabs().map((tab) => tab.textContent),
    ["All2", "Approvals1", "Questions0", "Failed0", "Missed1"],
    "a Missed tab appears only while one is missed",
  );
  const option = document.getElementById("needs-missed:task-brief")!;
  assert.ok(option, "the row");
  assert.equal(option.querySelector(".kin-kind-badge")?.getAttribute("data-kind"), "missed");
  assert.equal(
    option.querySelector(".needs-kind")?.getAttribute("data-kind"),
    "missed",
    "its own label, red like a failure's",
  );
  assert.ok(option.querySelector(".sr-only")!.textContent!.startsWith("Missed"), "a screen reader hears the kind");
  assert.match(option.textContent!, /Run missed.*Atlas.*Daily brief/);
  await env.click(tabs()[4]);
  assert.deepEqual(optionIds(), ["needs-missed:task-brief"]);
  assert.equal(tabs()[4].getAttribute("aria-selected"), "true");
});

test("a missed run has Run now, Open and Dismiss; Run now is the same T3 call as the routine's own button", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  const calls: [string, unknown][] = [];
  (mod.t3 as { call: unknown }).call = async (tag: string, payload: unknown) => {
    calls.push([tag, payload]);
    return {};
  };
  await mountPage(false, []);
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.match(pane.textContent!, /Atlas missed Daily brief/);
  assert.match(pane.textContent!, /Atlas · Daily brief · was due 2h ago/);
  assert.ok(env.buttonNamed(/^Open/, pane), "Open");
  assert.ok(env.buttonNamed("Dismiss", pane), "Dismiss");
  assert.ok(!env.buttonNamed(/^Try again/, pane), "it never started, so it is not 'again'");
  assert.ok(!pane.querySelector("textarea"), "there is no chat to reply in");
  assert.ok(env.buttonNamed(/^Run now/, pane)!.className.includes("rich-go"), "the card's one main button, green");
  assert.equal(
    pane.querySelector("[data-need-card]")?.getAttribute("data-need-card"),
    "missed",
    "drawn as a request card",
  );
  await env.click(env.buttonNamed(/^Run now/, pane));
  assert.deepEqual(calls, [["scheduledTasks.runNow", { id: "task-brief" }]]);
  assert.match(pane.textContent!, /Running now/);
});

test("a miss that passed over several runs says how many", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  healthBody["task-brief"].missedCount = 3;
  mod.useRoutineHealth.setState({ tasks: healthBody, loaded: true });
  await mountPage(false, []);
  assert.match(
    document.querySelector('section[aria-label="Selected request"]')!.textContent!,
    /Atlas missed Daily brief \(3 runs\)/,
  );
});

test("Open takes a missed run to its routine, not to a chat", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  await mountPage(false, []);
  const pane = document.querySelector('section[aria-label="Selected request"]')!;
  assert.ok(env.buttonNamed("Open routine", pane), "the bar says routine, not chat");
  assert.ok(!env.buttonNamed("Open chat", pane));
  await env.click(env.buttonNamed(/^Open$/, pane) ?? env.buttonNamed(/^Open\s*$/, pane));
  const state = mod.useApp.getState() as unknown as { page: string; routineFocus: string };
  assert.deepEqual([state.page, state.routineFocus], ["routines", "task-brief"]);
});

test("Dismiss takes a missed run off the list on the gateway; a newer missed slot is a new item", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  await mountPage(false, []);
  assert.deepEqual(optionIds(), ["needs-missed:task-brief"]);
  await env.click(env.buttonNamed("Dismiss", document.querySelector('section[aria-label="Selected request"]')!));
  assert.deepEqual(optionIds(), [], "gone from this device at once");
  assert.ok(
    gatewayCalls.some((call) => call.startsWith("POST")),
    "and sent to the gateway, so every device follows",
  );
  assert.match(document.querySelector("header")!.textContent!, /Nothing is waiting on you/);
  // The routine misses again: that is another missed run.
  await env.unmount();
  missAt(30);
  await mountPage(false, []);
  assert.deepEqual(optionIds(), ["needs-missed:task-brief"]);
});

test("a missed run answers itself once the routine has run again, and an old one is history", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  healthBody = {
    "task-brief": {
      dots: [
        { id: "m", at: ago(120), state: "missed" },
        { id: "r", at: ago(60), state: "ok" },
      ],
      missed: null,
    },
  };
  mod.useRoutineHealth.setState({ tasks: healthBody, loaded: true });
  await mountPage(false, []);
  assert.deepEqual(optionIds(), [], "the gateway says nothing is missed any more");
  await env.unmount();
  missAt(9 * 24 * 60); // nine days ago
  await mountPage(false, []);
  assert.deepEqual(optionIds(), [], "more than a week old is history");
});

test("a routine nobody owns, or on another machine, is not shown as anyone's missed run", async () => {
  mod.useApp.setState({
    tasks: [
      { ...routine("task-brief", "Daily brief", atlas), projectId: "nobody" },
      { ...routine("task-far", "Far one", atlas), environmentId: "other-machine" },
    ],
  });
  missAt(120);
  healthBody = { ...healthBody, "task-far": { dots: [], missed: ago(120) } };
  mod.useRoutineHealth.setState({ tasks: healthBody, loaded: true });
  await mountPage(false, []);
  assert.deepEqual(optionIds(), []);
});

test("a missed run, a stuck run (#57) and a failed run (#96) wait together, each with its own actions and all counted", async () => {
  mod.useApp.setState({ tasks: [routine("task-brief", "Daily brief", atlas)] });
  missAt(120);
  const calls: [string, unknown][] = [];
  (mod.t3 as { call: unknown }).call = async (tag: string, payload: unknown) => {
    calls.push([tag, payload]);
    return {};
  };
  const running = {
    id: "login",
    title: "Login refactor",
    bot: dev,
    inApp: true,
    group: "working",
    status: "Running",
    facts: { startedAt: ago(200) },
    at: ago(200),
    archived: false,
  };
  watchdogBody = {
    login: { signal: "quiet", detail: "No progress for over an hour", runId: "run-9", since: ago(200) },
  };
  // The notice is only about the run going now.
  const threads = (mod.useApp as unknown as { getState: () => { threads: Record<string, object> } }).getState().threads;
  mod.useApp.setState({
    threads: { ...threads, login: { ...threads.login, status: "running", activeRunId: "run-9" } },
  });
  await mountPage(false, [rows[0], routineFailed, running]);
  await env.mod.act(async () => {
    await env.flush();
    await env.flush();
  });
  // One list: the approval, the failed routine run, the stuck turn and the missed run; each with its own badge.
  const kinds = Object.fromEntries(
    [...document.querySelectorAll('[role="option"]')].map((el) => [
      el.id,
      el.querySelector(".kin-kind-badge")?.getAttribute("data-kind"),
    ]),
  );
  assert.deepEqual(kinds, {
    "needs-prod": "approval",
    "needs-missed:task-brief": "missed",
    "needs-backups": "failed",
    "needs-login": "stuck",
  });
  assert.match(
    document.querySelector("header")!.textContent!,
    /4 things are waiting on you/,
    "the header counts all four",
  );
  assert.deepEqual(
    tabs().map((tab) => tab.textContent),
    ["All4", "Approvals1", "Questions0", "Failed1", "Stuck1", "Missed1"],
  );
  // Each kind's own actions.
  await env.click(document.getElementById("needs-missed:task-brief"));
  assert.ok(
    env.buttonNamed(/^Run now/, selectedPane()) &&
      env.buttonNamed("Dismiss", selectedPane()) &&
      env.buttonNamed(/^Open/, selectedPane()),
  );
  await env.click(document.getElementById("needs-backups"));
  assert.ok(
    env.buttonNamed(/^Try again/, selectedPane()) &&
      env.buttonNamed("Dismiss", selectedPane()) &&
      env.buttonNamed(/^Open/, selectedPane()),
  );
  await env.click(document.getElementById("needs-login"));
  assert.ok(
    env.buttonNamed(/^Try again/, selectedPane()) &&
      env.buttonNamed(/^Stop/, selectedPane()) &&
      env.buttonNamed("Dismiss", selectedPane()) &&
      env.buttonNamed(/^Open/, selectedPane()),
  );
  // Dismissing the missed run leaves the other three.
  await env.click(document.getElementById("needs-missed:task-brief"));
  await env.click(env.buttonNamed("Dismiss", selectedPane()));
  assert.equal(document.getElementById("needs-missed:task-brief"), null);
  assert.match(document.querySelector("header")!.textContent!, /3 things are waiting on you/);
  assert.ok(document.getElementById("needs-login") && document.getElementById("needs-backups"));
});

/** A thread whose one request waits on approval. */
const ask = (id: string) => ({
  ...prodData,
  items: {
    [`${id}-item`]: { ...prodData.items["prod-item"], id: `${id}-item`, threadId: id, requestId: `${id}-request` },
  },
  requests: { [`${id}-request`]: { ...prodData.requests["prod-request"], id: `${id}-request` } },
});
const accept = () => document.querySelector<HTMLElement>('[data-decision="accept"]')!;

test("a press that lands as the next request takes the answered one's place answers nothing", async () => {
  const list = [rows[0], needs("second", "Second", dev, "approval", 5)];
  mod.useApp.setState({ threadData: { prod: ask("prod"), second: ask("second") } });
  const page = (value: unknown[]) =>
    h(mod.WorkRows.Provider, { value }, h(mod.NeedsYouPage, { narrow: false, onBack: () => {} }));
  await mountPage(false, list);
  const raw = () =>
    env.mod.act(async () => {
      accept().click();
      await env.flush();
    });
  await raw();
  assert.equal(dispatched.length, 0, "nor does the press that opened the page");
  await env.click(accept());
  assert.deepEqual(
    dispatched.map((sent) => sent.threadId),
    ["prod"],
  );
  await env.render(page([list[1]]));
  await raw();
  assert.equal(dispatched.length, 1, "the second press of a double click lands on the next card and is dropped");
  await env.click(accept());
  assert.deepEqual(
    dispatched.map((sent) => sent.threadId),
    ["prod", "second"],
  );
});

test("the same chat asking again starts the wait again", async () => {
  await mountPage(false, [rows[0]]);
  await env.click(document.getElementById("needs-prod"));
  const again = {
    ...prodData,
    items: { ...prodData.items, "prod-item": { ...prodData.items["prod-item"], requestId: "again" } },
    requests: { again: { ...prodData.requests["prod-request"], id: "again" } },
  };
  mod.useApp.setState({ threadData: { prod: again } });
  await env.render(
    h(
      mod.WorkRows.Provider,
      { value: [{ ...rows[0], request: { kind: "inline", id: "again" } }] },
      h(mod.NeedsYouPage, { narrow: false, onBack: () => {} }),
    ),
  );
  await env.mod.act(async () => {
    document.querySelector<HTMLElement>('[data-decision="accept"]')!.click();
    await env.flush();
  });
  assert.equal(dispatched.length, 0);
});

test("on a phone the list opens on the request Home named, and on the list when it was answered meanwhile", async () => {
  mod.useApp.setState({ needsFocus: "login" });
  await mountPage(true);
  assert.match(document.querySelector('section[aria-label="Selected request"] header')!.textContent!, /Login refactor/);
  await env.unmount();
  mod.useApp.setState({ needsFocus: "answered-elsewhere" });
  await mountPage(true);
  assert.ok(!document.querySelector('section[aria-label="Selected request"]'), "no other request opens in its place");
  assert.equal(optionIds().length, 3);
});
