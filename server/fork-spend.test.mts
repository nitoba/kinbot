// fork: cap enforcement (server/fork-spend.mts) against a fake T3: what a cap does to runs and routines, and that T3's
// scheduler and the guard's own state never disagree about what may fire.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PriceBook } from "../shared/spend.mts";
import type { UsageEntry } from "./bot-usage.mts";
import {
  buildSpendView,
  createPriceSource,
  createSpendGuard,
  spendEntry,
  type GuardTask,
  type GuardThread,
  type SpendNotice,
} from "./fork-spend.mts";

const DAY = "2026-12-07";
const NOW = Date.parse(`${DAY}T12:00:00Z`);
// One million input tokens cost $1 and one million output tokens $5, so a test says its dollars in tokens.
const PRICES: PriceBook = { priced: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } };
const usd = (dollars: number, over: Partial<UsageEntry> = {}): UsageEntry => ({
  key: `k${Math.random()}`,
  day: DAY,
  bot: "scout",
  source: "you",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  thread: "main",
  ...over,
});

async function harness(
  opts: { tasks?: GuardTask[]; prices?: PriceBook; ownerOf?: (t: GuardThread) => string | null } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), "fork-spend-"));
  const file = path.join(dir, "spend-caps.json");
  const world = {
    entries: [] as UsageEntry[],
    tasks: opts.tasks ?? [
      { id: "daily", title: "Daily", enabled: true, threadId: null },
      { id: "weekly", title: "Weekly", enabled: true, threadId: null },
      { id: "off-by-user", title: "Off", enabled: false, threadId: null },
    ],
    notices: [] as SpendNotice[],
    interrupts: [] as string[],
    switches: [] as string[],
    clock: NOW,
    failSwitch: false,
  };
  const make = () =>
    createSpendGuard({
      file,
      ledger: { entries: async () => world.entries },
      refresh: async () => {},
      prices: async () => opts.prices ?? PRICES,
      tasks: async () => world.tasks.map((task) => ({ ...task })),
      tasksOfBot: async (slug, tasks) => (slug === "scout" ? tasks.map((task) => task.id) : []),
      ownerOf: async (thread) => (opts.ownerOf ? opts.ownerOf(thread) : thread.id.startsWith("main") ? "scout" : null),
      t3: {
        setTaskEnabled: async (id, enabled) => {
          if (world.failSwitch) throw new Error("T3 is away");
          world.switches.push(`${id}:${enabled}`);
          const task = world.tasks.find((entry) => entry.id === id);
          if (task) task.enabled = enabled;
        },
        interrupt: async (threadId, runId) => void world.interrupts.push(`${threadId}:${runId}`),
      },
      notify: async (notice) => void world.notices.push(notice),
      zone: async () => "UTC",
      now: () => world.clock,
      settleDelayMs: 0,
      log: () => {},
    });
  return { world, file, guard: make(), reopen: make, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const running = (id: string, runId = "run-1"): GuardThread => ({
  id,
  status: "running",
  activityRunStatus: "running",
  activeRunId: runId,
});
const idle = (id: string): GuardThread => ({ id, status: "idle", activityRunStatus: null, activeRunId: null });
const settleLoop = () => new Promise((resolve) => setTimeout(resolve, 20));

test("80% sends one warning for the period and 100% pauses once, with what it did to T3", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 10);
    h.world.entries.push(usd(8));
    await h.guard.judgeAll();
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["warned"],
    );
    h.world.entries.push(usd(2.5));
    await h.guard.judgeAll();
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["warned", "paused"],
    );
    // Both enabled routines are off in T3; the one the person had switched off was never touched.
    assert.deepEqual(h.world.switches, ["daily:false", "weekly:false"]);
    const view = await h.guard.view();
    assert.equal(view.caps["bot:scout"]!.state.phase, "paused");
    assert.equal(view.caps["bot:scout"]!.spentUsd, 10.5);
  } finally {
    await h.cleanup();
  }
});

test("a paused bot's next run is stopped before it spends, and its running one is interrupted", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-live") });
    await settleLoop();
    assert.deepEqual(h.world.interrupts, [], "under the limit nothing is stopped");
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    assert.deepEqual(h.world.interrupts, ["main:run-live"]);
    // The person types again: the new run is stopped at once, and only once.
    h.guard.noticeShell({ kind: "thread.updated", thread: idle("main") });
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-next") });
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "run-next") });
    await settleLoop();
    assert.deepEqual(h.world.interrupts, ["main:run-live", "main:run-next"]);
    // A thread of another bot is left alone.
    h.guard.noticeShell({ kind: "thread.updated", thread: running("elsewhere", "run-x") });
    await settleLoop();
    assert.equal(h.world.interrupts.length, 2);
  } finally {
    await h.cleanup();
  }
});

test("Continue anyway lets the bot work again and switches back on only what the cap switched off", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    await h.guard.continueAnyway("bot:scout");
    assert.deepEqual(
      h.world.tasks.map((t) => [t.id, t.enabled]),
      [
        ["daily", true],
        ["weekly", true],
        ["off-by-user", false],
      ],
    );
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused", "resumed"],
    );
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "after") });
    h.world.entries.push(usd(50));
    await h.guard.judgeAll();
    await settleLoop();
    assert.deepEqual(h.world.interrupts, [], "after Continue anyway nothing stops the bot this month");
    assert.equal((await h.guard.view()).caps["bot:scout"]!.state.phase, "continued");
  } finally {
    await h.cleanup();
  }
});

test("a disabled routine never fires: T3's scheduler and the caps agree after every change", async () => {
  const h = await harness();
  // The invariant: while a cap is paused, every routine it covers is off in T3, and the file says which it switched.
  const agree = async () => {
    const saved = JSON.parse(await readFile(h.file, "utf8")) as {
      caps: Record<string, { state: { phase: string }; disabledTasks?: string[] }>;
    };
    const record = saved.caps["bot:scout"]!;
    for (const task of h.world.tasks) {
      if (record.state.phase === "paused")
        assert.equal(task.enabled, false, `${task.id} must be off while the bot is paused`);
      if (record.disabledTasks?.includes(task.id))
        assert.equal(task.enabled, false, `${task.id} is listed as held, so T3 must have it off`);
    }
  };
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    await agree();
    // Someone switches a routine on in T3 Code, and a new one appears: the next reconcile puts T3 right.
    h.world.tasks.find((t) => t.id === "off-by-user")!.enabled = true;
    h.world.tasks.push({ id: "created-later", title: "New", enabled: true, threadId: null });
    assert.deepEqual(
      (await h.guard.mayRun("created-later")).ok,
      false,
      "a held bot's routine may not run, even before the reconcile",
    );
    await h.guard.reconcile();
    await agree();
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [false, false, false, false],
    );
    for (const task of h.world.tasks)
      assert.equal((await h.guard.mayRun(task.id)).ok, false, `${task.id} must not fire`);
    // Continue anyway: the ones the cap held come back; the one the person switched on before is theirs, so is on too.
    await h.guard.continueAnyway("bot:scout");
    await agree();
    for (const id of ["daily", "weekly", "created-later"])
      assert.equal(h.world.tasks.find((t) => t.id === id)!.enabled, true);
  } finally {
    await h.cleanup();
  }
});

test("a routine the person switched off is not fired by anything: the webhook guard refuses it", async () => {
  const h = await harness();
  try {
    assert.deepEqual(await h.guard.mayRun("off-by-user"), { ok: false, why: "disabled" });
    assert.deepEqual(await h.guard.mayRun("daily"), { ok: true });
    assert.deepEqual(
      await h.guard.mayRun("never-heard-of"),
      { ok: true },
      "T3 decides about a routine this install has no record of",
    );
  } finally {
    await h.cleanup();
  }
});

test("a switch T3 refuses is kept and retried by the reconcile, not forgotten", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.world.failSwitch = true;
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    assert.equal(h.world.tasks[0]!.enabled, true, "T3 was away");
    h.world.failSwitch = false;
    await h.guard.reconcile();
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [false, false, false],
    );
  } finally {
    await h.cleanup();
  }
});

test("a routine's cap counts one run: the run that passes it is stopped and the routine is switched off", async () => {
  const h = await harness({ tasks: [{ id: "daily", title: "Daily", enabled: true, threadId: "main-daily" }] });
  try {
    await h.guard.setCap({ kind: "routine", task: "daily" }, 2);
    h.world.entries.push(usd(1, { task: "daily", run: "run-1", thread: "main-daily", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal(h.world.notices.length, 0, "run 1 is at 50%");
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main-daily", "run-2") });
    await settleLoop();
    h.world.entries.push(usd(2.5, { task: "daily", run: "run-2", thread: "main-daily", source: "routine" }));
    await h.guard.judgeAll();
    assert.deepEqual(
      h.world.notices.map((n) => `${n.kind}:${n.key}`),
      ["paused:routine:daily"],
    );
    assert.equal(h.world.tasks[0]!.enabled, false);
    // Run 1's $1 and run 2's $2.50 are separate: the cap is not a total.
    const view = await h.guard.view();
    assert.equal(view.caps["routine:daily"]!.spentUsd, 2.5);
    assert.equal(view.caps["routine:daily"]!.period, "run-2");
    await h.guard.continueAnyway("routine:daily");
    assert.equal(h.world.tasks[0]!.enabled, true);
    // The next run starts a new period, with its own count.
    h.world.entries.push(usd(0.5, { task: "daily", run: "run-3", thread: "main-daily", source: "routine" }));
    await h.guard.judgeAll();
    assert.equal((await h.guard.view()).caps["routine:daily"]!.state.phase, "ok");
  } finally {
    await h.cleanup();
  }
});

test("a long turn with no output pauses the bot and stops the run (the anomaly kill switch)", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 100);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "stuck") });
    await settleLoop();
    h.world.clock += 19 * 60_000;
    await h.guard.watchAnomalies();
    assert.deepEqual(h.world.interrupts, [], "19 minutes is still fine");
    h.world.clock += 2 * 60_000;
    await h.guard.watchAnomalies();
    await h.guard.watchAnomalies();
    assert.deepEqual(h.world.interrupts, ["main:stuck"]);
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
    const notice = h.world.notices[0]!;
    assert.deepEqual(notice.kind === "paused" && notice.cause, { kind: "anomaly", why: "stalled" });
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [false, false, false],
    );
  } finally {
    await h.cleanup();
  }
});

test("progress resets the stall clock, and the minutes are the person's to set", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 100);
    await h.guard.setStallMinutes(5);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "r") });
    await settleLoop();
    h.world.clock += 4 * 60_000;
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "r") });
    await settleLoop();
    h.world.clock += 4 * 60_000;
    await h.guard.watchAnomalies();
    assert.deepEqual(h.world.interrupts, []);
    h.world.clock += 2 * 60_000;
    await h.guard.watchAnomalies();
    assert.deepEqual(h.world.interrupts, ["main:r"]);
  } finally {
    await h.cleanup();
  }
});

test("a run that read millions of tokens and wrote almost nothing is stopped as heavy-context", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 1000);
    h.guard.noticeShell({ kind: "thread.updated", thread: running("main", "heavy") });
    await settleLoop();
    h.world.entries.push(usd(3, { run: "heavy", output: 50 }));
    await h.guard.watchAnomalies();
    assert.deepEqual(h.world.interrupts, ["main:heavy"]);
    const notice = h.world.notices.at(-1)!;
    assert.deepEqual(notice.kind === "paused" && notice.cause, { kind: "anomaly", why: "heavy-context" });
  } finally {
    await h.cleanup();
  }
});

test("caps survive a restart: a paused bot stays paused and nobody is told twice", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    const again = h.reopen();
    await again.judgeAll();
    assert.equal((await again.view()).caps["bot:scout"]!.state.phase, "paused");
    assert.deepEqual(
      h.world.notices.map((n) => n.kind),
      ["paused"],
    );
    // A new month starts the bot's cap over.
    h.world.clock = Date.parse("2027-01-02T09:00:00Z");
    h.world.entries.push(usd(0.1, { day: "2027-01-02" }));
    await again.judgeAll();
    assert.equal((await again.view()).caps["bot:scout"]!.state.phase, "ok");
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [true, true, false],
    );
  } finally {
    await h.cleanup();
  }
});

test("removing a cap on a paused bot lets it work, and a bad limit is refused", async () => {
  const h = await harness();
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 5);
    h.world.entries.push(usd(6));
    await h.guard.judgeAll();
    await h.guard.setCap({ kind: "bot", bot: "scout" }, null);
    assert.deepEqual(
      h.world.tasks.map((t) => t.enabled),
      [true, true, false],
    );
    assert.deepEqual((await h.guard.view()).caps, {});
    for (const bad of [0, -1, Number.NaN, 2e6])
      await assert.rejects(h.guard.setCap({ kind: "bot", bot: "scout" }, bad), /dollars/);
  } finally {
    await h.cleanup();
  }
});

test("with no price from T3 a cost is unknown, never zero: the view says so and a USD cap has nothing to count", async () => {
  const h = await harness({ prices: {} });
  try {
    await h.guard.setCap({ kind: "bot", bot: "scout" }, 1);
    h.world.entries.push(usd(500));
    await h.guard.judgeAll();
    const view = await h.guard.view();
    assert.equal(view.pricedModels, 0);
    assert.equal(view.bots.scout!.month.usd, 0);
    assert.equal(view.bots.scout!.month.unpricedTokens, 500_000_000);
    assert.equal(view.caps["bot:scout"]!.unpricedTokens, 500_000_000);
    assert.equal(view.caps["bot:scout"]!.state.phase, "ok");
    assert.deepEqual(h.world.notices, []);
  } finally {
    await h.cleanup();
  }
});

test("the view gives spend per bot window, chat and routine run", () => {
  const entries = [
    usd(1, { thread: "c1" }),
    usd(2, { thread: "c2", day: "2026-12-02" }),
    usd(3, { thread: "c3", task: "daily", run: "r1", source: "routine" }),
    usd(4, { thread: "c3", task: "daily", run: "r2", source: "routine", day: "2026-11-20" }),
  ].map(spendEntry);
  const view = buildSpendView({ entries, prices: PRICES, today: DAY, zone: "UTC", caps: {}, stallMinutes: 20 });
  assert.deepEqual([view.bots.scout!.today.usd, view.bots.scout!.week.usd, view.bots.scout!.month.usd], [4, 6, 6]);
  assert.equal(view.chats.c2!.spend.usd, 2);
  assert.deepEqual(Object.fromEntries(Object.entries(view.runs.daily!).map(([run, s]) => [run, s.usd])), {
    r1: 3,
    r2: 4,
  });
});

test("a provider T3 stops pricing falls back to cost unknown on the next read, not the old price forever", async () => {
  let answer: unknown = {
    settings: { usagePriceOverrides: { m: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 } } },
  };
  let clock = 0;
  const source = createPriceSource({
    call: async (tag) => (tag === "server.getConfig" ? answer : { buckets: [] }),
    today: async () => ({ day: DAY, zone: "UTC" }),
    now: () => clock,
    ttlMs: 1000,
  });
  assert.deepEqual(Object.keys(await source()), ["m"]);
  answer = { settings: {} };
  clock = 500;
  assert.deepEqual(Object.keys(await source()), ["m"], "inside the ttl the answer is reused");
  clock = 2000;
  assert.deepEqual(Object.keys(await source()), []);
  const failing = createPriceSource({
    call: async () => {
      throw new Error("T3 is away");
    },
    today: async () => ({ day: DAY, zone: "UTC" }),
  });
  assert.deepEqual(await failing(), {});
});
