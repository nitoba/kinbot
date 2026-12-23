// The Routines page's week strip ("30 · Routines", issue #209) and the words of Routines and Work in Portuguese. The week
// is pure: what happened comes from the runs the gateway kept, what is to come from the schedule, and nothing is guessed.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { getLocale, setLocale } from "../src/lib/i18n.ts";
import { buildWeek } from "../src/lib/kinbot/routineWeek.ts";
import {
  FREQUENCIES,
  DAY_TOGGLES,
  ROUTINE_IDEAS,
  previewText,
  emptyDraft,
  draftErrors,
} from "../src/lib/kinbot/routineDraft.ts";
import { STATE_LABEL } from "../src/lib/kinbot/routineHealth.ts";
import {
  agoText,
  clockText,
  groupOf,
  groupRoutines,
  inText,
  nextText,
  pastText,
  summaryText,
  upperFirst,
  whenText,
  type RoutineView,
} from "../src/lib/kinbot/routines.ts";
import { ageText, ASK_LABEL, finishedText, KIND_LABEL, parseProgress, RANGES } from "../src/lib/kinbot/workBoard.ts";
import type { HealthDot } from "../src/lib/kinbot/routineHealth.ts";
import type { Bot, ScheduledTask } from "../src/lib/types.ts";

afterEach(() => setLocale("en"));

const ZONE = "UTC";
const NOW = Date.parse("2026-12-09T14:00:00.000Z"); // a Wednesday
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (stamp: string) => Date.parse(`${stamp}:00.000Z`);
const bot = (slug: string) => ({ slug, name: slug, projectId: `p-${slug}`, color: "green" }) as unknown as Bot;
const view = (id: string, schedule: ScheduledTask["schedule"], extra: Partial<ScheduledTask> = {}): RoutineView =>
  ({
    id,
    title: id,
    bot: bot("atlas"),
    group: groupOf(schedule),
    task: { id, title: id, enabled: true, schedule, projectId: "p-atlas", threadId: null, ...extra } as ScheduledTask,
  }) as RoutineView;
const dot = (id: string, stamp: string, state: HealthDot["state"]): HealthDot => ({
  id,
  at: new Date(at(stamp)).toISOString(),
  state,
});
const entries = (week: ReturnType<typeof buildWeek>, index: number) =>
  week.days[index].entries.map((entry) => `${entry.taskId} ${entry.time} ${entry.state}`);

test("the week runs Monday to Sunday and knows today", () => {
  const week = buildWeek({ views: [], dots: {}, now: NOW, zone: ZONE });
  assert.deepEqual(
    week.days.map((day) => day.day),
    [7, 8, 9, 10, 11, 12, 13],
  );
  assert.deepEqual(
    week.days.map((day) => day.today),
    [false, false, true, false, false, false, false],
  );
  assert.deepEqual(
    week.days.map((day) => day.past),
    [true, true, false, false, false, false, false],
  );
  assert.deepEqual([week.from.day, week.to.day], [7, 13]);
});

test("a day that has passed shows the runs the gateway kept, what worked and what failed; a time ahead shows the schedule", () => {
  const brief = view(
    "brief",
    { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
    {
      nextRunAt: new Date(at("2026-12-10T07:30")).toISOString(),
    },
  );
  const dots = {
    brief: [
      dot("a", "2026-12-07T07:30", "ok"),
      dot("b", "2026-12-08T07:30", "failed"),
      dot("c", "2026-12-09T07:30", "ok"),
    ],
  };
  const week = buildWeek({ views: [brief], dots, now: NOW, zone: ZONE });
  assert.deepEqual(entries(week, 0), ["brief 7:30 AM ok"]);
  assert.deepEqual(entries(week, 1), ["brief 7:30 AM failed"]);
  assert.deepEqual(entries(week, 2), ["brief 7:30 AM ok"], "today: it ran this morning, and is not planned again");
  assert.deepEqual(entries(week, 3), ["brief 7:30 AM next"], "the next one is marked");
  assert.deepEqual(entries(week, 4), ["brief 7:30 AM planned"]);
  assert.deepEqual([entries(week, 5), entries(week, 6)], [[], []], "no weekend for a weekday routine");
});

test("nothing is guessed: no dots, no past; a paused routine, a webhook and a policy-blocked one plan nothing", () => {
  const daily = view("daily", { type: "fixed_time", timeOfDay: "16:00" });
  const paused = view("paused", { type: "fixed_time", timeOfDay: "16:00" }, { enabled: false });
  const hook = view("hook", { type: "webhook", signature: null });
  const blocked = view("blocked", { type: "fixed_time", timeOfDay: "16:00" }, { blockedByPolicy: "no" });
  const week = buildWeek({ views: [daily, paused, hook, blocked], dots: {}, now: NOW, zone: ZONE });
  assert.deepEqual(
    [entries(week, 0), entries(week, 1)],
    [[], []],
    "a past day with no run seen is empty, not 'nothing ran'",
  );
  assert.deepEqual(entries(week, 2), ["daily 4:00 PM planned"], "today, later: planned");
  for (const index of [3, 4, 5, 6]) assert.deepEqual(entries(week, index), ["daily 4:00 PM planned"]);
});

test("a routine that runs through the day is one chip a day, the worst of what happened; once and long intervals sit on their day", () => {
  const sweep = view(
    "sweep",
    { type: "interval", everyMs: 3 * HOUR },
    { nextRunAt: new Date(at("2026-12-09T16:00")).toISOString() },
  );
  const dots = {
    sweep: [
      dot("a", "2026-12-08T08:00", "ok"),
      dot("b", "2026-12-08T11:00", "failed"),
      dot("c", "2026-12-08T14:00", "ok"),
    ],
  };
  const once = view("once", { type: "once", runAt: new Date(at("2026-12-11T09:00")).toISOString() });
  const bills = view(
    "bills",
    { type: "interval", everyMs: 2 * DAY },
    { nextRunAt: new Date(at("2026-12-10T09:00")).toISOString() },
  );
  const week = buildWeek({ views: [sweep, once, bills], dots, now: NOW, zone: ZONE });
  assert.deepEqual(entries(week, 1), ["sweep Every 3 h failed"], "one chip, red because one run failed");
  assert.deepEqual(entries(week, 4), ["sweep Every 3 h planned", "once 9:00 AM planned"], "the day-long routine first");
  assert.ok(entries(week, 3).includes("bills 9:00 AM planned"), "every 2 days from its next run");
  assert.ok(entries(week, 5).includes("bills 9:00 AM planned"));
  assert.ok(!entries(week, 4).some((line) => line.startsWith("bills")), "and not in between");
});

test("a run that waits on you is not drawn as going on or still to come: it is its own state", () => {
  const waits = { ...view("waits", { type: "fixed_time", timeOfDay: "08:00" }), status: "needs-you" } as RoutineView;
  const runs = { ...view("runs", { type: "fixed_time", timeOfDay: "09:00" }), status: "running" } as RoutineView;
  const dots = { waits: [dot("a", "2026-12-09T08:00", "running")], runs: [dot("b", "2026-12-09T09:00", "running")] };
  const week = buildWeek({ views: [waits, runs], dots, now: NOW, zone: ZONE });
  assert.deepEqual(entries(week, 2), ["waits 8:00 AM waiting", "runs 9:00 AM running"]);
});

const next = (id: string, time: string) =>
  view(id, { type: "fixed_time", timeOfDay: time }, { nextRunAt: new Date(at(`2026-12-09T${time}`)).toISOString() });
const every = (hours: number, nextRun: string | null) =>
  view("x", { type: "interval", everyMs: hours * HOUR }, { nextRunAt: nextRun && new Date(at(nextRun)).toISOString() });
const states = (v: RoutineView, dots = {}) =>
  buildWeek({ views: [v], dots, now: NOW, zone: ZONE }).days.map((day) => day.entries.map((e) => e.state).join());

test("one run is next, of all the routines", () => {
  const week = buildWeek({ views: [next("late", "20:00"), next("soon", "16:00")], dots: {}, now: NOW, zone: ZONE });
  const marked = week.days.flatMap((day) => day.entries.filter((entry) => entry.state === "next").map((e) => e.taskId));
  assert.deepEqual(marked, ["soon"]);
});

test("an interval sits only on the days it has a slot on, counted from its next run, and never says a whole day went well", () => {
  // Every 20 hours from Wednesday 23:00: Thu 19:00, Fri 15:00, Sat 11:00, Sun 7:00.
  assert.deepEqual(states(every(20, "2026-12-09T23:00")), ["", "", "next", "planned", "planned", "planned", "planned"]);
  // From Friday on: nothing on the days before.
  assert.deepEqual(states(every(3, "2026-12-11T10:00")), ["", "", "", "", "next", "planned", "planned"]);
  assert.deepEqual(states(every(3, null)), ["", "", "", "", "", "", ""], "no next run, nothing planned");
  const ok = { x: [dot("a", "2026-12-08T21:00", "ok"), dot("b", "2026-12-08T22:00", "quiet")] };
  assert.equal(
    states(every(1, "2026-12-09T15:00"), ok)[1],
    "ran",
    "it ran; whether all of the day went well is not known",
  );
});

test("a run of the same day and month of another year is not this week's", () => {
  const old = view("old", { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] });
  const week = buildWeek({ views: [old], dots: { old: [dot("a", "2025-12-08T08:00", "ok")] }, now: NOW, zone: ZONE });
  assert.deepEqual(entries(week, 1), []);
});

test("in Portuguese a time is 24 hours, a week is 'dom a sáb', and a list reads 'qui 10, sex 11 e seg 14'", () => {
  setLocale("pt-BR");
  assert.equal(getLocale(), "pt-BR");
  assert.equal(clockText("07:30"), "7:30", "7:30, not 7h30 (the glossary)");
  assert.equal(clockText("16:05"), "16:05");
  const draft = {
    ...emptyDraft({ botSlug: "atlas", notifyFinished: true, zone: ZONE }),
    frequency: "weekly" as const,
    time: "07:30",
    days: [1, 2, 3, 4, 5],
  };
  assert.equal(previewText(draft, NOW), "Próximas: qui 10, sex 11 e seg 14");
  assert.equal(
    whenText({ type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] }, ZONE),
    "dias úteis às 7:30",
  );
  assert.equal(whenText({ type: "fixed_time", timeOfDay: "08:00", weekdays: [0] }, ZONE), "domingo às 8:00");
  assert.equal(whenText({ type: "interval", everyMs: 3 * HOUR }, ZONE), "a cada 3 horas");
  assert.equal(
    upperFirst(whenText({ type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] }, ZONE)),
    "Dias úteis às 7:30",
  );
  assert.equal(nextText(new Date(NOW + DAY - 6.5 * HOUR).toISOString(), NOW, ZONE), "amanhã 7:30");
  assert.equal(pastText(new Date(NOW - DAY - 10.75 * HOUR).toISOString(), NOW, ZONE), "ontem 3:15");
  assert.equal(inText(new Date(NOW + 38 * MIN).toISOString(), NOW), "em 38 min");
  assert.equal(agoText(new Date(NOW - 40_000).toISOString(), NOW), "há 40 s");
  assert.equal(summaryText([], NOW), "Nenhuma rotina ainda");
  assert.equal(DAY_TOGGLES.map((d) => d.letter).join(""), "STQQSSD", "S T Q Q S S D, Monday first");
  assert.deepEqual(
    FREQUENCIES.map((f) => f.label),
    ["Uma vez", "Dia", "Semana", "A cada", "Algo acontece"],
  );
  assert.equal(STATE_LABEL.ok, "Executou", "executar, never rodar");
  assert.equal(draftErrors({ ...draft, title: "" }, NOW).title, "Dê um nome");
  assert.ok(
    ROUTINE_IDEAS.every((idea) => !/[A-Za-z]{4,} [a-z]+ [a-z]+ (the|and|my)\b/.test(idea.draft.prompt)),
    "the ideas speak Portuguese",
  );
  assert.equal(ROUTINE_IDEAS[0].draft.title, "Resumo do dia");
});

test("in English nothing moved: 12 hours, 'Weekdays at 7:30 AM', 'Next: Thu Dec 10 · Fri Dec 11 · Mon Dec 14'", () => {
  assert.equal(clockText("07:30"), "7:30 AM");
  assert.equal(
    whenText({ type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] }, ZONE),
    "Weekdays at 7:30 AM",
  );
  const draft = {
    ...emptyDraft({ botSlug: "atlas", notifyFinished: true, zone: ZONE }),
    frequency: "weekly" as const,
    time: "07:30",
    days: [1, 2, 3, 4, 5],
  };
  assert.equal(previewText(draft, NOW), "Next: Thu Dec 10 · Fri Dec 11 · Mon Dec 14");
});

test("the groups and the states of a routine have Portuguese names that match the board", () => {
  setLocale("pt-BR");
  const groups = groupRoutines([
    view("a", { type: "fixed_time", timeOfDay: "07:30" }),
    view("b", { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] }),
    view("c", { type: "webhook", signature: null }),
    view("d", { type: "once", runAt: new Date(NOW + DAY).toISOString() }),
  ]);
  assert.deepEqual(
    groups.map((g) => g.label),
    ["Todo dia", "Por semana ou mês", "Quando algo acontece", "Uma vez"],
  );
});

test("Work in Portuguese: plain words (ajudante, cópia do projeto, pedido de outro bot), the glossary's column names and 24 hours", () => {
  setLocale("pt-BR");
  assert.deepEqual(
    [KIND_LABEL.subagent, KIND_LABEL.worktree, KIND_LABEL.delegated, KIND_LABEL.routine],
    ["ajudante", "cópia do projeto", "pedido de outro bot", "rotina"],
  );
  assert.deepEqual(
    RANGES.map((range) => range.label),
    ["Hoje", "7 dias", "30 dias"],
  );
  assert.equal(ASK_LABEL.approval, "Aprovação");
  assert.equal(ageText(new Date(NOW - 2 * MIN).toISOString(), NOW), "há 2 min");
  assert.match(finishedText(new Date(NOW).toISOString()), /^\d{2}:\d{2}$/, "24 hours, whatever this machine's zone");
});

test("progress is only what the item said, in either language: a count fills the bar, anything else is no number at all", () => {
  assert.equal(parseProgress("6 of ~10 routes")?.fraction, 0.6);
  assert.equal(parseProgress("6 de umas 10 páginas")?.fraction, 0.6, "the Portuguese a bot writes");
  assert.equal(parseProgress("Lendo o 7º de 12")?.fraction, 7 / 12);
  assert.equal(parseProgress("64/112 testes")?.fraction, 64 / 112);
  assert.equal(
    parseProgress("Separando por data")?.fraction,
    null,
    "words with no count: no bar fill, never a percentage",
  );
  assert.equal(parseProgress("Pronto em 5 de dezembro")?.fraction, null, "a date is not a count");
  assert.equal(parseProgress(""), null);
});
