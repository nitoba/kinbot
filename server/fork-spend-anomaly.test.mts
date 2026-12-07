// fork: the anomaly kill switch against a fake T3 (PR #81's review): what "Continue anyway" does afterwards, and which runs
// count as stuck.
import assert from "node:assert/strict";
import { test } from "node:test";
import { harness, running, settleLoop, usd } from "./fork-spend-harness.mts";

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

test("Continue anyway after an anomaly judges the spend at once: a bot already over its limit pauses again", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    heavy(h);
    await settleLoop();
    await h.guard.watchAnomalies();
    // While the bot was stopped for the anomaly, another $12 of spend reached the ledger.
    h.world.entries.push(usd(12, { run: "other" }));
    await h.guard.continueAnyway("bot:scout");
    const cap = (await h.guard.view()).caps["bot:scout"]!;
    assert.deepEqual(cap.state.phase === "paused" && cap.state.cause, { kind: "budget" });
  } finally {
    await h.cleanup();
  }
});
