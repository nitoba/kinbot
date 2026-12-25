// What an account paid by use spends while a bot answers (#423): T3 keeps only the last step of a running turn, and the limit has to see
// all of them, also across a restart, without counting any twice.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createReserveMeter, type ThreadFrame } from "./reserve-meter.mts";
import { atLimit, paidUseOf, roomFor } from "./reserve-spend.mts";

const GEMINI = { instanceId: "google", model: "gemini" };
const PRICES = { gemini: { input: 2, output: 12, cacheRead: 0.2 } };
const reading = (inputTokens: number, outputTokens: number, cachedInputTokens = 0) => ({
  usedTokens: inputTokens + outputTokens,
  inputTokens,
  outputTokens,
  cachedInputTokens,
});
const turn = (tokenUsage: object | undefined, more: object = {}): ThreadFrame => ({
  kind: "event",
  event: { type: "provider-turn.updated", payload: { id: "p1", status: "running", tokenUsage, ...more } },
});
const item = (id: string) => ({ id, type: "dynamic_tool", status: "completed", providerTurnId: "p1" });

async function world(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-meter-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = () => {
    const seen: { say?: (frame: ThreadFrame) => void; used: number } = { used: 0 };
    const meter = createReserveMeter({
      file: path.join(dir, "reserve-meter.json"),
      day: () => "2026-12-24",
      retryMs: 1,
      onUse: () => void seen.used++,
      stream: async (_threadId, onFrame) => {
        seen.say = onFrame;
        return { done: new Promise(() => {}), cancel: () => {} };
      },
    });
    t.after(() => meter.stop());
    return {
      meter,
      say: (frame: ThreadFrame) => seen.say!(frame),
      used: () => seen.used,
      async follow() {
        meter.follow(new Map([["t1", GEMINI]]));
        while (!seen.say) await new Promise((resolve) => setTimeout(resolve, 1));
      },
      cost: async () =>
        paidUseOf({
          entries: [],
          running: [],
          metered: await meter.on("google"),
          prices: PRICES,
          instanceId: "google",
          model: "gemini",
          today: "2026-12-24",
        }),
    };
  };
  return { make };
}

test("sixty steps cost sixty steps, not the last one; one reported twice is one", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  for (let step = 0; step < 60; step++) {
    w.say(turn(reading(100_000 + step, 100)));
    w.say(turn(reading(100_000 + step, 834))); // the same step, longer
  }
  const { usd, next } = await w.cost();
  assert.ok(Math.abs(usd - 12.6) < 0.05, `US$ ${usd}`);
  assert.ok(Math.abs(next! - 0.21) < 0.01, `the next one is another US$ ${next}`);
  assert.ok(w.used() > 0, "the limit is looked at as it is used");
  assert.equal(atLimit({ usd: 9.4, unpriced: false, next: 0.4 }, 10), true);
});

test("a restart in the middle keeps what was spent, and makes up for the steps nobody saw", async (t) => {
  const { make } = await world(t);
  const before = make();
  await before.follow();
  for (let step = 0; step < 5; step++) before.say(turn(reading(100_000 + step, 834)));
  const five = (await before.cost()).usd;
  await new Promise((resolve) => setTimeout(resolve, 900));
  before.meter.stop();
  const after = make();
  await after.follow();
  assert.ok((await after.cost()).usd >= five);
  after.say({
    kind: "snapshot",
    projection: {
      turnItems: Array.from({ length: 12 }, (_, index) => item(`i${index}`)),
      providerTurns: [{ id: "p1", status: "running", tokenUsage: reading(100_020, 834) }],
    },
  });
  assert.ok((await after.cost()).usd >= (five / 5) * 12 * 0.99, "twelve things done are at least twelve steps");
});

test("the end of a turn says all it used, and the ledger's count of the same turn isn't added to it", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  w.say(turn(reading(100_000, 100)));
  w.say(
    turn(reading(100_000, 100), {
      status: "completed",
      completedAt: "2026-12-24T13:00:00Z",
      turnTokenUsage: { usageStatus: "complete", inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 0 },
    }),
  );
  const metered = await w.meter.on("google");
  const entry = {
    key: "t1:p1",
    day: "2026-12-24",
    bot: "a",
    source: "you" as const,
    model: "gemini",
    instance: "google",
  };
  const both = paidUseOf({
    entries: [{ ...entry, input: 500_000, cached: 500_000, cacheWrite: 0, output: 0 }],
    running: [],
    metered,
    prices: PRICES,
    instanceId: "google",
    model: "gemini",
    today: "2026-12-24",
  });
  assert.ok(Math.abs(both.usd - 1.1) < 0.001);
  assert.equal(both.next, undefined);
});

test("a turn that works on and reports nothing is seen as one", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  for (const id of ["a", "b", "c"]) w.say({ kind: "event", event: { type: "turn-item.updated", payload: item(id) } });
  w.say(turn(undefined));
  assert.equal(w.meter.blind("t1"), true);
  w.say(turn(reading(1000, 1)));
  assert.equal(w.meter.blind("t1"), false);
});

test("an answer of before isn't the one going now: what it did makes nothing blind and costs nothing", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  const old = (id: string) => ({ ...item(id), providerTurnId: "p0" });
  const open = (more: object[] = []): ThreadFrame => ({
    kind: "snapshot",
    projection: {
      turnItems: [...Array.from({ length: 30 }, (_, at) => old(`o${at}`)), item("a")],
      providerTurns: [{ id: "p0", status: "completed", completedAt: "2026-12-24T12:00:00Z" }, ...more],
    },
  });
  w.say(open());
  assert.equal(w.meter.blind("t1"), false);
  w.say(open([{ id: "p1", status: "running" }]));
  assert.equal(w.meter.blind("t1"), false, "one thing done is no silence yet");
  for (const id of ["b", "c"]) w.say({ kind: "event", event: { type: "turn-item.updated", payload: item(id) } });
  assert.equal(w.meter.blind("t1"), true);
  w.say(turn(undefined, { status: "completed", completedAt: "2026-12-24T13:00:00Z" }));
  w.say({ kind: "event", event: { type: "turn-item.updated", payload: item("late") } });
  assert.equal(w.meter.blind("t1"), false, "it ended");
});

test("a gateway that comes back doesn't take an answer that ended meanwhile for one going", async (t) => {
  const { make } = await world(t);
  const before = make();
  await before.follow();
  before.say(turn(reading(100_000, 834)));
  await new Promise((resolve) => setTimeout(resolve, 900));
  const after = make();
  const [entry] = await after.meter.on("google");
  assert.equal(entry?.running, false);
  assert.equal((await after.cost()).next, undefined);
});

test("one more step is that of every answer going, and the last one still counts after a stop", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  w.say(turn(reading(100_000, 0)));
  w.say(turn(reading(100_000, 0), { id: "p2" }));
  const both = await w.cost();
  assert.ok(Math.abs(both.next! - 0.4) < 0.001, `${both.next}`);
  w.say(turn(reading(100_000, 0), { status: "interrupted", completedAt: "2026-12-24T13:00:00Z" }));
  w.say(turn(reading(100_000, 0), { id: "p2", status: "interrupted", completedAt: "2026-12-24T13:00:00Z" }));
  const stopped = await w.cost();
  assert.equal(stopped.next, undefined);
  assert.ok(Math.abs(stopped.step! - 0.2) < 0.001);
  // US$ 0.40 of 0.55: under the limit, and one more step isn't.
  assert.equal(atLimit(stopped, 0.55), false);
  assert.equal(roomFor(stopped, 0.55), false, "or it would go on, stop and go on");
});

test("what was read anew counts as a cache write until T3 says; Claude's helpers when it does, and a wider margin before", async (t) => {
  const w = (await world(t)).make();
  await w.follow();
  const cost = async () =>
    paidUseOf({
      entries: [],
      running: [],
      metered: await w.meter.on("google"),
      prices: { gemini: { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 } },
      instanceId: "google",
      model: "gemini",
      today: "2026-12-24",
    });
  w.say(turn(reading(1_000_000, 0)));
  assert.equal((await cost()).usd, 5);
  w.say(
    turn(reading(1_000_000, 0), {
      status: "completed",
      completedAt: "2026-12-24T13:00:00Z",
      turnTokenUsage: {
        usageStatus: "complete",
        inputTokens: 1_000_000,
        outputTokens: 0,
        otherUsage: { inputTokens: 500_000, outputTokens: 100_000 },
      },
    }),
  );
  assert.equal((await cost()).usd, 8);
  assert.equal(atLimit({ usd: 8.6, unpriced: false }, 10, "claudeAgent"), true);
  assert.equal(atLimit({ usd: 8.6, unpriced: false }, 10, "opencode"), false);
});

test("a price T3 forgot is the one the limit was accepted with", () => {
  const spent = {
    entries: [
      {
        key: "1",
        day: "2026-12-24",
        bot: "a",
        source: "you" as const,
        model: "gemini",
        instance: "google",
        input: 1e6,
        cached: 0,
        cacheWrite: 0,
        output: 0,
      },
    ],
    running: [],
    prices: {},
    instanceId: "google",
    model: "gemini",
    today: "2026-12-24",
  };
  assert.equal(paidUseOf(spent).unpriced, true);
  assert.deepEqual(paidUseOf({ ...spent, price: PRICES.gemini }), { usd: 2, unpriced: false });
});
