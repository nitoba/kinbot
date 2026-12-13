// (#296, #299) What a routine's History says about a run its check held, a check that failed, a missed run and a late one;
// how the gateway's answer is read; and a held routine shown as on. Pure pieces: RoutineRuns and the Routines page draw them.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setLocale } from "../src/lib/i18n.ts";
import { parseRunMeta, runDay, runKind, runWords } from "../src/lib/kinbot/runLines.ts";
import { parseAwake, parseCheck } from "../src/lib/kinbot/routineChecks.ts";
import { routineViews } from "../src/lib/kinbot/routines.ts";
import type { RoutineHistoryRow } from "../src/lib/routines.ts";
import type { Bot, ScheduledTask } from "../src/lib/types.ts";

afterEach(() => setLocale("en"));

const ZONE = "America/Sao_Paulo";
const NOW = Date.parse("2026-12-14T15:00:00.000Z"); // Monday, noon in São Paulo
const row = (extra: Partial<RoutineHistoryRow>): RoutineHistoryRow => ({
  id: "r",
  taskId: "task",
  at: "2026-12-11T10:30:00.000Z",
  status: "completed",
  trigger: "scheduled",
  threadId: "t",
  runId: "run",
  source: "execution",
  state: "ok",
  ...extra,
});

test("a run its check held says so, and that it cost nothing", () => {
  const held = row({ status: "nothing_new", source: "check", state: "quiet", threadId: null, runId: null });
  assert.equal(runKind(held), "nothing-new");
  assert.deepEqual(runWords(held, ZONE), {
    kind: "nothing-new",
    title: "Nothing new",
    note: "Without spending the plan",
  });
  assert.equal(
    runWords({ ...held, meta: { summary: "no new email" } }, ZONE).note,
    "Without spending the plan · no new email",
  );
  setLocale("pt-BR");
  assert.deepEqual(runWords(held, ZONE), { kind: "nothing-new", title: "Nada de novo", note: "Sem gastar o plano" });
});

test("a run whose check failed ran anyway; a run with news says the check's own line", () => {
  const failed = row({ meta: { check: { outcome: "failed" } } });
  assert.equal(runKind(failed), "check-failed");
  assert.equal(runWords(failed, ZONE).note, "Ran anyway, so nothing is lost");
  const news = row({ meta: { check: { outcome: "new", summary: "3 new emails, 1 event" } } });
  assert.equal(runKind(news), "ok");
  assert.equal(runWords(news, ZONE).note, "3 new emails, 1 event");
  // A run that failed says that first, whatever the check said.
  assert.equal(runKind(row({ state: "failed", status: "failed", meta: { check: { outcome: "failed" } } })), "failed");
});

test("a missed run says what the computer was doing, on T3's clock", () => {
  const missed = row({
    status: "missed",
    source: "reconcile",
    state: "missed",
    threadId: null,
    runId: null,
    meta: { why: { kind: "off", from: "2026-12-11T05:00:00.000Z", to: "2026-12-11T10:10:00.000Z" } },
  });
  assert.equal(runWords(missed, ZONE).note, "The computer was off from 2:00 AM to 7:10 AM");
  assert.equal(
    runWords({ ...missed, meta: { why: { ...missed.meta!.why!, kind: "asleep" } } }, ZONE).note,
    "The computer was asleep from 2:00 AM to 7:10 AM",
  );
  setLocale("pt-BR");
  assert.equal(runWords(missed, ZONE).note, "O computador estava desligado das 2:00 às 7:10");
  assert.equal(runWords(missed, ZONE).title, "Perdida");
  // No reason known: the sentence it always had.
  assert.equal(runWords({ ...missed, meta: undefined }, ZONE).note, "Chegou a hora e nada executou.");
});

test("a run that started late says why it waited", () => {
  const late = row({
    at: "2026-12-12T10:42:00.000Z",
    meta: {
      late: {
        slot: "2026-12-12T10:30:00.000Z",
        why: { kind: "offline", from: "2026-12-12T09:00:00.000Z", to: "2026-12-12T10:41:00.000Z" },
      },
    },
  });
  assert.equal(runKind(late), "late");
  assert.deepEqual(runWords(late, ZONE), {
    kind: "late",
    title: "Ran late",
    note: "Waited for the internet to come back",
  });
  setLocale("pt-BR");
  assert.equal(runWords(late, ZONE).title, "Executou com atraso");
});

test("a run's line starts with its day within the week, else its date", () => {
  assert.equal(runDay("2026-12-11T10:30:00.000Z", NOW, ZONE), "Fri 7:30 AM");
  assert.equal(runDay("2026-12-01T10:30:00.000Z", NOW, ZONE), "Dec 1 7:30 AM");
  setLocale("pt-BR");
  assert.equal(runDay("2026-12-11T10:30:00.000Z", NOW, ZONE), "Sex 7:30");
});

test("the gateway's answer is read only where it has the shape", () => {
  assert.deepEqual(
    parseRunMeta({
      dispatchedAt: "x",
      why: { kind: "asleep", from: "a", to: "b" },
      check: { outcome: "weird" },
      late: { slot: "s", why: { kind: "nope", from: "a", to: "b" } },
      token: "secret",
    }),
    { dispatchedAt: "x", why: { kind: "asleep", from: "a", to: "b" } },
  );
  assert.equal(parseRunMeta(null), undefined);
  assert.deepEqual(parseCheck({ bot: "atlas", says: "New email?", on: true, week: { checked: 7, quiet: 3 } }), {
    bot: "atlas",
    says: "New email?",
    on: true,
    at: "",
    week: { checked: 7, quiet: 3 },
  });
  assert.equal(parseCheck({ bot: "atlas", on: true }), null);
  assert.deepEqual(parseAwake({ on: true, supported: true, until: null, error: "denied" }), {
    on: true,
    supported: true,
    until: null,
    error: "denied",
  });
  assert.equal(parseAwake({}), null);
});

test("a routine held by its check is on, with nothing to run this time", () => {
  const atlas = { slug: "atlas", name: "Atlas", projectId: "p", mainThreadId: "main" } as Bot;
  const task = {
    id: "brief",
    title: "Daily brief",
    prompt: "x",
    enabled: false,
    schedule: { type: "fixed_time", timeOfDay: "07:30" },
    projectId: "p",
    threadId: "main",
    nextRunAt: null,
  } as ScheduledTask;
  const base = { tasks: [task], bots: [atlas], records: {}, rows: [], runThreads: {}, now: NOW, zone: ZONE };
  assert.equal(routineViews(base).views[0].status, "paused");
  const held = routineViews({ ...base, held: { brief: "2026-12-14T10:30:00.000Z" } }).views[0];
  assert.equal(held.enabled, true);
  assert.equal(held.status, "on-schedule");
  assert.equal(held.next, "nothing new · plan not spent");
});
