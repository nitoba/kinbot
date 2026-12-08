// fork: a cap judged while T3 can't price anything (PR #81's re-review): T3 restarting, the gateway starting before T3 is up,
// a ledger pruned empty. Nothing counted as $0 may lift a budget pause or lower a warning, or the routines flap and the
// person is told "running again" for a bot that is not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPriceSource } from "./fork-spend.mts";
import { DAY, harness, idle, running, settleLoop, until, usd } from "./fork-spend-harness.mts";

const BOT = { kind: "bot", bot: "scout" } as const;
const ROUTINE = { kind: "routine", task: "daily" } as const;
const enabled = (h: Awaited<ReturnType<typeof harness>>) => h.world.tasks.map((task) => task.enabled);
const kinds = (h: Awaited<ReturnType<typeof harness>>) => h.world.notices.map((n) => n.kind);

test("a bot paused at $12 of $10 stays paused while T3 answers with no prices, and when they come back", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    const calls = h.world.calls.length;
    h.world.prices = {};
    await h.guard.judgeAll();
    await h.guard.reconcile();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused");
    assert.deepEqual(enabled(h), [false, false, false]);
    h.world.prices = null;
    await h.guard.judgeAll();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused");
    assert.deepEqual(h.world.calls.slice(calls), [], "no routine was switched on or off in between");
    assert.deepEqual(kinds(h), ["paused"], "and nobody was told it was running again");
  } finally {
    await h.cleanup();
  }
});

test("at gateway start, before T3 is up, a restart's first judge doesn't lift a paused bot", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    const again = h.reopen();
    h.world.prices = {};
    // What the gateway does twenty seconds after it starts.
    await again.reconcile();
    await again.judgeAll();
    assert.equal((await again.view()).caps["bot:scout"]!.state.phase, "paused");
    assert.deepEqual(enabled(h), [false, false, false]);
    assert.deepEqual(kinds(h), ["paused"]);
  } finally {
    await h.cleanup();
  }
});

test("the settle of a run the guard stopped, while T3 restarts, doesn't lift the pause either", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.prices = {};
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "late-run") });
    await until(() => h.world.interrupts.length > 0, "the interrupt");
    // The stopped run ends, and the guard looks at what it cost: with T3's prices missing, that is $0.
    const reads = h.world.priceReads;
    h.guard.noticeShell({ kind: "thread.updated", thread: idle("main") });
    await until(() => h.world.priceReads > reads, "the settle after the run ended");
    await settleLoop();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused");
    assert.deepEqual(kinds(h), ["paused"]);
  } finally {
    await h.cleanup();
  }
});

test("a pinned routine pause stays when the ledger behind it is pruned empty", async () => {
  const h = await harness({ tasks: [{ id: "daily", title: "Daily", enabled: true, threadId: null }] });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.world.entries.push(usd(3, { task: "daily", run: "run-1", thread: "main-r1", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal(h.world.tasks[0]!.enabled, false);
    // 90 days later the entries are gone.
    h.world.entries = [];
    await h.guard.judgeAll();
    await h.guard.reconcile();
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "paused");
    assert.equal(h.world.tasks[0]!.enabled, false);
    assert.deepEqual(kinds(h), ["paused"]);
  } finally {
    await h.cleanup();
  }
});

test("a new limit can't be checked against a spend T3 can't price: the person is asked to try again, nothing is lifted", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.prices = {};
    await assert.rejects(h.guard.setCap(BOT, 11), (error: Error & { status?: number }) => {
      assert.equal(error.status, 503);
      assert.match(error.message, /prices/);
      return true;
    });
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual([cap.limitUsd, cap.state.phase], [10, "paused"], "the limit is still $10, still paused");
    assert.deepEqual(kinds(h), ["paused"]);
    h.world.prices = null;
    await h.guard.setCap(BOT, 11);
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused", "$12 is still over $11");
    await h.guard.setCap(BOT, 20);
    assert.deepEqual(kinds(h), ["paused", "resumed"]);
    assert.deepEqual(enabled(h), [true, true, false]);
  } finally {
    await h.cleanup();
  }
});

test("Continue anyway after an anomaly can't be judged without prices either: the same answer, nothing switched on", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "heavy") });
    h.world.entries.push(usd(3, { run: "heavy", output: 50 }));
    await settleLoop();
    await h.guard.watchAnomalies();
    const stopped = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(stopped.state.phase === "paused" && stopped.state.cause.kind, "anomaly");
    // While the bot was stopped for the anomaly, another $12 reached the ledger.
    h.world.entries.push(usd(12, { run: "other" }));
    h.world.prices = {};
    await assert.rejects(
      h.guard.continueAnyway("bot:scout"),
      (error: Error & { status?: number }) => error.status === 503,
    );
    assert.deepEqual(enabled(h), [false, false, false]);
    h.world.prices = null;
    await h.guard.continueAnyway("bot:scout");
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "budget" }, "$15 is over $10");
    assert.deepEqual(kinds(h), ["paused", "paused"]);
  } finally {
    await h.cleanup();
  }
});

test("a price read that failed is not remembered for minutes, and keeps the prices T3 last gave", async () => {
  let clock = 0;
  let down = false;
  let calls = 0;
  const source = createPriceSource({
    call: async (tag) => {
      calls += 1;
      if (down) throw new Error("T3 is restarting");
      return tag === "server.getConfig"
        ? { settings: { usagePriceOverrides: { m: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 } } } }
        : { buckets: [] };
    },
    today: async () => ({ day: DAY, zone: "UTC" }),
    now: () => clock,
    ttlMs: 10 * 60_000,
  });
  assert.deepEqual(Object.keys(await source()), ["m"]);
  down = true;
  clock = 11 * 60_000;
  assert.deepEqual(Object.keys(await source()), ["m"], "T3 is away: the last prices stand, not an empty book");
  const asked = calls;
  clock += 10_000;
  await source();
  assert.equal(calls, asked, "not asked again at once");
  clock += 20_000;
  down = false;
  assert.deepEqual(Object.keys(await source()), ["m"]);
  assert.ok(calls > asked, "but within seconds, not minutes");
});

test("with no prices ever given, a failed read is an empty book that is asked again within seconds", async () => {
  let clock = 0;
  let calls = 0;
  const source = createPriceSource({
    call: async () => {
      calls += 1;
      throw new Error("T3 is away");
    },
    today: async () => ({ day: DAY, zone: "UTC" }),
    now: () => clock,
  });
  assert.deepEqual(await source(), {});
  const asked = calls;
  clock = 30_000;
  await source();
  assert.ok(calls > asked, "T3 coming back is noticed in seconds");
});
