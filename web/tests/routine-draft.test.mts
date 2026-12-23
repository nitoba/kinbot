// The Routines editor's draft (delivery 7). Built from a task, checked, turned back into the schedule T3 stores.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAY_TOGGLES,
  draftErrors,
  draftOf,
  emptyDraft,
  isDirty,
  nextRuns,
  onceNote,
  ROUTINE_IDEAS,
  previewText,
  rebase,
  scheduleOf,
  toggleDay,
  type RoutineDraft,
} from "../src/lib/kinbot/routineDraft.ts";
import { instantIn, stampIn } from "../src/lib/kinbot/routines.ts";
import type { ScheduledTask } from "../src/lib/types.ts";

// This machine's clock throughout, given as the form's zone, so the tests build their dates the same way. The test
// on the server's clock names its own zones.
const at = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).getTime();
const NOW = at(12, 6, 14); // Sunday Dec 6, 2:00 PM
const MODEL = { instanceId: "claude", model: "opus" };
const LOCAL = Intl.DateTimeFormat().resolvedOptions().timeZone;
const base = { botSlug: "atlas", notifyFinished: true, model: MODEL, zone: LOCAL };
const localStamp = (ms: number) => stampIn(ms, LOCAL);

const task = (schedule: ScheduledTask["schedule"], over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: "t1",
  title: "Daily brief",
  prompt: "Read my calendar.",
  enabled: true,
  schedule,
  projectId: "p-atlas",
  threadId: null,
  ...over,
});
const fixed = (timeOfDay: string, weekdays?: number[]) => task({ type: "fixed_time", timeOfDay, weekdays });
const valid = (over: Partial<RoutineDraft> = {}) => ({ ...emptyDraft(base), title: "Brief", prompt: "Do it", ...over });

test("a task becomes a form that says what it does", () => {
  const weekdays = draftOf(fixed("07:30", [1, 2, 3, 4, 5]), base);
  assert.deepEqual(
    [weekdays.frequency, weekdays.time, weekdays.days, weekdays.title, weekdays.prompt, weekdays.taskId],
    ["weekly", "07:30", [1, 2, 3, 4, 5], "Daily brief", "Read my calendar.", "t1"],
  );
  assert.equal(draftOf(fixed("16:00"), base).frequency, "daily", "no days means every day");
  assert.equal(draftOf(fixed("9:05", [0, 1, 2, 3, 4, 5, 6]), base).time, "09:05", "a time field wants two digits");
  const every = (everyMs: number) => draftOf(task({ type: "interval", everyMs }), base);
  assert.deepEqual([every(3 * 3_600_000).every, every(3 * 3_600_000).unit], ["3", "hours"]);
  assert.deepEqual([every(2 * 86_400_000).every, every(2 * 86_400_000).unit], ["2", "days"]);
  assert.deepEqual([every(90 * 60_000).every, every(90 * 60_000).unit], ["90", "minutes"]);
  const once = draftOf(task({ type: "once", runAt: new Date(at(12, 7, 8, 30)).toISOString() }), base);
  assert.deepEqual([once.frequency, once.onceAt], ["once", "2026-12-07T08:30"]);
  assert.equal(draftOf(task({ type: "webhook", signature: null }), base).frequency, "webhook");
  assert.deepEqual([weekdays.botSlug, weekdays.notifyFinished, weekdays.model], ["atlas", true, MODEL]);
});

test("a task that arrives without a prompt opens as a form that asks for one", () => {
  const broken = draftOf(
    task({ type: "fixed_time", timeOfDay: "07:30" }, { prompt: undefined as unknown as string }),
    base,
  );
  assert.equal(broken.prompt, "");
  assert.equal(draftErrors(broken, NOW).prompt, "Say what it should do");
});

test("what is wrong with the form is said by field", () => {
  assert.deepEqual(draftErrors(valid(), NOW), {});
  assert.deepEqual(draftErrors(valid({ title: "  ", prompt: "" }), NOW), {
    title: "Give it a name",
    prompt: "Say what it should do",
  });
  assert.equal(draftErrors(valid({ botSlug: "" }), NOW).bot, "Pick a bot");
  assert.equal(draftErrors(valid({ time: "" }), NOW).time, "Choose a time");
  assert.equal(draftErrors(valid({ time: "25:00" }), NOW).time, "Choose a time");
  assert.equal(draftErrors(valid({ frequency: "weekly", days: [] }), NOW).days, "Pick at least one day");
  assert.equal(draftErrors(valid({ frequency: "daily", days: [] }), NOW).days, undefined, "daily needs no day");
  assert.equal(draftErrors(valid({ frequency: "once", onceAt: "" }), NOW).onceAt, "Choose a date and time");
  assert.equal(
    draftErrors(valid({ frequency: "once", onceAt: localStamp(NOW - 60_000) }), NOW).onceAt,
    "Choose a time in the future",
  );
  assert.equal(draftErrors(valid({ frequency: "once", onceAt: localStamp(NOW + 60_000) }), NOW).onceAt, undefined);
  for (const every of ["", "0", "-1", "1.5", "abc", "1e3"]) {
    assert.equal(
      draftErrors(valid({ frequency: "interval", every }), NOW).every,
      "Enter a whole number, 1 or more",
      `"${every}"`,
    );
  }
  assert.equal(draftErrors(valid({ frequency: "interval", every: "15", unit: "minutes" }), NOW).every, undefined);
  // The fields of a frequency the form isn't on don't count.
  assert.deepEqual(
    draftErrors(valid({ frequency: "webhook", event: "webhook", time: "", every: "x", onceAt: "" }), NOW),
    {},
  );
});

test("a run time already in the past is only wrong when the person typed it", () => {
  const past = task({ type: "once", runAt: new Date(NOW - 86_400_000).toISOString() });
  const open = draftOf(past, base);
  assert.deepEqual(draftErrors(open, NOW), {}, "an overdue routine can still be renamed");
  assert.equal(
    draftErrors({ ...open, onceAt: localStamp(NOW - 3_600_000) }, NOW).onceAt,
    "Choose a time in the future",
  );
});

const s = (over: Partial<RoutineDraft>) => scheduleOf(valid(over), NOW);
test("the form becomes the schedule T3 stores", () => {
  assert.deepEqual(s({ frequency: "daily", time: "07:30" }), { type: "fixed_time", timeOfDay: "07:30" });
  assert.deepEqual(s({ frequency: "weekly", time: "07:30", days: [1, 2, 3, 4, 5] }), {
    type: "fixed_time",
    timeOfDay: "07:30",
    weekdays: [1, 2, 3, 4, 5],
  });
  assert.deepEqual(
    s({ frequency: "weekly", time: "07:30", days: [0, 1, 2, 3, 4, 5, 6] }),
    { type: "fixed_time", timeOfDay: "07:30" },
    "all seven days is every day",
  );
  assert.deepEqual(s({ frequency: "interval", every: "3", unit: "hours" }), {
    type: "interval",
    everyMs: 3 * 3_600_000,
  });
  assert.deepEqual(s({ frequency: "interval", every: "2", unit: "days" }), {
    type: "interval",
    everyMs: 2 * 86_400_000,
  });
  assert.deepEqual(s({ frequency: "interval", every: "10", unit: "minutes" }), { type: "interval", everyMs: 600_000 });
  assert.deepEqual(s({ frequency: "once", onceAt: "2026-12-07T08:30" }), {
    type: "once",
    runAt: new Date(at(12, 7, 8, 30)).toISOString(),
  });
  assert.deepEqual(s({ frequency: "webhook", event: "webhook" }), { type: "webhook", signature: null });
  assert.equal(s({ frequency: "weekly", days: [] }), null, "a form with errors has no schedule");
  assert.equal(s({ frequency: "once", onceAt: "" }), null);
});

test("a trigger nobody changed is saved exactly as T3 stored it", () => {
  const webhook: ScheduledTask["schedule"] = {
    type: "webhook",
    signature: { header: "x-sig", encoding: "hex", prefix: "sha256=" },
    filters: [{ path: "body.ok", op: "exists" }],
  };
  assert.equal(scheduleOf(draftOf(task(webhook), base), NOW), webhook, "a webhook keeps its signature and filters");
  const everyDay: ScheduledTask["schedule"] = { type: "fixed_time", timeOfDay: "16:00" };
  assert.equal(scheduleOf(draftOf(task(everyDay), base), NOW), everyDay, "T3 stored no days for every day");
  const weekdays: ScheduledTask["schedule"] = { type: "fixed_time", timeOfDay: "7:30", weekdays: [1, 2, 3, 4, 5] };
  assert.equal(scheduleOf(draftOf(task(weekdays), base), NOW), weekdays);
  // Changing it stops keeping it.
  assert.deepEqual(scheduleOf({ ...draftOf(task(weekdays), base), time: "08:00" }, NOW), {
    type: "fixed_time",
    timeOfDay: "08:00",
    weekdays: [1, 2, 3, 4, 5],
  });
  const once: ScheduledTask["schedule"] = { type: "once", runAt: new Date(at(12, 7, 8, 30) + 12_345).toISOString() };
  assert.equal(scheduleOf(draftOf(task(once), base), NOW), once, "its seconds survive a save that left it alone");
  // An interval of seconds can't be drawn in minutes, hours or days: it is kept and not asked about.
  const seconds: ScheduledTask["schedule"] = { type: "interval", everyMs: 30_000 };
  const sub = draftOf(task(seconds), base);
  assert.deepEqual(draftErrors(sub, NOW), {});
  assert.equal(scheduleOf(sub, NOW), seconds);
});

test("the preview names the next days, by the day toggles", () => {
  const days = (over: Partial<RoutineDraft>) =>
    nextRuns({ ...valid(), ...over }, NOW).map((ms) => `${new Date(ms).getMonth() + 1}/${new Date(ms).getDate()}`);
  assert.deepEqual(days({ frequency: "daily", time: "07:30" }), ["12/7", "12/8", "12/9"], "7:30 has passed today");
  assert.deepEqual(days({ frequency: "daily", time: "18:00" }), ["12/6", "12/7", "12/8"], "6 PM hasn't");
  assert.deepEqual(days({ frequency: "weekly", time: "07:30", days: [1, 3] }), ["12/7", "12/9", "12/14"]);
  assert.deepEqual(days({ frequency: "weekly", time: "07:30", days: [] }), []);
  assert.deepEqual(days({ frequency: "weekly", time: "", days: [1] }), []);
  assert.deepEqual(days({ frequency: "interval" }), []);
  assert.equal(
    previewText(valid({ frequency: "weekly", time: "07:30", days: [1, 2, 3, 4, 5] }), NOW),
    "Next: Mon Dec 7 · Tue Dec 8 · Wed Dec 9",
  );
  assert.equal(previewText(valid({ frequency: "once", onceAt: "2026-12-07T08:30" }), NOW), "Runs Mon Dec 7 at 8:30 AM");
  assert.equal(previewText(valid({ frequency: "interval", every: "3", unit: "hours" }), NOW), "Every 3 hours");
  assert.equal(previewText(valid({ frequency: "weekly", days: [] }), NOW), null);
  assert.equal(
    previewText(valid({ frequency: "webhook", event: "webhook" }), NOW),
    "Runs each time its sender calls the private URL",
  );
});

test("every time in the form is on the server's clock, whatever clock this machine keeps", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z"); // Sunday: 9:00 AM in Fortaleza, 2:00 AM in Honolulu
  const fortaleza = { ...base, zone: "America/Fortaleza" };
  const once = draftOf(task({ type: "once", runAt: "2026-12-07T11:30:00.000Z" }), fortaleza);
  assert.equal(once.onceAt, "2026-12-07T08:30", "the field shows the server's wall clock");
  assert.equal(previewText(once, now), "Runs Mon Dec 7 at 8:30 AM");
  assert.deepEqual(scheduleOf({ ...once, onceAt: "2026-12-07T09:00" }, now), {
    type: "once",
    runAt: "2026-12-07T12:00:00.000Z",
  });
  const weekdays = draftOf(fixed("07:30", [1, 2, 3, 4, 5]), fortaleza);
  assert.deepEqual(
    nextRuns(weekdays, now).map((ms) => new Date(ms).toISOString()),
    ["2026-12-07T10:30:00.000Z", "2026-12-08T10:30:00.000Z", "2026-12-09T10:30:00.000Z"],
    "7:30 AM in Fortaleza, as T3 runs it",
  );
  // 7:30 AM hasn't come yet in Honolulu, though it has passed here and in Fortaleza.
  const honolulu = draftOf(fixed("07:30"), { ...base, zone: "Pacific/Honolulu" });
  assert.equal(previewText(honolulu, now), "Next: Sun Dec 6 · Mon Dec 7 · Tue Dec 8");
  // Across a clock change: New York is on daylight time from March 8.
  assert.equal(new Date(instantIn("2026-03-09T07:30", "America/New_York")).toISOString(), "2026-03-09T11:30:00.000Z");
  assert.equal(new Date(instantIn("2026-03-07T07:30", "America/New_York")).toISOString(), "2026-03-07T12:30:00.000Z");
  assert.ok(Number.isNaN(instantIn("", "America/New_York")));
});

test("a one-time run on a clock change: a skipped time is refused, a repeated one says which it is", () => {
  const ny = valid({ frequency: "once", zone: "America/New_York" });
  const before = Date.parse("2026-03-01T12:00:00.000Z");
  // Clocks jump from 2:00 to 3:00 AM on Mar 8: 2:30 AM never happens there.
  const skipped = { ...ny, onceAt: "2026-03-08T02:30" };
  assert.equal(
    draftErrors(skipped, before).onceAt,
    "2:30 AM doesn't exist on Mar 8 in America/New_York (clocks move forward)",
  );
  assert.equal(scheduleOf(skipped, before), null, "Save sends nothing");
  // Clocks fall back from 2:00 to 1:00 AM on Nov 1: 1:30 AM happens twice, and the form takes the first.
  const twice = { ...ny, onceAt: "2026-11-01T01:30" };
  assert.deepEqual(draftErrors(twice, before), {});
  assert.deepEqual(scheduleOf(twice, before), { type: "once", runAt: "2026-11-01T05:30:00.000Z" });
  assert.equal(onceNote(twice), "1:30 AM happens twice that night; this is the first, EDT");
  assert.equal(onceNote({ ...ny, onceAt: "2026-11-02T01:30" }), null, "an ordinary night says nothing");
  // East of Greenwich too: Berlin repeats 2:30 AM on Oct 25, and the first is still the one taken.
  const berlin = valid({ frequency: "once", zone: "Europe/Berlin", onceAt: "2026-10-25T02:30" });
  assert.deepEqual(scheduleOf(berlin, before), { type: "once", runAt: "2026-10-25T00:30:00.000Z" });
});

test("day toggles run Monday first, and toggling keeps the days in order", () => {
  assert.deepEqual(DAY_TOGGLES.map((t) => t.letter).join(""), "MTWTFSS");
  assert.deepEqual(
    DAY_TOGGLES.map((t) => t.day),
    [1, 2, 3, 4, 5, 6, 0],
  );
  assert.deepEqual(toggleDay([1, 2, 3], 5), [1, 2, 3, 5]);
  assert.deepEqual(toggleDay([1, 2, 3], 2), [1, 3]);
  assert.deepEqual(toggleDay([1], 0), [0, 1], "Sunday sorts first, as T3 stores it");
});

test("a form is changed when any field, or its model, differs from the one it opened with", () => {
  const opened = draftOf(fixed("07:30", [1, 2, 3, 4, 5]), base);
  assert.equal(isDirty({ ...opened }, opened), false);
  assert.equal(isDirty({ ...opened, title: "Other" }, opened), true);
  assert.equal(isDirty({ ...opened, days: [1, 2] }, opened), true);
  assert.equal(isDirty({ ...opened, notifyFinished: false }, opened), true);
  assert.equal(isDirty({ ...opened, model: { ...MODEL, options: [] } }, opened), false, "no options is no options");
  assert.equal(isDirty({ ...opened, model: { instanceId: "claude", model: "sonnet" } }, opened), true);
  assert.equal(isDirty({ ...opened, model: null }, opened), true);
});

test("a form rebased on a newer routine keeps what the person changed and takes the rest", () => {
  const opened = draftOf(fixed("07:30", [1, 2, 3, 4, 5]), base);
  const latest = draftOf(fixed("09:00", [1, 3]), { ...base, notifyFinished: false });
  const edited = { ...opened, title: "Morning brief" };
  const merged = rebase(edited, opened, { ...latest, prompt: "Read it all." });
  assert.deepEqual(
    [merged.title, merged.prompt, merged.time, merged.days, merged.notifyFinished],
    ["Morning brief", "Read it all.", "09:00", [1, 3], false],
  );
  // A trigger the person touched is kept whole: their time keeps their days.
  const retimed = rebase({ ...opened, time: "08:00" }, opened, latest);
  assert.deepEqual([retimed.time, retimed.days, retimed.kept], ["08:00", [1, 2, 3, 4, 5], opened.kept]);
});

test("each idea is a routine that could be saved as it stands", () => {
  assert.ok(ROUTINE_IDEAS.length >= 3);
  for (const idea of ROUTINE_IDEAS) {
    const draft = emptyDraft(base, idea.draft);
    assert.deepEqual(draftErrors(draft, NOW), {}, idea.id);
    assert.ok(scheduleOf(draft, NOW), idea.id);
  }
  // Nothing the design draws that routines can't do: no idea runs on "day 5 of the month".
  assert.ok(ROUTINE_IDEAS.every((idea) => !/month/i.test(idea.when)));
});

test("a routine Kinbot started until now, given to another program, drops Kinbot's rule by name: T3 keeps what isn't said", () => {
  const kinbots = {
    type: "webhook",
    signature: null,
    dedupe: { replayKey: "{{body.key}}" },
  } as ScheduledTask["schedule"];
  const draft = { ...draftOf(task(kinbots), base), event: "webhook" as const };
  assert.deepEqual(scheduleOf(draft, NOW), { type: "webhook", signature: null, dedupe: {} });
});
