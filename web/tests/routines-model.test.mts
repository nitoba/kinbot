// The Routines page's data shape (delivery 7). What a routine says about its schedule, the group it belongs to,
// and its status, which is read from the same Work rows and `needsItems()` the Work board and the Needs you page use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rowFacts } from "../src/lib/kinbot/workBoard.ts";
import {
  agoText,
  clockText,
  everyText,
  groupOf,
  groupRoutines,
  inText,
  keepRoutine,
  nextText,
  pastText,
  ranText,
  routineViews,
  runThreadOf,
  statusOf,
  summaryText,
  whenText,
  type RoutineInputs,
} from "../src/lib/kinbot/routines.ts";
import { TRIGGER_SCHEDULE } from "../../shared/routine-triggers.mts";
import { scheduleText } from "../src/lib/routines.ts";
import { FAILED_WINDOW } from "../src/lib/kinbot/needsYou.ts";
import type { Bot, ScheduledTask } from "../src/lib/types.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

const ZONE = "UTC";
const NOW = Date.parse("2026-12-06T14:00:00.000Z"); // a Sunday
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const later = (ms: number) => new Date(NOW + ms).toISOString();

const bot = (slug: string, extra: Partial<Bot> = {}) =>
  ({
    slug,
    name: slug[0].toUpperCase() + slug.slice(1),
    projectId: `p-${slug}`,
    mainThreadId: `${slug}-main`,
    color: "green",
    ...extra,
  }) as Bot;
const atlas = bot("atlas");
const dev = bot("dev", { color: "blue" });

let serial = 0;
const task = (id: string, over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id,
  title: id,
  prompt: `Do ${id}`,
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
  projectId: "p-atlas",
  threadId: `own-${id}`,
  threadMode: "continue",
  nextRunAt: later(17 * HOUR + 30 * MIN),
  lastRunAt: ago(6 * HOUR),
  lastRunStatus: "succeeded",
  lastRunError: null,
  runCount: serial++ + 1,
  ...over,
});

const row = (id: string, over: Record<string, unknown>): WorkRow =>
  ({ id, title: id, bot: atlas, inApp: true, ...over }) as WorkRow;
const working = (id: string, startedAt = ago(40_000)) =>
  row(id, { group: "working", status: "Working", at: startedAt, facts: { kind: "routine", startedAt } });
const needs = (id: string, kind: "approval" | "question" = "approval") =>
  row(id, {
    group: "needs",
    status: "Needs you",
    request: { kind: "inline", id: `req-${id}` },
    requestKind: kind,
    at: ago(MIN),
  });
const failed = (id: string, at: string, error: string | null = null, extra: Record<string, unknown> = {}) =>
  row(id, { group: "done", status: "Failed", at, facts: { kind: "routine", error }, ...extra });
const completed = (id: string, at: string) =>
  row(id, { group: "done", status: "Completed", at, facts: { kind: "routine" } });

const standing = (t: ScheduledTask, rows: WorkRow[] = [], threadId: string | null = t.threadId) =>
  statusOf(t, rows, threadId, NOW, ZONE);

test("a schedule is written the way the design writes it", () => {
  assert.equal(clockText("07:30"), "7:30 AM");
  assert.equal(clockText("00:05"), "12:05 AM");
  assert.equal(clockText("12:00"), "12:00 PM");
  assert.equal(clockText("16:00"), "4:00 PM");
  const at = (timeOfDay: string, weekdays?: number[]) => whenText({ type: "fixed_time", timeOfDay, weekdays }, ZONE);
  assert.equal(at("07:30", [1, 2, 3, 4, 5]), "Weekdays at 7:30 AM");
  assert.equal(at("16:00"), "Every day at 4:00 PM");
  assert.equal(at("16:00", []), "Every day at 4:00 PM", "no days named means every day, as T3 reads it");
  assert.equal(at("16:00", [0, 1, 2, 3, 4, 5, 6]), "Every day at 4:00 PM");
  assert.equal(at("08:00", [0]), "Sundays at 8:00 AM");
  assert.equal(at("08:00", [6, 0]), "Weekends at 8:00 AM");
  assert.equal(at("09:00", [1, 3, 5]), "Mon, Wed, Fri at 9:00 AM");
  assert.equal(at("09:00", [2, 3, 4]), "Tue–Thu at 9:00 AM", "three days in a row read as a range, Monday first");
  assert.equal(at("09:00", [5, 6, 0]), "Fri–Sun at 9:00 AM", "a range may cross the end of the week");
  assert.equal(everyText(3 * HOUR), "Every 3 hours");
  assert.equal(everyText(HOUR), "Every hour");
  assert.equal(everyText(DAY), "Every day");
  assert.equal(everyText(90 * MIN), "Every 90 minutes");
  assert.equal(whenText({ type: "interval", everyMs: 15 * MIN }, ZONE), "Every 15 minutes");
  assert.equal(whenText({ type: "once", runAt: "2026-12-07T08:30:00.000Z" }, ZONE), "Once · Dec 7 8:30 AM");
  assert.equal(
    whenText({ type: "once", runAt: "2026-12-07T08:30:00.000Z" }, "America/Sao_Paulo"),
    "Once · Dec 7 5:30 AM",
    "a one-time run reads in the zone of the reader",
  );
  assert.equal(whenText({ type: "webhook", signature: null }, ZONE), "When another program calls");
  assert.equal(whenText(TRIGGER_SCHEDULE as never, ZONE), "When something happens");
  assert.equal(scheduleText({ schedule: TRIGGER_SCHEDULE as never }), "When something happens");
});

test("times are relative to today in the reader's zone", () => {
  assert.equal(nextText(later(HOUR), NOW, ZONE), "Today 3:00 PM");
  assert.equal(nextText("2026-12-07T07:30:00.000Z", NOW, ZONE), "Tomorrow 7:30 AM");
  assert.equal(nextText("2026-12-09T07:30:00.000Z", NOW, ZONE), "Wed 7:30 AM");
  assert.equal(nextText("2027-01-05T09:00:00.000Z", NOW, ZONE), "Jan 5 9:00 AM");
  // The same instant is already tomorrow in Tokyo.
  assert.equal(nextText("2026-12-06T20:00:00.000Z", NOW, "Asia/Tokyo"), "Tomorrow 5:00 AM");
  assert.equal(pastText(ago(2 * HOUR), NOW, ZONE), "12:00 PM");
  assert.equal(pastText("2026-12-05T23:15:00.000Z", NOW, ZONE), "Yesterday 11:15 PM");
  assert.equal(pastText("2026-12-01T03:15:00.000Z", NOW, ZONE), "Dec 1 3:15 AM");
  assert.equal(agoText(ago(40_000), NOW), "40 s ago");
  assert.equal(agoText(ago(3 * MIN), NOW), "3 min ago");
  assert.equal(agoText(ago(5 * HOUR), NOW), "5 h ago");
  assert.equal(inText(later(38 * MIN), NOW), "in 38 min");
  assert.equal(inText(later(3 * HOUR), NOW), "in 3 h");
  assert.equal(inText(later(2 * DAY), NOW), "in 2 days");
  assert.equal(inText(later(10_000), NOW), "in under a minute");
  assert.equal(ranText({ runCount: 42, lastRunAt: ago(6 * HOUR) }, NOW, ZONE), "Ran 42 times · last today 8:00 AM");
  assert.equal(ranText({ runCount: 1, lastRunAt: ago(DAY) }, NOW, ZONE), "Ran 1 time · last yesterday 2:00 PM");
  assert.equal(
    ranText({ runCount: 3, lastRunAt: "2026-12-01T03:15:00.000Z" }, NOW, ZONE),
    "Ran 3 times · last Dec 1 3:15 AM",
  );
  assert.equal(ranText({ runCount: 0, lastRunAt: null }, NOW, ZONE), "Hasn't run yet");
});

const fixedGroup = (weekdays?: number[]) => groupOf({ type: "fixed_time", timeOfDay: "07:30", weekdays });
test("how often it runs decides its group", () => {
  assert.equal(fixedGroup(), "daily");
  assert.equal(fixedGroup([1, 2, 3, 4, 5]), "daily", "weekdays run on most days");
  assert.equal(fixedGroup([0, 1, 2, 3, 4, 5, 6]), "daily");
  assert.equal(fixedGroup([1, 3]), "weekly");
  assert.equal(fixedGroup([0]), "weekly");
  assert.equal(groupOf({ type: "interval", everyMs: HOUR }), "daily", "more often than daily is still daily");
  assert.equal(groupOf({ type: "interval", everyMs: DAY }), "daily");
  assert.equal(groupOf({ type: "interval", everyMs: 7 * DAY }), "weekly");
  assert.equal(groupOf({ type: "webhook", signature: null }), "events");
  assert.equal(groupOf({ type: "once", runAt: "2026-12-07T08:30:00.000Z" }), "once");
});

test("a routine that waits on you says so, and the kind it waits for", () => {
  const t = task("brief");
  assert.deepEqual(
    (({ status, next, ask, threadId }) => ({ status, next, ask, threadId }))(standing(t, [needs("own-brief")])),
    { status: "needs-you", next: "Waits for approval", ask: "approval", threadId: "own-brief" },
  );
  assert.equal(standing(t, [needs("own-brief", "question")]).next, "Waits for your answer");
  // A routine that is also failing, paused or running is still waiting on you first.
  assert.equal(standing(task("x", { enabled: false }), [needs("own-x")]).status, "needs-you");
});

test("a routine is running when the Work rows say its run is working", () => {
  const t = task("sweep");
  const s = standing(t, [working("own-sweep")]);
  assert.deepEqual([s.status, s.next, s.threadId], ["running", "Started 40 s ago", "own-sweep"]);
  // Paused routines can still have a run in flight: the toggle only stops future runs.
  assert.equal(standing(task("x", { enabled: false }), [working("own-x")]).status, "running");
  // No start time known: it says it is running, and no more.
  assert.equal(standing(t, [row("own-sweep", { group: "working", status: "Working", at: null })]).next, "In progress");
});

test("a time that passed with nothing run is Missed, after waiting, running and failed, and never for a paused routine (#58)", () => {
  const t = task("brief");
  const at = { at: ago(2 * HOUR), count: 1 };
  const missed = statusOf(t, [], t.threadId, NOW, ZONE, at);
  assert.deepEqual([missed.status, missed.next], ["missed", "Missed · 12:00 PM"]);
  assert.equal(statusOf(t, [], t.threadId, NOW, ZONE, null).status, "on-schedule", "nothing missed: as before");
  assert.equal(
    statusOf(task("x", { enabled: false }), [], null, NOW, ZONE, at).status,
    "paused",
    "a paused routine owes nothing",
  );
  assert.equal(
    statusOf(t, [needs("own-brief")], t.threadId, NOW, ZONE, at).status,
    "needs-you",
    "waiting on you comes first",
  );
  assert.equal(
    statusOf(t, [working("own-brief")], t.threadId, NOW, ZONE, at).status,
    "running",
    "a run in flight answers it",
  );
});

test("T3's own words for a passed slot are Missed, not a run that couldn't start (#58)", () => {
  const t = task("brief", {
    lastRunStatus: "failed",
    lastRunError: "Missed a scheduled run because the server was not running at that time.",
    lastRunAt: ago(DAY),
  });
  assert.equal(
    statusOf(t, [], t.threadId, NOW, ZONE).status,
    "on-schedule",
    "without the gateway's finding it is not a failure",
  );
  assert.equal(statusOf(t, [], t.threadId, NOW, ZONE, { at: ago(2 * HOUR), count: 1 }).status, "missed");
  // A dispatch that really failed is still a failure.
  assert.equal(statusOf({ ...t, lastRunError: "boom" }, [], t.threadId, NOW, ZONE).status, "failed");
});

test("a failure is the Needs you page's own: recent, not archived, and the newest run's", () => {
  const t = task("backups", { threadMode: "new_thread", threadId: null });
  const bad = failed("run-2", ago(10 * HOUR), "disk full", {
    facts: { kind: "routine", error: "disk full", taskId: "backups" },
  });
  const s = standing(t, [bad], null);
  assert.equal(s.status, "failed");
  assert.equal(s.next, "Disk full · 4:00 AM");
  assert.equal(s.reason, "Disk full");
  assert.equal(s.threadId, "run-2");
  // The same failure, put away: Needs you drops it, so does this page.
  assert.equal(standing(t, [{ ...bad, archived: true }], null).status, "on-schedule");
  // Older than the window: history, not something waiting on you.
  const old = failed("run-0", new Date(NOW - FAILED_WINDOW - HOUR).toISOString(), "disk full", {
    facts: { kind: "routine", taskId: "backups" },
  });
  assert.equal(standing(t, [old], null).status, "on-schedule");
  // A later run that finished undoes it.
  const fixed = completed("run-3", ago(HOUR));
  assert.equal(
    standing(t, [bad, { ...fixed, facts: { kind: "routine", taskId: "backups" } } as WorkRow], null).status,
    "on-schedule",
  );
  // A failed run without a reason still says it failed.
  assert.equal(
    standing(t, [failed("run-4", ago(HOUR), null, { facts: { kind: "routine", taskId: "backups" } })], null).next,
    "Run failed · 1:00 PM",
  );
});

test("a run T3 could not start is a failure too, for as long as it is recent", () => {
  const dispatch = (over: Partial<ScheduledTask>) =>
    task("hook", { lastRunStatus: "failed", lastRunError: "The project is archived", lastRunAt: ago(HOUR), ...over });
  const s = standing(dispatch({}));
  assert.deepEqual(
    [s.status, s.next, s.reason],
    ["failed", "The project is archived · 1:00 PM", "The project is archived"],
  );
  assert.equal(
    standing(dispatch({ lastRunAt: new Date(NOW - FAILED_WINDOW - HOUR).toISOString() })).status,
    "on-schedule",
  );
  // A newer run of its own conversation that finished is the truth now.
  assert.equal(standing(dispatch({}), [completed("own-hook", ago(MIN))]).status, "on-schedule");
});

test("paused is a choice, blocked is not, and everything else is on schedule", () => {
  const paused = standing(task("old", { enabled: false, lastRunAt: "2026-12-01T03:15:00.000Z" }));
  assert.deepEqual([paused.status, paused.next], ["paused", "Paused · last ran Dec 1 3:15 AM"]);
  assert.equal(standing(task("never", { enabled: false, lastRunAt: null })).next, "Paused");
  const blocked = standing(task("policy", { blockedByPolicy: "Scheduled tasks are turned off by Example Org." }));
  assert.deepEqual(
    [blocked.status, blocked.next, blocked.reason],
    ["blocked", "Can't run", "Scheduled tasks are turned off by Example Org."],
  );
  assert.equal(standing(task("ok")).status, "on-schedule");
  assert.equal(standing(task("ok", { nextRunAt: "2026-12-07T07:30:00.000Z" })).next, "Tomorrow 7:30 AM");
  assert.equal(
    standing(task("hook", { schedule: { type: "webhook", signature: null }, nextRunAt: null })).next,
    "When called",
  );
  assert.equal(
    standing(task("done", { schedule: { type: "once", runAt: ago(DAY) }, nextRunAt: null, lastRunAt: ago(DAY) })).next,
    "Ran Yesterday 2:00 PM",
  );
  // A failure outranks the pause the person chose afterwards: Needs you still counts it.
  assert.equal(
    standing(task("both", { enabled: false, lastRunStatus: "failed", lastRunAt: ago(HOUR) })).status,
    "failed",
  );
});

const latest = (id: string) => ({ "atlas-main": "run-9", "own-x": "run-1" })[id];
const ref = (threadId: string, runId: string) => ({ threadId, runId, at: ago(MIN), status: "completed" });
const run = (t: ScheduledTask, refs: Parameters<typeof runThreadOf>[0]["run"], stale = false) =>
  runThreadOf({ task: t, bot: atlas, run: refs, stale, latestRunId: latest });
test("a run's conversation is proven before it counts", () => {
  const own = task("x", { threadId: "own-x" });
  const shared = task("y", { threadId: "atlas-main" });
  const fresh = task("z", { threadMode: "new_thread", threadId: null });
  assert.equal(run(shared, ref("atlas-main", "run-9")), "atlas-main", "the observed run is still the chat's latest");
  assert.equal(
    run(shared, ref("atlas-main", "run-3")),
    null,
    "a manual turn since then: the chat's state is not the routine's",
  );
  assert.equal(run(shared, undefined), null, "a routine in the chat has no conversation of its own to read");
  assert.equal(run(shared, ref("atlas-main", "run-9"), true), null, "a stale read proves nothing");
  assert.equal(run(own, undefined), "own-x", "its own conversation holds only its runs");
  assert.equal(run(fresh, undefined), null);
  assert.equal(run(fresh, ref("thread-77", "run-1")), null, "an unloaded conversation can't be proven yet");
});

test("T3 labelling a run with its task is carried on the row's facts", () => {
  const input = {
    shell: { lineage: { parentThreadId: null, rootThreadId: "t", relationshipToParent: null } },
    agent: undefined,
    routine: true,
    room: null,
    modelName: () => "M",
    machineLabel: (id: string) => id,
  };
  assert.equal(rowFacts({ ...input, taskId: "task-7" } as never).taskId, "task-7");
  assert.ok(!("taskId" in rowFacts(input as never)), "absent means unknown");
});

const inputs = (over: Partial<RoutineInputs> = {}): RoutineInputs => ({
  tasks: [],
  bots: [atlas, dev],
  records: {},
  rows: [],
  runThreads: {},
  now: NOW,
  zone: ZONE,
  ...over,
});

test("every routine of every bot is listed with its bot, and what has no bot is counted instead", () => {
  const tasks = [
    task("brief", { threadId: "atlas-main" }),
    task("backups", { projectId: "p-dev", threadId: "dev-main" }),
    task("orphan", { projectId: "p-elsewhere", threadId: null }),
  ];
  const { views, unlinked } = routineViews(inputs({ tasks }));
  assert.deepEqual(views.map((v) => [v.id, v.bot.slug]).toSorted(), [
    ["backups", "dev"],
    ["brief", "atlas"],
  ]);
  assert.equal(unlinked, 0, "a project no bot owns is nobody's");
  // Two bots in one project: nothing says whose it is until the person links it.
  const shared = [bot("one", { projectId: "p-shared" }), bot("two", { projectId: "p-shared" })];
  const ambiguous = routineViews(
    inputs({ bots: shared, tasks: [task("t", { projectId: "p-shared", threadId: null })] }),
  );
  assert.deepEqual([ambiguous.views.length, ambiguous.unlinked], [0, 1]);
  // A link resolves it.
  const linked = routineViews(
    inputs({
      bots: shared,
      tasks: [task("t", { projectId: "p-shared", threadId: null })],
      records: { t: { bot: "two" } },
    }),
  );
  assert.equal(linked.views[0].bot.slug, "two");
});

test("the views carry the status the Work rows give, by thread or by the task T3 labelled", () => {
  const tasks = [
    task("sweep", { threadId: "own-sweep" }),
    task("backups", { threadMode: "new_thread", threadId: null, projectId: "p-dev" }),
    task("review", { threadId: "own-review", schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] } }),
    task("papers", {
      schedule: { type: "webhook", signature: null },
      nextRunAt: null,
      enabled: false,
      threadId: "own-papers",
    }),
    task("brief"),
  ];
  const rows = [
    working("own-sweep"),
    failed("run-1", ago(10 * HOUR), "disk full", {
      bot: dev,
      facts: { kind: "routine", error: "disk full", taskId: "backups" },
    }),
    needs("own-review"),
  ];
  // The page proves each routine's conversation (`runThreadOf`) and hands it in; one T3 labelled needs no thread.
  const { views } = routineViews(inputs({ tasks, rows, runThreads: { sweep: "own-sweep", review: "own-review" } }));
  const by = Object.fromEntries(views.map((v) => [v.id, v.status]));
  assert.deepEqual(by, {
    sweep: "running",
    backups: "failed",
    review: "needs-you",
    papers: "paused",
    brief: "on-schedule",
  });
});

test("groups come in the design's order, empty ones are left out, and a group is sorted by what runs next", () => {
  const tasks = [
    task("late", { nextRunAt: later(20 * HOUR) }),
    task("soon", { nextRunAt: later(HOUR) }),
    task("off", { enabled: false }),
    task("weekly", { schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] } }),
    task("hook", { schedule: { type: "webhook", signature: null }, nextRunAt: null }),
  ];
  const groups = groupRoutines(routineViews(inputs({ tasks })).views);
  assert.deepEqual(
    groups.map((g) => [g.label, g.views.map((v) => v.id)]),
    [
      ["Daily", ["soon", "late", "off"]],
      ["Weekly and monthly", ["weekly"]],
      ["On events", ["hook"]],
    ],
  );
  assert.deepEqual(groupRoutines([]), []);
});

const viewsOf = (tasks: ScheduledTask[]) => routineViews(inputs({ tasks })).views;
test("the header counts routines and says when the next one runs", () => {
  assert.equal(summaryText([], NOW), "No routines yet");
  assert.equal(
    summaryText(viewsOf([task("a", { nextRunAt: later(38 * MIN) }), task("b", { nextRunAt: later(5 * HOUR) })]), NOW),
    "2 routines · next in 38 min",
  );
  assert.equal(summaryText(viewsOf([task("a", { nextRunAt: later(2 * HOUR) })]), NOW), "1 routine · next in 2 h");
  // A paused or blocked routine isn't "next".
  assert.equal(
    summaryText(
      viewsOf([task("a", { enabled: false }), task("b", { blockedByPolicy: "Off", nextRunAt: later(MIN) })]),
      NOW,
    ),
    "2 routines · nothing scheduled",
  );
});

test("the selection stays on the same routine, else the first", () => {
  const { views } = routineViews(inputs({ tasks: [task("a"), task("b")] }));
  assert.equal(keepRoutine(views, "b"), "b");
  assert.equal(keepRoutine(views, "gone"), views[0].id);
  assert.equal(keepRoutine(views, null), views[0].id);
  assert.equal(keepRoutine([], "a"), null);
});
