// fork: never fail silently (#57), the gateway's half: a push when a bot fails, finishes with nothing to read, or looks stuck,
// off-screen, by the rules of #98 (a failure is never dropped as "seen"; when in doubt, send). Driven through the real
// notifier and the real push store, with T3's shell stream played by the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPushNotifier, type PushPreview } from "./push.mts";
import { latestPreview } from "./thread-meta.mts";
import {
  createStuckReporter,
  finishedWithoutReply,
  justEnded,
  stuckChanges,
  stuckQuietMs,
  failureOver,
  backToWork,
  failedBody,
  silentBody,
} from "./fork-never-silent.mts";
import type { WatchdogSignal } from "./watchdog.mts";

const NOW = "2026-11-10T10:00:00.000Z";
const bot = {
  slug: "alpha",
  name: "Alpha",
  projectId: "project",
  mainThreadId: "main",
  notifications: true,
  hidden: false,
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const until = async (done: () => boolean, tries = 200) => {
  for (let count = 0; count < tries && !done(); count += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

const thread = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId: "project",
  status,
  activityRunStatus: status,
  pendingRuntimeRequest: null,
  lineage: { rootThreadId: id, parentThreadId: null },
  updatedAt: NOW,
  ...extra,
});

async function rig(
  options: { preview?: (id: string, stamp: string | null) => Promise<PushPreview | null>; bots?: object[] } = {},
) {
  let handler: ((event: unknown) => void) | undefined;
  const sent: any[] = [];
  const notifier = createPushNotifier({
    connect: async () =>
      ({
        stream: (_tag: string, _payload: unknown, onItem: (event: unknown) => void) => {
          handler = onItem;
          return { done: new Promise<void>(() => {}), cancel() {} };
        },
      }) as any,
    bots: async () => (options.bots ?? [bot]) as any,
    send: async (payload) => {
      sent.push(payload);
    },
    preview: options.preview,
    retryMs: 60_000,
    log: () => {},
    now: () => new Date(NOW),
  });
  void notifier.start();
  await settle();
  const send = (event: unknown) => handler?.(event);
  const snapshot = (threads: unknown[] = []) => send({ kind: "snapshot", snapshot: { threads } });
  const update = (value: unknown) => send({ kind: "thread.updated", thread: value });
  /** A thread that was running when T3 handed over its roster, then ended: what the page and the gateway watched all along. */
  const run = async (id: string, end: string, extra: Record<string, unknown> = {}) => {
    sent.length = 0;
    update(thread(id, "running", extra));
    update(thread(id, end, extra));
    // A push is built across a few awaits (the owner, the preview, the bot's picture): wait for it, or for nothing.
    await until(() => sent.length > 0, 30);
    await new Promise((resolve) => setTimeout(resolve, 15));
    // What this run said; closing the notice of the run before it (a "resolved") is its own test's business.
    return sent.filter((push) => push.kind !== "resolved");
  };
  return { notifier, sent, snapshot, update, run };
}
const chat = { tags: ["kinbot:chat"] };
/** What a turn of the person's own that wrote nothing looks like in the preview (the evidence of "finished without replying"). */
const PERSON = { fromPerson: true, worked: false };

test("a bot's chat that fails pushes it, kept like a failure, with a way back to the chat", async () => {
  const { notifier, snapshot, run } = await rig();
  snapshot();
  const [push, ...rest] = await run("chat-1", "failed", chat);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [push.title, push.body, push.kind, push.tag, push.url, push.thread, push.bot],
    ["Alpha", failedBody(), "failed", "failed:alpha:chat-1", "/?bot=alpha&thread=chat-1", "chat-1", "alpha"],
  );
  // The main conversation too: its presence key is the bot's own view.
  const [main] = await run("main", "failed");
  assert.deepEqual(
    [main.kind, main.tag, main.url, main.thread],
    ["failed", "failed:alpha:main", "/?bot=alpha&thread=main", undefined],
  );
  notifier.stop();
});

test("a failure that is not a bot's own chat stays quiet: a user's thread, a subagent, a side chat, a muted bot", async () => {
  const { notifier, snapshot, run } = await rig();
  snapshot();
  assert.deepEqual(await run("user-thread", "failed"), [], "not a chat of Kinbot's");
  const child = { lineage: { rootThreadId: "main", parentThreadId: "main", relationshipToParent: "subagent" } };
  assert.deepEqual(await run("subagent", "failed", child), []);
  assert.deepEqual(
    await run("side", "failed", { lineage: { rootThreadId: "main", parentThreadId: "main", sideChat: true } }),
    [],
  );
  notifier.stop();
  const muted = await rig({ bots: [{ ...bot, notifications: false }] });
  muted.snapshot();
  assert.deepEqual(await muted.run("main", "failed"), []);
  muted.notifier.stop();
});

test("a completion with nothing to read is a failure notice, not 'Finished'; with a reply, or no evidence, it stays plain", async () => {
  let newest: PushPreview | null = null;
  const { notifier, snapshot, run } = await rig({ preview: async () => newest });
  snapshot();
  const extra = { ...chat, latestRunStartedAt: "2026-11-10T09:59:00.000Z" };
  newest = { role: "user", text: "Summarise my inbox", at: "2026-11-10T09:59:10.000Z", turn: PERSON };
  const [silent] = await run("chat-1", "completed", extra);
  assert.deepEqual(
    [silent.body, silent.kind, silent.tag, silent.url],
    [silentBody(), "failed", "failed:alpha:chat-1", "/?bot=alpha&thread=chat-1"],
  );
  newest = { role: "assistant", text: "Done: 3 unread.", at: "2026-11-10T09:59:30.000Z", turn: PERSON };
  const [spoke] = await run("chat-1", "completed", extra);
  assert.deepEqual([spoke.body, spoke.kind], ["Done: 3 unread.", "finished"]);
  newest = null;
  const [unknown] = await run("chat-1", "completed", extra);
  assert.deepEqual(
    [unknown.body, unknown.kind],
    ["Finished", "finished"],
    "no evidence: the doubt is not turned into a claim",
  );
  notifier.stop();
});

test("OAuth renewal: a turn that waited on the sign-in and then ended empty is told, and the wait is closed first", async () => {
  // T3 #40386: the provider asks to sign in again in the middle of a turn, the person (or the renewal) answers, and the
  // turn ends with nothing. The push says so; it does not say "Finished" and it does not leave the sign-in notice open.
  const newest: PushPreview = {
    role: "user",
    text: "Summarise my inbox",
    at: "2026-11-10T09:59:10.000Z",
    turn: PERSON,
  };
  const { notifier, sent, snapshot, update } = await rig({ preview: async () => newest });
  const extra = { ...chat, latestRunStartedAt: "2026-11-10T09:59:00.000Z" };
  snapshot();
  update(thread("chat-1", "running", extra));
  update(thread("chat-1", "waiting", { ...extra, pendingRuntimeRequest: { id: "auth-1", kind: "auth_refresh" } }));
  update(thread("chat-1", "running", extra));
  update(thread("chat-1", "completed", extra));
  await until(() => sent.length >= 3);
  assert.deepEqual(
    sent.map((push) => [push.kind, push.tag]),
    [
      ["waiting", "waiting:alpha:chat-1"],
      ["resolved", "waiting:alpha:chat-1"],
      ["failed", "failed:alpha:chat-1"],
    ],
  );
  assert.equal(sent[2].body, silentBody());
  notifier.stop();
});

test("a thread created after the roster was read is not missed when it first shows up already ended", async () => {
  const { notifier, sent, snapshot, update } = await rig();
  // Before the roster: there is no telling a new thread from an old one.
  update(thread("early", "failed", chat));
  await settle();
  assert.equal(sent.length, 0, "nothing before the roster");
  snapshot([thread("old", "completed", chat)]);
  // The roster's own thread, ended long ago and touched again (a rename): not news.
  update(
    thread("old", "completed", {
      ...chat,
      updatedAt: "2026-11-10T08:00:00.000Z",
      latestRunCompletedAt: "2026-11-10T08:00:00.000Z",
    }),
  );
  await settle();
  assert.equal(sent.length, 0);
  // A new thread that first shows up failed, just now: no "running" came before it, and it is still told.
  update(thread("new-chat", "failed", { ...chat, latestRunCompletedAt: "2026-11-10T09:59:50.000Z" }));
  await until(() => sent.length === 1);
  assert.deepEqual([sent[0].kind, sent[0].tag], ["failed", "failed:alpha:new-chat"]);
  // The same for one that finished.
  update(thread("new-main-ish", "completed", { ...chat, latestRunCompletedAt: "2026-11-10T09:59:55.000Z" }));
  await until(() => sent.length === 2);
  assert.equal(sent[1].kind, "finished");
  // A thread first seen long after its run ended, such as one omitted from the roster, is not told.
  update(
    thread("long-ago", "failed", {
      ...chat,
      updatedAt: "2026-11-10T08:00:00.000Z",
      latestRunCompletedAt: "2026-11-10T08:00:00.000Z",
    }),
  );
  await settle();
  assert.equal(sent.length, 2);
  notifier.stop();
});

test("a reconnect starts a new roster: until it arrives a first sight says nothing", async () => {
  const { notifier, sent, snapshot, update } = await rig();
  snapshot([]);
  update(thread("a", "failed", { ...chat, latestRunCompletedAt: "2026-11-10T09:59:55.000Z" }));
  await until(() => sent.length === 1);
  assert.equal(sent.length, 1);
  notifier.stop();
});

test("a stuck run pushes once, as a failure that is never dropped as seen, and closes when it clears", async () => {
  const { notifier, sent } = await rig();
  const shell = thread("chat-1", "running", chat);
  const signal: WatchdogSignal = { signal: "quiet", detail: "No progress for over an hour" };
  await notifier.stuck(shell as never, signal);
  assert.deepEqual(
    sent.map((push) => [push.title, push.body, push.kind, push.tag, push.url, push.thread]),
    [
      [
        "Alpha",
        "May be stuck. No progress for over an hour.",
        "failed",
        "stuck:alpha:chat-1",
        "/?bot=alpha&thread=chat-1",
        "chat-1",
      ],
    ],
  );
  await notifier.stuck(shell as never, null);
  assert.deepEqual([sent[1].kind, sent[1].tag], ["resolved", "stuck:alpha:chat-1"]);
  assert.equal(
    sent[1].body,
    backToWork(),
    "an older worker that shows it says the run is back, not that something was answered",
  );
  notifier.stop();
});

test("a muted bot's stuck run is quiet, but a notice it already sent can still be closed", async () => {
  const { notifier, sent } = await rig({ bots: [{ ...bot, notifications: false }] });
  const shell = thread("main", "running");
  await notifier.stuck(shell as never, { signal: "looping", detail: "Repeated tool calls have the same result" });
  assert.equal(sent.length, 0);
  await notifier.stuck(shell as never, null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "resolved");
  notifier.stop();
});

test("the same stuck notice is said once, a changed reason again, and a clear closes it; a blip changes nothing", () => {
  const quiet: WatchdogSignal = { signal: "quiet", detail: "No progress for over an hour" };
  const looping: WatchdogSignal = { signal: "looping", detail: "Repeated tool calls have the same result" };
  const card: WatchdogSignal = { signal: "card", detail: "Waiting for an answer for over 2 hours" };
  let known = new Map<string, string>();
  let step = stuckChanges(
    known,
    new Map([
      ["a", quiet],
      ["b", card],
    ]),
  );
  assert.deepEqual(
    step.fresh.map(([id]) => id),
    ["a"],
    "a card waiting for you is a reminder, not stuck",
  );
  known = step.known;
  step = stuckChanges(known, new Map([["a", quiet]]));
  assert.deepEqual([step.fresh.length, step.cleared.length], [0, 0], "said once");
  step = stuckChanges(known, new Map([["a", looping]]));
  assert.deepEqual(
    step.fresh.map(([id]) => id),
    ["a"],
    "another reason is news",
  );
  known = step.known;
  step = stuckChanges(known, new Map(), new Set(["a"]));
  assert.deepEqual([step.fresh.length, step.cleared.length], [0, 0], "T3 timed out reading it: nothing is concluded");
  assert.equal(step.known.get("a"), "looping");
  step = stuckChanges(known, new Map());
  assert.deepEqual(step.cleared, ["a"]);
  assert.equal(stuckChanges(step.known, new Map([["a", quiet]])).fresh.length, 1, "stuck again is news again");
});

test("the reporter tells the notifier once per change, and still closes a notice for a thread that left the active list", async () => {
  const calls: [string, string | null][] = [];
  const report = createStuckReporter<{ id: string }>({
    stuck: async (shell, signal) => void calls.push([shell.id, signal?.signal ?? null]),
  });
  const quiet: WatchdogSignal = { signal: "quiet", detail: "No progress for over an hour" };
  await report(new Map([["a", quiet]]), new Map([["a", { id: "a" }]]));
  await report(new Map([["a", quiet]]), new Map([["a", { id: "a" }]]));
  await report(new Map(), new Map(), new Set());
  assert.deepEqual(calls, [
    ["a", "quiet"],
    ["a", null],
  ]);
  // A thread whose shell is not known yet is told on the first scan that has it.
  calls.length = 0;
  await report(new Map([["b", quiet]]), new Map());
  assert.deepEqual(calls, []);
  await report(new Map([["b", quiet]]), new Map([["b", { id: "b" }]]));
  assert.deepEqual(calls, [["b", "quiet"]]);
});

test("the rules that say a turn was silent, and that a thread has only just ended", () => {
  const run = { latestRunStartedAt: "2026-11-10T09:59:00.000Z" };
  assert.equal(finishedWithoutReply(run, { role: "user", text: "hi", at: null, turn: PERSON }), true);
  assert.equal(
    finishedWithoutReply(run, { role: "assistant", text: "old", at: "2026-11-09T00:00:00.000Z", turn: PERSON }),
    true,
  );
  assert.equal(
    finishedWithoutReply(run, { role: "assistant", text: "new", at: "2026-11-10T09:59:30.000Z", turn: PERSON }),
    false,
  );
  assert.equal(
    finishedWithoutReply(run, { role: "user", text: "hi", at: null }),
    false,
    "no word on who wrote it: no claim",
  );
  assert.equal(
    finishedWithoutReply(run, {
      role: "assistant",
      text: "Messaged Dev: hi",
      at: "2026-11-09T00:00:00.000Z",
      kind: "sent",
      turn: PERSON,
    }),
    false,
  );
  assert.equal(finishedWithoutReply(run, null), false);
  const now = Date.parse(NOW);
  assert.equal(justEnded({ status: "failed", latestRunCompletedAt: NOW }, now), true);
  assert.equal(justEnded({ status: "running", latestRunCompletedAt: NOW }, now), false);
  assert.equal(justEnded({ status: "completed", latestRunCompletedAt: "2026-11-10T09:00:00.000Z" }, now), false);
  assert.equal(justEnded({ status: "completed" }, now), false, "no time, no claim");
  // A thread touched just now (a rename, a pin) but with no end time of its own is not news: nothing is guessed from updatedAt.
  assert.equal(justEnded({ status: "failed", updatedAt: NOW } as never, now), false);
});

test("KINBOT_STUCK_MINUTES sets how long a run may be silent; nonsense keeps the watchdog's hour", () => {
  const hour = 3_600_000;
  assert.equal(stuckQuietMs("15", hour), 15 * 60_000);
  assert.equal(stuckQuietMs(undefined, hour), hour);
  for (const bad of ["", "abc", "0", "-5", "5000", "NaN"]) assert.equal(stuckQuietMs(bad, hour), hour, bad);
});

// ---- Fix round: who wrote the message, what the turn did, how long a notice lives ----

const PREVIEW = { role: "user", text: "Summarise my inbox", at: "2026-11-10T09:59:10.000Z" };
const RUN_STARTED = { ...chat, latestRunStartedAt: "2026-11-10T09:59:00.000Z" };

test("a turn that answered another bot, a room, a routine or an automation is plain 'Finished', never 'without replying'", async () => {
  let turn: PushPreview["turn"] = { fromPerson: false, worked: false };
  const { notifier, snapshot, run } = await rig({ preview: async () => ({ ...PREVIEW, turn }) });
  snapshot();
  // The preview says the turn answered someone else's message (the same rule the page uses, shared/fork-turn.mts).
  const [other] = await run("chat-1", "completed", RUN_STARTED);
  assert.deepEqual([other.body, other.kind], ["Finished", "finished"]);
  turn = { fromPerson: true, worked: false };
  const [person] = await run("chat-1", "completed", RUN_STARTED);
  assert.deepEqual([person.body, person.kind], [silentBody(), "failed"], "the person's own message is");
  notifier.stop();
});

const userMessage = (over: Record<string, unknown> = {}) => ({
  ordinal: 1,
  type: "user_message",
  runId: "r1",
  messageId: "m1",
  text: "Summarise my inbox",
  createdBy: "user",
  creationSource: "web",
  ...over,
});

test("the preview says whose message the newest turn answered: another bot, a room's prompt, a routine, an automation are not the person's", () => {
  const run = { id: "r1", userMessageId: "m1", requestedAt: "2026-11-10T09:59:00.000Z" };
  const turn = (message: Record<string, unknown>, room = false, extra: object[] = []) =>
    latestPreview({ runs: [run], turnItems: [userMessage(message), ...extra] } as never, () => null, room)?.turn;
  assert.deepEqual(turn({}), { fromPerson: true, worked: false });
  assert.equal(turn({ senderThreadId: "other-bot" })?.fromPerson, false, "another bot's message");
  assert.equal(turn({ createdBy: "agent" })?.fromPerson, false, "an agent's");
  assert.equal(turn({ scheduledTaskId: "task-1" })?.fromPerson, false, "a routine's");
  assert.equal(
    turn({ text: "From Monitor: disk is full", creationSource: "server" })?.fromPerson,
    false,
    "an automation's",
  );
  assert.equal(turn({}, true)?.fromPerson, false, "a room's framed prompt");
});

test("a turn that did something besides write is not 'without replying': tools, commands and file changes are work", async () => {
  const run = { id: "r1", userMessageId: "m1", requestedAt: "2026-11-10T09:59:00.000Z" };
  const message = {
    ordinal: 1,
    type: "user_message",
    runId: "r1",
    messageId: "m1",
    text: "Tidy the notes",
    createdBy: "user",
    creationSource: "web",
  };
  const worked = (type: string) =>
    latestPreview({
      runs: [run],
      turnItems: [message, { ordinal: 2, type, runId: "r1", status: "completed" }],
    } as never)?.turn?.worked;
  for (const type of ["command_execution", "file_change", "dynamic_tool", "web_search", "subagent"])
    assert.equal(worked(type), true, type);
  assert.equal(worked("assistant_message"), false);
  // And through the notifier: the preview of a turn that worked is a plain "Finished".
  const {
    notifier,
    snapshot,
    run: finish,
  } = await rig({ preview: async () => ({ ...PREVIEW, turn: { fromPerson: true, worked: true } }) });
  snapshot();
  const [push] = await finish("chat-1", "completed", RUN_STARTED);
  assert.deepEqual([push.body, push.kind], ["Finished", "finished"]);
  notifier.stop();
});

test("a failure notice closes when the chat runs again or is opened on another device; other chats' visits are not news", async () => {
  const { notifier, sent, snapshot, update, run } = await rig();
  snapshot();
  const [failed] = await run("chat-1", "failed", {
    ...chat,
    lastVisitedAt: "2026-11-10T08:00:00.000Z",
    latestRunCompletedAt: "2026-11-10T09:59:50.000Z",
  });
  assert.equal(failed.kind, "failed");
  // Opened on another device after it ended.
  sent.length = 0;
  update(
    thread("chat-1", "failed", {
      ...chat,
      lastVisitedAt: "2026-11-10T09:59:59.000Z",
      latestRunCompletedAt: "2026-11-10T09:59:50.000Z",
    }),
  );
  await until(() => sent.length > 0, 30);
  assert.deepEqual([sent[0]?.kind, sent[0]?.tag], ["resolved", "failed:alpha:chat-1"]);
  // A chat that never failed: a visit says nothing.
  sent.length = 0;
  update(thread("chat-2", "completed", { ...chat, lastVisitedAt: "2026-11-10T07:00:00.000Z" }));
  update(thread("chat-2", "completed", { ...chat, lastVisitedAt: "2026-11-10T09:00:00.000Z" }));
  await settle();
  assert.deepEqual(
    sent.filter((push) => push.kind === "resolved"),
    [],
  );
  // A retry (a new run) closes the notice too.
  await run("chat-3", "failed", chat);
  sent.length = 0;
  update(thread("chat-3", "running", chat));
  await until(() => sent.length > 0, 30);
  assert.deepEqual([sent[0]?.kind, sent[0]?.tag], ["resolved", "failed:alpha:chat-3"]);
  notifier.stop();
  const active = new Set(["running", "waiting"]);
  assert.equal(failureOver({ status: "failed" }, { status: "running" }, active), true);
  assert.equal(failureOver({ status: "failed" }, { status: "failed" }, active), false);
});

const quiet: WatchdogSignal = { signal: "quiet", detail: "No progress for over an hour" };
const looping: WatchdogSignal = { signal: "looping", detail: "Repeated tool calls have the same result" };

test("a gateway that restarts does not tell again about a thread that is still stuck, and still closes it when it clears", async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "stuck-notified-")), "stuck-notified.json");
  const calls: [string, string | null][] = [];
  const pusher = {
    stuck: async (shell: { id: string }, signal: WatchdogSignal | null) =>
      void calls.push([shell.id, signal?.signal ?? null]),
  };
  const shells = new Map([["a", { id: "a" }]]);
  const before = createStuckReporter(pusher, { file });
  await before(new Map([["a", quiet]]), shells);
  assert.deepEqual(calls, [["a", "quiet"]]);
  // The gateway restarts: a new reporter, the same file. Still stuck: nothing is said again.
  const after = createStuckReporter(pusher, { file });
  await after(new Map([["a", quiet]]), shells);
  assert.deepEqual(calls, [["a", "quiet"]], "not told again");
  // It clears after the restart: the notice sent before it is still closed.
  await after(new Map(), shells);
  assert.deepEqual(calls.at(-1), ["a", null]);
  // And a restart in between does not forget that it was closed.
  const third = createStuckReporter(pusher, { file });
  await third(new Map(), shells);
  assert.equal(calls.length, 2);
});

test("a thread that flaps between stuck and fine is told once in half an hour, not every time", async () => {
  let clock = 1_000_000;
  const calls: [string, string | null][] = [];
  const report = createStuckReporter<{ id: string }>(
    { stuck: async (shell, signal) => void calls.push([shell.id, signal?.signal ?? null]) },
    { now: () => clock },
  );
  const shells = new Map([["a", { id: "a" }]]);
  await report(new Map([["a", quiet]]), shells);
  clock += 5 * 60_000;
  await report(new Map(), shells);
  clock += 5 * 60_000;
  await report(new Map([["a", looping]]), shells); // stuck again ten minutes later
  clock += 60_000;
  await report(new Map(), shells);
  assert.deepEqual(
    calls.filter(([, signal]) => signal !== null),
    [["a", "quiet"]],
    "one stuck notice, however it flapped",
  );
  clock += 31 * 60_000;
  await report(new Map([["a", quiet]]), shells);
  assert.equal(calls.filter(([, signal]) => signal !== null).length, 2, "stuck again half an hour later is news again");
});
