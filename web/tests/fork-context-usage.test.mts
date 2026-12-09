// fork: the context meter's reading (#65): which number is "how full", the bands at 60 and 80, the states with no
// percentage, T3's order of preference, a compaction newer than the usage, what a summary in flight or failed looks
// like, when the strip shows and when a Dismiss ends, and the usage a projection and its events carry.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bandOf,
  factsFromProjection,
  factsWithEvent,
  fullest,
  isCompactMessage,
  NO_FACTS,
  parseFacts,
  readContext,
  stripOf,
  summarizingOf,
  tokensLabel,
  type UsageFacts,
} from "../src/lib/fork/contextUsage.ts";

const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00.000Z`;
const facts = (used: number, max: number | null = 200_000, minute = 5): UsageFacts => ({
  turn: { used, max, at: at(minute) },
  thread: null,
});
const done = { id: "r1", status: "completed" };
const compactionItem = (status: string) => ({ type: "compaction", runId: "rc", status });
const okReading = (pct: number) => ({ kind: "ok", used: pct * 2000, max: 200_000, pct, band: bandOf(pct) }) as const;

test("bands: neutral under 60, amber from 60 to 80, red above 80, on the rounded number", () => {
  assert.equal(bandOf(0), "calm");
  assert.equal(bandOf(59), "calm");
  assert.equal(bandOf(60), "warm");
  assert.equal(bandOf(80), "warm");
  assert.equal(bandOf(81), "hot");
  assert.equal(bandOf(100), "hot");
  const reading = readContext(facts(159_400), [], [done]); // 79.7 % reads as 80 %: amber, as the number says
  assert.deepEqual(reading, { kind: "ok", used: 159_400, max: 200_000, pct: 80, band: "warm" });
  assert.equal((readContext(facts(162_000), [], [done]) as { band: string }).band, "hot");
});

test("the number is the context at the last turn, never what the chat has cost so far", () => {
  const cumulative = {
    turn: { used: 48_000, max: 200_000, at: at(9) },
    thread: { used: 48_000, max: 200_000, at: at(9) },
  };
  // totalProcessedTokens and the sum of every turn are not read: a snapshot only has `used` and `max`.
  const projection = {
    providerTurns: [
      { updatedAt: at(1), tokenUsage: { usedTokens: 20_000, maxTokens: 200_000, updatedAt: at(1) } },
      {
        updatedAt: at(9),
        tokenUsage: { usedTokens: 48_000, maxTokens: 200_000, totalProcessedTokens: 900_000, updatedAt: at(9) },
      },
    ],
  };
  assert.deepEqual(factsFromProjection(projection).turn, cumulative.turn);
  const reading = readContext(factsFromProjection(projection), [], [done]);
  assert.equal(reading.kind === "ok" && reading.pct, 24);
});

test("no usage yet is an empty ring; a finished turn with no usage is unreadable; an unknown window is tokens only", () => {
  assert.deepEqual(readContext(NO_FACTS, [], []), { kind: "none" });
  assert.deepEqual(readContext(undefined, [], [{ id: "r", status: "running" }]), { kind: "none" });
  assert.deepEqual(readContext(NO_FACTS, [], [done]), { kind: "unreadable" });
  assert.deepEqual(readContext(facts(58_000, null), [], [done]), { kind: "tokens", used: 58_000 });
  // a window of 0 is no window
  assert.deepEqual(readContext(facts(58_000, 0), [], [done]), { kind: "tokens", used: 58_000 });
});

test("T3's order: the newest turn's usage, then the provider thread's, then a compaction's count", () => {
  const thread: UsageFacts = { turn: null, thread: { used: 100_000, max: 200_000, at: at(3) } };
  assert.equal(
    readContext(thread, [], [done]).kind === "ok" && (readContext(thread, [], [done]) as { pct: number }).pct,
    50,
  );
  const both: UsageFacts = { turn: { used: 20_000, max: 200_000, at: at(4) }, thread: thread.thread };
  assert.equal((readContext(both, [], [done]) as { pct: number }).pct, 10);
  const compaction = { type: "compaction", status: "completed", afterTokenCount: 30_000, completedAt: at(2) };
  assert.deepEqual(readContext(NO_FACTS, [compaction], [done]), { kind: "tokens", used: 30_000 });
});

test("a summary newer than every usage shows its drop at once; a newer turn takes over again", () => {
  const compaction = {
    type: "compaction",
    status: "completed",
    beforeTokenCount: 168_000,
    afterTokenCount: 12_000,
    completedAt: at(10),
  };
  const reading = readContext(facts(168_000, 200_000, 5), [compaction], [done]);
  assert.equal(reading.kind === "ok" && reading.pct, 6);
  const after = readContext(facts(20_000, 200_000, 12), [compaction], [done]);
  assert.equal(after.kind === "ok" && after.pct, 10);
  // an unfinished or failed compaction says nothing about size
  const failed = { ...compaction, status: "failed" };
  assert.equal((readContext(facts(168_000), [failed], [done]) as { pct: number }).pct, 84);
});

test("summarizing: running while the /compact turn runs, failed when it fails, idle once anything follows", () => {
  const ask = { type: "user_message", text: "/compact", attachments: [], runId: "rc", ordinal: 5 };
  assert.deepEqual(summarizingOf([ask, compactionItem("inProgress")], [{ id: "rc", status: "running" }]), {
    state: "running",
  });
  assert.deepEqual(summarizingOf([ask], [{ id: "rc", status: "queued" }]), { state: "running" });
  assert.deepEqual(summarizingOf([ask, compactionItem("completed")], [{ id: "rc", status: "completed" }]), {
    state: "idle",
  });
  assert.deepEqual(summarizingOf([ask, compactionItem("failed")], [{ id: "rc", status: "failed" }]), {
    state: "failed",
    runId: "rc",
  });
  assert.deepEqual(summarizingOf([ask], [{ id: "rc", status: "interrupted" }]), { state: "failed", runId: "rc" });
  // the person wrote again (or tried again and it worked): the failure is history
  const next = { type: "user_message", text: "carry on", runId: "r9", ordinal: 6 };
  assert.deepEqual(summarizingOf([ask, compactionItem("failed"), next], [{ id: "rc", status: "failed" }]), {
    state: "idle",
  });
  assert.deepEqual(summarizingOf([], []), { state: "idle" });
  assert.deepEqual(summarizingOf([{ type: "user_message", text: "hello", runId: "r1", ordinal: 1 }], [done]), {
    state: "idle",
  });
});

test("only a message that says just /compact is the summary request", () => {
  assert.equal(isCompactMessage({ type: "user_message", text: " /Compact ", attachments: [] }), true);
  assert.equal(isCompactMessage({ type: "user_message", text: "/compact please" }), false);
  assert.equal(isCompactMessage({ type: "user_message", text: "/compact", attachments: [{}] }), false);
  assert.equal(isCompactMessage({ type: "assistant_message", text: "/compact" }), false);
});

test("the strip: past 80 only, hidden by Dismiss until 90, and a dismissal at 90 or more stays", () => {
  assert.equal(stripOf(okReading(80), null), null);
  assert.equal(stripOf(okReading(81), null), "getting-full");
  assert.equal(stripOf(okReading(89), null), "getting-full");
  assert.equal(stripOf(okReading(90), null), "ninety");
  assert.equal(stripOf(okReading(84), 84), null);
  assert.equal(stripOf(okReading(89), 84), null);
  assert.equal(stripOf(okReading(90), 84), "ninety");
  assert.equal(stripOf(okReading(95), 91), null);
  assert.equal(stripOf({ kind: "tokens", used: 900_000 }, null), null);
  assert.equal(stripOf({ kind: "none" }, null), null);
});

test("token labels and the fullest of several readings", () => {
  assert.deepEqual([840, 12_400, 168_000, 1_250_000].map(tokensLabel), ["840", "12k", "168k", "1.3M"]);
  const rows = [
    { name: "Atlas", reading: readContext(facts(168_000), [], [done]) },
    { name: "Dev", reading: readContext(facts(82_000), [], [done]) },
    { name: "Local", reading: readContext(facts(900_000, null), [], [done]) },
    { name: "New", reading: readContext(NO_FACTS, [], []) },
  ];
  assert.equal(fullest(rows)?.name, "Atlas");
  assert.equal(fullest(rows.slice(2))?.name, "Local");
  assert.equal(fullest([]), null);
});

test("usage rides on the projection and on provider-turn and provider-thread events, and only the newer wins", () => {
  const first = factsWithEvent(undefined, {
    type: "provider-turn.updated",
    payload: { updatedAt: at(1), tokenUsage: { usedTokens: 10_000, maxTokens: 200_000, updatedAt: at(1) } },
  });
  assert.equal(first.turn?.used, 10_000);
  const older = factsWithEvent(first, {
    type: "provider-turn.updated",
    payload: { tokenUsage: { usedTokens: 1, updatedAt: at(0) } },
  });
  assert.equal(older, first, "an older snapshot changes nothing, and not even the object");
  const newer = factsWithEvent(first, {
    type: "provider-turn.updated",
    payload: { tokenUsage: { usedTokens: 40_000, maxTokens: 200_000, updatedAt: at(2) } },
  });
  assert.equal(newer.turn?.used, 40_000);
  const thread = factsWithEvent(newer, {
    type: "provider-thread.updated",
    payload: { updatedAt: at(3), contextUsage: { usedTokens: 77, maxTokens: 100 } },
  });
  assert.equal(thread.thread?.used, 77);
  assert.equal(factsWithEvent(thread, { type: "run.updated", payload: {} }), thread);
  assert.deepEqual(factsFromProjection(null), NO_FACTS);
  assert.deepEqual(factsFromProjection({ providerTurns: [{ updatedAt: at(1) }] }), NO_FACTS);
});

test("what a cached copy holds is trusted only in the shape this file writes", () => {
  assert.deepEqual(parseFacts({ turn: { used: 5, max: 10, at: "x" }, thread: { used: "no" } }), {
    turn: { used: 5, max: 10, at: "x" },
    thread: null,
  });
  assert.deepEqual(parseFacts("junk"), NO_FACTS);
  assert.deepEqual(parseFacts({ turn: { used: -1 } }), NO_FACTS);
});

test("T3's own idle compaction and another bot's /compact are automatic: running says so, a failure is no strip", () => {
  const idle = {
    type: "user_message",
    text: "/compact",
    createdBy: "agent",
    creationSource: "server",
    runId: "rc",
    ordinal: 5,
  };
  assert.deepEqual(summarizingOf([idle], [{ id: "rc", status: "running" }]), { state: "running", automatic: true });
  assert.deepEqual(summarizingOf([idle, compactionItem("failed")], [{ id: "rc", status: "failed" }]), {
    state: "idle",
  });
  const peer = { ...idle, creationSource: "web", senderThreadId: "bm" };
  assert.deepEqual(summarizingOf([peer], [{ id: "rc", status: "interrupted" }]), { state: "idle" });
});

test("the window comes from whichever snapshot knows it: a turn without maxTokens still reads as a percentage", () => {
  const mixed: UsageFacts = {
    turn: { used: 50_000, max: null, at: at(6) },
    thread: { used: 40_000, max: 200_000, at: at(5) },
  };
  assert.deepEqual(readContext(mixed, [], [done]), { kind: "ok", used: 50_000, max: 200_000, pct: 25, band: "calm" });
});
