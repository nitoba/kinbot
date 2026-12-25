import { test } from "node:test";
import assert from "node:assert/strict";
import type { RoutineView } from "../src/lib/kinbot/routines.ts";
import {
  dayEnd,
  keptOf,
  daySum,
  monthSpan,
  parseWeek,
  planOf,
  weekCards,
  weekOffset,
  weekSpan,
} from "../src/lib/kinbot/weekView.ts";

const ZONE = "America/Sao_Paulo";
const NOW = Date.parse("2026-12-09T13:00:00Z"); // Wednesday, 10:00 there
const view = (id: string, schedule: object, over: object = {}): RoutineView =>
  ({
    id,
    title: id,
    enabled: true,
    bot: { slug: "atlas" },
    trigger: null,
    task: { id, schedule, nextRunAt: null, blockedByPolicy: null },
    ...over,
  }) as unknown as RoutineView;
const daily = { type: "fixed_time", timeOfDay: "8:00" };
const planned = (views: RoutineView[], offset: number, plan?: Parameters<typeof weekCards>[0]["plan"]) => {
  const span = monthSpan(NOW, ZONE, offset);
  return weekCards({ views, rows: {}, span, now: NOW, zone: ZONE, ...(plan ? { plan } : {}) });
};

const end = (rule: object, over: object = {}) =>
  ({ rule, done: 0, phase: "on", notify: true, ...over }) as Parameters<typeof planOf>[1]["end"];
const pause =
  (until: string | null, held = ["a"]) =>
  (it: RoutineView) =>
    planOf(it, { now: NOW, zone: ZONE, pause: { phase: "paused", until, held } });

test("a month's days, how it sits in its weeks, and its edges on the routines' clock", () => {
  const span = monthSpan(NOW, ZONE, 0);
  assert.deepEqual([span.days.length, span.lead], [31, 1]); // 1 December 2026 is a Tuesday
  assert.equal(new Date(span.from).toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(new Date(span.to).toISOString(), "2027-01-01T03:00:00.000Z");
  assert.equal(
    span.days.findIndex((day) => day.today),
    8,
  );
  assert.deepEqual([monthSpan(NOW, ZONE, 1).days.length, monthSpan(NOW, ZONE, 1).month.getUTCFullYear()], [31, 2027]);
  assert.equal(monthSpan(NOW, ZONE, 2).days.length, 28);
  assert.equal(monthSpan(NOW, ZONE, -13).month.toISOString().slice(0, 7), "2025-11");
  // October in Lisbon is an hour longer; the days after the change still end at midnight there.
  const lisbon = monthSpan(Date.parse("2026-10-10T12:00:00Z"), "Europe/Lisbon", 0);
  assert.equal((lisbon.to - lisbon.from) / 3_600_000, 31 * 24 + 1);
  assert.equal(dayEnd(lisbon.days[30]!, "Europe/Lisbon"), lisbon.to);
});

test("See this week opens the week that has the day", () => {
  for (const [offset, day] of [
    [0, 8],
    [0, 0],
    [0, 30],
    [1, 14],
    [-1, 3],
  ] as const) {
    const head = monthSpan(NOW, ZONE, offset).days[day]!;
    const week = weekSpan(NOW, ZONE, weekOffset(NOW, ZONE, head));
    assert.ok(week.days.some((one) => one.day === head.day && one.month === head.month && one.year === head.year));
  }
});

test("what is to come: from now, in any month ahead", () => {
  assert.equal(planned([view("a", daily)], 0).length, 22, "from the 10th: today's time has passed");
  assert.equal(planned([view("a", daily)], 1).length, 31);
  assert.equal(planned([view("a", daily, { enabled: false })], 0).length, 0);
});

test("a routine's end is counted: by times from now on, and by day", () => {
  const task = { id: "a", schedule: daily, nextRunAt: "2026-12-10T11:00:00Z", blockedByPolicy: null };
  const one = view("a", daily, { task });
  const plan = (given: ReturnType<typeof end>) => (it: RoutineView) => planOf(it, { now: NOW, zone: ZONE, end: given });
  const thirty = end({ type: "times", times: 30 });
  assert.equal(planned([one], 0, plan(thirty)).length, 22);
  assert.equal(planned([one], 1, plan(thirty)).length, 8, "the rest of the thirty");
  assert.equal(planned([one], 2, plan(thirty)).length, 0);
  assert.equal(planned([one], 0, plan(end({ type: "times", times: 30 }, { done: 27 }))).length, 3);
  assert.equal(planned([one], 0, plan(end({ type: "day", day: "2026-12-15" }))).length, 6);
  assert.equal(planned([one], 0, plan(end({ type: "times", times: 5 }, { phase: "over" }))).length, 0);
});

test("a pause is counted: nothing until it ends, and nothing at all with no date", () => {
  const off = view("a", daily, { enabled: false });
  const cards = planned([off], 0, pause("2026-12-20T11:00:00Z"));
  assert.deepEqual([cards.length, cards[0]!.day + 1], [12, 20]);
  assert.equal(planned([off], 0, pause(null)).length, 0);
  assert.equal(planned([off], 0, pause("2026-12-20T11:00:00Z", [])).length, 0, "it was off before the pause");
  // An end by times goes on counting after the pause.
  const both = planned([off], 0, (it) =>
    planOf(it, {
      now: NOW,
      zone: ZONE,
      pause: { phase: "paused", until: "2026-12-20T12:00:00Z", held: ["a"] },
      end: { rule: { type: "times", times: 3 }, done: 1, phase: "on", notify: true },
    }),
  );
  assert.deepEqual(
    both.map((card) => card.day + 1),
    [21, 22],
  );
  const hourly = view("h", { type: "interval", everyMs: 3_600_000 }, { enabled: false });
  const through = planned([hourly], 0, (it) =>
    planOf(it, { now: NOW, zone: ZONE, pause: { phase: "paused", until: "2026-12-20T11:00:00Z", held: ["h"] } }),
  );
  assert.deepEqual([through.length, through[0]!.day + 1], [12, 20]);
});

test("a day in numbers: a run that didn't happen neither ran nor worked", () => {
  const cards = (["ok", "ok", "failed", "missed", "nothing", "planned", "soon"] as const).map((state) => ({ state }));
  assert.deepEqual(daySum(cards as never), { ran: 4, worked: 3, failed: 1, missed: 1, ahead: 2 });
});

test("what the gateway says it no longer keeps", () => {
  const body = { tasks: {}, oldest: "2026-11-03T00:00:00Z", trimmed: { a: "2026-12-01T00:00:00Z", b: "soon" } };
  assert.deepEqual(parseWeek(body), {
    rows: {},
    oldest: Date.parse("2026-11-03T00:00:00Z"),
    trimmed: { a: Date.parse("2026-12-01T00:00:00Z") },
  });
});

test("a day from before one routine's record isn't a day with nothing", () => {
  const { days } = monthSpan(NOW, ZONE, 0);
  const at = (day: number) => dayEnd(days[day - 1]!, ZONE);
  const month = { oldest: at(1), trimmed: { hourly: at(5) } };
  const kept = (day: number, ids: string[]) => keptOf(days[day - 1]!, ZONE, month, ids);
  assert.equal(kept(1, ["hourly", "daily"]), "none", "before every record");
  assert.equal(kept(4, ["hourly", "daily"]), "some");
  assert.equal(kept(4, ["hourly"]), "none", "with that routine alone in view");
  assert.equal(kept(4, ["daily"]), "all");
  assert.equal(kept(6, ["hourly", "daily"]), "all");
  assert.equal(kept(20, ["hourly", "daily"]), "all", "still to come");
  // Its record begins half way through the 5th.
  const half = { oldest: at(1), trimmed: { hourly: at(4) + 14 * 3_600_000 } };
  const kept5 = (ids: string[]) => keptOf(days[4]!, ZONE, half, ids);
  assert.equal(kept5(["hourly", "daily"]), "some");
  assert.equal(kept5(["hourly"]), "some", "what is kept of it is shown, and that it isn't all");
  assert.equal(keptOf(days[3]!, ZONE, half, ["hourly"]), "none");
});
