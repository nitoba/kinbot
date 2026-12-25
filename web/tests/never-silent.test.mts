// Never fail silently (#57), the web half. A turn that ended with nothing to read says so and offers Try again; a run
// the watchdog says is stuck is a Needs you item with Try again and Stop and a face in a stuck mood; and sending a
// message again is idempotent: a double click, a reconnect or a failed send never make two. Driven the way a person
// does it, on the real store with Kinbot's engine answered by the test. No assertion compares a DOM element itself (a failing one
// once used 12 GB); they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { passTime } from "./support.mts";
import { moduleEnv } from "./harness.mts";
import { needsCounts, needsItems } from "../src/lib/kinbot/needsYou.ts";
import type { ChatLive } from "../src/lib/kinbot/chatStatus.ts";
import {
  lastPersonMessage,
  planTryAgain,
  readProjection,
  retryMessageId,
  silentTurn,
} from "../src/lib/kinbot/silentTurn.ts";
import { liveStuck, parseStuck } from "../src/lib/kinbot/watchdog.ts";
import type { Run, TurnItem } from "../src/lib/types.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

type Mod = {
  NeedsYouPage: unknown;
  EmptyReplyNotice: unknown;
  StuckNotice: unknown;
  StatusFace: unknown;
  RosterFace: unknown;
  sidebar: typeof import("../src/lib/kinbot/sidebar.ts");
  chatStatus: typeof import("../src/lib/kinbot/chatStatus.ts");
  WorkRows: { Provider: unknown };
  useApp: {
    setState: (patch: object) => void;
    getState: () => { threadData: Record<string, { items: Record<string, unknown> }> };
  };
  useDismissed: { setState: (patch: object) => void };
  tryAgain: (
    bot: { slug: string; name: string },
    threadId: string,
    options?: { stop?: boolean; runId?: string },
  ) => Promise<string>;
  stopRun: (threadId: string, runId: string | undefined) => Promise<string>;
  STOP_WAIT: { timeoutMs: number; pollMs: number };
  markStuckHandled: (threadId: string, runId: string | undefined) => void;
  forgetHandledStuck: () => void;
  t3: { call: unknown; dispatch: unknown; stream: unknown };
};
const env = await moduleEnv<Mod>(
  "never-silent",
  (path) => `export { NeedsYouPage } from ${path("components/kinbot/NeedsYou.tsx")};
             export { EmptyReplyNotice } from ${path("components/kinbot/SilentTurn.tsx")};
             export { StuckNotice } from ${path("components/kinbot/StuckNotice.tsx")};
             export { StatusFace } from ${path("components/kinbot/StatusFace.tsx")};
             export { RosterFace } from ${path("components/kinbot/RosterFace.tsx")};
             export * as sidebar from ${path("lib/kinbot/sidebar.ts")};
             export * as chatStatus from ${path("lib/kinbot/chatStatus.ts")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useDismissed } from ${path("lib/kinbot/needsDismissed.ts")};
             export { tryAgain, stopRun, STOP_WAIT } from ${path("lib/kinbot/retryTurn.ts")};
             export { markStuckHandled, forgetHandledStuck } from ${path("lib/kinbot/watchdog.ts")};
             export { useApp } from ${path("store.ts")};
             export { t3 } from ${path("lib/t3.ts")};`,
);
const { h, mod } = env;
after(async () => {
  await env.close();
});

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const atlas = {
  slug: "atlas",
  name: "Atlas",
  projectId: "p-atlas",
  mainThreadId: "main",
  color: "green",
  shape: "ball",
};

const run = (id: string, ordinal: number, status: string, over: Partial<Run> = {}): Run =>
  ({
    id,
    ordinal,
    status,
    requestedAt: ago(10),
    startedAt: ago(10),
    completedAt: status === "completed" ? ago(9) : null,
    modelSelection: {},
    userMessageId: `m${ordinal}`,
    ...over,
  }) as Run;
const item = (id: string, runId: string, ordinal: number, type: string, over: Record<string, unknown> = {}): TurnItem =>
  ({
    id,
    threadId: "chat",
    runId,
    ordinal,
    status: "completed",
    title: null,
    type,
    startedAt: ago(10),
    completedAt: ago(9),
    updatedAt: ago(9),
    parentItemId: null,
    ...over,
  }) as TurnItem;
const ask = (runId: string, ordinal: number, text = "Why is the app slow?", over: Record<string, unknown> = {}) =>
  item(`u-${runId}`, runId, ordinal, "user_message", { text, messageId: `m${ordinal}`, attachments: [], ...over });
const said = (runId: string, ordinal: number, text: string, over: Record<string, unknown> = {}) =>
  item(`a-${runId}`, runId, ordinal, "assistant_message", { text, attachments: [], ...over });

// ---- A turn that ended with nothing to read ----

test("a completed turn with no reply text is a silent turn, and carries the message to send again", () => {
  const turn = silentTurn([run("r1", 1, "completed")], [ask("r1", 1)]);
  assert.equal(turn?.runId, "r1");
  assert.deepEqual(turn?.message, { id: "m1", text: "Why is the app slow?", attachments: [] });
});

test("a turn that wrote something is not silent: text, or an attachment, or a quiet (pass)", () => {
  const runs = [run("r1", 1, "completed")];
  assert.equal(silentTurn(runs, [ask("r1", 1), said("r1", 2, "Found it.")]), null);
  assert.equal(silentTurn(runs, [ask("r1", 1), said("r1", 2, "   ")])?.runId, "r1", "blank text is nothing");
  assert.equal(
    silentTurn(runs, [ask("r1", 1), said("r1", 2, "", { attachments: [{ id: "f", name: "report.pdf" }] })]),
    null,
    "a file is a reply",
  );
  assert.equal(silentTurn(runs, [ask("r1", 1), said("r1", 2, "Nothing to do. (pass)")]), null);
});

test("only a turn that completed is silent: running, stopped and failed turns have their own states", () => {
  for (const status of ["running", "waiting", "queued", "interrupted", "failed", "cancelled"])
    assert.equal(silentTurn([run("r1", 1, status)], [ask("r1", 1)]), null, status);
});

test("a turn does not count as silent when an earlier one was, or when a newer one has started", () => {
  const first = [run("r1", 1, "completed"), run("r2", 2, "running")];
  assert.equal(silentTurn(first, [ask("r1", 1), ask("r2", 2)]), null, "the newer run is working");
  const second = [run("r1", 1, "completed"), run("r2", 2, "completed")];
  assert.equal(silentTurn(second, [ask("r1", 1), ask("r2", 2), said("r2", 3, "Here you go.")]), null);
});

test("a turn a routine or another bot started is not the person's to send again", () => {
  const runs = [run("r1", 1, "completed")];
  assert.equal(silentTurn(runs, [ask("r1", 1, "Run the backup", { scheduledTaskId: "task-1" })]), null);
  assert.equal(silentTurn(runs, [ask("r1", 1, "From Dev: hi", { senderThreadId: "other" })]), null);
  assert.equal(silentTurn(runs, [ask("r1", 1, "Check this", { createdBy: "agent" })]), null);
});

test("when the message is not loaded the turn is still silent, without anything to send again", () => {
  const turn = silentTurn([run("r1", 1, "completed")], []);
  assert.equal(turn, null, "no message at all: nothing says whom the silence is to");
  const named = silentTurn([run("r1", 1, "completed")], [ask("r1", 1, "", { text: "", attachments: [] })]);
  assert.equal(named?.message ?? null, null, "an empty message cannot be sent again");
});

test("OAuth renewal: a turn that ended empty while the sign-in was renewed is silent, and repeats the person's message", () => {
  // T3 #40386: the provider renewed its sign-in in the middle of the turn and the turn ended with nothing. The expired
  // sign-in card is not a reply, and it must not be the message Try again sends.
  const items = [
    ask("r1", 1, "Summarise my inbox"),
    item("auth", "r1", 2, "user_input_request", { status: "expired", requestId: "auth-1", text: "Sign in again" }),
  ];
  const turn = silentTurn([run("r1", 1, "completed")], items);
  assert.equal(turn?.runId, "r1");
  assert.equal(turn?.message?.text, "Summarise my inbox");
});

test("a thread created after the page's first read is read from its own turns, with nothing remembered", () => {
  // The page read nothing for this thread, then T3 handed over a completed turn: it is silent from its first reading.
  assert.equal(silentTurn([], []), null, "nothing was there at the first read");
  const late = silentTurn([run("r1", 1, "completed")], [ask("r1", 1, "First message")]);
  assert.equal(late?.message?.text, "First message");
  // A thread opened from a notification arrives as a projection, not as the store's items.
  const projection = {
    runs: [{ id: "r1", ordinal: 1, status: "completed", userMessageId: "pm1" }],
    messages: [{ id: "pm1", role: "user", text: "First message", attachments: [], createdBy: "user", runId: "r1" }],
  };
  const read = readProjection(projection);
  assert.equal(lastPersonMessage(read.runs, read.items)?.message.id, "pm1");
});

test("what Try again repeats is the latest turn's own message, never an older one", () => {
  const runs = [run("r1", 1, "completed"), run("r2", 2, "running", { userMessageId: "m2" })];
  const items = [ask("r1", 1, "First"), ask("r2", 2, "From a routine", { scheduledTaskId: "t" })];
  assert.equal(
    lastPersonMessage(runs, items),
    null,
    "the latest turn is the routine's: nothing of the person's to repeat",
  );
  assert.equal(lastPersonMessage(runs, [ask("r1", 1, "First"), ask("r2", 2, "Second")])?.message.text, "Second");
});

// ---- A retry has one name ----

test("a retry's id is made from the message it repeats, and counts the repeats", () => {
  assert.equal(retryMessageId("m1"), "m1-retry1");
  assert.equal(retryMessageId("m1-retry1"), "m1-retry2", "the retry's own turn, sent again, is the next one");
  assert.equal(retryMessageId("m1"), retryMessageId("m1"), "the same for every ask");
});

// ---- Sending it again, once ----

type Sent = {
  type: string;
  messageId?: string;
  commandId?: string;
  threadId?: string;
  runId?: string;
  text?: string;
  attachments?: unknown[];
};
/** T3 as the tests need it: a thread's runs and turn items, commands kept by their id, a stop that takes a few reads to show. */
type World = {
  runs: Run[];
  items: TurnItem[];
  receipts: Set<string>;
  /** Reads of the projection after a stop before the run shows as stopped. */
  stopAfterReads: number;
  stopping: { runId: string; reads: number } | null;
  /** A message that reaches a run that is still stopping is attached to it, and lost with it (T3's steering). */
  atDispatch: { messageId: string; runStatus: string }[];
  /** The stop is refused because the run already ended by itself. */
  interruptRefused: boolean;
};
let world: World;
let sent: Sent[] = [];
let failNext = false;
const sentMessages = () => sent.filter((command) => command.type === "message.dispatch");
const sentTypes = () => sent.map((command) => command.type);

function resetWorld(runs: Run[] = [], items: TurnItem[] = []) {
  world = {
    runs,
    items,
    receipts: new Set(),
    stopAfterReads: 0,
    stopping: null,
    atDispatch: [],
    interruptRefused: false,
  };
}
function stubT3() {
  sent = [];
  failNext = false;
  resetWorld();
  mod.STOP_WAIT.pollMs = 5;
  mod.STOP_WAIT.timeoutMs = 400;
  const t3 = mod.t3;
  t3.call = async (tag: string) => {
    if (tag !== "orchestration.getThreadProjection") return { sequence: 1 };
    if (world.stopping && (world.stopping.reads += 1) > world.stopAfterReads) {
      const dying = world.runs.find((entry) => entry.id === world.stopping!.runId);
      if (dying?.status === "running") Object.assign(dying, { status: "interrupted", completedAt: ago(0) });
    }
    return JSON.parse(
      JSON.stringify({ thread: { id: "chat" }, runs: world.runs, turnItems: world.items, messages: [] }),
    );
  };
  t3.dispatch = async (command: Sent) => {
    // T3 answers after a beat, so two clicks can overlap.
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (command.type === "run.interrupt") {
      sent.push(command);
      const stopped = world.runs.find((entry) => entry.id === command.runId);
      if (world.interruptRefused && stopped) {
        Object.assign(stopped, { status: "completed", completedAt: ago(0) });
        throw new Error("There is no active run to interrupt");
      }
      world.stopping = { runId: command.runId!, reads: 0 };
      return { sequence: 1 };
    }
    if (failNext && command.type === "message.dispatch") {
      failNext = false;
      throw new Error("T3 timed out");
    }
    if (command.type === "message.dispatch") {
      if (world.receipts.has(command.commandId!)) return { sequence: 1 }; // T3 keeps a command's id
      world.receipts.add(command.commandId!);
      const dying = world.runs.find((entry) => entry.status === "running");
      world.atDispatch.push({ messageId: command.messageId!, runStatus: dying?.status ?? "none" });
      // Steering: a message sent while a run is going joins that run, which a stop is about to end. Otherwise a new run starts.
      const into =
        dying ??
        run(`r${world.runs.length + 1}`, world.runs.length + 1, "running", { userMessageId: command.messageId });
      if (!dying) world.runs.push(into);
      world.items.push(
        ask(into.id, world.items.length + 1, command.text, {
          messageId: command.messageId,
          attachments: command.attachments,
        }),
      );
    }
    sent.push(command);
    return { sequence: 1 };
  };
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
}

const shellOf = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: atlas.projectId,
  title: "Production server",
  status: "idle",
  activityRunStatus: null,
  activeRunId: null,
  latestRunId: "r1",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(1),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  ...over,
});

const realFetch = globalThis.fetch;
let watchdog: Record<string, unknown> = {};
let dismissals: Record<string, string> = {};
let dismissPosts: { id: string; at: string }[] = [];
beforeEach(() => {
  stubT3();
  mod.forgetHandledStuck();
  watchdog = {};
  dismissals = {};
  dismissPosts = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/watchdog") return Response.json(watchdog);
    if (url.startsWith("/api/needs/dismissed")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        dismissPosts.push(body);
        dismissals[body.id] = body.at;
      }
      return Response.json({ dismissed: dismissals });
    }
    return Response.json([]);
  }) as typeof fetch;
  mod.useApp.setState({
    bots: { atlas },
    threads: { chat: shellOf("chat") },
    threadData: {},
    archivedThreads: {},
    rooms: [],
    toast: null,
    offline: false,
  });
  mod.useDismissed.setState({ dismissed: {}, loaded: false });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

// What this page asked for is kept for the life of the page, so every test repeats a message of its own.
let counter = 0;
const fresh = () => `msg${(counter += 1)}`;
/** A chat whose turn r1 ended with nothing, answering message `id`. */
const silentWorld = (id: string, extra: TurnItem[] = []) =>
  resetWorld(
    [run("r1", 1, "completed", { userMessageId: id })],
    [ask("r1", 1, "Why is the app slow?", { messageId: id }), ...extra],
  );
/** A chat whose turn r1 is still going (stuck), answering message `id`. */
const stuckWorld = (id: string) => {
  resetWorld(
    [run("r1", 1, "running", { userMessageId: id })],
    [ask("r1", 1, "Why is the app slow?", { messageId: id })],
  );
  mod.useApp.setState({
    threads: { chat: shellOf("chat", { status: "running", activityRunStatus: "running", activeRunId: "r1" }) },
  });
};

test("a double click sends the message again once, with the retry's own id as its command id", async () => {
  const id = fresh();
  silentWorld(id);
  const both = await Promise.all([
    mod.tryAgain(atlas, "chat", { runId: "r1" }),
    mod.tryAgain(atlas, "chat", { runId: "r1" }),
  ]);
  assert.equal(sentMessages().length, 1, "one message reached T3");
  assert.deepEqual(both, ["sent", "sent"], "the second press joined the first");
  const [command] = sentMessages();
  assert.equal(command?.messageId, `${id}-retry1`);
  assert.equal(command?.commandId, `${id}-retry1`, "T3 keeps a command's id: a repeat of it is the same command");
  assert.equal(command?.text, "Why is the app slow?");
});

test("asking again after it went, from here or from another device, is already done", async () => {
  const id = fresh();
  silentWorld(id);
  assert.equal(await mod.tryAgain(atlas, "chat", { runId: "r1" }), "sent");
  // The next click: this page remembers what it asked, whatever T3 has shown so far.
  assert.equal(await mod.tryAgain(atlas, "chat", { runId: "r1" }), "moved", "the chat is on the retry's run now");
  assert.equal(sentMessages().length, 1);
});

test("a send that failed can be asked for again, and goes once", async () => {
  const id = fresh();
  silentWorld(id);
  failNext = true;
  await assert.rejects(() => mod.tryAgain(atlas, "chat", { runId: "r1" }), /timed out/);
  assert.equal(sentMessages().length, 0);
  assert.equal(await mod.tryAgain(atlas, "chat", { runId: "r1" }), "sent");
  assert.equal(sentMessages().length, 1);
});

test("a retry carries the original message's attachments by their ids", async () => {
  const id = fresh();
  const file = { type: "file" as const, id: "att-1", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 9 };
  resetWorld(
    [run("r1", 1, "completed", { userMessageId: id })],
    [ask("r1", 1, "Look at this", { messageId: id, attachments: [file] })],
  );
  await mod.tryAgain(atlas, "chat", { runId: "r1" });
  assert.deepEqual(sentMessages()[0]?.attachments, [file]);
});

test("a second Try again works when the first retry landed in a run that died", async () => {
  // m1 ended empty, Try again sent m1-retry1, and that run died with nothing too: the next press sends m1-retry2.
  const id = fresh();
  resetWorld(
    [run("r1", 1, "completed", { userMessageId: id }), run("r2", 2, "completed", { userMessageId: `${id}-retry1` })],
    [
      ask("r1", 1, "Why is the app slow?", { messageId: id }),
      ask("r2", 2, "Why is the app slow?", { messageId: `${id}-retry1` }),
    ],
  );
  assert.equal(await mod.tryAgain(atlas, "chat", { runId: "r2" }), "sent");
  assert.equal(sentMessages()[0]?.messageId, `${id}-retry2`);
});

test("once the retry is going, answered or has worked, asking about the old run moves nothing", () => {
  const id = fresh();
  const items = [ask("r1", 1, "Q", { messageId: id }), ask("r2", 2, "Q", { messageId: `${id}-retry1` })];
  const first = run("r1", 1, "completed", { userMessageId: id });
  for (const [runs, more] of [
    [[first, run("r2", 2, "running")], []],
    [[first, run("r2", 2, "completed")], [said("r2", 3, "Here you go.")]],
    [[first, run("r2", 2, "completed")], [item("tool", "r2", 3, "command_execution", { title: "Ran a command" })]],
  ] as const)
    assert.equal(planTryAgain({ runs: [...runs], items: [...items, ...more], runId: "r1", stop: false }).kind, "moved");
});

test("a retry swallowed by the run it joined can be tried again, as the next retry", () => {
  // m1-retry1 was sent while r1 was dying: T3 attached it to r1, which ended without answering anything.
  const items = [ask("r1", 1, "Q", { messageId: "m1" }), ask("r1", 2, "Q", { messageId: "m1-retry1" })];
  const plan = planTryAgain({ runs: [run("r1", 1, "interrupted")], items, runId: "r1", stop: false });
  assert.equal(plan.kind, "send");
  if (plan.kind === "send") assert.equal(plan.id, "m1-retry2");
});

// ---- The conversation says it ----

const silentChat = (messageId = "m1") =>
  h(mod.EmptyReplyNotice, {
    bot: atlas,
    threadId: "chat",
    runs: [run("r1", 1, "completed")],
    items: [ask("r1", 1, "Why is the app slow?", { messageId })],
  });

test("a chat whose turn ended with nothing says '<Bot> finished without replying' and offers Try again", async () => {
  await env.mount(silentChat());
  const notice = document.querySelector('section[aria-label="Atlas finished without replying"]');
  assert.ok(notice, "the system message");
  assert.match(notice.textContent!, /Atlas finished without replying/);
  assert.ok(env.buttonNamed("Try again", notice), "with Try again");
  assert.equal(document.querySelector('[role="status"]')?.contains(notice), true, "announced to a screen reader");
  assert.equal(
    notice.querySelector("[data-avatar-state]")?.getAttribute("data-avatar-state"),
    "confused",
    "the bot's face is puzzled, not cheering",
  );
});

test("a turn that did reply shows no such message", async () => {
  await env.mount(
    h(mod.EmptyReplyNotice, {
      bot: atlas,
      threadId: "chat",
      runs: [run("r1", 1, "completed")],
      items: [ask("r1", 1), said("r1", 2, "Found it.")],
    }),
  );
  assert.equal(document.querySelectorAll("section").length, 0);
});

test("Try again in the chat sends the message once, however often it is pressed, and says it was sent", async () => {
  const id = fresh();
  silentWorld(id);
  await env.mount(silentChat(id));
  const button = env.buttonNamed("Try again")!;
  await env.mod.act(async () => {
    button.click();
    button.click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  assert.equal(sentMessages().length, 1);
  assert.equal(sentMessages()[0]?.messageId, `${id}-retry1`);
  assert.ok(env.buttonNamed("Sent again"), "the button says so");
  assert.ok((env.buttonNamed("Sent again") as HTMLButtonElement).disabled);
});

// ---- A stuck run is something that needs you ----

const working = (id: string, title: string) => ({
  id,
  title,
  bot: atlas,
  inApp: true,
  group: "working",
  status: "Working",
  at: ago(95),
});
const stuckRow = working("chat", "Production server") as unknown as WorkRow;
const SINCE = ago(180);
const stuckSignal = { chat: { signal: "quiet", detail: "No progress for over an hour", runId: "r1", since: SINCE } };

test("the watchdog's stuck run becomes a Needs you item with the detail, and a card waiting for you does not", () => {
  const stuck = { chat: { signal: "quiet" as const, detail: "No progress for over an hour" } };
  const items = needsItems([stuckRow], NOW, {}, stuck);
  assert.deepEqual(
    items.map((entry) => [entry.id, entry.kind, entry.detail]),
    [["chat", "stuck", "No progress for over an hour"]],
  );
  assert.equal(needsCounts(items).stuck, 1);
  assert.equal(needsCounts(items).all, 1, "it counts where every badge counts");
  assert.deepEqual(needsItems([stuckRow], NOW, {}, {}), [], "not flagged: not there");
  assert.deepEqual(needsItems([stuckRow], NOW, {}, { chat: { signal: "card", detail: "Waiting a long time" } }), []);
  assert.deepEqual(
    needsItems([{ ...stuckRow, group: "done", status: "Completed" }] as never, NOW, {}, stuck),
    [],
    "it ended",
  );
  for (const signal of ["looping", "failing"] as const)
    assert.equal(needsItems([stuckRow], NOW, {}, { chat: { signal, detail: "x" } })[0]?.kind, "stuck", signal);
});

async function mountNeeds(list: unknown[] = [stuckRow]) {
  watchdog = stuckSignal;
  await env.mount(h(mod.WorkRows.Provider, { value: list }, h(mod.NeedsYouPage, { narrow: false, onBack: () => {} })));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}
const pane = () => document.querySelector('section[aria-label="Selected request"]')!;

test("a stuck run shows in Needs you in amber with the bot's stuck face, Try again, Stop and Open", async () => {
  stuckWorld(fresh());
  await mountNeeds();
  const option = document.getElementById("needs-chat");
  assert.ok(option, "the item is in the list");
  assert.equal(option.getAttribute("data-kind"), "stuck");
  assert.match(option.textContent!, /May be stuck/);
  assert.match(pane().textContent!, /No progress for over an hour/, "what the watchdog saw is in its card");
  assert.equal(
    option.querySelector("[data-avatar-state]")?.getAttribute("data-avatar-state"),
    "confused",
    "the face is in a stuck mood",
  );
  assert.match(document.querySelector("header")!.textContent!, /1 thing is waiting on you/);
  assert.match(pane().textContent!, /Atlas may be stuck/);
  assert.ok(env.buttonNamed("Try again", pane()), "Try again");
  assert.ok(env.buttonNamed("Stop", pane()), "Stop");
  assert.ok(env.buttonNamed(/^Open/, pane()), "Open");
  assert.ok(env.buttonNamed(/^Dismiss/, pane()), "and Dismiss, like a failure");
  assert.deepEqual(
    [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((tab) => tab.textContent),
    ["All1", "Approvals0", "Questions0", "Failed0", "Stuck1"],
  );
});

test("the Stuck filter only appears while something is stuck", async () => {
  await mountNeeds([]);
  assert.ok(![...document.querySelectorAll('[role="tab"]')].some((tab) => /Stuck/.test(tab.textContent!)));
});

test("Stop interrupts the stuck run, and that run only", async () => {
  stuckWorld(fresh());
  await mountNeeds();
  await env.mod.act(async () => {
    passTime(1_000); // the card has been on screen a moment
    env.buttonNamed("Stop", pane())!.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  assert.deepEqual(
    sent.map((command) => [command.type, command.runId]),
    [["run.interrupt", "r1"]],
  );
  assert.equal(document.getElementById("needs-chat"), null, "and the item leaves the list at once");
});

test("Try again on a stuck run stops it, waits for it to end, then sends the person's message once, even on a double click", async () => {
  const stuckId = fresh();
  stuckWorld(stuckId);
  world.stopAfterReads = 3; // the run takes a few looks to show as stopped
  await mountNeeds();
  const button = env.buttonNamed("Try again", pane())!;
  passTime(1_000); // the card has been on screen a moment
  await env.mod.act(async () => {
    button.click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  assert.deepEqual(sentTypes(), ["run.interrupt", "message.dispatch"], "stopped first, then sent");
  assert.equal(sentMessages().length, 1);
  assert.equal(sentMessages()[0]?.messageId, `${stuckId}-retry1`);
  assert.equal(sentMessages()[0]?.text, "Why is the app slow?");
  assert.deepEqual(
    world.atDispatch,
    [{ messageId: `${stuckId}-retry1`, runStatus: "none" }],
    "no run was going when it was sent",
  );
  assert.equal(world.runs.length, 2, "it started a run of its own instead of joining the dying one");
  assert.equal(world.runs[0]?.status, "interrupted");
});

test("a retry is never sent into a run that is still stopping: a stop that does not show in time sends nothing", async () => {
  stuckWorld(fresh());
  world.stopAfterReads = 10_000; // it never shows as stopped
  mod.STOP_WAIT.timeoutMs = 60;
  await assert.rejects(() => mod.tryAgain(atlas, "chat", { stop: true, runId: "r1" }), /didn't stop/);
  assert.deepEqual(sentTypes(), ["run.interrupt"], "the message was not sent to be swallowed by the dying run");
});

test("a stale Stuck item clicked after a retry started changes nothing: the retry's run is not killed", async () => {
  // Device A pressed Try again: r1 was stopped and the retry runs as r2. The gateway's scan is up to 80 s behind, so device B
  // still shows "may be stuck" for r1. Pressing Try again or Stop there must not touch r2, and must not send a second message.
  const id = fresh();
  stuckWorld(id);
  assert.equal(await mod.tryAgain(atlas, "chat", { stop: true, runId: "r1" }), "sent");
  assert.equal(world.runs[1]?.id, "r2");
  mod.useApp.setState({
    threads: {
      chat: shellOf("chat", { status: "running", activityRunStatus: "running", activeRunId: "r2", latestRunId: "r2" }),
    },
  });
  sent.length = 0;
  // Another device: nothing remembers what device A asked.
  assert.equal(await mod.tryAgain(atlas, "chat", { stop: true, runId: "r1" }), "moved");
  assert.equal(await mod.stopRun("chat", "r1"), "moved");
  assert.deepEqual(sent, [], "no interrupt and no message");
  assert.equal(world.runs[1]?.status, "running", "the retry's run is alive");
  assert.equal(
    world.items.filter((entry) => entry.type === "user_message").length,
    2,
    "one retry in the chat, not two",
  );
});

test("a notice about a run that is already over is not shown at all", async () => {
  watchdog = stuckSignal; // device B still believes r1 is stuck
  resetWorld(
    [run("r1", 1, "interrupted"), run("r2", 2, "running")],
    [ask("r1", 1, "Why?", { messageId: "a" }), ask("r2", 2, "Why?", { messageId: "a-retry1" })],
  );
  mod.useApp.setState({
    threads: { chat: shellOf("chat", { status: "running", activityRunStatus: "running", activeRunId: "r2" }) },
  });
  await mountNeeds();
  // The page already knows r2 is going, so the old notice is not even shown.
  assert.equal(document.getElementById("needs-chat"), null, "a notice about a run that is over is history");
});

test("a run that finished between the click and the stop is not an error, and nothing is sent twice", async () => {
  const id = fresh();
  stuckWorld(id);
  world.interruptRefused = true; // by the time the stop arrives, the run has completed (with its answer)
  world.items.push(said("r1", 5, "Found it."));
  assert.equal(await mod.tryAgain(atlas, "chat", { stop: true, runId: "r1" }), "finished");
  assert.deepEqual(sentTypes(), ["run.interrupt"], "no message");
  stuckWorld(fresh());
  world.interruptRefused = true;
  assert.equal(await mod.stopRun("chat", "r1"), "finished");
});

test("the stuck item leaves the list as soon as a retry went through, not a scan later", async () => {
  const id = fresh();
  stuckWorld(id);
  await mountNeeds();
  assert.ok(document.getElementById("needs-chat"), "it is there");
  passTime(1_000); // the card has been on screen a moment
  await env.mod.act(async () => {
    env.buttonNamed("Try again", pane())!.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  assert.equal(document.getElementById("needs-chat"), null, "gone at once");
  // The gateway still reports the old run for a while: the next poll does not bring it back.
  await env.mod.act(async () => {
    document.dispatchEvent(new env.window.Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  assert.equal(document.getElementById("needs-chat"), null, "still gone");
});

test("Dismiss on a stuck item goes to the gateway for that run, and a new stuck run of the chat comes back", async () => {
  stuckWorld(fresh());
  await mountNeeds();
  assert.ok(env.buttonNamed("Dismiss", pane()), "a stuck item can be dismissed");
  await env.click(env.buttonNamed("Dismiss", pane()));
  await settle(60);
  assert.deepEqual(
    dismissPosts,
    [{ id: "stuck:chat", at: SINCE }],
    "filed under the thread's stuck key, for that run's start",
  );
  assert.equal(document.getElementById("needs-chat"), null, "it left the list");
  // The same stuck run is dismissed, a later stuck run of the same chat is not.
  const stuck = { chat: { signal: "quiet" as const, detail: "x", runId: "r9", since: SINCE } };
  assert.equal(needsItems([stuckRow], NOW, dismissals, stuck).length, 0);
  assert.equal(
    needsItems([stuckRow], NOW, dismissals, { chat: { ...stuck.chat, runId: "r10", since: ago(5) } }).length,
    1,
  );
});

test("the in-chat stuck card has Try again and Stop, and its Dismiss is the same dismissal Needs you reads", async () => {
  stuckWorld(fresh());
  watchdog = stuckSignal;
  await env.mount(h(mod.StuckNotice, { bot: atlas, threadId: "chat", active: true, currentThreadId: "chat" }));
  await settle(60);
  const card = document.querySelector('section[aria-label="Atlas may be stuck"]')!;
  assert.ok(card, "the card");
  for (const label of ["Try again", "Stop", "Dismiss"]) assert.ok(env.buttonNamed(label, card), label);
  await env.click(env.buttonNamed("Dismiss", card));
  await settle(60);
  assert.deepEqual(dismissPosts, [{ id: "stuck:chat", at: SINCE }]);
  assert.equal(
    document.querySelector('section[aria-label="Atlas may be stuck"]'),
    null,
    "dismissed on the gateway's list",
  );
  assert.equal(needsItems([stuckRow], NOW, dismissals, parseStuck(stuckSignal)).length, 0, "Needs you agrees");
});

test("a notice about a run that is over is dropped from what the screens read, once the thread is on another run", () => {
  const map = parseStuck({
    a: { signal: "quiet", detail: "x", runId: "r1" },
    b: { signal: "quiet", detail: "x", runId: "r1" },
    c: { signal: "quiet", detail: "x" },
  });
  const live = liveStuck(map, { a: { activeRunId: "r2" }, b: { activeRunId: "r1" }, c: { activeRunId: null } });
  assert.deepEqual(Object.keys(live), ["b"], "a: another run now; c: not going at all");
  assert.deepEqual(
    Object.keys(liveStuck(map, {})).toSorted(),
    ["a", "b", "c"],
    "threads this page does not know are left alone",
  );
});

test("a turn that worked but wrote nothing is not 'finished without replying', and is not offered again", async () => {
  const runs = [run("r1", 1, "completed")];
  for (const type of ["command_execution", "file_change", "dynamic_tool", "web_search", "subagent"])
    assert.equal(silentTurn(runs, [ask("r1", 1), item("t", "r1", 2, type)]), null, type);
  await env.mount(
    h(mod.EmptyReplyNotice, {
      bot: atlas,
      threadId: "chat",
      runs,
      items: [ask("r1", 1), item("t", "r1", 2, "file_change", { title: "Edited report.md" })],
    }),
  );
  assert.equal(document.querySelectorAll("section").length, 0, "no notice, no Try again");
});

test("what Try again repeats after the person steered a run is the latest message they sent in it", () => {
  const runs = [run("r1", 1, "running")];
  const items = [
    ask("r1", 1, "First", { messageId: "m1" }),
    ask("r1", 3, "Actually, the second thing", { messageId: "m3" }),
  ];
  const plan = planTryAgain({ runs, items, runId: "r1", stop: true });
  assert.equal(plan.kind, "send");
  if (plan.kind === "send")
    assert.deepEqual([plan.message.text, plan.id, plan.stopRunId], ["Actually, the second thing", "m3-retry1", "r1"]);
});

test("a press is planned from the thread as it is: moved on, finished, nothing to repeat", () => {
  const items = [ask("r1", 1, "Q", { messageId: "q" })];
  assert.equal(
    planTryAgain({ runs: [run("r1", 1, "completed"), run("r2", 2, "running")], items, runId: "r1", stop: true }).kind,
    "moved",
  );
  assert.equal(planTryAgain({ runs: [run("r1", 1, "completed")], items, runId: "r1", stop: true }).kind, "finished");
  assert.equal(
    planTryAgain({
      runs: [run("r1", 1, "running")],
      items: [ask("r1", 1, "From a routine", { scheduledTaskId: "t" })],
      runId: "r1",
      stop: true,
    }).kind,
    "nothing",
  );
  assert.equal(
    planTryAgain({ runs: [run("r1", 1, "running")], items, runId: "r1", stop: true, resend: false }).kind,
    "stop",
  );
});

// ---- The bot's face is puzzled while its run may be stuck ----

const faceState = () => document.querySelector("[data-avatar-state]")?.getAttribute("data-avatar-state");
const faceBadge = () => document.querySelector(".kin-face-badge")?.getAttribute("data-kind") ?? null;
const settle = (ms = 60) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

test("a working face whose thread the watchdog flagged is puzzled and wears the stuck chip; a calm one does not", async () => {
  watchdog = stuckSignal;
  stuckWorld(fresh());
  await env.mount(h(mod.StatusFace, { bot: atlas, status: "working", threadId: "chat", size: 40 }));
  await settle();
  assert.equal(faceState(), "confused");
  assert.equal(faceBadge(), "stuck");
  assert.equal(document.querySelector(".kin-face-badge")?.getAttribute("aria-label"), "May be stuck");
  await env.unmount();
  await env.mount(h(mod.StatusFace, { bot: atlas, status: "working", threadId: "other-chat", size: 40 }));
  await settle();
  assert.equal(faceState(), "working", "another thread's flag is not this face's");
  await env.unmount();
  // A notice the gateway has not yet cleared never puzzles a face whose run already ended.
  await env.mount(h(mod.StatusFace, { bot: atlas, status: "idle", threadId: "chat", size: 40 }));
  await settle();
  assert.equal(faceState(), "idle");
});

test("the bot's own row in the sidebar is puzzled when one of its chats is stuck, and says so", async () => {
  const shells = { chat: shellOf("chat", { status: "running", activityRunStatus: "running", activeRunId: "r1" }) };
  const { rosterLine, rosterOf, rosterState } = mod.sidebar;
  const flagged = rosterOf(atlas as never, shells as never, null, NOW, undefined, stuckSignal as never);
  assert.equal(flagged.stuck, true);
  assert.equal(rosterState(flagged), "working", "it is still working, as far as anything else is concerned");
  assert.deepEqual(rosterLine(flagged), { text: "May be stuck", tone: "waiting" });
  const calm = rosterOf(atlas as never, shells as never, null, NOW);
  assert.equal(calm.stuck, undefined);
  assert.equal(rosterLine(calm).text, "Working on Production server");
  await env.mount(h(mod.RosterFace, { bot: atlas, roster: flagged, size: 40 }));
  assert.equal(faceState(), "confused");
  assert.equal(faceBadge(), "stuck");
});

const live = (over: Partial<ChatLive> = {}): ChatLive => ({
  kind: "working",
  unread: false,
  line: "Working…",
  ...over,
});

test("the chat list's bot face and line follow a stuck chat, here or in another chat", () => {
  const { botFace, botLine } = mod.chatStatus;
  assert.equal(botFace({ a: live(), b: live({ stuck: true }) }), "stuck");
  assert.equal(botFace({ a: live() }), "working");
  assert.equal(botFace({ a: live({ kind: null }) }), "idle");
  assert.deepEqual(botLine({ a: live({ stuck: true }) }, "a"), { text: "May be stuck here", tone: "waiting" });
  assert.deepEqual(botLine({ a: live({ stuck: true }), b: live({ kind: null }) }, "b"), {
    text: "Stuck in another chat",
    tone: "waiting",
  });
});
