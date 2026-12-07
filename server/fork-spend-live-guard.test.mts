// fork: a cap judges a run while it goes (PR #81's review): the per-run routine cap has to stop the run that passes it, not
// the one after, and a run is a routine's by the message that started it, not by a thread the routine never had.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuardTask } from "./fork-spend.mts";
import { harness, liveRun, running, settleLoop, until, usd } from "./fork-spend-harness.mts";

const DAILY: GuardTask = { id: "daily", title: "Daily", enabled: true, threadId: null, threadMode: "new_thread" };
const ROUTINE = { kind: "routine", task: "daily" } as const;
const BOT = { kind: "bot", bot: "scout" } as const;

test("a routine's per-run cap stops the run that passes it, with no turn finished and no thread bound to the routine", async () => {
  let spent = 0;
  const h = await harness({
    tasks: [DAILY],
    live: () => liveRun(spent, { task: "daily" }),
  });
  try {
    await h.guard.setCap(ROUTINE, 2);
    spent = 1;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r1", "run-9") });
    await settleLoop();
    assert.deepEqual(h.world.interrupts, [], "$1 of $2");
    // The turn goes on without finishing: nothing is in the ledger, and T3's snapshot now says $3.
    spent = 3;
    h.world.clock += 20_000;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r1", "run-9") });
    await until(() => h.world.notices.length > 0, "the pause");
    assert.deepEqual(h.world.interrupts, ["main-r1:run-9"]);
    assert.equal(h.world.tasks[0]!.enabled, false);
    assert.deepEqual(
      h.world.notices.map((n) => `${n.kind}:${n.key}`),
      ["paused:routine:daily"],
    );
    const cap = (await h.guard.view()).caps["routine:daily"]!;
    assert.equal(cap.spentUsd, 3);
    assert.equal(cap.period, "run-9");
  } finally {
    await h.cleanup();
  }
});

test("a bot's monthly cap counts the turn that is running: finished spend plus the live turn", async () => {
  let spent = 0;
  const h = await harness({ live: () => liveRun(spent) });
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(4));
    spent = 2;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await until(() => h.world.notices.length > 0, "the pause");
    assert.deepEqual(h.world.interrupts, ["main:run-live"], "$4 finished + $2 running is over $5");
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [false, false, false],
    );
  } finally {
    await h.cleanup();
  }
});

test("a turn that finishes is counted once: the ledger's copy replaces the live one", async () => {
  const h = await harness({ live: () => liveRun(3, {}, "main:t1") });
  try {
    await h.guard.setCap(BOT, 5);
    // The same turn is already in the ledger under the key T3's projection gives it.
    h.world.entries.push(usd(3, { key: "main:t1" }));
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await until(() => h.world.probes >= 2, "the look at the run and the settle after it");
    await settleLoop();
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.equal(cap.spentUsd, 3, "$3, not $6");
    assert.equal(cap.state.phase, "ok");
  } finally {
    await h.cleanup();
  }
});

test("a provider that reports no usage while a turn runs is judged when the turn ends, and the app is told", async () => {
  const h = await harness({
    tasks: [DAILY],
    live: () => liveRun(0, { task: "daily", reported: false }),
  });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r1", "run-9") });
    await until(() => h.world.probes >= 2, "the look at the run and the settle after it");
    await settleLoop();
    assert.deepEqual(h.world.interrupts, []);
    assert.equal((await h.guard.view()).caps["routine:daily"]!.live, "none");
    // When the turn finishes the ledger knows, and the cap pauses the routine for the next run.
    h.world.entries.push(usd(3, { task: "daily", run: "run-9", thread: "main-r1", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal(h.world.tasks[0]!.enabled, false);
  } finally {
    await h.cleanup();
  }
});

test("a provider that reports usage while a turn runs says so", async () => {
  const h = await harness({ tasks: [DAILY], live: () => liveRun(0.5, { task: "daily" }) });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r1", "run-9") });
    await until(() => h.world.probes >= 1, "the look at the run");
    await settleLoop();
    assert.equal((await h.guard.view()).caps["routine:daily"]!.live, "reported");
  } finally {
    await h.cleanup();
  }
});

test("a paused routine's next run is stopped as it starts, found by the message that started it", async () => {
  const h = await harness({ tasks: [DAILY], live: () => liveRun(0, { task: "daily", reported: null }) });
  try {
    await h.guard.setCap(ROUTINE, 2);
    h.world.entries.push(usd(3, { task: "daily", run: "run-1", thread: "main-r0", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "paused");
    // The person presses "Run now" in T3 Code: a new thread, not bound to the routine.
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-r2", "run-2") });
    await until(() => h.world.interrupts.length > 0, "the interrupt");
    assert.deepEqual(h.world.interrupts, ["main-r2:run-2"]);
  } finally {
    await h.cleanup();
  }
});

test("a live look at a run is made at most every liveEveryMs, not on every item it writes", async () => {
  const h = await harness({ live: () => liveRun(0.1), liveEveryMs: 15_000 });
  try {
    await h.guard.setCap(BOT, 50);
    for (let i = 0; i < 6; i++) {
      h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
      await settleLoop();
    }
    const first = h.world.probes;
    assert.ok(first <= 2, `probed ${first} times for six items in one instant`);
    h.world.clock += 16_000;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await until(() => h.world.probes > first, "a look after the interval");
  } finally {
    await h.cleanup();
  }
});

test("a person who never set a cap costs T3 nothing: no owner lookup and no live look", async () => {
  const h = await harness({ live: () => liveRun(1) });
  try {
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await settleLoop();
    h.guard.noticeShell({ kind: "thread.updated", thread: { id: "main", status: "idle", activeRunId: null } });
    await settleLoop();
    assert.equal(h.world.probes, 0);
    assert.equal(h.world.ownerCalls, 0);
  } finally {
    await h.cleanup();
  }
});
