// The week of the routines, full screen: what goes on which day and in which part of it, and what is counted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mainRow, parseWeek, weekCards, weekCounts, weekSpan } from "../src/lib/kinbot/weekView.ts";
import type { RoutineHistoryRow } from "../src/lib/kinbot/runLines.ts";
import type { RoutineView } from "../src/lib/kinbot/routines.ts";
import type { ScheduledTask } from "../src/lib/types.ts";

const ZONE = "America/Sao_Paulo";
// Wednesday, December 9, 2026, 13:00 there.
const NOW = Date.parse("2026-12-09T16:00:00.000Z");
const view = (id: string, schedule: object, more: object = {}): RoutineView =>
  ({
    id,
    title: id,
    bot: { slug: id },
    enabled: true,
    status: "on-schedule",
    when: "",
    nextAt: null,
    task: { id, schedule, enabled: true, nextRunAt: null } as unknown as ScheduledTask,
    ...more,
  }) as unknown as RoutineView;
const row = (
  at: string,
  state: RoutineHistoryRow["state"],
  more: Partial<RoutineHistoryRow> = {},
): RoutineHistoryRow => ({
  id: at,
  taskId: "x",
  at,
  status: "completed",
  trigger: "scheduled",
  threadId: "t",
  runId: at,
  source: "execution",
  state,
  ...more,
});
const cardsOf = (views: RoutineView[], rows: Record<string, RoutineHistoryRow[]>, offset = 0) =>
  weekCards({ views, rows, span: weekSpan(NOW, ZONE, offset), now: NOW, zone: ZONE });
const seen = (cards: ReturnType<typeof cardsOf>) => cards.map((c) => [c.day, c.part, c.time, c.state]);

test("a week goes from Monday to Sunday on the routines' clock, and to the weeks beside it", () => {
  const span = weekSpan(NOW, ZONE, 0);
  assert.deepEqual(
    span.days.map((d) => d.day),
    [7, 8, 9, 10, 11, 12, 13],
  );
  assert.deepEqual([span.days[2]!.today, span.days[1]!.past, span.days[3]!.past], [true, true, false]);
  assert.equal(new Date(span.from).toISOString(), "2026-12-07T03:00:00.000Z");
  assert.equal(weekSpan(NOW, ZONE, -1).days[0]!.day, 30);
  assert.equal(weekSpan(NOW, ZONE, -1).to, span.from);
});

test("what happened is where it happened, and only what is still to come is planned", () => {
  const backups = view("backups", { type: "fixed_time", timeOfDay: "03:15", weekdays: [1, 2, 3, 4, 5] });
  const rows = [row("2026-12-07T06:15:00.000Z", "ok"), row("2026-12-08T06:15:00.000Z", "failed")];
  assert.deepEqual(seen(cardsOf([backups], { backups: rows })), [
    [0, "night", "3:15 AM", "ok"],
    [1, "night", "3:15 AM", "failed"],
    [3, "night", "3:15 AM", "planned"],
    [4, "night", "3:15 AM", "planned"],
  ]);
  assert.deepEqual(
    seen(cardsOf([backups], {}, -1)),
    [],
    "a week that passed plans nothing, and says nothing of what isn't known",
  );
  assert.equal(cardsOf([backups], {}, 1).length, 5);
  assert.deepEqual(cardsOf([{ ...backups, enabled: false }], {}), []);
});

test("a routine that runs through the day is one card a day, with how many of its runs it had", () => {
  const site = view("site", { type: "interval", everyMs: 3 * 3_600_000 });
  const hours = (day: string, count: number) =>
    Array.from({ length: count }, (_, n) =>
      row(`2026-12-${day}T${String(3 + n * 3).padStart(2, "0")}:20:00.000Z`, "ok"),
    );
  const cards = cardsOf([site], {
    site: [...hours("08", 7), ...hours("09", 4), row("2026-12-09T15:20:00.000Z", "failed")],
  });
  assert.deepEqual(
    cards.map((c) => [c.day, c.state, c.done ?? null, c.of ?? null]),
    [
      [1, "ok", 7, 8],
      [2, "failed", 4, 8],
      [3, "planned", null, null],
      [4, "planned", null, null],
      [5, "planned", null, null],
      [6, "planned", null, null],
    ],
  );
  assert.equal(mainRow(cards[1]!)?.state, "failed", "a card opens on what went wrong");
  assert.deepEqual(weekCounts(cards), { ran: 12, failed: 1, ahead: 4 });
});

test("a silence going on is there, at the time it ends, and a run says what started it", () => {
  const trigger = {
    trigger: { kind: "quiet", where: { type: "chat" }, minutes: 30 },
    answer: null,
    place: "",
    problem: null,
    quiet: { state: "counting", since: "", dueAt: new Date(NOW + 12 * 60_000).toISOString() },
  };
  const decided = view("decided", { type: "webhook", signature: null }, { trigger });
  const called = view("called", { type: "webhook", signature: null });
  const ran = row("2026-12-08T17:05:00.000Z", "ok", { trigger: "webhook" });
  const cards = cardsOf([decided, called], { decided: [ran], called: [{ ...ran, id: "other" }] });
  assert.deepEqual(
    cards.map((c) => [c.view.id, c.state, c.cause, c.time]),
    [
      ["called", "ok", "call", "2:05 PM"],
      ["decided", "ok", "quiet", "2:05 PM"],
      ["decided", "soon", "quiet", "in 12 min"],
    ],
  );
});

test("nothing new, and a time nothing ran, are neither a run nor a failure", () => {
  const brief = view("brief", { type: "once", runAt: "2026-12-01T00:00:00.000Z" });
  const cards = cardsOf([brief], {
    brief: [
      row("2026-12-08T10:00:00.000Z", null, { status: "nothing_new", source: "check" }),
      row("2026-12-08T11:00:00.000Z", "missed", { status: "missed", source: "reconcile" }),
      row("2026-12-08T12:00:00.000Z", null, { status: "dispatched", source: "dispatch" }),
    ],
  });
  assert.deepEqual(
    cards.map((c) => c.state),
    ["nothing", "missed"],
  );
  assert.deepEqual(weekCounts(cards), { ran: 0, failed: 0, ahead: 0 });
});

test("an answer that isn't a week is an error, never an empty week", () => {
  assert.throws(() => parseWeek({}));
  assert.deepEqual(parseWeek({ tasks: {}, oldest: "2026-12-01T00:00:00.000Z" }), {
    rows: {},
    oldest: Date.parse("2026-12-01T00:00:00.000Z"),
    trimmed: {},
  });
});
