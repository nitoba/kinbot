// fork: the anomaly kill switch against a fake T3 (PR #81's review): what "Continue anyway" does afterwards, and which runs
// count as stuck.
import assert from "node:assert/strict";
import { test } from "node:test";
import { harness, liveRun, running, settleLoop, usd } from "./fork-spend-harness.mts";

const BOT = { kind: "bot", bot: "scout" } as const;
const enabled = (h: Awaited<ReturnType<typeof harness>>) => h.world.tasks.map((task) => task.enabled);
/** A run that read three million tokens and wrote 50: the heavy-context anomaly pauses the bot at once. */
const heavy = (h: Awaited<ReturnType<typeof harness>>) => {
  h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "heavy") });
  h.world.entries.push(usd(3, { run: "heavy", output: 50 }));
};

test("Continue anyway after an anomaly goes back to real spend: the money cap still stops a bot at its limit", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    heavy(h);
    await settleLoop();
    await h.guard.watchAnomalies();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused");
    await h.guard.continueAnyway("bot:scout");
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "ok", "$3 of $10 is fine");
    assert.deepEqual(enabled(h), [true, true, false]);
    // The run that was stopped had hidden the spend; now $501 is on the ledger and the cap is still there.
    h.world.entries.push(usd(500));
    await h.guard.judgeAll();
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "budget" });
    assert.deepEqual(enabled(h), [false, false, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed", "paused"],
    );
  } finally {
    await h.cleanup();
  }
});

test("Continue anyway after an anomaly, over the limit, goes from pause to pause: routines are not switched on and off", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    heavy(h);
    await settleLoop();
    await h.guard.watchAnomalies();
    // While the bot was stopped for the anomaly, another $12 of spend reached the ledger.
    h.world.entries.push(usd(12, { run: "other" }));
    const before = h.world.calls.length;
    await h.guard.continueAnyway("bot:scout");
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "budget" });
    assert.deepEqual(h.world.calls.slice(before), [], "nothing was switched on, and nothing needed switching off");
    assert.deepEqual(enabled(h), [false, false, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "paused"],
      "the person hears the new reason, and never 'running again'",
    );
  } finally {
    await h.cleanup();
  }
});

test("the stuck-run guard stays on after Continue anyway on a budget pause", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    await h.guard.continueAnyway("bot:scout");
    assert.deepEqual(enabled(h), [true, true, false]);
    // With no ceiling left, a run that reads millions of tokens and writes nothing is stopped all the same.
    heavy(h);
    await settleLoop();
    await h.guard.watchAnomalies();
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "anomaly", why: "heavy-context" });
    assert.deepEqual(h.world.interrupts, ["main:heavy"]);
    assert.deepEqual(enabled(h), [false, false, false]);
    // Continuing past it keeps the budget quiet, as the person chose: $500 more doesn't pause it for money.
    await h.guard.continueAnyway("bot:scout");
    h.world.entries.push(usd(500));
    await h.guard.judgeAll();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "continued");
    assert.deepEqual(enabled(h), [true, true, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed", "paused", "resumed"],
    );
  } finally {
    await h.cleanup();
  }
});

const MIN = 60_000;
/** Lets `minutes` pass in one-minute ticks, the way the gateway's timer does. */
async function tick(h: Awaited<ReturnType<typeof harness>>, minutes: number) {
  for (let i = 0; i < minutes; i++) {
    h.world.clock += MIN;
    await h.guard.watchAnomalies();
  }
}

test("a run that waits in T3's queue is not stuck, however long it waits", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 100);
    h.guard.noticeShell({
      kind: "thread.updated",
      thread: running("main", "r", { status: "queued", activityRunStatus: "queued" }),
    });
    await settleLoop();
    await tick(h, 45);
    assert.deepEqual(h.world.interrupts, []);
    assert.deepEqual(h.world.notices, []);
  } finally {
    await h.cleanup();
  }
});

test("a run that waits on another thread is not stuck", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 100);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "r", { blockedOnThreadWait: true }) });
    await settleLoop();
    await tick(h, 45);
    assert.deepEqual(h.world.interrupts, []);
  } finally {
    await h.cleanup();
  }
});

test("a run whose subagent or command T3 still tracks is not stuck", async () => {
  const h = await harness({ live: () => liveRun(0, { pendingBackground: true, reported: null, mark: 5 }) });
  try {
    await h.guard.setCap(BOT, 100);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "r") });
    await settleLoop();
    await tick(h, 45);
    assert.deepEqual(h.world.interrupts, []);
  } finally {
    await h.cleanup();
  }
});

test("tokens used so far are progress even when T3 writes nothing to the thread", async () => {
  let mark = 0;
  const moving = await harness({ live: () => liveRun(0, { mark: (mark += 1000), reported: true }) });
  const flat = await harness({ live: () => liveRun(0, { mark: 7, reported: true }) });
  try {
    for (const h of [moving, flat]) {
      await h.guard.setCap(BOT, 100);
      h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "r") });
      await settleLoop();
      await tick(h, 30);
    }
    assert.deepEqual(moving.world.interrupts, [], "it kept working for 30 minutes");
    assert.deepEqual(flat.world.interrupts, ["main:r"], "the same silence with no tokens moving is a stall");
  } finally {
    await moving.cleanup();
    await flat.cleanup();
  }
});

test("a stall an hour after the last one is a first stall again", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 100);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "a") });
    await settleLoop();
    await tick(h, 21);
    h.world.clock += 61 * MIN;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-2", "b") });
    await settleLoop();
    await tick(h, 21);
    assert.deepEqual(h.world.interrupts, ["main:a", "main-2:b"]);
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "ok");
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["stopped", "stopped"],
    );
  } finally {
    await h.cleanup();
  }
});

test("a bot stopped for heavy-context at 23:00 on the last day of the month is still stopped at 00:01", async () => {
  const h = await harness();
  try {
    h.world.clock = Date.parse("2026-11-30T23:00:00Z");
    await h.guard.setCap(BOT, 10);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "heavy") });
    h.world.entries.push(usd(3, { run: "heavy", output: 50, day: "2026-11-30" }));
    await settleLoop();
    await h.guard.watchAnomalies();
    assert.deepEqual(enabled(h), [false, false, false]);
    h.world.clock = Date.parse("2026-12-01T00:01:00Z");
    await h.guard.reconcile();
    await h.guard.reconcile();
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "anomaly", why: "heavy-context" });
    assert.equal(cap.period, "2026-12", "it counts the new month");
    assert.deepEqual(enabled(h), [false, false, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
      "nobody is told it is running again",
    );
    // A person's Continue anyway is what lets it go, judged by the new month's spend.
    await h.guard.continueAnyway("bot:scout");
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "ok");
    assert.deepEqual(enabled(h), [true, true, false]);
  } finally {
    await h.cleanup();
  }
});
