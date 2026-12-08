// fork: the five states a routine run can have (shared/fork-routine-run-state.mts), from T3's own evidence.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyRuns,
  duplicateGap,
  dispatchedAtOf,
  findMissed,
  healthDots,
  nextWatch,
  openMissed,
  outcomeOf,
  RUN_STATES,
  slotsBetween,
  T3_HELD_ERROR,
  T3_MISSED_ERROR,
  type MissedTask,
  type RunRow,
} from "../shared/fork-routine-run-state.mts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-07T08:00:00.000Z");
/** Every 30 minutes: the gap inside which two dispatches are one slot is half of it. */
const every30 = () => duplicateGap({ schedule: { type: "interval", everyMs: 30 * MIN } });
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();
const run = (id: string, minutes: number, status: string, over: Partial<RunRow> = {}): RunRow => ({
  id,
  taskId: "task",
  at: at(minutes),
  status,
  trigger: "scheduled",
  source: "execution",
  ...over,
});

test("a finished run is ok, one that ended with (pass) is quiet, one that failed is failed", () => {
  assert.deepEqual(RUN_STATES, ["ok", "quiet", "failed", "missed", "duplicated"]);
  const states = classifyRuns([run("a", 0, "completed"), run("b", 60, "passed"), run("c", 120, "failed")]);
  assert.deepEqual(
    states.map((row) => [row.id, row.state]),
    [
      ["c", "failed"],
      ["b", "quiet"],
      ["a", "ok"],
    ],
  );
});

test("every failure T3 records is failed, a run still going is running, a cancelled run is no result", () => {
  for (const status of ["failed", "interrupted", "rolled_back"])
    assert.equal(outcomeOf({ status, source: "execution" }), "failed", status);
  for (const status of ["queued", "preparing", "starting", "running", "waiting"])
    assert.equal(outcomeOf({ status, source: "execution" }), "running", status);
  assert.equal(outcomeOf({ status: "cancelled", source: "execution" }), null, "the person stopped it on purpose");
  assert.equal(outcomeOf({ status: "unknown", source: "execution" }), null);
});

test("a dispatch T3 calls fine is never an ok run: only the run's own record says ok (T3 #17889)", () => {
  assert.equal(outcomeOf({ status: "dispatched", source: "dispatch" }), null);
  assert.equal(outcomeOf({ status: "dispatch_failed", source: "dispatch" }), "failed");
  // The task said "succeeded" (its dispatch did), the run itself failed: failed is what shows.
  const rows = [run("d", 0, "dispatched", { source: "dispatch", trigger: "unknown" }), run("r", 0, "failed")];
  assert.deepEqual(
    classifyRuns(rows).map((row) => row.state),
    ["failed"],
  );
});

test("a failed dispatch with no execution behind it counts once; with one, the execution speaks", () => {
  const lone = classifyRuns([run("d", 0, "dispatch_failed", { source: "dispatch", trigger: "unknown" })]);
  assert.deepEqual(
    lone.map((row) => row.state),
    ["failed"],
  );
  const both = classifyRuns([
    run("d", 0, "dispatch_failed", { source: "dispatch", trigger: "unknown" }),
    run("r", 0, "completed"),
  ]);
  assert.deepEqual(
    both.map((row) => row.state),
    ["ok"],
  );
});

test("a missed row is missed", () => {
  const rows = classifyRuns([run("m", 0, "missed", { source: "reconcile" })]);
  assert.deepEqual(
    rows.map((row) => row.state),
    ["missed"],
  );
});

test("a second run the scheduler started for the same slot is duplicated; the first keeps what it was", () => {
  const rows = classifyRuns([run("first", 0, "completed"), run("second", 1, "completed")]);
  assert.deepEqual(
    rows.map((row) => [row.id, row.state]),
    [
      ["second", "duplicated"],
      ["first", "ok"],
    ],
  );
  // Far enough apart is another slot.
  assert.deepEqual(
    classifyRuns([run("a", 0, "completed"), run("b", 24 * 60, "completed")]).map((row) => row.state),
    ["ok", "ok"],
  );
});

test("a run someone asked for is never a duplicate of the scheduled one", () => {
  const rows = classifyRuns([
    run("scheduled", 0, "completed"),
    run("now", 1, "completed", { trigger: "manual" }),
    run("hook", 2, "completed", { trigger: "webhook" }),
  ]);
  assert.deepEqual(
    rows.map((row) => row.state),
    ["ok", "ok", "ok"],
  );
});

test("the duplicate window shrinks to half an interval, so a short interval is not all duplicates", () => {
  assert.equal(duplicateGap({ schedule: { type: "fixed_time" } }), 5 * MIN);
  assert.equal(duplicateGap({ schedule: { type: "interval", everyMs: 60 * MIN } }), 5 * MIN);
  assert.equal(duplicateGap({ schedule: { type: "interval", everyMs: 2 * MIN } }), MIN);
  assert.equal(duplicateGap(undefined), 5 * MIN);
  // Every 2 minutes: runs 2 minutes apart are two slots, not one.
  const every2 = (id: string) =>
    id === "task" ? duplicateGap({ schedule: { type: "interval", everyMs: 2 * MIN } }) : 0;
  assert.deepEqual(
    classifyRuns([run("a", 0, "completed"), run("b", 2, "completed")], every2).map((row) => row.state),
    ["ok", "ok"],
  );
  assert.deepEqual(
    classifyRuns([run("a", 0, "completed"), run("b", 0.5, "completed")], every2).map((row) => row.state),
    ["duplicated", "ok"],
  );
});

test("health dots are the last runs, oldest first, with the state of each", () => {
  const rows = [
    run("1", 0, "completed"),
    run("2", 60, "passed"),
    run("3", 120, "failed"),
    run("4", 180, "missed", { source: "reconcile" }),
    run("5", 240, "completed"),
    run("6", 241, "completed"),
    run("7", 300, "running"),
  ];
  assert.deepEqual(
    healthDots(rows, undefined, 5).map((dot) => [dot.id, dot.state]),
    [
      ["3", "failed"],
      ["4", "missed"],
      ["5", "ok"],
      ["6", "duplicated"],
      ["7", "running"],
    ],
  );
  assert.equal(healthDots(rows).length, 7);
});

test("a missed run waits on a person until the routine has run again", () => {
  const now = T0 + 120 * MIN;
  const missed = run("m", 0, "missed", { source: "reconcile", meta: { count: 3, proof: "t3" } });
  assert.deepEqual(openMissed([missed], now), { at: at(0), count: 3 }, "and how many slots that one event passed over");
  assert.equal(openMissed([run("m", 0, "missed", { source: "reconcile" })], now)?.count, 1);
  assert.equal(
    openMissed([missed, run("later", 30, "completed", { trigger: "manual" })], now),
    null,
    "Run now answered it",
  );
  assert.deepEqual(
    openMissed([missed, run("before", -30, "completed")], now),
    { at: at(0), count: 3 },
    "a run from before the slot does not",
  );
  assert.equal(openMissed([missed], T0 + 8 * 86_400_000), null, "a week later it is history");
});

test("a skipped slot is a dot, not an outcome, and never a missed run", () => {
  assert.equal(outcomeOf({ status: "skipped", source: "reconcile" }), "skipped");
  assert.equal(openMissed([run("s", 0, "skipped", { source: "reconcile" })], T0 + MIN), null);
});

// ---- queued runs are not duplicates: the dispatch time is in T3's message id ----

test("T3's message id says when the run was dispatched, and only a message of that task says so", () => {
  const ms = Date.parse("2026-12-07T09:00:00.000Z");
  assert.equal(dispatchedAtOf(`scheduled-task-message:t1:${ms}:scheduled`, "t1"), "2026-12-07T09:00:00.000Z");
  assert.equal(dispatchedAtOf(`scheduled-task-message:t1:${ms}:manual`, "t1"), "2026-12-07T09:00:00.000Z");
  assert.equal(dispatchedAtOf(`scheduled-task-message:t2:${ms}:scheduled`, "t1"), null);
  assert.equal(
    dispatchedAtOf("scheduled-task-message:t1:123:scheduled", "t1"),
    null,
    "not a time T3 could have written",
  );
  assert.equal(dispatchedAtOf(`scheduled-task-message:t1:webhook:abc`, "t1"), null);
  assert.equal(dispatchedAtOf(undefined, "t1"), null);
});

test("two queued runs dispatched an interval apart are not duplicates, however close they started", () => {
  // Every 30 minutes; the first run held the thread, so the second started a minute after the first finished.
  const first = run("first", 0, "completed", { meta: { dispatchedAt: at(-60) } });
  const second = run("second", 1, "completed", { meta: { dispatchedAt: at(-30) } });
  assert.deepEqual(
    classifyRuns([first, second], every30).map((row) => row.state),
    ["ok", "ok"],
  );
  // The same two without the dispatch times (by their starts) would have been called duplicates: that was the false "ran twice".
  assert.deepEqual(
    classifyRuns([run("first", 0, "completed"), run("second", 1, "completed")], every30).map((row) => row.state),
    ["duplicated", "ok"],
  );
  // T3 firing one slot twice dispatches twice within moments.
  const twice = classifyRuns([
    run("a", 30, "completed", { meta: { dispatchedAt: at(0) } }),
    run("b", 31, "completed", { meta: { dispatchedAt: at(0.5) } }),
  ]);
  assert.deepEqual(
    twice.map((row) => row.state),
    ["duplicated", "ok"],
  );
});

// ---- T3's own word for a slot it passed over ----

/** A daily 09:00 routine as T3 shows it: its next run, the last run, and its own words. */
const daily = (over: Partial<MissedTask> = {}): MissedTask => ({
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  nextRunAt: at(60),
  lastRunAt: at(-1380),
  lastRunStatus: "succeeded",
  lastRunError: null,
  updatedAt: at(-1380),
  ...over,
});
/** What T3 writes when it is back 40 minutes late: the slot moves a day on, the last run stays, the words are set. */
const t3Missed = (over: Partial<MissedTask> = {}): MissedTask =>
  daily({
    nextRunAt: at(60 + 1440),
    lastRunStatus: "failed",
    lastRunError: T3_MISSED_ERROR,
    updatedAt: at(100),
    ...over,
  });

test("T3's own word that it missed a fixed-time slot is a miss, at the slot we remembered", () => {
  const watch = nextWatch(daily());
  assert.deepEqual(watch.expected?.slot, at(60));
  assert.deepEqual(findMissed(t3Missed(), watch, T0 + 105 * MIN), {
    kind: "missed",
    slot: at(60),
    proof: "t3",
    count: 1,
  });
  // Seen again: the same words are not a new miss.
  assert.equal(findMissed(t3Missed(), nextWatch(t3Missed()), T0 + 200 * MIN), null);
});

test("without a remembered slot the time T3 wrote its words is the time of the miss", () => {
  assert.deepEqual(findMissed(t3Missed(), undefined, T0 + 105 * MIN), {
    kind: "missed",
    slot: at(100),
    proof: "t3",
    count: 1,
  });
});

test("a due slot inside T3's own 10 minutes is only late: T3 is about to run it, so nothing is missed (and not at 2 minutes)", () => {
  const watch = nextWatch(daily());
  for (const late of [0.5, 2, 5, 9.5, 11])
    assert.equal(findMissed(daily(), watch, T0 + (60 + late) * MIN), null, `${late} min late`);
  // Even with no earlier sighting at all: the slot T3 announced is the only evidence, and T3 still has time.
  assert.equal(findMissed(daily(), undefined, T0 + 65 * MIN), null);
});

test("T3 not firing at all is missed only after its grace and a margin, and only with no run since", () => {
  const watch = nextWatch(daily());
  assert.equal(findMissed(daily(), watch, T0 + 73 * MIN)?.proof, "inferred", "13 minutes: T3 should have acted at 10");
  assert.equal(
    findMissed({ ...daily(), lastRunAt: at(61) }, watch, T0 + 73 * MIN),
    null,
    "a run at the slot answers it",
  );
  assert.equal(
    findMissed({ ...daily(), lastRunStatus: "running" }, watch, T0 + 73 * MIN),
    null,
    "a task that is running is not due",
  );
  assert.equal(
    findMissed({ ...daily(), schedule: { type: "interval" } }, undefined, T0 + 600 * MIN),
    null,
    "T3 runs an interval when it is back",
  );
  assert.equal(findMissed({ ...daily(), schedule: { type: "once" } }, undefined, T0 + 600 * MIN), null);
});

test("T3 never writes a miss on an interval or a one-time task, so none is read", () => {
  for (const type of ["interval", "once"]) {
    assert.equal(findMissed(t3Missed({ schedule: { type } }), nextWatch(daily()), T0 + 105 * MIN), null, type);
  }
});

test("an edit, a pause and a resume are not misses: the schedule it was remembered for, and T3's words, must say so", () => {
  const watch = nextWatch(daily());
  // Edited while the gateway was away: a new schedule, a new next run, updatedAt later than the slot we remembered.
  const edited = daily({
    schedule: { type: "fixed_time", timeOfDay: "10:00" },
    nextRunAt: at(120 + 1440),
    updatedAt: at(100),
  });
  assert.equal(findMissed(edited, watch, T0 + 105 * MIN), null);
  // Paused, then resumed while the gateway was away: a next run from now, updatedAt after the slot, no words.
  const resumed = daily({ nextRunAt: at(1440 + 60), updatedAt: at(100) });
  assert.equal(findMissed(resumed, watch, T0 + 105 * MIN), null);
  assert.deepEqual(nextWatch(daily({ enabled: false, nextRunAt: null })), {}, "a paused task expects nothing");
  // An old miss still on the task when it is resumed: its words are not new.
  const old = nextWatch(t3Missed());
  assert.equal(findMissed(t3Missed({ nextRunAt: at(1440 * 2 + 60), updatedAt: at(1500) }), old, T0 + 1600 * MIN), null);
  // The slot we remembered belongs to the schedule it was announced for: under another one it is not a slot of this task.
  const other = t3Missed({ schedule: { type: "fixed_time", timeOfDay: "10:00" }, updatedAt: at(100) });
  assert.equal(
    findMissed(other, { ...watch, marker: undefined }, T0 + 105 * MIN)?.slot,
    at(100),
    "T3's own time, not the old slot",
  );
});

test("a slot T3 skipped because the previous run was still queued leaves no words; a held one does, and it is a skip, not a miss", () => {
  const watch = nextWatch(daily());
  // Queued: the slot moved on at its time, nothing else changed.
  assert.equal(findMissed(daily({ nextRunAt: at(60 + 1440), updatedAt: at(60) }), watch, T0 + 61 * MIN), null);
  assert.equal(
    findMissed(daily({ nextRunAt: at(60 + 1440), updatedAt: at(60) }), watch, T0 + 600 * MIN),
    null,
    "and never a miss later",
  );
  // Held: T3 wrote its words, inside the grace.
  const held = daily({
    nextRunAt: at(60 + 1440),
    lastRunStatus: "failed",
    lastRunError: T3_HELD_ERROR,
    updatedAt: at(60),
  });
  assert.deepEqual(findMissed(held, watch, T0 + 61 * MIN), { kind: "skipped", slot: at(60), proof: "t3", count: 1 });
});

test("a miss that passed over several days counts the slots, in the zone T3 runs the schedule in", () => {
  const schedule = { type: "fixed_time", timeOfDay: "09:00" } as const;
  // 09:00 America/Fortaleza (UTC-3) is 12:00 UTC. Three slots: Dec 1, 2 and 3.
  const from = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(slotsBetween(schedule, "America/Fortaleza", from, Date.parse("2026-12-03T20:00:00Z")), 3);
  assert.equal(slotsBetween(schedule, "America/Fortaleza", from, from), 1, "the slot itself");
  assert.equal(
    slotsBetween(
      { ...schedule, weekdays: [1, 2, 3, 4, 5] },
      "America/Fortaleza",
      Date.parse("2026-12-04T12:00:00Z"),
      Date.parse("2026-12-08T20:00:00Z"),
    ),
    3,
    "Fri, Mon, Tue",
  );
  assert.equal(slotsBetween(schedule, null, from, from + 5 * 86_400_000), 1, "no zone: the event");
  assert.equal(slotsBetween({ type: "interval" }, "UTC", from, from + 86_400_000), 1);
  // The same through a finding.
  const watch = { expected: { slot: "2026-12-01T12:00:00.000Z", sig: nextWatch(daily({ schedule })).expected!.sig } };
  const proven = daily({
    schedule,
    nextRunAt: "2026-12-04T12:00:00.000Z",
    lastRunStatus: "failed",
    lastRunError: T3_MISSED_ERROR,
    updatedAt: "2026-12-03T20:00:00.000Z",
    lastRunAt: "2026-11-30T12:00:00.000Z",
  });
  assert.equal(findMissed(proven, watch, Date.parse("2026-12-03T20:05:00Z"), "America/Fortaleza")?.count, 3);
});

test("a paused, blocked or webhook routine has nothing to miss", () => {
  const watch = nextWatch(daily());
  assert.equal(findMissed(t3Missed({ enabled: false }), watch, T0 + 105 * MIN), null);
  assert.equal(findMissed(t3Missed({ blockedByPolicy: "no" }), watch, T0 + 105 * MIN), null);
  assert.equal(
    findMissed({ ...daily({ schedule: { type: "webhook" }, nextRunAt: null }) }, undefined, T0 + 600 * MIN),
    null,
  );
});
