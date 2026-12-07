// fork: a person who never sets a cap must see no change (PR #81's review): the guard asks T3 for little, and a webhook
// reaches T3 as it did before. The checks below count what the guard asks for.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPriceSource } from "./fork-spend.mts";
import { DAY, harness, usd } from "./fork-spend-harness.mts";

const BOT = { kind: "bot", bot: "scout" } as const;

test("with no cap the ledger is refreshed for a view only when a spend screen is open", async () => {
  const h = await harness();
  try {
    await h.guard.view();
    await h.guard.view();
    assert.equal(h.world.beforeViews, 0, "the app's background watch costs T3 nothing");
    await h.guard.view({ fresh: true });
    assert.equal(h.world.beforeViews, 1, "a screen that shows money asks for a current ledger");
    await h.guard.setCap(BOT, 5);
    const before = h.world.beforeViews;
    await h.guard.view();
    assert.equal(h.world.beforeViews, before + 1, "a person with a cap is shown where it stands");
  } finally {
    await h.cleanup();
  }
});

test("with no cap at all the minute reconcile asks T3 for nothing", async () => {
  const h = await harness();
  try {
    await h.guard.reconcile();
    await h.guard.reconcile();
    await h.guard.watchAnomalies();
    assert.equal(h.world.reads, 0);
    assert.equal(h.world.priceReads, 0);
    await h.guard.setCap(BOT, 5);
    await h.guard.setCap(BOT, null);
    const reads = h.world.reads;
    await h.guard.reconcile();
    assert.equal(
      h.world.reads,
      reads,
      "a cap that was removed with nothing left to switch on leaves nothing to reconcile",
    );
  } finally {
    await h.cleanup();
  }
});

test("a view with no cap makes no call to T3 at all: no prices, no ledger refresh, no routines", async () => {
  const h = await harness();
  try {
    const view = await h.guard.view();
    assert.equal(view.pricedModels, 0, "nothing was priced, because nothing is shown in money");
    await h.guard.view();
    assert.deepEqual([h.world.priceReads, h.world.beforeViews, h.world.reads], [0, 0, 0]);
    await h.guard.view({ fresh: true });
    assert.ok(h.world.priceReads > 0, "a screen that shows money gets the prices");
    const prices = h.world.priceReads;
    await h.guard.setCap(BOT, 5);
    await h.guard.view();
    assert.ok(h.world.priceReads > prices, "and so does a person who has a cap");
  } finally {
    await h.cleanup();
  }
});

test("an empty price book is remembered for five minutes, not thirty seconds", async () => {
  let clock = 0;
  let calls = 0;
  const source = createPriceSource({
    call: async () => {
      calls += 1;
      return { settings: {}, buckets: [] };
    },
    today: async () => ({ day: DAY, zone: "UTC" }),
    now: () => clock,
  });
  await source();
  const first = calls;
  clock = 4 * 60_000;
  await source();
  assert.equal(calls, first, "four minutes later it is not asked again");
  clock = 6 * 60_000;
  await source();
  assert.ok(calls > first, "but it is asked again, T3 may have been starting");
});

test("a webhook on a routine nothing holds never asks T3 for its routines", async () => {
  const h = await harness();
  try {
    assert.deepEqual(await h.guard.mayRun("daily"), { ok: true });
    assert.deepEqual(await h.guard.mayRun("off-by-user"), { ok: true }, "T3 decides about a routine that is just off");
    assert.equal(h.world.reads, 0);
    await h.guard.setCap(BOT, 5);
    await h.guard.mayRun("daily");
    assert.equal(h.world.reads, 0, "a cap that is not paused holds nothing either");
  } finally {
    await h.cleanup();
  }
});

test("a webhook on a routine a paused cap holds says so; only a routine it has never heard of asks T3", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    const reads = h.world.reads;
    assert.deepEqual(await h.guard.mayRun("daily"), { ok: false, why: "paused" });
    assert.equal(h.world.reads, reads, "a routine the guard knows is answered from what it knows");
    h.world.tasks.push({ id: "created-later", title: "New", enabled: true, threadId: null });
    assert.deepEqual(await h.guard.mayRun("created-later"), { ok: false, why: "paused" });
    assert.equal(h.world.reads, reads + 1);
  } finally {
    await h.cleanup();
  }
});

test("a routine's own paused cap holds it without asking T3", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "routine", task: "daily" }, 1);
    h.world.entries.push(usd(2, { task: "daily", run: "r1", source: "routine" }));
    await h.guard.judgeAll();
    const reads = h.world.reads;
    assert.deepEqual(await h.guard.mayRun("daily"), { ok: false, why: "paused" });
    assert.deepEqual(await h.guard.mayRun("weekly"), { ok: true });
    assert.equal(h.world.reads, reads);
  } finally {
    await h.cleanup();
  }
});

test("an 80% warning is one per period: more spend brings no second push, 'seen' is kept, a new month warns again", async () => {
  const h = await harness();
  try {
    await h.guard.setCap(BOT, 10);
    h.world.entries.push(usd(8.2));
    await h.guard.judgeAll();
    h.world.entries.push(usd(0.3));
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["warned"],
    );
    const warned = (await h.guard.view()).caps["bot:scout"]!;
    assert.equal(warned.state.phase, "warned");
    assert.equal(warned.warnSeenAt, undefined);
    await h.guard.markSeen("bot:scout");
    await h.guard.markSeen("bot:scout");
    h.world.entries.push(usd(0.2));
    await h.guard.judgeAll();
    const seen = (await h.guard.view()).caps["bot:scout"]!;
    assert.equal(typeof seen.warnSeenAt, "string");
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["warned"],
    );
    // The month turns over and the bot is at 85% again: a new warning, unseen.
    h.world.clock = Date.parse("2027-01-05T12:00:00Z");
    h.world.entries.push(usd(8.5, { day: "2027-01-05" }));
    await h.guard.judgeAll();
    const next = (await h.guard.view()).caps["bot:scout"]!;
    assert.equal(next.state.phase, "warned");
    assert.equal(next.warnSeenAt, undefined);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["warned", "warned"],
    );
    await assert.rejects(h.guard.markSeen("bot:nobody"), /No cap/);
  } finally {
    await h.cleanup();
  }
});
