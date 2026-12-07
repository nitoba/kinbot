// fork: reading a run's usage while it is going, from the shape of T3's thread projection (fork-spend-live.mts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveRunFromProjection, recently, type LiveProjection } from "./fork-spend-live.mts";

const projection = (over: Partial<LiveProjection> = {}): LiveProjection => ({
  thread: { id: "main-r" },
  runs: [{ id: "run-1", userMessageId: "m1", providerThreadId: "pt1", modelSelection: { model: "priced" } }],
  attempts: [{ id: "a1", runId: "run-1" }],
  messages: [{ id: "m1", scheduledTaskId: "daily" }],
  providerThreads: [{ id: "pt1", pendingBackgroundTasks: [] }],
  providerTurns: [],
  ...over,
});

test("a running turn that reports usage is priced from its tokens, and names the routine that started the run", () => {
  const live = liveRunFromProjection(
    projection({
      providerTurns: [
        {
          id: "t1",
          runAttemptId: "a1",
          status: "running",
          completedAt: null,
          tokenUsage: { usedTokens: 90, inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 },
        },
      ],
    }),
    "run-1",
  );
  assert.equal(live?.task, "daily");
  assert.equal(live?.reported, true);
  assert.deepEqual(live?.turns, [
    { key: "main-r:t1", model: "priced", tokens: { input: 60, cached: 40, cacheWrite: 0, output: 10 } },
  ]);
  assert.equal(live?.pendingBackground, false);
});

test("a finished turn is the ledger's, not live: it adds to progress and nothing else", () => {
  const live = liveRunFromProjection(
    projection({
      providerTurns: [
        {
          id: "t0",
          runAttemptId: "a1",
          status: "completed",
          completedAt: "2026-12-07T10:00:00Z",
          turnTokenUsage: { inputTokens: 500, outputTokens: 20 },
        },
        {
          id: "t1",
          runAttemptId: "a1",
          status: "running",
          completedAt: null,
          tokenUsage: { usedTokens: 30, inputTokens: 25, outputTokens: 5 },
        },
      ],
    }),
    "run-1",
  );
  assert.deepEqual(
    live?.turns.map((turn) => turn.key),
    ["main-r:t1"],
  );
  assert.equal(live?.mark, 520 + 30);
});

test("a provider that reports nothing while a turn runs is 'not reported'; no running turn is unknown", () => {
  const silent = liveRunFromProjection(
    projection({ providerTurns: [{ id: "t1", runAttemptId: "a1", status: "running", completedAt: null }] }),
    "run-1",
  );
  assert.equal(silent?.reported, false);
  assert.deepEqual(silent?.turns, []);
  assert.equal(liveRunFromProjection(projection(), "run-1")?.reported, null);
});

test("a turn of another run, or a run that is not there, is not this run's", () => {
  const other = projection({
    providerTurns: [
      {
        id: "t9",
        runAttemptId: "a-other",
        status: "running",
        completedAt: null,
        tokenUsage: { usedTokens: 5, inputTokens: 5, outputTokens: 0 },
      },
    ],
  });
  assert.deepEqual(liveRunFromProjection(other, "run-1")?.turns, []);
  assert.equal(liveRunFromProjection(other, "run-2"), null);
  assert.equal(liveRunFromProjection(null, "run-1"), null);
});

test("a person's run has no routine, and background work the thread still tracks is seen", () => {
  const live = liveRunFromProjection(
    projection({
      messages: [{ id: "m1" }],
      providerThreads: [{ id: "pt1", pendingBackgroundTasks: [{ taskId: "x", kind: "subagent" }] }],
    }),
    "run-1",
  );
  assert.equal(live?.task, null);
  assert.equal(live?.pendingBackground, true);
});

test("without an input figure the tokens are what was used minus what was written", () => {
  const live = liveRunFromProjection(
    projection({
      providerTurns: [
        {
          id: "t1",
          runAttemptId: "a1",
          status: "running",
          completedAt: null,
          tokenUsage: { usedTokens: 1000, outputTokens: 100 },
        },
      ],
    }),
    "run-1",
  );
  assert.deepEqual(live?.turns[0]?.tokens, { input: 900, cached: 0, cacheWrite: 0, output: 100 });
});

test("a read asked twice within the window is made once, and a failed one is asked again", async () => {
  let clock = 0;
  let calls = 0;
  let fail = true;
  const read = recently(
    async (key: string) => {
      calls += 1;
      if (fail) throw new Error("T3 is away");
      return key;
    },
    3000,
    () => clock,
  );
  await assert.rejects(read("a"));
  fail = false;
  assert.equal(await read("a"), "a");
  assert.equal(await read("a"), "a");
  assert.equal(calls, 2);
  clock = 4000;
  assert.equal(await read("a"), "a");
  assert.equal(calls, 3);
});
