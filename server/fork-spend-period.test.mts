// fork: the periods a cap counts (PR #81's review): a month that ends while a bot is paused, a limit raised to a value
// that is still under the spend, and a per-run cap made after a run that already cost more.
import assert from "node:assert/strict";
import { test } from "node:test";
import { harness, liveRun, running, settleLoop, until, usd } from "./fork-spend-harness.mts";

const BOT = { kind: "bot", bot: "scout" } as const;
const enabled = (h: Awaited<ReturnType<typeof harness>>) => h.world.tasks.map((task) => task.enabled);

test("a month that ends while a bot is paused lets it go: the reconcile judges the new month", async () => {
  const h = await harness();
  try {
    h.world.clock = Date.parse("2026-11-30T12:00:00Z");
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12, { day: "2026-11-30" }));
    await h.guard.judgeAll();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "paused");
    h.world.clock = Date.parse("2026-12-03T12:00:00Z");
    // Nothing else happens: no turn finishes, nobody opens the app. The minute reconcile does it.
    await h.guard.reconcile();
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "ok");
    assert.equal((await h.guard.view()).caps["bot:scout"]!.period, "2026-12");
    assert.deepEqual(enabled(h), [true, true, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed"],
    );
  } finally {
    await h.cleanup();
  }
});

test("a budget pause from last month holds nothing: a run the new month starts is not interrupted", async () => {
  const h = await harness();
  try {
    h.world.clock = Date.parse("2026-11-30T12:00:00Z");
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12, { day: "2026-11-30" }));
    await h.guard.judgeAll();
    h.world.clock = Date.parse("2026-12-01T00:05:00Z");
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "dec-run") });
    await settleLoop();
    assert.deepEqual(h.world.interrupts, []);
    assert.deepEqual(await h.guard.mayRun("daily"), { ok: true }, "and a webhook may fire the routine");
  } finally {
    await h.cleanup();
  }
});

test("raising the limit to a value that is still under the spend leaves the bot paused: no flapping, no wrong push", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    const before = h.world.calls.length;
    await h.guard.setCap(BOT, 11);
    assert.deepEqual(h.world.calls.slice(before), [], "T3's routines are never switched on and off again");
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
      "no 'running again' for a bot that is not",
    );
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.equal(cap.limitUsd, 11);
    assert.equal(cap.state.phase, "paused");
    // A limit above the spend does lift it, once.
    await h.guard.setCap(BOT, 30);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed"],
    );
    assert.deepEqual(enabled(h), [true, true, false]);
  } finally {
    await h.cleanup();
  }
});

test("a per-run cap made after a run that already cost more starts with the next run", async () => {
  const h = await harness({ tasks: [{ id: "daily", title: "Daily", enabled: true, threadId: "main-daily" }] });
  try {
    h.world.entries.push(usd(3, { task: "daily", run: "run-1", thread: "main-daily", source: "routine" }));
    await h.guard.setCap({ kind: "routine", task: "daily" }, 1);
    assert.equal(h.world.notices.length, 0, "the finished run is not judged by a cap that did not exist");
    assert.equal(h.world.tasks[0]!.enabled, true);
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "ok");
    // The next run is the first one the cap counts.
    h.world.entries.push(usd(1.5, { task: "daily", run: "run-2", thread: "main-daily", source: "routine" }));
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
    assert.equal((await h.guard.view()).caps["routine:daily"]!.spentUsd, 1.5);
  } finally {
    await h.cleanup();
  }
});

const DAILY = { id: "daily", title: "Daily", enabled: true, threadId: null, threadMode: "new_thread" };
const ROUTINE = { kind: "routine", task: "daily" } as const;

test("a paused routine's interrupted run never starts a new period: only a person's action lifts the pause", async () => {
  // run-2 is a run T3 starts anyway ("Run now", or one that was already queued); its turn shows $0.05 while it goes.
  const h = await harness({
    tasks: [DAILY],
    live: (_thread, run) => (run === "run-2" ? liveRun(0.05, { task: "daily" }, "main-r2:t1") : null),
  });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.world.entries.push(usd(3, { task: "daily", run: "run-1", thread: "main-r1", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal(h.world.tasks[0]!.enabled, false);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r2", "run-2") });
    await until(() => h.world.interrupts.length > 0, "the interrupt of the held run");
    await settleLoop();
    await h.guard.reconcile();
    const cap = (await h.guard.view()).caps["routine:daily"]!;
    assert.equal(cap.state.phase, "paused", "the stopped run's usage is not a new period");
    assert.equal(cap.period, "run-1");
    assert.equal(cap.spentUsd, 3, "the cap still shows the run that paused it");
    assert.equal(h.world.tasks[0]!.enabled, false);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
    // Its turn finishes and reaches the ledger: still nothing lifts it.
    h.world.entries.push(usd(0.05, { task: "daily", run: "run-2", thread: "main-r2", source: "routine" }));
    await h.guard.judgeAll();
    await h.guard.reconcile();
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "paused");
    assert.equal(h.world.tasks[0]!.enabled, false);
    // A limit still under the paused run's $3 keeps the pause with nothing switched; one above it lifts it, once.
    const calls = h.world.calls.length;
    await h.guard.setCap(ROUTINE, 2.5);
    assert.deepEqual(h.world.calls.slice(calls), []);
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "paused");
    await h.guard.setCap(ROUTINE, 4);
    assert.equal(h.world.tasks[0]!.enabled, true);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed"],
    );
  } finally {
    await h.cleanup();
  }
});

test("Continue anyway on a paused routine lets its next run through, counted on its own", async () => {
  const h = await harness({ tasks: [DAILY] });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.world.entries.push(usd(3, { task: "daily", run: "run-1", thread: "main-r1", source: "routine" }));
    await h.guard.judgeAll();
    h.world.entries.push(usd(0.05, { task: "daily", run: "run-2", thread: "main-r2", source: "routine" }));
    await h.guard.judgeAll();
    await h.guard.continueAnyway("routine:daily");
    assert.equal(h.world.tasks[0]!.enabled, true);
    h.world.entries.push(usd(0.5, { task: "daily", run: "run-3", thread: "main-r3", source: "routine" }));
    await h.guard.judgeAll();
    const cap = (await h.guard.view()).caps["routine:daily"]!;
    assert.deepEqual([cap.state.phase, cap.period, cap.spentUsd], ["ok", "run-3", 0.5]);
  } finally {
    await h.cleanup();
  }
});
