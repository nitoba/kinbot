// fork: the five states a routine run can have (shared/fork-routine-run-state.mts), from T3's own evidence.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyRuns,
  duplicateGap,
  healthDots,
  missedSlot,
  openMissed,
  outcomeOf,
  RUN_STATES,
  type RunRow,
} from "../shared/fork-routine-run-state.mts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-07T08:00:00.000Z");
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
  const missed = run("m", 0, "missed", { source: "reconcile" });
  assert.equal(openMissed([missed], now), at(0));
  assert.equal(
    openMissed([missed, run("later", 30, "completed", { trigger: "manual" })], now),
    null,
    "Run now answered it",
  );
  assert.equal(
    openMissed([missed, run("before", -30, "completed")], now),
    at(0),
    "a run from before the slot does not",
  );
  assert.equal(openMissed([missed], T0 + 8 * 86_400_000), null, "a week later it is history");
});

test("a slot is missed when it passed with no run after it, by T3's timestamps alone", () => {
  const task = { enabled: true, nextRunAt: at(240), lastRunAt: at(-1440), schedule: { type: "fixed_time" } };
  const now = T0 + 300 * MIN;
  // T3 moved its next run on to 4:00 without running 3:00's slot.
  assert.equal(missedSlot(task, at(180), now), at(180));
  // It ran at the slot.
  assert.equal(missedSlot({ ...task, lastRunAt: at(181) }, at(180), now), null);
  // Inside the grace T3 is only catching up.
  assert.equal(missedSlot(task, at(180), T0 + 181 * MIN), null);
  // No earlier sighting: a next run that is already past, with no run since, is a scheduler that is not firing.
  assert.equal(missedSlot({ ...task, nextRunAt: at(180) }, undefined, now), at(180));
  assert.equal(missedSlot({ ...task, nextRunAt: at(400) }, undefined, now), null, "the next run is still ahead");
});

test("paused, blocked and webhook routines have no slots to miss; a counter is no evidence", () => {
  const base = { enabled: true, nextRunAt: at(0), lastRunAt: null, schedule: { type: "interval" } };
  const now = T0 + 600 * MIN;
  assert.equal(missedSlot(base, undefined, now), at(0));
  assert.equal(missedSlot({ ...base, enabled: false }, at(0), now), null);
  assert.equal(missedSlot({ ...base, blockedByPolicy: "no" }, at(0), now), null);
  assert.equal(missedSlot({ ...base, schedule: { type: "webhook" } }, at(0), now), null);
  assert.equal(missedSlot({ ...base, nextRunAt: null }, undefined, now), null);
  assert.equal(missedSlot({ ...base, runCount: 99 } as typeof base, at(0), now), at(0));
});
