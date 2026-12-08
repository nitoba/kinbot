// fork: the push before a request with a deadline expires (issue #63): once per request, at the warning time, replacing the waiting
// notice; at once when little is left; never for a request with no deadline (T3 0.1.x sends none), an answered one or an expired one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPIRY_WARN_MS, expiryState, parseExpiry, warnDelay } from "../shared/fork-approval-expiry.mts";
import { createExpiryWarner, type ExpiryThread } from "./fork-approval-expiry.mts";
import type { PushPayload } from "./push.mts";

const T0 = Date.parse("2026-12-08T12:00:00Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();

test("the state of a deadline: waiting, soon inside the last five minutes, expired at the end, none without a time", () => {
  assert.equal(expiryState(at(30), T0), "waiting");
  assert.equal(expiryState(at(5), T0), "soon", "exactly the warning window is already soon");
  assert.equal(expiryState(at(2), T0), "soon");
  assert.equal(expiryState(at(0), T0), "expired");
  assert.equal(expiryState(at(-3), T0), "expired");
  for (const none of [undefined, null, "", "tomorrow", 5]) assert.equal(expiryState(none, T0), "none");
  assert.equal(parseExpiry("nope"), null);
});

test("the warning is due five minutes before; at once when less is left; never for nothing to warn about", () => {
  assert.equal(warnDelay(at(30), T0), 25 * MIN);
  assert.equal(warnDelay(at(5), T0), 0);
  assert.equal(warnDelay(at(1), T0), 0, "a request that arrives close to its end is warned about now, not never");
  assert.equal(warnDelay(at(0), T0), null);
  assert.equal(warnDelay(undefined, T0), null);
  assert.equal(EXPIRY_WARN_MS, 5 * MIN);
});

function world() {
  let now = T0;
  const pushes: PushPayload[] = [];
  const jobs: Array<{ job: () => void; ms: number; live: boolean }> = [];
  const warner = createExpiryWarner({
    owner: async () => ({ slug: "atlas", name: "Atlas", mainThreadId: "main" }),
    send: async (payload) => void pushes.push(payload),
    now: () => now,
    setTimer: (job, ms) => {
      const entry = { job, ms, live: true };
      jobs.push(entry);
      return entry;
    },
    clearTimer: (timer) => void ((timer as { live: boolean }).live = false),
  });
  const fire = async () => {
    for (const entry of jobs.filter((candidate) => candidate.live)) {
      entry.live = false;
      entry.job();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { warner, pushes, jobs, fire, advance: (ms: number) => void (now += ms) };
}
const thread = (expiresAt: unknown, id = "req-1", extra: Partial<ExpiryThread> = {}): ExpiryThread => ({
  id: "chat-1",
  projectId: "p",
  pendingRuntimeRequest: { id, kind: "command", expiresAt },
  ...extra,
});
const updated = (value: ExpiryThread) => ({ kind: "thread.updated", thread: value });

test("a request with a deadline is warned about five minutes before it, once, with the time left", async () => {
  const w = world();
  w.warner.noticeShell(updated(thread(at(30))));
  w.warner.noticeShell(updated(thread(at(30)))); // T3 repeats the event
  assert.equal(w.jobs.filter((job) => job.live).length, 1, "one timer, not two");
  assert.equal(w.jobs[0].ms, 25 * MIN);
  w.advance(25 * MIN);
  await w.fire();
  assert.equal(w.pushes.length, 1);
  assert.equal(w.pushes[0].body, "Waiting for you. Expires in 5 min.");
  assert.equal(w.pushes[0].tag, "waiting:atlas:chat-1", "it replaces the waiting notice of the same request");
  assert.equal(w.pushes[0].kind, "waiting");
  assert.equal(w.pushes[0].url, "/?bot=atlas&thread=chat-1");
  w.warner.noticeShell(updated(thread(at(30))));
  await w.fire();
  assert.equal(w.pushes.length, 1, "never twice for one request");
});

test("a request that arrives with four minutes left is warned about at once", async () => {
  const w = world();
  w.warner.noticeShell(updated(thread(at(4))));
  assert.equal(w.jobs[0].ms, 0);
  await w.fire();
  assert.equal(w.pushes[0].body, "Waiting for you. Expires in 4 min.");
});

test("no deadline, an expired one, an answered request and an archived thread send nothing", async () => {
  const w = world();
  w.warner.noticeShell(updated(thread(undefined)));
  w.warner.noticeShell(updated(thread(at(-1), "req-2")));
  w.warner.noticeShell(updated(thread(at(30), "req-3", { pendingRuntimeRequest: null })));
  w.warner.noticeShell(updated(thread(at(30), "req-4", { archivedAt: at(-10) })));
  await w.fire();
  assert.deepEqual(w.pushes, []);
  assert.equal(w.warner.waiting(), 0);
});

test("a request answered before the warning cancels it, and a new request is warned about on its own", async () => {
  const w = world();
  w.warner.noticeShell(updated(thread(at(30), "req-1")));
  assert.equal(w.warner.waiting(), 1);
  w.warner.noticeShell(updated({ id: "chat-1", projectId: "p", pendingRuntimeRequest: null }));
  assert.equal(w.warner.waiting(), 0, "answered: nothing left to warn about");
  await w.fire();
  assert.deepEqual(w.pushes, []);
  w.warner.noticeShell(updated(thread(at(10), "req-2")));
  w.advance(5 * MIN);
  await w.fire();
  assert.equal(w.pushes.length, 1);
  w.warner.noticeShell({ kind: "thread.removed", threadId: "chat-1" });
  assert.equal(w.warner.waiting(), 0);
});

test("a snapshot after a reconnect warns about what waits, and a thread that isn't a bot's is left alone", async () => {
  const w = world();
  w.warner.noticeShell({ kind: "snapshot", snapshot: { threads: [thread(at(3))] } });
  await w.fire();
  assert.equal(w.pushes.length, 1);
  let sent = 0;
  const stranger = createExpiryWarner({
    owner: async () => null,
    send: async () => void sent++,
    now: () => T0,
    setTimer: (job) => (job(), 0),
    clearTimer: () => {},
  });
  stranger.noticeShell(updated(thread(at(1))));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent, 0);
});
