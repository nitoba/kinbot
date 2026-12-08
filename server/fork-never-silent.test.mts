// fork: never fail silently (#57), the gateway's half: a push when a bot fails, finishes with nothing to read, or looks stuck,
// off-screen, by the rules of #98 (a failure is never dropped as "seen"; when in doubt, send). Driven through the real
// notifier and the real push store, with T3's shell stream played by the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPushNotifier, type PushPreview } from "./push.mts";
import {
  createStuckReporter,
  finishedWithoutReply,
  justEnded,
  stuckChanges,
  stuckQuietMs,
  FAILED_BODY,
  SILENT_BODY,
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
    return sent.slice();
  };
  return { notifier, sent, snapshot, update, run };
}
const chat = { tags: ["kinbot:chat"] };

test("a bot's chat that fails pushes it, kept like a failure, with a way back to the chat", async () => {
  const { notifier, snapshot, run } = await rig();
  snapshot();
  const [push, ...rest] = await run("chat-1", "failed", chat);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [push.title, push.body, push.kind, push.tag, push.url, push.thread, push.bot],
    ["Alpha", FAILED_BODY, "failed", "failed:alpha:chat-1", "/?bot=alpha&thread=chat-1", "chat-1", "alpha"],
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
  newest = { role: "user", text: "Summarise my inbox", at: "2026-11-10T09:59:10.000Z" };
  const [silent] = await run("chat-1", "completed", extra);
  assert.deepEqual(
    [silent.body, silent.kind, silent.tag, silent.url],
    [SILENT_BODY, "failed", "failed:alpha:chat-1", "/?bot=alpha&thread=chat-1"],
  );
  newest = { role: "assistant", text: "Done: 3 unread.", at: "2026-11-10T09:59:30.000Z" };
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
  const newest: PushPreview = { role: "user", text: "Summarise my inbox", at: "2026-11-10T09:59:10.000Z" };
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
  assert.equal(sent[2].body, SILENT_BODY);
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
  assert.equal(finishedWithoutReply(run, { role: "user", text: "hi", at: null }), true);
  assert.equal(finishedWithoutReply(run, { role: "assistant", text: "old", at: "2026-11-09T00:00:00.000Z" }), true);
  assert.equal(finishedWithoutReply(run, { role: "assistant", text: "new", at: "2026-11-10T09:59:30.000Z" }), false);
  assert.equal(
    finishedWithoutReply(run, {
      role: "assistant",
      text: "Messaged Dev: hi",
      at: "2026-11-09T00:00:00.000Z",
      kind: "sent",
    }),
    false,
  );
  assert.equal(finishedWithoutReply(run, null), false);
  const now = Date.parse(NOW);
  assert.equal(justEnded({ status: "failed", updatedAt: NOW }, now), true);
  assert.equal(justEnded({ status: "running", updatedAt: NOW }, now), false);
  assert.equal(justEnded({ status: "completed", updatedAt: "2026-11-10T09:00:00.000Z" }, now), false);
  assert.equal(justEnded({ status: "completed" }, now), false, "no time, no claim");
});

test("KINBOT_STUCK_MINUTES sets how long a run may be silent; nonsense keeps the watchdog's hour", () => {
  const hour = 3_600_000;
  assert.equal(stuckQuietMs("15", hour), 15 * 60_000);
  assert.equal(stuckQuietMs(undefined, hour), hour);
  for (const bad of ["", "abc", "0", "-5", "5000", "NaN"]) assert.equal(stuckQuietMs(bad, hour), hour, bad);
});
