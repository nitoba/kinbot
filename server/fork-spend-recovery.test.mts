// fork: what the spend guard does when T3 is not tidy (PR #81's review): away or still starting when a cap lifts, a switch
// it refuses, a run it won't interrupt. Each test is a scenario the reviewer reproduced; the routines a cap switched off
// must always find their way back on, and never the ones the person turned off themselves.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { harness, running, settleLoop, usd } from "./fork-spend-harness.mts";

const BOT = { kind: "bot", bot: "scout" } as const;
type Saved = { caps: Record<string, { disabledTasks?: string[]; removed?: true; state: { phase: string } }> };
const saved = async (file: string): Promise<Saved> => JSON.parse(await readFile(file, "utf8"));
const enabled = (h: Awaited<ReturnType<typeof harness>>) => h.world.tasks.map((task) => task.enabled);

test("T3 away when 'Continue anyway' lifts a cap: the routines stay on the list and come back when T3 does", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    assert.deepEqual(enabled(h), [false, false, false]);
    // The gateway restarts, T3 is not back yet, and the person presses "Continue anyway".
    const again = h.reopen();
    h.world.t3down = true;
    await again.continueAnyway("bot:scout");
    h.world.t3down = false;
    assert.deepEqual((await saved(h.file)).caps["bot:scout"]!.disabledTasks, ["daily", "weekly"]);
    await again.reconcile();
    assert.deepEqual(
      enabled(h),
      [true, true, false],
      "the two the cap switched off are on again; the person's stays off",
    );
    assert.equal((await saved(h.file)).caps["bot:scout"]!.disabledTasks, undefined);
  } finally {
    await h.cleanup();
  }
});

test("T3 answering with no routines at all is not 'the person deleted them'", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    const again = h.reopen();
    h.world.t3empty = true;
    await again.continueAnyway("bot:scout");
    assert.deepEqual((await saved(h.file)).caps["bot:scout"]!.disabledTasks, ["daily", "weekly"]);
    h.world.t3empty = false;
    await again.reconcile();
    assert.deepEqual(enabled(h), [true, true, false]);
  } finally {
    await h.cleanup();
  }
});

test("a routine the person deleted is dropped from the list only after T3 really answered without it", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.tasks = h.world.tasks.filter((task) => task.id !== "daily");
    await h.guard.continueAnyway("bot:scout");
    assert.deepEqual(
      h.world.tasks.map((task) => [task.id, task.enabled]),
      [
        ["weekly", true],
        ["off-by-user", false],
      ],
    );
    assert.equal((await saved(h.file)).caps["bot:scout"]!.disabledTasks, undefined);
  } finally {
    await h.cleanup();
  }
});

test("removing a cap while T3 refuses the switch keeps the list, and the reconcile finishes the job", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.failSwitch = true;
    await h.guard.setCap(BOT, null);
    h.world.failSwitch = false;
    assert.deepEqual((await h.guard.view()).caps, {}, "the app sees no cap");
    const orphan = (await saved(h.file)).caps["bot:scout"]!;
    assert.equal(orphan.removed, true);
    assert.deepEqual(orphan.disabledTasks, ["daily", "weekly"]);
    // An orphan holds nothing: it never pauses, warns or stops a run.
    h.world.entries.push(usd(500));
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed"],
      "the removal lifts it once; the orphan adds nothing",
    );
    await h.guard.reconcile();
    assert.deepEqual(enabled(h), [true, true, false]);
    assert.deepEqual((await saved(h.file)).caps, {}, "the record goes once nothing is left to switch on");
  } finally {
    await h.cleanup();
  }
});

test("a cap that is 'continued' and still lists routines doesn't lose them when it is removed", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.failFor.add("weekly");
    await h.guard.continueAnyway("bot:scout");
    assert.deepEqual((await saved(h.file)).caps["bot:scout"]!.state.phase, "continued");
    assert.deepEqual((await saved(h.file)).caps["bot:scout"]!.disabledTasks, ["weekly"]);
    await h.guard.setCap(BOT, null);
    assert.deepEqual((await saved(h.file)).caps["bot:scout"]!.disabledTasks, ["weekly"]);
    h.world.failFor.clear();
    await h.guard.reconcile();
    assert.deepEqual(enabled(h), [true, true, false]);
    assert.deepEqual((await saved(h.file)).caps, {});
  } finally {
    await h.cleanup();
  }
});

test("a cap set again over an orphan keeps what is still to switch on", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(12));
    await h.guard.judgeAll();
    h.world.failSwitch = true;
    await h.guard.setCap(BOT, null);
    h.world.failSwitch = false;
    await h.guard.setCap(BOT, 50);
    const record = (await saved(h.file)).caps["bot:scout"]!;
    assert.equal(record.removed, undefined);
    assert.equal((await h.guard.view()).caps["bot:scout"]!.limitUsd, 50);
    await h.guard.reconcile();
    assert.deepEqual(enabled(h), [true, true, false]);
  } finally {
    await h.cleanup();
  }
});

test("a pause stops the run that is going before it switches any routine off", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await settleLoop();
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    assert.deepEqual(h.world.calls, ["interrupt:main:run-live", "switch:daily:off", "switch:weekly:off"]);
  } finally {
    await h.cleanup();
  }
});

test("a routine T3 won't switch off doesn't stop the others, the interrupt, the save or the push", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await settleLoop();
    h.world.failFor.add("daily");
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    assert.deepEqual(h.world.interrupts, ["main:run-live"]);
    assert.deepEqual(enabled(h), [true, false, false], "weekly was switched off though daily refused");
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
    const record = (await saved(h.file)).caps["bot:scout"]!;
    assert.equal(record.state.phase, "paused");
    assert.deepEqual(record.disabledTasks, ["daily", "weekly"]);
    // The refused one is retried by the next reconcile.
    h.world.failFor.clear();
    await h.guard.reconcile();
    assert.deepEqual(enabled(h), [false, false, false]);
  } finally {
    await h.cleanup();
  }
});

test("a run T3 won't interrupt doesn't keep the routines on", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await settleLoop();
    h.world.failInterrupt = true;
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    assert.deepEqual(enabled(h), [false, false, false]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
  } finally {
    await h.cleanup();
  }
});

test("the routines about to be switched off are written down before T3 is asked", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(6));
    const seen: (string[] | undefined)[] = [];
    h.world.beforeSwitch = async () => void seen.push((await saved(h.file)).caps["bot:scout"]!.disabledTasks);
    await h.guard.judgeAll();
    assert.deepEqual(
      seen,
      [
        ["daily", "weekly"],
        ["daily", "weekly"],
      ],
      "a crash in the middle would still know both",
    );
  } finally {
    await h.cleanup();
  }
});

test("an orphan record clears when T3 has really no routines, and nobody asks T3 every minute forever", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    // The person deletes every routine in T3 and removes the cap while T3 refuses the switch.
    h.world.failSwitch = true;
    await h.guard.setCap(BOT, null);
    h.world.failSwitch = false;
    h.world.tasks = [];
    await h.guard.reconcile();
    assert.deepEqual(
      Object.keys((await saved(h.file)).caps),
      ["bot:scout"],
      "one empty answer is not proof: T3 may be starting",
    );
    h.world.clock += 60_000;
    await h.guard.reconcile();
    assert.deepEqual(Object.keys((await saved(h.file)).caps), ["bot:scout"]);
    // Two minutes of empty answers in a row: T3 has no routines, so there is nothing left to switch on.
    h.world.clock += 60_000;
    await h.guard.reconcile();
    assert.deepEqual((await saved(h.file)).caps, {});
    const reads = h.world.reads;
    h.world.clock += 60_000;
    await h.guard.reconcile();
    assert.equal(h.world.reads, reads, "and the reconcile stops asking");
  } finally {
    await h.cleanup();
  }
});

test("an empty answer followed by routines starts the count over", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    h.world.failSwitch = true;
    await h.guard.setCap(BOT, null);
    h.world.failSwitch = false;
    h.world.t3empty = true;
    await h.guard.reconcile();
    h.world.clock += 90_000;
    h.world.t3empty = false;
    await h.guard.reconcile();
    assert.deepEqual(enabled(h), [true, true, false], "T3 was only starting: its routines are switched on again");
    assert.deepEqual((await saved(h.file)).caps, {});
  } finally {
    await h.cleanup();
  }
});
