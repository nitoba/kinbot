// fork: how each routine has been doing (#58): what the gateway says about a routine's last runs, said in words, and the
// missed run that joins Needs you. The pieces are pure: the page draws them (fork-routines-ui, fork-needs-you-page).
import assert from "node:assert/strict";
import { test } from "node:test";
import { MISSED_WINDOW_MS, RUN_STATES } from "../../shared/fork-routine-run-state.mts";
import { needsCounts, needsItems, visibleFilters, NEEDS_FILTERS } from "../src/lib/fork/needsYou.ts";
import {
  dotLabel,
  missedId,
  missedItems,
  parseHealth,
  STATE_LABEL,
  STATE_NOTE,
} from "../src/lib/fork/routineHealth.ts";
import type { Bot, ScheduledTask } from "../src/lib/types.ts";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const bot = (slug: string, extra: Partial<Bot> = {}) =>
  ({ slug, name: slug, projectId: `p-${slug}`, mainThreadId: `${slug}-main`, ...extra }) as Bot;
const atlas = bot("atlas");
const task = (id: string, extra: Partial<ScheduledTask> = {}) =>
  ({
    id,
    title: `${id} title`,
    prompt: "x",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:30" },
    projectId: "p-atlas",
    threadId: null,
    ...extra,
  }) as ScheduledTask;
const health = (taskId: string, missed: string | null, missedCount = 1) => ({
  [taskId]: { dots: [], missed, missedCount },
});
const items = (over: Partial<Parameters<typeof missedItems>[0]> = {}) =>
  missedItems({
    tasks: [task("brief")],
    health: health("brief", ago(2 * HOUR)),
    bots: [atlas],
    records: {},
    dismissed: {},
    now: NOW,
    ...over,
  });

test("every one of the five states, and a run still going, has words; the four that need one have a sentence", () => {
  for (const state of [...RUN_STATES, "running"] as const) assert.ok(STATE_LABEL[state], state);
  assert.deepEqual(
    RUN_STATES.map((state) => STATE_LABEL[state]),
    ["Ran", "Quiet · nothing to report", "Failed", "Missed", "Ran twice"],
  );
  assert.deepEqual(Object.keys(STATE_NOTE).toSorted(), ["duplicated", "failed", "missed", "skipped"]);
});

test("a skipped slot has words too, and it is no outcome", () => {
  assert.deepEqual([STATE_LABEL.skipped, STATE_NOTE.skipped], ["Skipped", "The last run was still going."]);
  assert.equal(
    parseHealth({ a: { dots: [{ id: "s", at: ago(HOUR), state: "skipped" }], missed: null } }).a.dots[0].state,
    "skipped",
  );
  assert.equal((RUN_STATES as readonly string[]).includes("skipped"), false, "the five stay five");
});

test("a dot's accessible name says the state and when", () => {
  assert.equal(dotLabel({ state: "missed", at: ago(2 * HOUR) }, NOW, "UTC"), "Missed · 10:00 AM");
  assert.equal(
    dotLabel({ state: "quiet", at: ago(26 * HOUR) }, NOW, "UTC"),
    "Quiet · nothing to report · Yesterday 10:00 AM",
  );
});

test("what the gateway sends is kept where it has the shape, and a bad answer is no dots", () => {
  const parsed = parseHealth({
    brief: {
      dots: [
        { id: "a", at: ago(HOUR), state: "failed" },
        { id: "b", at: ago(HOUR), state: "exploded" },
        { id: 3 },
        null,
      ],
      missed: ago(HOUR),
    },
    odd: { dots: "nope", missed: "not a time" },
    junk: 7,
  });
  assert.deepEqual(
    parsed.brief.dots.map((dot) => dot.state),
    ["failed"],
    "an unknown state is dropped, never drawn as another",
  );
  assert.equal(parsed.brief.missed, ago(HOUR));
  assert.deepEqual(parsed.odd, { dots: [], missed: null, missedCount: 1 });
  assert.equal(parseHealth({ a: { dots: [], missed: ago(HOUR), missedCount: 3 } }).a.missedCount, 3);
  assert.equal(
    parseHealth({ a: { dots: [], missed: ago(HOUR), missedCount: -2 } }).a.missedCount,
    1,
    "a bad count is one: the event",
  );
  assert.equal("junk" in parsed, false);
  assert.deepEqual(parseHealth(null), {});
  assert.deepEqual(parseHealth([]), {});
});

test("a missed run waiting on a person is a Needs you item of the routine's bot, under a stable id", () => {
  const [item] = items();
  assert.deepEqual(
    {
      id: item.id,
      kind: item.kind,
      bot: item.bot.slug,
      thread: item.thread,
      at: item.at,
      taskId: item.taskId,
      inApp: item.inApp,
      requestId: item.requestId,
    },
    {
      id: "missed:brief",
      kind: "missed",
      bot: "atlas",
      thread: "brief title",
      at: ago(2 * HOUR),
      taskId: "brief",
      inApp: true,
      requestId: null,
    },
  );
  assert.equal(missedId("brief"), "missed:brief");
  assert.equal(item.count, 1);
  assert.equal(
    items({ health: health("brief", ago(2 * HOUR), 3) })[0].count,
    3,
    "a miss that passed over three runs says so",
  );
});

test("a missed run is not shown when it was answered, dismissed, old, another machine's, or nobody's", () => {
  assert.equal(items({ health: health("brief", null) }).length, 0, "the gateway says the routine ran again");
  assert.equal(items({ dismissed: { "missed:brief": ago(2 * HOUR) } }).length, 0, "dismissed");
  assert.equal(
    items({ dismissed: { "missed:brief": ago(3 * HOUR) } }).length,
    1,
    "an earlier dismissal is for an earlier slot",
  );
  assert.equal(
    items({ health: health("brief", new Date(NOW - MISSED_WINDOW_MS - 1).toISOString()) }).length,
    0,
    "a week old is history",
  );
  assert.equal(items({ tasks: [task("brief", { environmentId: "other" })] }).length, 0, "another machine's");
  assert.equal(items({ tasks: [task("brief", { projectId: "nobody" })] }).length, 0, "no bot owns it");
  assert.equal(items({ health: {} }).length, 0, "nothing is said until the gateway says it");
});

test("a link settles a shared project's missed run, as it does for every other routine fact", () => {
  const shared = [bot("atlas", { projectId: "shared" }), bot("dev", { projectId: "shared" })];
  const base = { tasks: [task("brief", { projectId: "shared" })], bots: shared };
  assert.equal(items(base).length, 0, "two bots share the project: nobody's until linked");
  assert.equal(items({ ...base, records: { brief: { bot: "dev" } } })[0]?.bot.slug, "dev");
});

test("missed runs count and sort with everything else that waits, and the Missed tab is only there while one is", () => {
  const rows = [
    {
      id: "run",
      title: "run",
      bot: atlas,
      inApp: true,
      group: "needs",
      status: "Needs you",
      request: { kind: "inline", id: "r" },
      requestKind: "approval",
      at: ago(3 * HOUR),
    },
  ] as never;
  const missed = items();
  const all = needsItems(rows, NOW, {}, {}, missed);
  assert.deepEqual(
    all.map((item) => item.id),
    ["missed:brief", "run"],
    "newest first, like the rest",
  );
  assert.deepEqual(needsCounts(all), { all: 2, approval: 1, question: 0, failed: 0, stuck: 0, missed: 1 });
  assert.deepEqual(
    needsItems(rows, NOW, {}).map((item) => item.id),
    ["run"],
    "without them nothing changes",
  );
  assert.deepEqual(
    visibleFilters(needsCounts(needsItems(rows, NOW, {})), "all").map((filter) => filter.id),
    ["all", "approval", "question", "failed"],
  );
  assert.deepEqual(
    visibleFilters(needsCounts(all), "all").map((filter) => filter.id),
    ["all", "approval", "question", "failed", "missed"],
    "Stuck is there only while something is stuck, Missed only while something is missed",
  );
  assert.deepEqual(
    visibleFilters({ ...needsCounts(all), stuck: 1 }, "all").map((filter) => filter.id),
    NEEDS_FILTERS.map((filter) => filter.id),
  );
  assert.ok(
    visibleFilters(needsCounts(needsItems(rows, NOW, {})), "missed").some((filter) => filter.id === "missed"),
    "chosen stays so it can be left",
  );
});
