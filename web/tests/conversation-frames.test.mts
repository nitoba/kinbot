// Round 4 of the visual audit, the conversation screen (frames 01 and 02): the chat column's header and rows, the
// conversation header, the details panel's default, and what moves. Status lines are asserted per state from the same
// shells the app holds; no assertion compares a DOM element itself (a failing one once used 12 GB).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { UI_EXAMPLES } from "../../shared/ui-examples.mts";
import { moduleEnv } from "./harness.mts";

type Mod = {
  ConversationHeader: unknown;
  PhoneHeader: unknown;
  ChatList: unknown;
  useApp: {
    getState: () => { detailsOpen: boolean };
    setState: (patch: object) => void;
  };
  status: typeof import("../src/lib/kinbot/chatStatus.ts");
  composer: typeof import("../src/lib/kinbot/composerStatus.ts");
  ComposerStatus: unknown;
  Chat: unknown;
  outbox: { clearOutbox(): void; queueOutboxMessage(entry: object): void };
  workLog: typeof import("../src/lib/kinbot/workLog.ts");
  WorkLogProvider: unknown;
  BotTurn: unknown;
  LiveWork: unknown;
  ChildApprovals: unknown;
  APPROVAL_ARM_MS: number;
  approvalCard: typeof import("../src/lib/kinbot/approvalCard.ts");
  t3: { call: unknown; dispatch: unknown; stream: unknown; checkAlive: unknown };
};
const env = await moduleEnv<Mod>(
  "conversation-frames",
  (path) => `export { ConversationHeader, PhoneHeader } from ${path("components/kinbot/ConversationHeader.tsx")};
             export { ChatList } from ${path("components/kinbot/ChatList.tsx")};
             export { useApp } from ${path("store.ts")};
             export * as status from ${path("lib/kinbot/chatStatus.ts")};
             export * as composer from ${path("lib/kinbot/composerStatus.ts")};
             export { ComposerStatus } from ${path("components/kinbot/ComposerStatus.tsx")};
             export { Chat } from ${path("components/Chat.tsx")};
             export * as outbox from ${path("lib/outbox.ts")};
             export * as workLog from ${path("lib/kinbot/workLog.ts")};
             export { WorkLogProvider, BotTurn, LiveWork } from ${path("components/kinbot/WorkLog.tsx")};
             export { ChildApprovals } from ${path("components/RunControls.tsx")};
             export { APPROVAL_ARM_MS } from ${path("lib/kinbot/needsYou.ts")};
             export * as approvalCard from ${path("lib/kinbot/approvalCard.ts")};
             export { t3 } from ${path("lib/t3.ts")};`,
);
const { h, mod } = env;
// The default of the details panel is read before any test touches the store.
const detailsAtStart = mod.useApp.getState().detailsOpen;
const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  await env.close();
});

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const bot = { slug: "atlas", name: "Atlas", projectId: "p1", mainThreadId: "main", color: "green" };
const thread = (id: string, title: string, extra: object = {}) => ({
  id,
  projectId: "p1",
  title,
  status: "idle",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(30),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  modelSelection: { instanceId: "codex", model: "gpt-5", options: [{ id: "reasoningEffort", value: "medium" }] },
  ...extra,
});
const providers = [
  { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "gpt-5", name: "GPT-5" }] },
];
const approval = { id: "r1", kind: "command", blocking: true };

function seed(threads: Record<string, unknown>, selectedThreadId: string | null = null) {
  mod.useApp.setState({
    bots: { atlas: bot },
    threads,
    threadData: {},
    archivedThreads: {},
    providers,
    selected: "atlas",
    selectedThreadId,
    detailsOpen: false,
    offline: false,
    toast: null,
  });
}
const working = (extra = {}) => ({ status: "running", activeRunId: "run1", ...extra });
const live = (kind: "working" | "approval" | null) => ({ kind, unread: false, line: null });
const row = (title: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-chat-item")].find((el) => el.textContent!.includes(title))!;
const line = () => document.querySelector(".kin-chat-preview .kin-swap");
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;

beforeEach(() => {
  // The memory file the column's footer counts; one fact per list item.
  globalThis.fetch = (async (url: string) =>
    String(url).startsWith("/api/memory")
      ? Response.json({
          bot: { path: "memory/MEMORY.md", text: "- likes tea\n- works at night\nplain line", revision: "1" },
        })
      : Response.json([])) as typeof fetch;
});
afterEach(async () => {
  await env.unmount();
});

// ---- the data: what each line says ----

test("a chat's live line says what it is doing, from its shell", () => {
  const { chatLive } = mod.status;
  assert.equal(chatLive(thread("a", "A", { pendingRuntimeRequest: approval }) as never).line, "Wants to run a command");
  assert.equal(
    chatLive(thread("a", "A", { pendingRuntimeRequest: { ...approval, kind: "user_input" } }) as never).kind,
    "question",
  );
  assert.equal(chatLive(thread("a", "A", working()) as never).line, "Working…");
  assert.equal(
    chatLive(thread("a", "A", working()) as never, "Checking Hetzner pricing").line,
    "Checking Hetzner pricing…",
  );
  assert.equal(chatLive(thread("a", "A", { status: "failed" }) as never).kind, "failed");
  assert.equal(chatLive(thread("a", "A") as never).line, null);
});

test("the bot's line names where it is busy", () => {
  const { botLine } = mod.status;
  assert.equal(botLine({ a: live("working"), b: live(null) }, "a").text, "Working in this chat");
  assert.equal(botLine({ a: live("approval"), b: live("working") }, "a").text, "Busy in another chat");
  assert.equal(botLine({ a: live("approval"), b: live(null) }, "a").text, "Waiting for you here");
  assert.equal(botLine({ a: live(null), b: live("approval") }, "a").text, "Waiting for you in another chat");
  assert.equal(botLine({ a: live(null) }, "a").text, "Ready when you are");
});

test("the model chip is the model and its effort; the subagent count is the running children", () => {
  const { modelChip, runningSubagents, subagentLabel } = mod.status;
  assert.equal(modelChip(thread("a", "A").modelSelection as never, providers as never), "GPT-5 · medium");
  assert.equal(modelChip(null, providers as never), null);
  const child = (id: string, state: string) => ({
    ...thread(id, id),
    status: state,
    lineage: { parentThreadId: "a", relationshipToParent: "subagent", rootThreadId: "a" },
  });
  const all = { x: child("x", "running"), y: child("y", "completed"), z: child("z", "running") };
  assert.equal(runningSubagents(all as never, "a"), 2);
  assert.equal(runningSubagents(all as never, "other"), 0);
  const held = { ...all, w: { ...child("w", "waiting"), pendingRuntimeRequest: { id: "rq", kind: "command" } } };
  assert.equal(runningSubagents(held as never, "a"), 2, "one that waits on the person is not working");
  assert.equal(subagentLabel(1), "1 working");
  assert.equal(subagentLabel(2), "2 working");
});

// ---- the chat column ----

test("the column's head wears the bot, its live line, New chat in the bot's colour and a search button", async () => {
  seed(
    {
      main: thread("main", "Atlas", { tags: [] }),
      prod: thread("prod", "Production server", { pendingRuntimeRequest: approval }),
      vps: thread("vps", "Compare VPS providers", working()),
    },
    "prod",
  );
  await env.mount(h(mod.ChatList, { bot }));
  assert.equal(text(".kin-list-head h2"), "Atlas");
  assert.equal(text(".kin-list-head [role=status]"), "Busy in another chat");
  const create = env.buttonNamed("New chat");
  assert.ok(create, "New chat is there");
  assert.equal(create.dataset.pill, "primary", "the main button, which wears the bot's colour here (--action)");
  assert.ok(document.querySelector('button[aria-label="Search chats"]'));
  assert.ok(document.querySelector(".kin-list-head .kin-face-badge"), "the face wears the bot's status");
});

test("rows say what each chat is doing: an amber ask with its badge, a working line, an unread dot", async () => {
  seed(
    {
      main: thread("main", "Atlas", { tags: [] }),
      prod: thread("prod", "Production server", { pendingRuntimeRequest: approval }),
      vps: thread("vps", "Compare VPS providers", working()),
      monitor: thread("monitor", "Choose a monitor", {
        latestRunCompletedAt: ago(1),
        latestVisibleMessage: { id: "m", role: "assistant", text: "Picked 3 monitors", updatedAt: ago(1) },
      }),
    },
    "prod",
  );
  await env.mount(h(mod.ChatList, { bot }));
  const prod = row("Production server");
  assert.ok(prod.textContent!.includes("Wants to run a command"));
  assert.ok(prod.textContent!.includes("Approval"), "the badge");
  assert.ok(row("Compare VPS providers").textContent!.includes("Working…"));
  assert.ok(!row("Compare VPS providers").querySelector(".kin-chat-time"), "a working row has no time");
  assert.ok(row("Choose a monitor").querySelector('[aria-label="Unread"]'), "the unread dot");
  assert.ok(row("Choose a monitor").textContent!.includes("Picked 3 monitors"));
});

test("a row's line changes in place and cross-fades", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), vps: thread("vps", "Compare VPS providers", working()) });
  await env.mount(h(mod.ChatList, { bot }));
  const before = line()?.textContent;
  assert.equal(before, "Working…");
  await env.act(async () => {
    mod.useApp.setState({
      threads: {
        main: thread("main", "Atlas", { tags: [] }),
        vps: thread("vps", "Compare VPS providers", { pendingRuntimeRequest: approval }),
      },
    });
  });
  assert.equal(line()?.textContent, "Wants to run a command");
});

test("the footer counts what the bot remembers, and is left out when the gateway can't say", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }) });
  await env.mount(h(mod.ChatList, { bot }));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(text(".kin-chat-foot"), "Remembers 2 things about you");
  await env.unmount();
  globalThis.fetch = (async () => Response.json({ error: "no" }, { status: 500 })) as typeof fetch;
  await env.mount(h(mod.ChatList, { bot }));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.ok(!document.querySelector(".kin-chat-foot"));
});

// ---- the conversation header ----

const headerFor = (id: string | null, isWorking = false, statusText = "") =>
  h(mod.ConversationHeader, { bot, threadId: id, working: isWorking, statusText });

test("the breadcrumb is the bot, then the chat title, and the title opens the chat switcher", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(headerFor("prod"));
  assert.equal(text(".kin-conv-head nav .text-muted"), "Atlas");
  const title = document.querySelector<HTMLButtonElement>(".kin-crumb");
  assert.ok(title);
  assert.ok(title.textContent!.includes("Production server"));
  assert.ok(!document.querySelector('[role="dialog"]'), "closed until it is clicked");
  await env.click(title);
  const sheet = document.querySelector('[role="dialog"]');
  assert.ok(sheet, "the switcher opens");
  assert.ok(sheet.textContent!.includes("Atlas’s chats"));
  assert.equal(title.getAttribute("aria-expanded"), "true");
});

test("the model chip names the model and its effort; the subagent chip appears only while one runs", async () => {
  const child = (state: string) =>
    thread("sub", "probe", {
      status: state,
      tags: [],
      lineage: { parentThreadId: "prod", relationshipToParent: "subagent", rootThreadId: "prod" },
    });
  seed(
    { main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server"), sub: child("running") },
    "prod",
  );
  await env.mount(headerFor("prod"));
  assert.ok(!document.querySelector(".kin-conv-head")!.textContent!.includes("GPT-5"), "the model is in the composer");
  assert.ok(document.querySelector(".kin-conv-head")!.textContent!.includes("1 working"));
  await env.act(async () => {
    mod.useApp.setState({
      threads: {
        main: thread("main", "Atlas", { tags: [] }),
        prod: thread("prod", "Production server"),
        sub: child("completed"),
      },
    });
  });
  // It leaves with a short animation, so for a moment it is still there, marked as leaving.
  const chip = [...document.querySelectorAll<HTMLElement>(".kin-fact")].find((el) =>
    el.textContent!.includes("1 working"),
  );
  assert.ok(chip, "it is still on screen while it leaves");
  assert.ok(chip.hasAttribute("data-leaving"));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  assert.ok(![...document.querySelectorAll(".kin-fact")].some((el) => el.textContent!.includes("1 working")));
});

test("under reduced motion a chip leaves at once", async () => {
  const media = env.window.matchMedia.bind(env.window);
  env.window.matchMedia = ((query: string) =>
    query.includes("prefers-reduced-motion")
      ? { matches: true, addEventListener() {}, removeEventListener() {} }
      : media(query)) as never;
  try {
    const child = (state: string) =>
      thread("sub", "probe", {
        status: state,
        tags: [],
        lineage: { parentThreadId: "prod", relationshipToParent: "subagent", rootThreadId: "prod" },
      });
    const base = { main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") };
    seed({ ...base, sub: child("running") }, "prod");
    await env.mount(headerFor("prod"));
    assert.ok(document.querySelector(".kin-conv-head")!.textContent!.includes("1 working"));
    await env.act(async () => {
      mod.useApp.setState({ threads: { ...base, sub: child("completed") } });
    });
    assert.ok(!document.querySelector(".kin-conv-head")!.textContent!.includes("1 working"));
  } finally {
    env.window.matchMedia = media as never;
  }
});

test("details are closed until the header's toggle opens them", async () => {
  assert.equal(detailsAtStart, false, "closed on a first visit");
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(headerFor("prod"));
  const toggle = document.querySelector<HTMLButtonElement>(".kin-details-toggle");
  assert.ok(toggle);
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  await env.click(toggle);
  assert.equal(mod.useApp.getState().detailsOpen, true);
  assert.equal(document.querySelector(".kin-details-toggle")!.getAttribute("aria-pressed"), "true");
  assert.ok(document.querySelector('button[aria-label="Open computer"]'), "Open computer stays reachable");
});

test("a run in progress shows Working… in the title, still: the loading line is the conversation's", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
  await env.mount(headerFor("prod", true));
  const status = document.querySelector(".kin-conv-status");
  assert.ok(status);
  assert.equal(status.textContent, "Working…");
  assert.ok(!status.querySelector(".shimmer"));
  await env.render(headerFor("prod", false, "Offline"));
  assert.equal(text(".kin-conv-status"), "Offline");
});

// ---- slice 2: the composer's status line and the approval card ----

test("the composer's line says what the bot is doing about this conversation", () => {
  const { composerStatus } = mod.composer;
  const base = { botName: "Atlas", asking: null, working: false, queued: 0 } as const;
  assert.equal(composerStatus(base), null, "quiet: no line");
  assert.equal(composerStatus({ ...base, asking: "approval" })?.text, "Atlas is waiting for your approval above");
  assert.equal(composerStatus({ ...base, asking: "question" })?.text, "Atlas is waiting for your answer above");
  assert.equal(composerStatus({ ...base, working: true })?.text, "Atlas is working");
  assert.equal(
    composerStatus({ ...base, working: true, queued: 1 })?.text,
    "Atlas is working · 1 message waiting in line",
  );
  assert.equal(
    composerStatus({ ...base, working: true, queued: 3 })?.text,
    "Atlas is working · 3 messages waiting in line",
  );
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
const withComposer = (node: unknown) => h("div", { className: "chat-composer" }, h("textarea", null), node);

test("the line shows while the bot waits or works, with Stop; it is gone when the bot is idle", async () => {
  stubT3();
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(withComposer(h(mod.ComposerStatus, { bot, threadId: "prod", working: false })));
  assert.ok(!document.querySelector(".kin-composer-status"), "nothing to say");
  await env.act(async () => {
    mod.useApp.setState({
      threads: {
        main: thread("main", "Atlas", { tags: [] }),
        prod: thread("prod", "Production server", { pendingRuntimeRequest: approval }),
      },
    });
  });
  assert.equal(text(".kin-composer-status .kin-swap"), "Atlas is waiting for your approval above");
  assert.equal(document.querySelector(".kin-composer-status")!.getAttribute("data-tone"), "waiting");
  await env.act(async () => {
    mod.useApp.setState({
      threads: { main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) },
    });
  });
  assert.equal(text(".kin-composer-status .kin-swap"), "Atlas is working");
  assert.equal(document.querySelector(".kin-composer-status")!.getAttribute("data-tone"), "working");
  await env.act(async () => {
    mod.useApp.setState({
      threads: { main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") },
    });
  });
  const leaving = document.querySelector(".kin-composer-status");
  assert.ok(!leaving || leaving.hasAttribute("data-leaving"), "it leaves with an animation, or already left");
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  assert.ok(!document.querySelector(".kin-composer-status"));
});

test("Stop, and Esc from the composer, stop the run and what it delegated", async () => {
  stubT3();
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
  await env.mount(withComposer(h(mod.ComposerStatus, { bot, threadId: "prod", working: true })));
  const stop = env.buttonNamed(/Stop/);
  assert.ok(stop, "Stop is in the line");
  assert.ok(stop.textContent!.includes("Esc"), "with its key");
  await env.click(stop);
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.stopDelegatedTasks]),
    [["thread.stop", true]],
  );
  // Esc, with the focus in the composer. A fresh mount: the first stop is still being confirmed.
  await env.unmount();
  stubT3();
  await env.mount(withComposer(h(mod.ComposerStatus, { bot, threadId: "prod", working: true })));
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
  field.focus();
  await env.act(async () => {
    field.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(dispatched.length, 1, "Esc stopped it");
  await env.act(async () => {
    document.body.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(dispatched.length, 1, "Esc outside the composer does nothing");
});

const approvalThread = (id: string) =>
  thread(id, "Run it", {
    status: "running",
    tags: [],
    pendingRuntimeRequest: { id: `${id}-request`, kind: "command", blocking: true },
    lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" },
  });
const approvalData = (id: string) => ({
  loaded: true,
  runs: {},
  subagents: {},
  items: {
    [`${id}-item`]: {
      id: `${id}-item`,
      threadId: id,
      runId: "run",
      ordinal: 1,
      status: "waiting",
      title: "Revert the commit",
      reason: "Reverts only the pool line.",
      prompt: "git revert a3f9c21 --no-edit && deploy --hot prod",
      type: "approval_request",
      requestKind: "command",
      requestId: `${id}-request`,
      startedAt: null,
      completedAt: null,
      updatedAt: ago(1),
      parentItemId: null,
    },
  },
  requests: {
    [`${id}-request`]: {
      id: `${id}-request`,
      kind: "command",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: "s" },
    },
  },
});

test("an approval waits in amber, names the bot and the command, and its buttons send the existing decisions", async () => {
  stubT3();
  seed({ main: thread("main", "Atlas", { tags: [] }), a: approvalThread("a") });
  mod.useApp.setState({ threadData: { a: approvalData("a") } });
  await env.mount(h(mod.ChildApprovals, { bot, threadId: "main" }));
  const card = document.querySelector(".kin-approval");
  assert.ok(card, "the card");
  assert.equal(card.getAttribute("data-state"), "pending");
  // (#226) A helper asks: the card says so in the bot's name; the helper's own name and reason are outside the seal.
  assert.ok(card.textContent!.includes("A helper of Atlas wants to run a command"));
  assert.ok(!card.textContent!.includes("Reverts only the pool line."), "not under the seal");
  const says = document.querySelector(".kin-says")!;
  assert.ok(says.textContent!.includes("Reverts only the pool line."), "above the card, as the helper's words");
  assert.equal(says.closest("[data-kin-trusted]") === null, true);
  assert.ok(card.querySelector(".kin-approval-command")!.textContent!.includes("git revert a3f9c21"));
  const approve = env.buttonNamed("Approve and run", card);
  assert.ok(approve, "the main button reads Approve and run");
  assert.equal(approve.getAttribute("data-role"), "yes");
  assert.ok(approve.className.includes("rich-primary"), "the card's one main button, in the card's amber");
  assert.equal(card.getAttribute("data-tone") ?? card.closest("[data-tone]")?.getAttribute("data-tone"), "warn");
  assert.ok(approve.className.includes("max-sm:h-12"), "48 px on a phone");
  assert.ok(env.buttonNamed("Decline", card)!.className.includes("max-sm:h-12"), "so is the other");
  await env.click(approve);
  assert.deepEqual(
    dispatched.map((command) => [command.type, command.decision, command.threadId]),
    [["runtime-request.respond", "accept", "a"]],
  );
});

test("declining sends the decline decision", async () => {
  stubT3();
  seed({ main: thread("main", "Atlas", { tags: [] }), a: approvalThread("a") });
  mod.useApp.setState({ threadData: { a: approvalData("a") } });
  await env.mount(h(mod.ChildApprovals, { bot, threadId: "main" }));
  await env.click(env.buttonNamed("Decline"));
  assert.deepEqual(
    dispatched.map((command) => command.decision),
    ["decline"],
  );
});

// ---- slice 3: the message head and the step timeline ----

const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
const item = (id: string, ordinal: number, type: string, extra: object = {}) => ({
  id,
  threadId: "prod",
  runId: "run1",
  ordinal,
  status: "completed",
  title: null,
  type,
  startedAt: at(100 - ordinal * 10),
  completedAt: at(100 - ordinal * 10 - 4),
  updatedAt: at(0),
  parentItemId: null,
  ...extra,
});
const stepItems = [
  item("u", 0, "user_message", { text: "go" }),
  item("c1", 1, "command_execution", { title: "Compared yesterday's 3 commits", input: "git log -3" }),
  item("c2", 2, "command_execution", { title: "Workspace ready", input: "true" }),
  item("f1", 3, "file_change", { fileName: "/srv/app/var/log/nginx.conf" }),
  item("w1", 4, "web_search", { query: "hetzner cx32 price" }),
  item("t1", 5, "dynamic_tool", { toolName: "mcp__probe__p95_probe_run", status: "failed" }),
  item("s1", 6, "subagent", { title: "Measured p95 per route" }),
  item("a1", 7, "assistant_message", { text: "Found it." }),
  item("x", 1, "command_execution", { runId: "run2", input: "ls", status: "running", completedAt: null }),
];

test("a run's items become steps: kind, label, chip, state and how long, without the setup noise", () => {
  const steps = mod.workLog.stepsByRun(stepItems as never).get("run1")!;
  assert.deepEqual(
    steps.map((step) => [step.kind, step.label, step.chip, step.state, step.ms]),
    [
      ["command", "Compared yesterday's 3 commits", "git log -3", "done", 4000],
      ["edit", "Edited", "/srv/app/var/log/nginx.conf", "done", 4000],
      ["web", "Searched the web", "hetzner cx32 price", "done", 4000],
      ["tool", "Used p95_probe_run on Probe", null, "failed", 4000],
      ["agent", "Measured p95 per route", null, "done", 4000],
    ],
  );
  const running = mod.workLog.stepsByRun(stepItems as never).get("run2")!;
  assert.deepEqual([running[0]!.state, running[0]!.ms, running[0]!.label], ["running", null, "Ran a command"]);
  assert.equal(running[0]!.words.live, "Running a command…", "the label has a present tense for while it runs");
});

const timedRun = (status: string, started: number, ended: number | null) => ({
  status,
  requestedAt: at(started),
  startedAt: at(started),
  completedAt: ended === null ? null : at(ended),
});

test("durations and the run's line are written the way the frames write them", () => {
  const { elapsed, workedLine, stepsSummary } = mod.workLog;
  assert.deepEqual([4000, 18_000, 63_000, 120_000, 3_720_000].map(elapsed), [
    "4 s",
    "18 s",
    "1 min 3 s",
    "2 min",
    "1 h 2 min",
  ]);
  assert.equal(workedLine(timedRun("completed", 120, 57) as never, now), "worked for 1 min 3 s");
  assert.equal(workedLine(timedRun("running", 38, null) as never, now), "38 s", "the loading line says it works");
  assert.equal(workedLine(undefined, now), null);
  const steps = mod.workLog.stepsByRun(stepItems as never).get("run1")!;
  assert.equal(
    stepsSummary(steps, 63_000),
    "4 steps · 1 helper · 1 min 3 s",
    "the helper is counted apart: its card shows it",
  );
  assert.equal(stepsSummary(steps.slice(-1), 63_000), "1 helper · 1 min 3 s", "only helpers: no '0 steps'");
  const held = { ...steps.at(-1)!, state: "waiting" as const, approvalId: "ap" };
  assert.equal(stepsSummary([held], 63_000), "1 helper · 1 min 3 s", "a helper stuck on an approval counts once");
  assert.equal(stepsSummary([], 5000), null);
});

// A run's times are read against the clock as it is when the test runs, so a live counter starts where it says.
const sinceNow = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const run1 = (status: string, started = 120, ended: number | null = 57) => ({
  id: "run1",
  ordinal: 1,
  status,
  requestedAt: sinceNow(started),
  startedAt: sinceNow(started),
  completedAt: ended === null ? null : sinceNow(ended),
});
const identity = { name: "Atlas", shape: "ball", color: "green", avatarImage: null };
const head = (runStatus: string, started?: number, ended?: number | null) =>
  h(
    mod.WorkLogProvider,
    { items: stepItems, runs: [run1(runStatus, started, ended)] },
    h(mod.BotTurn, { bot, identity, threadId: "prod", entryId: "a1", runId: "run1", at: at(60) }, "Found it."),
  );

test("the bot's message wears its name, the time and how long it worked, then the timeline of steps", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(head("completed"));
  const top = document.querySelector(".kin-msg-head")!;
  assert.ok(top.textContent!.includes("Atlas"));
  assert.ok(top.textContent!.includes("worked for 1 min 3 s"));
  const list = [...document.querySelectorAll("ol[aria-label='Work steps'] > li")];
  assert.equal(list.length, 4, "the run's helper is on its team card, not a row too");
  assert.ok(list[0]!.textContent!.includes("Compared yesterday's 3 commits"));
  assert.equal(list[0]!.querySelector(".kin-step-chip")?.textContent, "git log -3");
  assert.ok(list[0]!.textContent!.includes("4 s"));
  assert.equal(list[3]!.getAttribute("data-state"), "failed");
  // A step shows what it did (the boards' neutral icon per kind); only a failure swaps it for the red cross.
  assert.equal(document.querySelectorAll(".kin-step [data-icon=check]").length, 0, "no green check on a finished step");
  assert.ok(list[0]!.querySelector(".kin-step-node svg"), "a finished step still has its icon");
  assert.ok(list[3]!.querySelector("[data-icon=x]"), "a failed one is crossed");
  const face = top.querySelector<HTMLElement>(".kin-face")!;
  assert.equal(face.style.width, "32px", "the head's face is 32 px");
  assert.ok(top.querySelector(".font-display")!.className.includes("text-[14px]"), "the name is 14 px");
  // Each step carries its place in the sequence, so they arrive one after the other.
  assert.deepEqual(
    list.map((li) => (li as HTMLElement).style.getPropertyValue("--kin-step-i")),
    ["0", "1", "2", "3"],
  );
});

test("a run in progress counts live, with the face working", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
  await env.mount(
    h(
      mod.WorkLogProvider,
      { items: stepItems, runs: [run1("running", 38, null)] },
      h(mod.LiveWork, { bot, identity, threadId: "prod", runId: "run2", phrase: "Searching the web…" }),
      h(mod.BotTurn, { bot, identity, threadId: "prod", entryId: "a1", runId: "run1", at: at(60) }, "Found it."),
    ),
  );
  const top = document.querySelector(".kin-msg-head")!;
  assert.ok(/ · 3[89] s$/.test(top.textContent!), top.textContent!);
  assert.ok(!top.querySelector(".shimmer"), "the count is not a second loading line");
  assert.equal(
    top.querySelector<HTMLElement>(".kin-face")!.style.width,
    "32px",
    "the face is there to act it out, at 32 px",
  );
  assert.ok(
    !/\b(searching|orbit)\b/.test(top.querySelector(".kin-face")!.getAttribute("data-avatar-pose") ?? ""),
    "its working pose is a face, not a folded effect",
  );
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1150));
  });
  assert.ok(/ · (39|40) s$/.test(document.querySelector(".kin-msg-head")!.textContent!), "it ticks");
});

test("before the bot has written, the live block builds the timeline from the run's steps", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
  await env.mount(
    h(
      mod.WorkLogProvider,
      { items: stepItems, runs: [{ ...run1("running", 38, null), id: "run2" }] },
      h(mod.LiveWork, { bot, identity, threadId: "prod", runId: "run2", phrase: "Working on it" }),
    ),
  );
  const block = document.querySelector(".kin-live-work")!;
  assert.ok(/^3[89] s$/.test(block.querySelector(".kin-worked")!.textContent!), block.textContent!);
  assert.equal(block.querySelectorAll("li").length, 1);
  assert.equal(block.querySelector("li")!.getAttribute("data-state"), "running");
  assert.ok(!block.textContent!.includes("Working on it"), "the running step already says what it does");
});

test("every motion of the timeline and the header is off under reduced motion", async () => {
  const css = await readFile(new URL("../src/conversation.css", import.meta.url), "utf8");
  const reduce = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const cls of [
    ".kin-swap",
    ".kin-fact",
    ".kin-composer-status",
    ".kin-approval",
    ".kin-step",
    ".kin-details-wrap",
  ]) {
    assert.ok(reduce.includes(cls), `${cls} stops under reduced motion`);
  }
  // Every animation is declared only where motion is allowed.
  const allowed = [...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{/g)].length;
  assert.ok(allowed >= 2);
  const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g, "");
  assert.ok(
    !/animation(-name)?:/.test(outside.replace(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}\n/g, "")),
    "no animation outside the no-preference block",
  );
});

// ---- slice 4: the phone ----

/** Runs `body` as a phone: the media query the app reads for "phone" answers yes. */
async function asPhone(body: () => Promise<void>) {
  const media = env.window.matchMedia.bind(env.window);
  env.window.matchMedia = ((query: string) =>
    query.includes("max-width: 760px")
      ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} }
      : media(query)) as never;
  try {
    await body();
  } finally {
    env.window.matchMedia = media as never;
  }
}
const phoneHeader = (id: string, status = "idle") =>
  h(mod.PhoneHeader, {
    bot,
    identity: { ...bot, shape: "ball", avatarImage: null },
    threadId: id,
    status,
    statusText: "",
    onBack() {},
  });

test("the phone's header names the chat, the bot and what it waits for; the title opens the switcher", async () => {
  seed(
    {
      main: thread("main", "Atlas", { tags: [] }),
      prod: thread("prod", "Production server", { pendingRuntimeRequest: approval }),
    },
    "prod",
  );
  await env.mount(phoneHeader("prod", "waiting"));
  const title = document.querySelector<HTMLButtonElement>(".kin-crumb")!;
  assert.ok(title.textContent!.includes("Production server"), "the chat's title, not the bot's name");
  assert.ok(title.textContent!.includes("Atlas"));
  assert.equal(text(".kin-phone-head .kin-conv-status"), "· waits for you");
  assert.ok(document.querySelector(".kin-phone-head .kin-face-badge"), "the face wears its status");
  await env.click(title);
  assert.ok(document.querySelector('[role="dialog"]')!.textContent!.includes("Atlas’s chats"));
});

test("the phone's header says nothing extra when the bot is quiet, and New chat starts a chat", async () => {
  const requests: unknown[] = [];
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/bots/atlas/chats" && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      mod.useApp.setState((state: { threads: object }) => ({
        threads: { ...state.threads, [body.threadId]: thread(body.threadId, "New chat") },
      }));
      return Response.json({ threadId: body.threadId }, { status: 201 });
    }
    return Response.json([]);
  }) as typeof fetch;
  await env.mount(phoneHeader("prod"));
  assert.ok(!document.querySelector(".kin-phone-head .kin-conv-status"));
  const create = document.querySelector<HTMLButtonElement>('button[aria-label="New chat"]')!;
  assert.ok(create.className.includes("bg-bot-bg"), "in the bot's colour");
  await env.click(create);
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  assert.equal(requests.length, 1, "one chat was asked for");
});

test("on a phone a finished work log folds into one row that opens and closes", async () => {
  await asPhone(async () => {
    seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
    await env.mount(head("completed"));
    const fold = document.querySelector<HTMLButtonElement>(".kin-steps-fold")!;
    assert.ok(fold, "the folded row");
    assert.ok(fold.textContent!.includes("4 steps · 1 helper · 1 min 3 s"));
    assert.equal(fold.getAttribute("aria-expanded"), "false");
    assert.ok(!document.querySelector(".kin-fold[data-open]"));
    assert.ok(
      !document.querySelector(".kin-msg-head")!.textContent!.includes("worked for"),
      "the duration is in the row",
    );
    await env.click(fold);
    assert.equal(fold.getAttribute("aria-expanded"), "true");
    assert.ok(document.querySelector(".kin-fold[data-open] ol"), "the steps");
    await env.click(fold);
    assert.ok(!document.querySelector(".kin-fold[data-open]"));
  });
});

test("on a phone a run in progress keeps its timeline open", async () => {
  await asPhone(async () => {
    seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
    await env.mount(head("running", 38, null));
    assert.ok(!document.querySelector(".kin-steps-fold"), "no fold while it works");
    assert.equal(document.querySelectorAll(".kin-step").length, 4, "the helper is on its team card, not a row too");
  });
});

// ---- slice 5: the states of the conversation, through the whole Chat ----

type Handle = { cancel(): void; done: Promise<void>; live(): boolean };
let streams: string[] = [];
let alive = 0;
function stubChat() {
  stubT3();
  streams = [];
  alive = 0;
  const t3 = mod.t3;
  t3.call = async () => ({ sequence: 1 });
  t3.stream = (tag: string) => {
    streams.push(tag);
    const handle: Handle = { cancel() {}, done: new Promise(() => {}), live: () => true };
    return handle;
  };
  t3.checkAlive = () => {
    alive += 1;
  };
}
const chat = (id: string | null = "prod") => h(mod.Chat, { bot, threadId: id });
const empty = { loaded: true, items: {}, runs: {}, requests: {}, subagents: {} };
const withMessage = {
  ...empty,
  items: {
    u1: {
      id: "u1",
      threadId: "prod",
      runId: "run1",
      ordinal: 1,
      status: "completed",
      title: null,
      type: "user_message",
      text: "hello",
      startedAt: ago(5),
      completedAt: null,
      updatedAt: ago(5),
      parentItemId: null,
      messageId: "m1",
      attachments: [],
    },
    a1: {
      id: "a1",
      threadId: "prod",
      runId: "run1",
      ordinal: 2,
      status: "completed",
      title: null,
      type: "assistant_message",
      text: "Hi there",
      startedAt: ago(4),
      completedAt: ago(3),
      updatedAt: ago(3),
      parentItemId: null,
      attachments: [],
    },
  },
  runs: {
    run1: {
      id: "run1",
      ordinal: 1,
      status: "completed",
      requestedAt: ago(5),
      startedAt: ago(5),
      completedAt: ago(3),
      modelSelection: {},
      userMessageId: "m1",
    },
  },
};
const placeholder = () => document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")?.placeholder;
const base = () => ({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") });

test("a conversation T3 has not answered for yet shows its skeleton, and says so when it is slow", async () => {
  stubChat();
  seed(base(), "prod");
  await env.mount(chat());
  const loading = document.querySelector('[role="status"][aria-label="Loading chat"]');
  assert.ok(loading, "the skeleton");
  assert.ok(loading.querySelector(".shimmer-container"), "one sweep over the whole of it");
  assert.equal(placeholder(), "Loading chat…");
  assert.ok(!loading.textContent!.includes("Still loading"));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2100));
  });
  assert.ok(
    document
      .querySelector('[aria-label="Loading chat"]')!
      .textContent!.includes("Still loading · Kinbot's engine is slow to answer"),
  );
});

test("a conversation T3 failed to load says so, with Try again that opens it again", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: { ...empty, loadError: "orchestration.getThread timeout" } } });
  await env.mount(chat());
  const failed = document.querySelector('[role="alert"]');
  assert.ok(failed, "the failure");
  assert.ok(failed.textContent!.includes("Couldn't load this chat"));
  assert.ok(failed.textContent!.includes("thread prod · orchestration.getThread timeout"));
  assert.ok(!document.querySelector(".kin-welcome"), "not the empty chat's welcome");
  assert.equal(placeholder(), "Reply when the chat loads");
  const before = streams.filter((tag) => tag === "orchestration.subscribeThread").length;
  await env.click(env.buttonNamed(/Try again/, failed));
  assert.equal(
    streams.filter((tag) => tag === "orchestration.subscribeThread").length,
    before + 1,
    "its stream is opened again",
  );
  assert.ok(
    !(mod.useApp.getState() as unknown as { threadData: { prod: { loadError?: string } } }).threadData.prod.loadError,
  );
});

test("an empty chat opens on the bot with starters that only fill the composer", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: empty } });
  await env.mount(chat());
  const welcome = document.querySelector(".kin-welcome");
  assert.ok(welcome, "the welcome");
  assert.equal(text(".kin-welcome h2"), "Hi, I'm Atlas");
  assert.equal(welcome.querySelectorAll("button").length, 4);
  assert.equal(placeholder(), "Message Atlas…");
  await env.click(env.buttonNamed(/Check my server/, welcome));
  assert.equal(
    document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!.value,
    "Check my server and tell me what's slow.",
  );
  assert.equal(dispatched.length, 0, "nothing was sent");
});

test("a chat with messages shows neither the welcome nor the skeleton, and the composer asks for a message", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: withMessage } });
  await env.mount(chat());
  assert.ok(!document.querySelector(".kin-welcome"));
  assert.ok(!document.querySelector('[aria-label="Loading chat"]'));
  assert.equal(placeholder(), "Message Atlas…");
  assert.ok(document.querySelector(".kin-msg-head"), "the bot's message wears its head");
});

test("an archived chat shows its bar in place of the composer: reopen it or start one that links back", async () => {
  stubChat();
  seed({ ...base(), prod: thread("prod", "Production server", { archivedAt: ago(60) }) }, "prod");
  mod.useApp.setState({ threadData: { prod: withMessage } });
  await env.mount(chat());
  const bar = document.querySelector('[aria-label="This chat is archived"]');
  assert.ok(bar, "the bar");
  assert.ok(!document.querySelector(".chat-composer textarea"), "no composer");
  assert.ok(bar.textContent!.includes("Reopen it to continue, or start a new chat that links back here."));
  assert.ok(env.buttonNamed(/New chat from here/, bar));
  assert.ok(
    bar.parentElement!.getAttribute("style")!.includes("--bot"),
    "the bar carries the bot's colour tokens, so Reopen is the bot's colour",
  );
  assert.ok(document.querySelector(".kin-conv-head")!.textContent!.includes("Archived"), "the header says it too");
  const asked: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? "GET"} ${url}`);
    return Response.json({ ok: true });
  }) as typeof fetch;
  await env.click(env.buttonNamed("Reopen", bar));
  assert.ok(asked.includes("POST /api/bots/atlas/chats/prod/reopen"), `the gateway reopens it: ${asked.join(", ")}`);
});

test("a card a bot drew takes an answer in an open chat and none in an archived one (#204)", async () => {
  const shown = {
    ...withMessage.items.a1,
    id: "c1",
    ordinal: 3,
    type: "dynamic_tool",
    toolName: "mcp__bot__ui_show",
    input: { spec: UI_EXAMPLES.plans },
    output: '{"shown":true}',
  };
  const data = { ...withMessage, items: { ...withMessage.items, c1: shown } };
  for (const [archivedAt, phase] of [
    [null, "ready"],
    [ago(60), "closed"],
  ] as const) {
    stubChat();
    seed({ ...base(), prod: thread("prod", "Production server", { archivedAt }) }, "prod");
    mod.useApp.setState({ threadData: { prod: data } });
    await env.mount(chat());
    for (let tries = 0; tries < 40 && !document.querySelector("[data-ui-card]"); tries++)
      await env.act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
    assert.equal(document.querySelector("[data-ui-card]")?.getAttribute("data-ui-phase"), phase);
    await env.unmount();
  }
});

test("offline: a strip says T3 can't be reached, Retry now asks again, and queued messages wait under the conversation", async () => {
  stubChat();
  mod.outbox.clearOutbox();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: withMessage }, offline: true });
  mod.outbox.queueOutboxMessage({
    id: "q1",
    threadId: "prod",
    text: "Ok, approve it. I'm on my phone.",
    attachments: [],
    fresh: false,
  });
  await env.mount(chat());
  const strip = document.querySelector(".kin-offline-bar");
  assert.ok(strip, "the strip");
  assert.ok(/Can't reach Kinbot's engine/.test(strip.textContent!));
  assert.ok(strip.textContent!.includes("1 message will go out when it's back"), "it counts what is really queued");
  await env.click(env.buttonNamed(/Retry now/, strip));
  assert.equal(alive > 0, true, "every connection checks itself again");
  const waiting = document.querySelector("[data-waiting]");
  assert.ok(waiting, "the queued message");
  assert.ok(waiting.textContent!.includes("Ok, approve it. I'm on my phone."));
  assert.ok(waiting.textContent!.includes("kept"), "the message is kept (#291)");
  assert.equal(text(".kin-composer-status .kin-swap"), "Offline · 1 message queued");
  // Back online: the strip and the line go.
  await env.act(async () => {
    mod.outbox.clearOutbox();
    mod.useApp.setState({ offline: false });
  });
  assert.ok(!document.querySelector(".kin-offline-bar"));
  assert.ok(!document.querySelector("[data-waiting]"));
});

test("offline with nothing queued, the strip does not promise a send: the draft stays in the composer", async () => {
  stubChat();
  mod.outbox.clearOutbox();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: withMessage }, offline: true });
  await env.mount(chat());
  const strip = document.querySelector(".kin-offline-bar");
  assert.ok(strip, "the strip");
  assert.ok(strip.textContent!.includes("your draft stays here until it's back"));
  assert.ok(!/will go out/.test(strip.textContent!), "nothing is queued, so nothing is promised");
});

test("the chat column opens its archived part when the chat on screen is archived", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "old");
  mod.useApp.setState({ archivedThreads: { old: thread("old", "Trip to Floripa", { archivedAt: ago(60) }) } });
  await env.mount(h(mod.ChatList, { bot }));
  await env.act(async () => {});
  const part = document.querySelector('section[aria-label="Archived chats"]')!;
  assert.ok(part, "the archived part is there");
  assert.equal(env.buttonNamed(/Archived/, part)!.getAttribute("aria-expanded"), "true");
  assert.ok(part.textContent!.includes("Trip to Floripa"), "the open chat is in the list, lit");
  // The person closes it: it stays closed while they stay on that chat.
  await env.click(env.buttonNamed(/Archived/, part));
  assert.equal(env.buttonNamed(/Archived/, part)!.getAttribute("aria-expanded"), "false");
});

test("a chat that is not archived leaves the archived part closed", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  mod.useApp.setState({ archivedThreads: { old: thread("old", "Trip to Floripa", { archivedAt: ago(60) }) } });
  await env.mount(h(mod.ChatList, { bot }));
  await env.act(async () => {});
  const part = document.querySelector('section[aria-label="Archived chats"]')!;
  assert.equal(env.buttonNamed(/Archived/, part)!.getAttribute("aria-expanded"), "false");
});

// ---- the composer's tools ----

test("the wide composer puts the input on its own row, with +, @, / and the mic under it", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({
    threadData: { prod: withMessage },
    bots: { atlas: bot, dev: { slug: "dev", name: "Dev", projectId: "p2", mainThreadId: "dev-main", color: "blue" } },
  });
  await env.mount(chat());
  const controls = document.querySelector(".composer-controls")!;
  assert.ok(controls.classList.contains("kin-composer-wide"));
  assert.ok(controls.querySelector('button[aria-label="Mention a bot or a chat"]'), "@");
  assert.ok(controls.querySelector('button[aria-label="Commands"]'), "/");
  assert.ok(controls.querySelector(".composer-dictate"), "the mic");
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
  await env.typeInto(field, ""); // an earlier test's draft is kept by the app
  await env.click(controls.querySelector('button[aria-label="Mention a bot or a chat"]'));
  assert.equal(field.value, "@", "it types the @");
  assert.ok(document.querySelector('[role="listbox"]'), "and the menu of bots opens");
});

test("the / button lists the slash commands and puts the one you pick at the start of the draft", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: withMessage } });
  await env.mount(chat());
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
  await env.typeInto(field, "ship it");
  await env.click(document.querySelector('button[aria-label="Commands"]'));
  const goal = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent!.includes("Set a goal"));
  assert.ok(goal, "the goal command is listed");
  await env.click(goal);
  assert.equal(field.value, "/goal ship it");
  assert.equal(dispatched.length, 0, "nothing was sent");
});

test("on a phone the tools sit under the input too, with the @ and / buttons", async () => {
  await asPhone(async () => {
    stubChat();
    seed(base(), "prod");
    mod.useApp.setState({ threadData: { prod: withMessage } });
    await env.mount(chat());
    const controls = document.querySelector(".composer-controls.kin-composer-wide")!;
    for (const label of ["Composer actions", "Mention a bot or a chat", "Commands"])
      assert.ok(controls.querySelector(`.kin-cmp-tray button[aria-label="${label}"]`), label);
  });
});

// ---- the second pass: what the browser and the review found ----

/** T3 as Chat meets it: the conversation's stream stays open (or fails), the runtime work stream sends `work`. */
function stubWork(work: Record<string, object>, failing?: string, failure = "orchestration.getThread timeout") {
  stubChat();
  mod.t3.stream = (
    tag: string,
    payload: { threadId: string; acceptCompactTurnItems?: boolean },
    onValue: (value: unknown) => void,
  ) => {
    streams.push(tag);
    const conversation = payload.acceptCompactTurnItems === true;
    const done = payload.threadId === failing ? Promise.reject(new Error(failure)) : new Promise(() => {});
    if (!conversation && work[payload.threadId])
      queueMicrotask(() => onValue({ kind: "snapshot", projection: work[payload.threadId] }));
    return { cancel() {}, done, live: () => true };
  };
}
const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
const projection = (id: string, extra: object = {}) => ({
  thread: { id, projectId: "p1" },
  runs: [],
  messages: [],
  turnItems: [],
  ...extra,
});
const turn = (id: string, threadId: string, runId: string, ordinal: number, type: string, extra: object = {}) => ({
  id,
  threadId,
  runId,
  ordinal,
  status: "completed",
  title: null,
  type,
  startedAt: ago(10 - ordinal * 0.1),
  completedAt: ago(10 - ordinal * 0.1 - 0.05),
  updatedAt: ago(1),
  parentItemId: null,
  attachments: [],
  ...extra,
});
const ranRun = (id: string, status: string, ordinal = 1) => ({
  id,
  ordinal,
  status,
  requestedAt: ago(10),
  startedAt: ago(10),
  completedAt: status === "completed" ? ago(5) : null,
  modelSelection: {},
});
const namesOf = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);

test("a bot's chat speaks as the bot: its message wears the bot's name, not the chat's title", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: withMessage } });
  await env.mount(chat());
  assert.deepEqual(namesOf(".kin-msg-head .font-display"), ["Atlas"]);
  assert.ok(!document.querySelector(".kin-msg-head")!.textContent!.includes("Production server"));
});

test("on a phone too, the bot's message and its header name the bot", async () => {
  await asPhone(async () => {
    stubChat();
    seed(base(), "prod");
    mod.useApp.setState({ threadData: { prod: withMessage } });
    await env.mount(h(mod.Chat, { bot, threadId: "prod", onBack() {} }));
    assert.deepEqual(namesOf(".kin-msg-head .font-display"), ["Atlas"]);
    assert.ok(document.querySelector(".kin-phone-head")!.textContent!.includes("Atlas"));
  });
});

test("a message in line is one bubble after the step timeline, saying when the bot reads it", async () => {
  const waiting = "Also check if the backup job ran.";
  stubWork({
    vps: projection("vps", {
      runs: [
        { id: "v1", ordinal: 1, status: "running" },
        { id: "v2", ordinal: 2, status: "queued", queuePosition: 1, userMessageId: "m2" },
      ],
      messages: [{ id: "m2", role: "user", text: waiting, attachments: [], createdBy: "user" }],
    }),
  });
  seed({ ...base(), vps: thread("vps", "Compare VPS providers", working({ activeRunId: "v1" })) }, "vps");
  mod.useApp.setState({
    threadData: {
      vps: {
        ...empty,
        items: {
          u: turn("u", "vps", "v1", 1, "user_message", { text: "Compare the providers", messageId: "m1" }),
          w: turn("w", "vps", "v1", 2, "web_search", { query: "hetzner", status: "running", completedAt: null }),
        },
        runs: { v1: ranRun("v1", "running") },
      },
    },
  });
  await env.mount(chat("vps"));
  await settle();
  const bubbles = document.querySelectorAll('[data-waiting="queued"]');
  assert.equal(bubbles.length, 1, "one bubble");
  assert.ok(bubbles[0]!.textContent!.includes(waiting));
  assert.ok(bubbles[0]!.textContent!.includes("In line · Atlas reads it after this step"));
  assert.ok(!document.querySelector('[aria-label="Queued work"]'), "not Kinbot's queue block as well");
  assert.equal(document.querySelector(".chat-messages")!.textContent!.split(waiting).length - 1, 1, "drawn once");
  const timeline = document.querySelector(".kin-live-work");
  assert.ok(timeline, "the live timeline");
  assert.ok(timeline.compareDocumentPosition(bubbles[0]!) & 4, "after the current step");
  assert.equal(text(".kin-composer-status .kin-swap"), "Atlas is working · 1 message waiting in line");
});

test("after a stop the message in line is held: nothing works, and it says what sends it", async () => {
  stubWork({
    vps: projection("vps", {
      runs: [
        { id: "v1", ordinal: 1, status: "interrupted" },
        { id: "v2", ordinal: 2, status: "queued", queuePosition: 1, queueHeld: true, userMessageId: "m2" },
      ],
      messages: [{ id: "m2", role: "user", text: "And the backup?", attachments: [], createdBy: "user" }],
    }),
  });
  seed({ ...base(), vps: thread("vps", "Compare VPS providers", { status: "interrupted", latestRunId: "v1" }) }, "vps");
  mod.useApp.setState({ threadData: { vps: { ...empty, runs: { v1: ranRun("v1", "interrupted") } } } });
  await env.mount(chat("vps"));
  await settle();
  const bubble = document.querySelector('[data-waiting="queued"]')!;
  assert.match(bubble.textContent!, /Kept in line: it only goes with “Send now” or after your next message/u);
  const bar = document.querySelector(".kin-composer-status:not([data-leaving])");
  assert.equal(bar?.textContent ?? null, null, "no bar says it works, nor offers to stop it");
});

const stops = () => dispatched.filter((command) => command.type === "thread.stop").length;

test("Esc closes an open menu first and never stops the run while it does, nor while composing", async () => {
  stubChat();
  seed({ ...base(), prod: thread("prod", "Production server", working()) }, "prod");
  mod.useApp.setState({ threadData: { prod: withMessage } });
  await env.mount(chat());
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
  const esc = (init: object = {}) =>
    env.act(async () => {
      field.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init }));
    });
  await env.click(document.querySelector('button[aria-label="Commands"]'));
  assert.ok(document.querySelector('[role="menu"]'), "the / menu is open");
  field.focus();
  await esc();
  assert.equal(stops(), 0, "Esc closed the menu; the run goes on");
  assert.ok(!document.querySelector('[role="menu"]'), "the menu closed");
  field.focus();
  await esc({ isComposing: true });
  assert.equal(stops(), 0, "Esc ends a composition, not the run");
  await esc();
  assert.equal(stops(), 1, "with nothing open, Esc stops the run");
});

test("background work left by a run that ended keeps the line with Stop", async () => {
  stubWork({ bg: projection("bg", { providerThreads: [{ id: "pt", pendingBackgroundTasks: [{ id: "task" }] }] }) });
  seed({ ...base(), bg: thread("bg", "Backups") }, "bg");
  await env.mount(withComposer(h(mod.ComposerStatus, { bot, threadId: "bg", working: false })));
  await settle();
  assert.equal(text(".kin-composer-status .kin-swap"), "Atlas is working");
  const stop = env.buttonNamed(/Stop/);
  assert.ok(stop, "Stop is there");
  await env.click(stop);
  assert.deepEqual(
    dispatched.map((command) => command.type),
    ["thread.stop"],
  );
});

const r1 = (id: string, ordinal: number, type: string, extra: object = {}) =>
  turn(id, "prod", "r1", ordinal, type, extra);

test("a run reads once: one head, its steps in order around its messages and cards", async () => {
  const items = {
    u: r1("u", 1, "user_message", { text: "Fix prod", messageId: "m1" }),
    s0: r1("s0", 2, "command_execution", { title: "Read the logs", input: "tail log" }),
    a1: r1("a1", 3, "assistant_message", { text: "I'll check the pool." }),
    s1: r1("s1", 4, "command_execution", { title: "Compared the commits", input: "git log -3" }),
    ap: r1("ap", 5, "approval_request", {
      status: "completed",
      title: "Revert it",
      prompt: "git revert a3f9c21",
      requestKind: "command",
      requestId: "rq",
    }),
    s2: r1("s2", 6, "command_execution", { title: "Reverted the commit", input: "git revert a3f9c21" }),
    a2: r1("a2", 7, "assistant_message", { text: "Done, p95 is back." }),
  };
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({
    threadData: {
      prod: {
        ...empty,
        items,
        runs: { r1: ranRun("r1", "completed") },
        requests: { rq: { id: "rq", kind: "command", status: "resolved" } },
      },
    },
  });
  await env.mount(chat());
  assert.equal(document.querySelectorAll(".kin-msg-head").length, 1, "one head");
  assert.equal(document.querySelector(".chat-messages")!.textContent!.split("worked for").length - 1, 1);
  // The order on screen: the step before the first message under the head, then each step after what preceded it.
  const marks = [
    "Read the logs",
    "I'll check the pool.",
    "Compared the commits",
    "Reverted the commit",
    "Done, p95 is back.",
  ];
  const all = document.querySelector(".chat-messages")!.textContent!;
  const places = marks.map((mark) => all.indexOf(mark));
  assert.ok(
    places.every((position) => position >= 0),
    `all there: ${places.join(", ")}`,
  );
  assert.deepEqual(
    places.toSorted((a, b) => a - b),
    places,
    "in the order they happened",
  );
  assert.equal(document.querySelectorAll(".kin-step").length, 3, "each step once");
});

test("where a run's steps go: under the head before the first message, after the entry recorded before them", () => {
  const { stepsByRun, headsByRun, stepPlaces } = mod.workLog;
  const p = (id: string, ordinal: number, type: string, extra: object = {}) =>
    turn(id, "prod", "r1", ordinal, type, { title: id, input: id, ...extra });
  const items = [
    p("u", 1, "user_message"),
    p("s0", 2, "command_execution"),
    p("a0", 2.5, "assistant_message", { text: "" }), // T3 records a message before its first words: nothing is drawn for it
    p("a1", 3, "assistant_message", { text: "a1" }),
    p("s1", 4, "command_execution"),
    p("card", 5, "approval_request"),
    p("s2", 6, "command_execution"),
    p("s3", 7, "command_execution"),
    turn("x", "prod", "r2", 8, "command_execution", { title: "x", input: "x" }),
  ] as never[];
  const places = stepPlaces(
    ["u", "a1", "card"].map((id) => ({
      id,
      ordinal: (items as { id: string; ordinal: number }[]).find((i) => i.id === id)!.ordinal,
    })),
    stepsByRun(items),
    headsByRun(items),
  );
  assert.deepEqual(
    [...places].map(([id, steps]) => [id, steps.map((step) => step.id)]),
    [
      ["a1", ["s1"]],
      ["card", ["s2", "s3"]],
    ],
    "s0 is under the head; r2 has not written, so its step is the live block's",
  );
});

test("the live block is not a live region: the counter and the phrase are not read out as they change", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server", working()) }, "prod");
  await env.mount(
    h(
      mod.WorkLogProvider,
      { items: [], runs: [{ ...run1("running", 38, null), id: "run2" }] },
      h(mod.LiveWork, { bot, identity, threadId: "prod", runId: "run2", phrase: "Reading the logs" }),
    ),
  );
  const block = document.querySelector(".kin-live-work")!;
  assert.ok(!block.closest("[role=status], [aria-live]"), "the block itself is not announced");
  const regions = [...block.querySelectorAll("[role=status], [aria-live]")];
  assert.equal(regions.length, 1, "one status");
  assert.equal(regions[0]!.textContent, "Atlas is working", "said once, without the count");
  const counter = [...block.querySelectorAll("[aria-hidden=true]")].find((el) => /^3[89] s$/.test(el.textContent!));
  assert.ok(counter, "the counter is hidden from screen readers");
});

test("while the run waits on the person, the head says so and the counter stops", async () => {
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(head("waiting", 30, null));
  const worked = document.querySelector(".kin-msg-head .kin-worked");
  assert.equal(worked?.textContent, "waiting for you");
  assert.ok(!worked!.querySelector(".shimmer"), "not the live count");
});

test("Start fresh from the / menu keeps the draft and marks the next message as a fresh session", async () => {
  stubChat();
  seed(base(), "prod");
  const features = (mod.useApp.getState() as unknown as { runtimeFeatures: object }).runtimeFeatures;
  mod.useApp.setState({ threadData: { prod: withMessage }, runtimeFeatures: { ...features, freshContext: true } });
  await env.mount(chat());
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
  await env.typeInto(field, "oi");
  await env.click(document.querySelector('button[aria-label="Commands"]'));
  const fresh = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
    el.textContent!.includes("Start fresh"),
  );
  assert.ok(fresh, "Start fresh is listed");
  await env.click(fresh);
  assert.equal(field.value, "oi", "the draft is kept, not turned into /clearoi");
  assert.ok(document.querySelector(".composer-fresh"), "the next message starts fresh");
  assert.equal(dispatched.length, 0, "nothing was sent");
});

test("the open conversation's row has no unread dot", async () => {
  const unread = {
    latestRunCompletedAt: ago(1),
    latestVisibleMessage: { id: "m", role: "assistant", text: "Picked 3 monitors", updatedAt: ago(1) },
  };
  seed(
    {
      main: thread("main", "Atlas", { tags: [] }),
      monitor: thread("monitor", "Choose a monitor", unread),
      gifts: thread("gifts", "Gift ideas", unread),
    },
    "monitor",
  );
  await env.mount(h(mod.ChatList, { bot }));
  assert.ok(!row("Choose a monitor").querySelector('[aria-label="Unread"]'), "the open one is being read");
  assert.ok(row("Gift ideas").querySelector('[aria-label="Unread"]'), "another one keeps its dot");
});

test("an archived subagent thread keeps its composer: only the bot's own chats get the archived bar", async () => {
  stubChat();
  seed(
    {
      ...base(),
      sub: thread("sub", "atlas/p95-probe", {
        archivedAt: ago(60),
        tags: [],
        lineage: { parentThreadId: "prod", relationshipToParent: "subagent", rootThreadId: "prod" },
      }),
    },
    "sub",
  );
  mod.useApp.setState({ threadData: { sub: { ...withMessage } } });
  await env.mount(chat("sub"));
  assert.ok(!document.querySelector('[aria-label="This chat is archived"]'), "no archived bar");
  assert.ok(document.querySelector(".chat-composer textarea"), "the composer");
});

test("a chat that loaded its messages but then failed keeps the usual hint; Couldn't load alone has no toast", async () => {
  stubChat();
  seed(base(), "prod");
  mod.useApp.setState({ threadData: { prod: { ...withMessage, loadError: "orchestration.getThread timeout" } } });
  await env.mount(chat());
  assert.equal(placeholder(), "Message Atlas…", "the messages are there to answer");
  assert.ok(!document.querySelector('[role="alert"]'), "and no Couldn't load over them");
  await env.unmount();
  // A conversation that never opened: the page says it, the store's toast does not, nor the old work line.
  stubWork({}, "broken");
  seed({ ...base(), broken: thread("broken", "Broken chat") }, "broken");
  await env.mount(chat("broken"));
  await settle();
  assert.ok(document.querySelector('[role="alert"]')!.textContent!.includes("Couldn't load this chat"));
  assert.equal(placeholder(), "Reply when the chat loads");
  assert.equal(
    (mod.useApp.getState() as unknown as { toast: string | null }).toast,
    null,
    "no toast over the composer",
  );
  assert.ok(!document.querySelector(".chat-messages")!.textContent!.includes("Task details unavailable"));
});

test("a stream that fails with no message is still a failed load, said with the fallback words", async () => {
  stubWork({}, "broken", "");
  seed({ ...base(), broken: thread("broken", "Broken chat") }, "broken");
  await env.mount(chat("broken"));
  await settle();
  const data = (mod.useApp.getState() as unknown as { threadData: { broken?: { loadError?: unknown } } }).threadData
    .broken;
  assert.equal(data?.loadError, "Couldn't read this conversation", "not an empty string, which would read as no error");
  assert.ok(document.querySelector('[role="alert"]')!.textContent!.includes("Couldn't load this chat"));
});

const mainButtons = () => document.querySelectorAll<HTMLButtonElement>(".composer-controls .kin-send");

test("while the bot works the main button is Stop with nothing to send, and Send again with something written", async () => {
  stubChat();
  // A chat no earlier test typed a draft into.
  seed({ main: thread("main", "Atlas", { tags: [] }), busy: thread("busy", "Busy chat", working()) }, "busy");
  mod.useApp.setState({ threadData: { busy: withMessage } });
  await env.mount(chat("busy"));
  assert.equal(mainButtons().length, 1, "one main button");
  assert.equal(mainButtons()[0].getAttribute("aria-label"), "Stop", "nothing is written, so it stops the run");
  assert.equal(mainButtons()[0].disabled, false);
  assert.ok(document.querySelector('.kin-composer-status [title="Stop"]'), "and the status has its own, with Esc");
  await env.typeInto(document.querySelector(".chat-composer textarea")!, "one more thing");
  assert.equal(mainButtons().length, 1);
  assert.equal(mainButtons()[0].getAttribute("aria-label"), "Send");
  assert.equal(mainButtons()[0].disabled, false, "a message can be sent while it works");
  assert.equal(dispatched.length, 0, "nothing was sent or stopped");
  await env.typeInto(document.querySelector(".chat-composer textarea")!, "");
});

// ---- the approval's ↵ and its words (board 01 · Conversation · Default) ----

const waitArm = () =>
  env.mod.act(async () => void (await new Promise((resolve) => setTimeout(resolve, mod.APPROVAL_ARM_MS + 60))));
const keydown = (key: string, target: EventTarget = document.body) =>
  env.mod.act(async () => {
    target.dispatchEvent(new env.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await env.flush();
  });
const mountInTranscript = async (...ids: string[]) => {
  stubT3();
  seed({
    main: thread("main", "Atlas", { tags: [] }),
    ...Object.fromEntries(ids.map((id) => [id, approvalThread(id)])),
  });
  mod.useApp.setState({ threadData: Object.fromEntries(ids.map((id) => [id, approvalData(id)])) });
  await env.mount(h(mod.WorkLogProvider, { items: [], runs: [] }, h(mod.ChildApprovals, { bot, threadId: "main" })));
};

test("the approval says Decline, and ↵ approves it once it has been on screen a moment", async () => {
  await mountInTranscript("a");
  const card = document.querySelector(".kin-approval")!;
  assert.ok(env.buttonNamed("Decline", card), "the no is Decline, not T3's Deny");
  assert.equal(card.querySelector("kbd")?.textContent, "↵", "the main button wears the ↵ hint");
  await keydown("Enter");
  assert.equal(dispatched.length, 0, "a ↵ right after the card appeared is not an answer");
  await waitArm();
  await keydown("Enter");
  assert.deepEqual(
    dispatched.map((command) => [command.decision, command.threadId]),
    [["accept", "a"]],
    "↵ sends the approval",
  );
});

test("offline, ↵ answers nothing and the card wears no hint", async () => {
  await mountInTranscript("a");
  mod.useApp.setState({ offline: true });
  await waitArm();
  await keydown("Enter");
  assert.equal(dispatched.length, 0, "answers are never queued, so ↵ doesn't send one");
  assert.equal(document.querySelectorAll(".kin-approval kbd").length, 0, "and it doesn't promise to");
  mod.useApp.setState({ offline: false });
});

test("↵ in a field, a button or a dialog is not an approval", async () => {
  await mountInTranscript("a");
  await waitArm();
  const field = document.createElement("textarea");
  document.body.append(field);
  await keydown("Enter", field);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  await keydown("Enter");
  dialog.remove();
  field.remove();
  assert.equal(dispatched.length, 0, "typing, pressing a button and answering a dialog keep their ↵");
});

test("with two approvals waiting, ↵ answers neither and no card wears the hint", async () => {
  await mountInTranscript("a", "b");
  await waitArm();
  assert.equal(document.querySelectorAll(".kin-approval kbd").length, 0, "each runs something else");
  await keydown("Enter");
  assert.equal(dispatched.length, 0);
});

test("an approval that has no time says nothing about expiring; one that has says it in minutes", () => {
  const { expiresLabel } = mod.approvalCard;
  const t = Date.parse("2026-12-07T12:00:00Z");
  assert.equal(expiresLabel(undefined, t), null);
  assert.equal(expiresLabel("not a time", t), null);
  assert.equal(expiresLabel("2026-12-07T11:59:00Z", t), null, "already past");
  assert.equal(expiresLabel("2026-12-07T12:28:00Z", t), "expires in 28 min");
  assert.equal(expiresLabel("2026-12-07T12:00:10Z", t), "expires in 1 min");
  assert.equal(expiresLabel("2026-12-07T14:10:00Z", t), "expires in 2 h");
  assert.equal(expiresLabel("2026-12-09T12:00:00Z", t), "expires in 2 d");
});

// ---- the column, the chat list, the header and the bot's reply, in the CSS and classes the boards ask for ----

const widths = await readFile(new URL("../src/chat-width.css", import.meta.url), "utf8");
const css = await readFile(new URL("../src/conversation.css", import.meta.url), "utf8");
const block = (selector: string) => {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `${selector} is styled`);
  return css.slice(start, css.indexOf("}", start));
};

test("the conversation is one 720 px column, and a bot's reply is plain 14 px text under its head", () => {
  // The numbers are chat-width.css's: Normal is the boards', Wide and Full and focus are its other steps.
  const root = widths.slice(widths.indexOf(":root {"), widths.indexOf("}"));
  for (const step of [/--chat-w: 720px/, /--chat-text: 14px/, /--chat-leading: 22px/]) assert.match(root, step);
  assert.match(
    widths,
    /\.chat-messages, \.kin-loading-turns\) \{\s*max-width: calc\(var\(--chat-w\) \+ 32px\)/,
    "and the gutters",
  );
  assert.match(widths, /\.composer-content[^{]*\{\s*max-width: var\(--chat-w\)/);
  const reply = block('.kin-conv .kin-turn [data-message-body="markdown"] > .bubble');
  for (const rule of [
    /box-shadow: none/,
    /font-size: var\(--chat-text\)/,
    /line-height: var\(--chat-leading\)/,
    /background: transparent/,
  ])
    assert.match(reply, rule, `the reply clears ${rule}`);
  assert.match(
    block('.kin-conv .bubble[data-message-body="plain"] {'),
    /max-width: 460px/,
    "the person's bubble is the boards' 460 px",
  );
});

test("a reply is capped at its column, so one unbroken link wraps and wide code and tables scroll inside (#188)", async () => {
  // The reply sits in an items-start column and sizes to fit-content: "max-width: none" let one long link widen it,
  // its code blocks and tables to the link's length, past the screen edge.
  const reply = block('.kin-conv .kin-turn [data-message-body="markdown"] > .bubble');
  assert.match(reply, /max-width: 100%/);
  assert.doesNotMatch(reply, /max-width: none/);
  const mobile = await readFile(new URL("../src/mobile-chat.css", import.meta.url), "utf8");
  assert.match(
    mobile,
    /\.chat-view \.bubble,\s*\.chat-attachment \{\s*overflow-wrap: anywhere;/,
    "prose and links break anywhere",
  );
  const scroll = mobile.slice(mobile.indexOf(".chat-view .md :where(pre, .md-table-scroll) {"));
  assert.match(
    scroll.slice(0, scroll.indexOf("}")),
    /max-inline-size: 100%;[\s\S]*overflow-x: auto;/,
    "code and tables scroll within the block",
  );
});

test("the chat list is 288 px on the conversation's own surface, and the header is 54 px", async () => {
  seed(
    {
      main: thread("main", "Atlas", { tags: [] }),
      prod: thread("prod", "Production server", { modelSelection: undefined }),
    },
    "prod",
  );
  await env.mount(h(mod.ChatList, { bot }));
  const list = document.querySelector(".kin-chat-list")!;
  assert.ok(
    list.className.includes("w-[288px]") &&
      list.className.includes("bg-chat") &&
      !list.className.includes("bg-sidebar"),
  );
  await env.unmount();
  seed({ main: thread("main", "Atlas", { tags: [] }), prod: thread("prod", "Production server") }, "prod");
  await env.mount(h(mod.ConversationHeader, { bot, threadId: "prod", working: false, statusText: "" }));
  const header = document.querySelector(".kin-conv-head")!;
  assert.ok(header.className.includes("h-[54px]"), "54 px tall");
});

// ---- one loading line ----

const loadingLines = () =>
  [...document.querySelectorAll(".chat-messages :is(.shimmer, .shimmer-text), .kin-conv-head .shimmer")].map(
    (el) => el.textContent,
  );
const momentOf = (status: string, items: object[]) => ({
  prod: {
    ...empty,
    items: Object.fromEntries((items as { id: string }[]).map((one) => [one.id, one])),
    runs: { r9: ranRun("r9", status) },
  },
});

test("from sending to the end of the turn the conversation has exactly one loading line", async () => {
  stubChat();
  const said = turn("u", "prod", "r9", 1, "user_message", { text: "hi", messageId: "m1" });
  const call = (id: string, ordinal: number, done: boolean) =>
    turn(id, "prod", "r9", ordinal, "command_execution", {
      title: "Command",
      input: "ls",
      ...(done ? {} : { status: "running", completedAt: null }),
    });
  const words = (id: string, ordinal: number, reply: string, streaming = false) =>
    turn(id, "prod", "r9", ordinal, "assistant_message", { text: reply, streaming });
  const moments: [string, string, object[]][] = [
    ["right after sending, T3 getting ready", "preparing", [said]],
    ["starting", "starting", [said]],
    ["thinking", "running", [said, turn("t", "prod", "r9", 2, "reasoning", { status: "running", completedAt: null })]],
    ["the first tool runs", "running", [said, call("c1", 2, false)]],
    ["the first tool ended", "running", [said, call("c1", 2, true)]],
    ["the reply's record, still empty", "running", [said, call("c1", 2, true), words("a1", 3, "", true)]],
    ["the reply arrives", "running", [said, call("c1", 2, true), words("a1", 3, "Let me", true)]],
    ["a tool after the reply", "running", [said, words("a1", 2, "Let me look."), call("c2", 3, false)]],
    ["that tool ended", "running", [said, words("a1", 2, "Let me look."), call("c2", 3, true)]],
  ];
  seed({ ...base(), prod: thread("prod", "Production server", working({ activeRunId: "r9" })) }, "prod");
  for (const [embedded, how] of [
    [false, "the bot's chat"],
    [true, "a side chat"],
  ] as const) {
    for (const [moment, status, items] of moments) {
      mod.useApp.setState({ threadData: momentOf(status, items) });
      const view = h(mod.Chat, { bot, threadId: "prod", ...(embedded ? { embedded: true } : {}) });
      await env.mount(view);
      assert.equal(loadingLines().length, 1, `${how}, ${moment}: ${JSON.stringify(loadingLines())}`);
      assert.ok(!/working for/.test(document.querySelector(".chat-messages")!.textContent!), `${how}, ${moment}`);
      if (!embedded)
        assert.equal(document.querySelectorAll(".kin-live-work, .kin-msg-head").length, 1, `${moment}: one head`);
      await env.unmount();
    }
  }
  mod.useApp.setState({ threadData: momentOf("completed", [said, words("a1", 2, "Done.")]) });
  await env.mount(chat());
  assert.deepEqual(loadingLines(), [], "and none once it ended");
});
