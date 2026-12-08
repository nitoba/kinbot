// fork: never fail silently (#57), the web half. A turn that ended with nothing to read says so and offers Try again; a run
// the watchdog says is stuck is a Needs you item with Try again and Stop and a face in a stuck mood; and sending a
// message again is idempotent: a double click, a reconnect or a failed send never make two. Driven the way a person
// does it, on the real store with T3 answered by the test. No assertion compares a DOM element itself (a failing one
// once used 12 GB); they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";
import { needsCounts, needsItems } from "../src/lib/fork/needsYou.ts";
import type { ChatLive } from "../src/lib/fork/chatStatus.ts";
import {
  lastPersonMessage,
  lastPersonMessageOfProjection,
  retryMessageId,
  silentTurn,
} from "../src/lib/fork/silentTurn.ts";
import type { Run, TurnItem } from "../src/lib/types.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

type Mod = {
  NeedsYouPage: unknown;
  EmptyReplyNotice: unknown;
  StatusFace: unknown;
  RosterFace: unknown;
  sidebar: typeof import("../src/lib/fork/sidebar.ts");
  chatStatus: typeof import("../src/lib/fork/chatStatus.ts");
  WorkRows: { Provider: unknown };
  useApp: {
    setState: (patch: object) => void;
    getState: () => { threadData: Record<string, { items: Record<string, unknown> }> };
  };
  useDismissed: { setState: (patch: object) => void };
  retryTurn: (
    bot: { slug: string },
    threadId: string,
    message: { id: string; text: string; attachments: unknown[] },
  ) => Promise<string>;
  tryAgain: (bot: { slug: string; name: string }, threadId: string, options?: { stop?: boolean }) => Promise<string>;
  t3: { call: unknown; dispatch: unknown; stream: unknown };
};
const env = await forkEnv<Mod>(
  "never-silent",
  (path) => `export { NeedsYouPage } from ${path("components/fork/NeedsYou.tsx")};
             export { EmptyReplyNotice } from ${path("components/fork/SilentTurn.tsx")};
             export { StatusFace } from ${path("components/fork/StatusFace.tsx")};
             export { RosterFace } from ${path("components/fork/RosterFace.tsx")};
             export * as sidebar from ${path("lib/fork/sidebar.ts")};
             export * as chatStatus from ${path("lib/fork/chatStatus.ts")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useDismissed } from ${path("lib/fork/needsDismissed.ts")};
             export { retryTurn, tryAgain } from ${path("lib/fork/retryTurn.ts")};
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
  assert.equal(lastPersonMessageOfProjection(projection)?.id, "pm1");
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
  text?: string;
  attachments?: unknown[];
};
let sent: Sent[] = [];
let failNext = false;
function stubT3() {
  sent = [];
  failNext = false;
  const t3 = mod.t3;
  t3.call = async () => ({ sequence: 1 });
  t3.dispatch = async (command: Sent) => {
    // T3 answers after a beat, so two clicks can overlap.
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (failNext && command.type === "message.dispatch") {
      failNext = false;
      throw new Error("T3 timed out");
    }
    sent.push(command);
    return { sequence: 1 };
  };
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
}
const sentMessages = () => sent.filter((command) => command.type === "message.dispatch");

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
const dataOf = (runs: Run[], items: TurnItem[]) => ({
  loaded: true,
  runs: Object.fromEntries(runs.map((entry) => [entry.id, entry])),
  items: Object.fromEntries(items.map((entry) => [entry.id, entry])),
  requests: {},
  subagents: {},
});

const realFetch = globalThis.fetch;
let watchdog: Record<string, unknown> = {};
beforeEach(() => {
  stubT3();
  watchdog = {};
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    Response.json(String(input) === "/api/watchdog" ? watchdog : [])) as typeof fetch;
  mod.useApp.setState({
    bots: { atlas },
    threads: { chat: shellOf("chat") },
    threadData: {},
    archivedThreads: {},
    rooms: [],
    toast: null,
    offline: false,
  });
  mod.useDismissed.setState({ dismissed: {}, loaded: true });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

// What this page asked for is kept for the life of the page, so every test repeats a message of its own.
let counter = 0;
const fresh = () => `msg${(counter += 1)}`;
const messageOf = (id: string) => ({ id, text: "Why is the app slow?", attachments: [] });

test("a double click sends the message again once, with the retry's own id as its command id", async () => {
  const id = fresh();
  const message = messageOf(id);
  const both = await Promise.all([mod.retryTurn(atlas, "chat", message), mod.retryTurn(atlas, "chat", message)]);
  assert.equal(sentMessages().length, 1, "one message reached T3");
  assert.deepEqual(both.toSorted(), ["already", "sent"]);
  const [command] = sentMessages();
  assert.equal(command?.messageId, `${id}-retry1`);
  assert.equal(command?.commandId, `${id}-retry1`, "T3 keeps a command's id: a repeat of it is the same command");
  assert.equal(command?.text, "Why is the app slow?");
});

test("asking again after it went, or after the page reconnected, is already done", async () => {
  const message = messageOf(fresh());
  assert.equal(await mod.retryTurn(atlas, "chat", message), "sent");
  assert.equal(await mod.retryTurn(atlas, "chat", message), "already", "the next click");
  // The page reloads and reads the conversation again: the retry is in it, so it is not sent a second time.
  const reloaded = messageOf(fresh());
  mod.useApp.setState({
    threadData: {
      other: dataOf(
        [run("r1", 1, "completed")],
        [ask("r1", 1, "Why is the app slow?", { messageId: `${reloaded.id}-retry1` })],
      ),
    },
  });
  assert.equal(await mod.retryTurn(atlas, "other", reloaded), "already");
  assert.equal(sentMessages().length, 1);
});

test("a send that failed can be asked for again, and goes once", async () => {
  const message = messageOf(fresh());
  failNext = true;
  await assert.rejects(() => mod.retryTurn(atlas, "chat", message), /timed out/);
  assert.equal(sentMessages().length, 0);
  assert.equal(await mod.retryTurn(atlas, "chat", message), "sent");
  assert.equal(sentMessages().length, 1);
});

test("a retry carries the original message's attachments by their ids", async () => {
  const file = { type: "file" as const, id: "att-1", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 9 };
  await mod.retryTurn(atlas, "chat", { id: fresh(), text: "Look at this", attachments: [file] });
  assert.deepEqual(sentMessages()[0]?.attachments, [file]);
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
const stuckSignal = { chat: { signal: "quiet", detail: "No progress for over an hour" } };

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
  await mountNeeds();
  const option = document.getElementById("needs-chat");
  assert.ok(option, "the item is in the list");
  assert.equal(option.getAttribute("data-kind"), "stuck");
  assert.match(option.textContent!, /May be stuck/);
  assert.match(option.textContent!, /No progress for over an hour/);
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
  assert.ok(!env.buttonNamed(/^Dismiss/, pane()), "it leaves when the run does, not by being dismissed");
  assert.deepEqual(
    [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((tab) => tab.textContent),
    ["All1", "Approvals0", "Questions0", "Failed0", "Stuck1"],
  );
});

test("the Stuck filter only appears while something is stuck", async () => {
  await mountNeeds([]);
  assert.ok(![...document.querySelectorAll('[role="tab"]')].some((tab) => /Stuck/.test(tab.textContent!)));
});

test("Stop interrupts the stuck run", async () => {
  mod.useApp.setState({ threads: { chat: shellOf("chat", { status: "running", activeRunId: "r1" }) } });
  await mountNeeds();
  await env.mod.act(async () => {
    env.buttonNamed("Stop", pane())!.click();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  assert.deepEqual(
    sent.map((command) => command.type),
    ["run.interrupt"],
  );
});

test("Try again on a stuck run stops it, then sends the person's message once, even on a double click", async () => {
  const stuckId = fresh();
  mod.useApp.setState({
    threads: { chat: shellOf("chat", { status: "running", activeRunId: "r1" }) },
    threadData: {
      chat: dataOf([run("r1", 1, "running")], [ask("r1", 1, "Why is the app slow?", { messageId: stuckId })]),
    },
  });
  await mountNeeds();
  const button = env.buttonNamed("Try again", pane())!;
  await env.mod.act(async () => {
    button.click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  assert.deepEqual(
    sent.map((command) => command.type),
    ["run.interrupt", "message.dispatch"],
    "stopped first, then sent",
  );
  assert.equal(sentMessages().length, 1);
  assert.equal(sentMessages()[0]?.messageId, `${stuckId}-retry1`);
  assert.equal(sentMessages()[0]?.text, "Why is the app slow?");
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
