// When a routine ends: what counts, once each, over restarts, and that it is off in T3 before another run can begin.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { endOfDay, lastRun, parseEndRule, taken, type RoutineEndRule } from "../shared/routine-end.mts";
import { createRoutineEnds, type EndTask, type SeenRun } from "./routine-end.mts";

const START = Date.parse("2026-12-10T10:00:00Z");
const MIN = 60_000;
let dir: string;
let now: number;
let task: EndTask;
let told: string[];
let ran: string[];
let away: boolean;
let free: boolean;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ends-"));
  now = START;
  task = {
    id: "pill",
    title: "Pill",
    enabled: true,
    schedule: { type: "fixed_time" },
    nextRunAt: null,
    lastRunAt: null,
  };
  told = [];
  ran = [];
  away = false;
  free = true;
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function boot() {
  const ends = createRoutineEnds({
    file: path.join(dir, "ends.json"),
    zone: () => "America/Sao_Paulo",
    setEnabled: async (_id, enabled) => {
      if (away) throw new Error("T3 is away");
      task.enabled = enabled;
    },
    free: async () => free,
    runTask: async (id) => void ran.push(id),
    told: async ({ title }, { phase }) => void told.push(`${title}:${phase}`),
    now: () => now,
  });
  ends.noticeTasks([{ ...task }]);
  return ends;
}
const run = (id: string, over: Partial<SeenRun> = {}): SeenRun => ({
  taskId: "pill",
  runId: id,
  at: new Date(now).toISOString(),
  trigger: "scheduled",
  status: "completed",
  over: true,
  ...over,
});
const times = (n: number): RoutineEndRule => ({ type: "times", times: n });
/** T3 lets a run go: the task says so first, the conversation after. */
const go = async (ends: ReturnType<typeof boot>, id: string) => {
  task.lastRunAt = new Date(now).toISOString();
  ends.noticeTasks([{ ...task }]);
  await ends.noticeRun(run(id, { status: "running", over: false }));
};
const view = async (ends: ReturnType<typeof boot>) => (await ends.views()).pill;

test("only what the clock started and worked counts, each once", async () => {
  const ends = boot();
  await ends.set("pill", times(5));
  await ends.noticeRun(run("a"));
  await ends.noticeRun(run("a"));
  await ends.noticeRun(run("hand", { trigger: "manual" }));
  await ends.noticeRun(run("bad", { status: "failed" }));
  await ends.noticeRun(run("cut", { status: "interrupted" }));
  await ends.noticeRun(run("odd", { trigger: "unknown" }));
  await ends.noticeRun(run("quiet", { status: "passed" }));
  await ends.noticeRun(run("mail", { trigger: "webhook" }));
  await ends.noticeRun(run("before", { at: new Date(START - MIN).toISOString() }));
  assert.equal((await view(ends))!.done, 3);
  assert.equal(task.enabled, true);
  // After a restart the same runs are read again.
  const again = boot();
  for (const id of ["a", "quiet", "mail"]) await again.noticeRun(run(id));
  assert.equal((await view(again))!.done, 3);
});

test("the last date doesn't move while a run is under way", async () => {
  const ends = boot();
  await ends.set("pill", times(3));
  const daily = { schedule: { type: "fixed_time", timeOfDay: "08:00" }, enabled: true };
  const last = async (next: string) => {
    const { rule, ...end } = (await view(ends))!;
    return new Date(lastRun(rule, taken(end), { ...daily, nextRunAt: next }, "America/Sao_Paulo")!.at).toISOString();
  };
  await ends.noticeRun(run("a"));
  assert.equal(await last("2026-12-11T11:00:00Z"), "2026-12-12T11:00:00.000Z");
  now += MIN;
  await go(ends, "b");
  assert.equal(await last("2026-12-12T11:00:00Z"), "2026-12-12T11:00:00.000Z");
  await ends.noticeRun(run("b"));
  assert.equal(await last("2026-12-12T11:00:00Z"), "2026-12-12T11:00:00.000Z");
});

test("two that overlap at the end: enough worked, so it is over, whichever ended last", async () => {
  const ends = boot();
  await ends.set("pill", times(1));
  now += MIN;
  await go(ends, "a");
  now += 5_000;
  await ends.noticeRun(run("b", { status: "running", over: false }));
  await ends.noticeRun(run("b"));
  await ends.noticeRun(run("a", { status: "failed", at: new Date(now - 5_000).toISOString() }));
  assert.equal((await view(ends))!.phase, "over");
  assert.deepEqual(told, ["Pill:over"]);
});

test("a damaged file: the copy of the last save, or none; a routine with no end is never held by it", async () => {
  const first = boot();
  await first.set("pill", times(2));
  await first.noticeRun(run("a"));
  await writeFile(path.join(dir, "ends.json"), "{ half");
  const again = boot();
  assert.equal((await view(again))!.done, 1);
  assert.equal(await again.holds("other"), false);
  // The gateway stopped between putting the damaged one aside and writing the new one.
  await rm(path.join(dir, "ends.json"));
  assert.equal((await view(boot()))!.done, 1);
  await writeFile(path.join(dir, "ends.json"), "[]");
  await writeFile(path.join(dir, "ends.json.last"), "nor this");
  const none = boot();
  assert.deepEqual(await none.views(), {});
  assert.equal(await none.holds("pill"), false);
  await none.set("pill", times(3));
  assert.equal((await view(boot()))!.rule.type, "times", "and a new end is saved");
});

test("a file that can't be read now holds what its copy says, and nothing else", async () => {
  const first = boot();
  await first.set("pill", times(1));
  now += MIN;
  await go(first, "a");
  await first.noticeRun(run("a"));
  await rm(path.join(dir, "ends.json"));
  await mkdir(path.join(dir, "ends.json"));
  const blind = boot();
  assert.equal(await blind.holds("pill"), true, "it ended");
  assert.equal(await blind.holds("other"), false);
  await assert.rejects(blind.set("other", times(2)), "and nothing is saved over it");
});

test("the last run switches it off as it begins, and it is over when that one worked", async () => {
  const ends = boot();
  await ends.set("pill", times(2));
  now += MIN;
  await go(ends, "a");
  assert.equal(task.enabled, true);
  await ends.noticeRun(run("a"));
  now += MIN;
  await go(ends, "b");
  assert.equal(task.enabled, false, "off before the next could begin");
  assert.equal((await view(ends))!.phase, "last");
  assert.equal(await ends.holds("pill"), true);
  await ends.noticeRun(run("b"));
  assert.deepEqual(told, ["Pill:over"]);
  assert.equal((await view(ends))!.phase, "over");
  // Switched on elsewhere (a spend limit letting go, T3 Code): off again.
  task.enabled = true;
  ends.noticeTasks([{ ...task }]);
  await ends.tick();
  assert.equal(task.enabled, false);
  assert.deepEqual(told, ["Pill:over"], "said once");
});

test("a last run that failed isn't counted: it waits, and a run by hand then counts", async () => {
  const ends = boot();
  await ends.set("pill", times(1));
  now += MIN;
  await go(ends, "a");
  await ends.noticeRun(run("a", { status: "failed" }));
  assert.deepEqual([(await view(ends))!.phase, (await view(ends))!.done], ["failed", 0]);
  assert.deepEqual(told, ["Pill:failed"]);
  await ends.noticeRun(run("a", { status: "failed" }));
  assert.equal(told.length, 1);
  now += MIN;
  await ends.again("pill");
  await ends.again("pill");
  assert.deepEqual(ran, ["pill"], "pressed twice, run once");
  await ends.noticeRun(run("h", { trigger: "manual" }));
  assert.deepEqual([(await view(ends))!.phase, (await view(ends))!.done], ["over", 1]);
});

test("a stop of Kinbot while the last run was going", async () => {
  const first = boot();
  await first.set("pill", times(1));
  now += MIN;
  await go(first, "a");
  assert.equal((await view(first))!.phase, "last");
  now += 60 * MIN;
  const ends = boot();
  await ends.tick();
  assert.equal((await view(ends))!.phase, "last", "T3's conversations haven't been read yet");
  await ends.noticeRun(run("a", { at: new Date(START + MIN).toISOString() }));
  assert.equal((await view(ends))!.phase, "over");
});

test("T3 away as it should go off: tried again until it is", async () => {
  const ends = boot();
  await ends.set("pill", times(1));
  now += MIN;
  away = true;
  await go(ends, "a");
  assert.equal(task.enabled, true);
  away = false;
  ends.noticeTasks([{ ...task }]);
  await ends.tick();
  assert.equal(task.enabled, false);
});

test("by day: off when the next run is past it, over when the last ended", async () => {
  const ends = boot();
  task.nextRunAt = "2026-12-11T11:00:00Z";
  ends.noticeTasks([{ ...task }]);
  await ends.set("pill", { type: "day", day: "2026-12-11" });
  await ends.tick();
  assert.equal(task.enabled, true);
  now = Date.parse("2026-12-11T11:00:00Z");
  task.nextRunAt = "2026-12-12T11:00:00Z";
  await go(ends, "a");
  assert.equal(task.enabled, false);
  assert.equal((await view(ends))!.phase, "last");
  await ends.noticeRun(run("a"));
  assert.equal((await view(ends))!.phase, "over");
});

test("by day, for one an event starts: until the day is over where the routines run", async () => {
  const ends = boot();
  task.schedule = { type: "webhook" };
  ends.noticeTasks([{ ...task }]);
  await ends.set("pill", { type: "day", day: "2026-12-10" });
  now = Date.parse("2026-12-11T02:59:00Z"); // 23:59 in São Paulo
  await ends.tick();
  assert.equal(task.enabled, true);
  now = Date.parse("2026-12-11T03:00:00Z");
  await ends.tick();
  assert.equal(task.enabled, false);
  assert.equal((await view(ends))!.phase, "over");
  await assert.rejects(ends.set("pill", { type: "day", day: "2026-12-10" }), { status: 400 });
});

test("more times, or no end: it goes on only when nothing else holds it", async () => {
  const ends = boot();
  await ends.set("pill", times(1));
  now += MIN;
  await go(ends, "a");
  await ends.noticeRun(run("a"));
  free = false;
  await assert.rejects(ends.set("pill", times(10)), { status: 409 });
  assert.deepEqual([(await view(ends))!.phase, task.enabled], ["over", false], "as it was");
  free = true;
  now += MIN;
  await ends.set("pill", times(10));
  assert.deepEqual([(await view(ends))!.done, (await view(ends))!.phase, task.enabled], [0, "on", true]);
  await ends.set("pill", null);
  assert.equal(await view(ends), undefined);
  assert.equal(await ends.holds("pill"), false);
});

test("the last date, over a change of the clocks and in the routine's own zone", () => {
  const daily = { schedule: { type: "fixed_time", timeOfDay: "8:00" }, enabled: true };
  // Lisbon leaves summer time on 25 October 2026: 8:00 is 7:00Z before and 8:00Z after.
  const next = "2026-10-20T07:00:00Z";
  const ten = lastRun(times(10), 0, { ...daily, nextRunAt: next }, "Europe/Lisbon")!;
  assert.deepEqual([new Date(ten.at).toISOString(), ten.left], ["2026-10-29T08:00:00.000Z", 10]);
  assert.equal(lastRun(times(10), 7, { ...daily, nextRunAt: next }, "Europe/Lisbon")!.left, 3);
  const day = lastRun({ type: "day", day: "2026-10-29" }, 0, { ...daily, nextRunAt: next }, "Europe/Lisbon")!;
  assert.deepEqual([new Date(day.at).toISOString(), day.left], ["2026-10-29T08:00:00.000Z", 10]);
  // The day has 25 hours there, and in Auckland it is already tomorrow.
  assert.equal(endOfDay("2026-10-25", "Europe/Lisbon") - endOfDay("2026-10-24", "Europe/Lisbon"), 25 * 3_600_000);
  assert.equal(new Date(endOfDay("2026-12-31", "Pacific/Auckland")).toISOString(), "2026-12-31T11:00:00.000Z");
  const weekly = {
    schedule: { type: "fixed_time", timeOfDay: "8:00", weekdays: [1] },
    nextRunAt: "2026-12-14T11:00:00Z",
  };
  assert.equal(
    new Date(lastRun(times(60), 0, weekly, "America/Sao_Paulo")!.at).toISOString(),
    "2028-01-31T11:00:00.000Z",
    "more than a year of Mondays",
  );
  const often = { schedule: { type: "interval", everyMs: 3_600_000 }, nextRunAt: "2026-12-31T22:30:00Z" };
  assert.deepEqual(lastRun({ type: "day", day: "2026-12-31" }, 0, often, "UTC"), {
    at: Date.parse("2026-12-31T23:30:00Z"),
    left: 2,
  });
  assert.equal(lastRun(times(3), 0, { schedule: { type: "webhook" }, nextRunAt: null }, "UTC"), null);
  assert.equal(lastRun({ type: "day", day: "2026-12-01" }, 0, often, "UTC"), null);
});

test("what an end may be", () => {
  assert.deepEqual(parseEndRule({ type: "times", times: 10, x: 1 }), { type: "times", times: 10 });
  for (const bad of [
    null,
    {},
    times(0),
    times(1.5),
    times(1001),
    { type: "day", day: "2026-02-30" },
    { type: "day", day: "soon" },
  ])
    assert.equal(parseEndRule(bad), null);
});

test("until when a routine still runs, and how many times, for who counts what it missed", async () => {
  const ends = boot();
  assert.equal(await ends.endOf("pill"), null);
  await ends.set("pill", times(3));
  await ends.noticeRun(run("a"));
  assert.deepEqual(await ends.endOf("pill"), { until: Infinity, left: 2 });
  await ends.set("pill", { type: "day", day: "2026-12-14" });
  now = Date.parse("2026-12-20T10:00:00Z");
  await ends.tick();
  assert.deepEqual(await ends.endOf("pill"), { until: Date.parse("2026-12-15T03:00:00Z") - 1, left: Infinity });
});
