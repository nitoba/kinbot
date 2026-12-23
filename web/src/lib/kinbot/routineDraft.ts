// The Routines editor's draft (delivery 7). What the form holds while a person edits one routine, as a typed value:
// built from a task (`draftOf`) or from nothing (`emptyDraft`), checked (`draftErrors`), turned back into the schedule
// T3 stores (`scheduleOf`) and previewed (`previewText`). Every field maps to something a routine really has: its
// title, prompt, trigger, model and the "finished" alert. Nothing here reads the store or the clock. Every time in the
// form is written on one wall clock, the draft's `zone`: the T3 server's, the one a fixed-time routine runs on.
import { t } from "../i18n.ts";
import type { ModelSelection, ScheduledTask } from "../types.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import {
  clockText,
  dayText,
  daysOf,
  everyText,
  listText,
  instantIn,
  instantsOf,
  stampDateText,
  stampIn,
  wall,
  WEEK_ORDER,
  zoneAbbreviation,
} from "./routines.ts";
import {
  QUIET_MAX,
  QUIET_MIN,
  PLAIN_WEBHOOK,
  startedByKinbot,
  TRIGGER_SCHEDULE,
  type AppSource,
  type Condition,
  type QuietWhere,
  type RoutineTrigger,
  type TriggerAnswer,
  type TriggerView,
} from "../../../../shared/routine-triggers.mts";

type Schedule = ScheduledTask["schedule"];

export type Frequency = "once" | "daily" | "weekly" | "interval" | "webhook";
/** The choices of the "When" control. There is no monthly one: T3 has no month-day schedule, so "Every" (any number of days) stands where the board's Month was. */
export const FREQUENCIES: { id: Frequency; readonly label: string }[] = (
  ["once", "daily", "weekly", "interval", "webhook"] as const
).map((id) => ({
  id,
  get label() {
    return t(`routines.freq.${id}` as MessageKey);
  },
}));

export type EveryUnit = "minutes" | "hours" | "days";
export const EVERY_UNITS: EveryUnit[] = ["minutes", "hours", "days"];
export const unitLabel = (unit: EveryUnit) => t(`routines.unit.${unit}` as MessageKey);
const UNIT_MS: Record<EveryUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** What "Something happens" waits for: Kinbot watches a conversation, or another program calls the routine's address. */
export type EventKind = "quiet" | "app" | "webhook";
/** The app a form watches: which of the two, whose account, and what has to hold. */
export type AppDraft = {
  source: AppSource;
  pick: { app: string; account: string | null } | null;
  conditions: Condition[];
  when: "changed" | "starting";
  lead: number;
};

export type RoutineDraft = {
  /** The task being edited; null for a new routine. */
  taskId: string | null;
  botSlug: string;
  title: string;
  prompt: string;
  frequency: Frequency;
  /** "07:30", what a time field holds, on `zone`'s clock. */
  time: string;
  /** The weekdays a weekly routine runs on, Sunday = 0. */
  days: number[];
  /** "2026-12-07T08:30", what a date-and-time field holds, on `zone`'s clock. */
  onceAt: string;
  /** How many `unit`s between runs, as typed. */
  every: string;
  unit: EveryUnit;
  event: EventKind;
  /** The conversation that has to go quiet, and for how many minutes, as typed. */
  quiet: { where: QuietWhere | null; minutes: string };
  app: AppDraft;
  /** Where a routine Kinbot starts answers; null: where it does now. */
  answer: TriggerAnswer | null;
  /** The trigger as T3 stores it. Kept when nothing about it changed, so a save never rewrites what the form can't show
   * (a webhook's signature and filters, a run time's seconds). */
  kept: Schedule | null;
  /** The "When it finishes" alert. */
  notifyFinished: boolean;
  /** The model the routine runs on; null when T3 hasn't said. */
  model: ModelSelection | null;
  /** The zone every time in the form is written in: the T3 server's. */
  zone: string;
};

export const DEFAULT_DAYS = [1, 2, 3, 4, 5];
/** Every day of the week, Sunday = 0: what Daily means. */
export const WEEK_ALL: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/** "7:30" as a time field holds it: "07:30". */
const padTime = (timeOfDay: string) =>
  timeOfDay
    .split(":")
    .map((part) => String(Number(part)).padStart(2, "0"))
    .join(":");

type Opening = { botSlug: string; notifyFinished: boolean; model?: ModelSelection | null; zone: string };

/** The rows a form opens with: empty, they hold for everything. */
export const startingConditions = (source: AppSource): Condition[] =>
  (source === "mail" ? (["subject", "from"] as const) : (["title"] as const)).map((field) => ({ field, words: "" }));

export function emptyDraft(
  base: Opening,
  idea: Partial<Pick<RoutineDraft, "title" | "prompt" | "frequency" | "time" | "days">> = {},
): RoutineDraft {
  return {
    taskId: null,
    botSlug: base.botSlug,
    title: "",
    prompt: "",
    frequency: "daily",
    time: "08:00",
    days: DEFAULT_DAYS,
    onceAt: "",
    every: "1",
    unit: "hours",
    event: "quiet",
    quiet: { where: null, minutes: "30" },
    app: { source: "mail", pick: null, conditions: startingConditions("mail"), when: "changed", lead: 15 },
    answer: null,
    kept: null,
    notifyFinished: base.notifyFinished,
    model: base.model ?? null,
    zone: base.zone,
    ...idea,
  };
}

/** The form for a task. A trigger the form can't draw (an interval that isn't whole minutes) is kept as it is. */
export function draftOf(
  task: ScheduledTask,
  base: Opening & { model: ModelSelection | null },
  trigger: Pick<TriggerView, "trigger" | "answer"> | null = null,
): RoutineDraft {
  const draft: RoutineDraft = {
    ...emptyDraft(base),
    taskId: task.id,
    title: task.title,
    prompt: task.prompt ?? "",
    kept: task.schedule,
    model: base.model,
  };
  const s = task.schedule;
  if (s.type === "fixed_time") {
    const days = daysOf(s);
    return { ...draft, frequency: days.length === 7 ? "daily" : "weekly", time: padTime(s.timeOfDay), days };
  }
  if (s.type === "interval") {
    const unit = (["days", "hours", "minutes"] as const).find((candidate) => s.everyMs % UNIT_MS[candidate] === 0);
    return {
      ...draft,
      frequency: "interval",
      unit: unit ?? "minutes",
      every: String(s.everyMs / UNIT_MS[unit ?? "minutes"]),
    };
  }
  if (s.type === "once") {
    const at = Date.parse(s.runAt);
    return { ...draft, frequency: "once", onceAt: Number.isNaN(at) ? "" : stampIn(at, base.zone) };
  }
  // One Kinbot starts, whose trigger it no longer has, is asked again what to watch.
  if (!trigger) return { ...draft, frequency: "webhook", event: startedByKinbot(s) ? "quiet" : "webhook" };
  if (trigger.trigger.kind === "app") {
    const { source, app, account, conditions, when = "changed", lead = 15 } = trigger.trigger;
    const watching = { source, pick: { app, account }, conditions, when, lead };
    return { ...draft, frequency: "webhook", event: "app", app: watching, answer: trigger.answer };
  }
  const { where, minutes } = trigger.trigger;
  return { ...draft, frequency: "webhook", quiet: { where, minutes: String(minutes) }, answer: trigger.answer };
}

/** What Kinbot watches for the routine, or null: the clock starts it, or another program. Null while the form has errors in it. */
export function triggerOf(draft: RoutineDraft): RoutineTrigger | null {
  if (draft.frequency !== "webhook") return null;
  if (draft.event === "app") {
    const { source, pick, conditions, when, lead } = draft.app;
    if (!pick) return null;
    const base = { kind: "app" as const, source, ...pick, conditions: conditions.filter(said) };
    return source === "mail" ? base : when === "starting" ? { ...base, when, lead } : { ...base, when };
  }
  if (draft.event !== "quiet" || !draft.quiet.where) return null;
  const minutes = Number(draft.quiet.minutes);
  return quietMinutes(draft.quiet.minutes) ? { kind: "quiet", where: draft.quiet.where, minutes } : null;
}
/** A row with no words says nothing, but for the attachment, which is there or not. */
const said = ({ field, words }: Condition) => field === "attachment" || words.trim() !== "";
const quietMinutes = (typed: string) =>
  /^\d+$/.test(typed.trim()) && Number(typed) >= QUIET_MIN && Number(typed) <= QUIET_MAX;

/** A first routine to start from ("Brief me on calendar and email" in the first-time frame). Each one is a complete draft. */
export type RoutineIdea = {
  id: string;
  /** What it does, as the card says it. */
  label: string;
  /** When it runs, as the card says it. */
  when: string;
  draft: Pick<RoutineDraft, "title" | "prompt" | "frequency" | "time" | "days">;
};

/** An idea's words are looked up when they are read (`labels.ts` says why): the keys are `routines.idea.<id>.<part>`. */
const idea = (id: RoutineIdeaId, plan: Pick<RoutineDraft, "frequency" | "time" | "days">): RoutineIdea => ({
  id,
  get label() {
    return t(`routines.idea.${id}.label` as MessageKey);
  },
  get when() {
    return t(`routines.idea.${id}.when` as MessageKey);
  },
  draft: {
    get title() {
      return t(`routines.idea.${id}.title` as MessageKey);
    },
    get prompt() {
      return t(`routines.idea.${id}.prompt` as MessageKey);
    },
    ...plan,
  },
});

type RoutineIdeaId = "brief" | "bills" | "price" | "birthdays";

/** (#287) Everyday ideas: what a person who doesn't write code would ask for first. */
export const ROUTINE_IDEAS: RoutineIdea[] = [
  idea("brief", { frequency: "weekly", time: "08:00", days: DEFAULT_DAYS }),
  idea("bills", { frequency: "weekly", time: "09:00", days: [1] }),
  idea("price", { frequency: "daily", time: "10:00", days: DEFAULT_DAYS }),
  idea("birthdays", { frequency: "daily", time: "08:00", days: DEFAULT_DAYS }),
];

export function toggleDay(days: readonly number[], day: number) {
  return (days.includes(day) ? days.filter((d) => d !== day) : [...days, day]).toSorted((a, b) => a - b);
}

// ---- Checking ----

export type DraftField =
  "title" | "prompt" | "bot" | "time" | "days" | "onceAt" | "every" | "where" | "minutes" | "app";
export type DraftErrors = Partial<Record<DraftField, string>>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What is wrong with the form, by field. Empty means it can be saved. */
export function draftErrors(draft: RoutineDraft, now: number): DraftErrors {
  const errors: DraftErrors = {};
  if (!draft.title.trim()) errors.title = t("routines.error.title");
  if (!draft.prompt.trim()) errors.prompt = t("routines.error.prompt");
  if (!draft.botSlug) errors.bot = t("routines.error.bot");
  if (draft.frequency === "daily" || draft.frequency === "weekly") {
    if (!TIME.test(draft.time)) errors.time = t("routines.error.time");
    if (draft.frequency === "weekly" && !draft.days.length) errors.days = t("routines.error.days");
  }
  if (draft.frequency === "once") {
    const at = instantIn(draft.onceAt, draft.zone);
    if (Number.isNaN(at)) errors.onceAt = t("routines.error.onceAt");
    else if (!instantsOf(draft.onceAt, draft.zone).length)
      errors.onceAt = t("routines.error.skipped", {
        time: clockText(draft.onceAt.slice(11)),
        date: stampDateText(draft.onceAt),
        zone: draft.zone,
      });
    // A run time that hasn't changed stays as it was, even when it has passed: the routine already ran or is overdue.
    else if (at <= now && !keptOnce(draft)) errors.onceAt = t("routines.error.past");
  }
  if (draft.frequency === "interval" && !(draft.kept?.type === "interval" && !everyEditable(draft.kept))) {
    if (!/^\d+$/.test(draft.every.trim()) || Number(draft.every) < 1 || Number(draft.every) > 100_000)
      errors.every = t("routines.error.every");
  }
  if (draft.frequency === "webhook" && draft.event === "quiet") {
    if (!draft.quiet.where) errors.where = t("routines.error.where");
    if (!quietMinutes(draft.quiet.minutes))
      errors.minutes = t("routines.error.minutes", { min: QUIET_MIN, max: QUIET_MAX / 60 });
  }
  if (draft.frequency === "webhook" && draft.event === "app" && !draft.app.pick)
    errors.app = t(draft.app.source === "mail" ? "routines.error.mail" : "routines.error.calendar");
  return errors;
}

/** The line under a one-time run typed at a time the clocks pass twice (a fall-back night): which of the two it is. */
export function onceNote(draft: Pick<RoutineDraft, "frequency" | "onceAt" | "zone">): string | null {
  if (draft.frequency !== "once") return null;
  const [first, second] = instantsOf(draft.onceAt, draft.zone);
  if (first === undefined || second === undefined) return null;
  return t("routines.onceTwice", {
    time: clockText(draft.onceAt.slice(11)),
    zone: zoneAbbreviation(first, draft.zone),
  });
}

/** Whether the form still says the one-time run it was opened with. */
const keptOnce = (draft: RoutineDraft) =>
  draft.kept?.type === "once" && stampIn(Date.parse(draft.kept.runAt), draft.zone) === draft.onceAt;

/** Whether the form can draw this interval (whole minutes, hours or days). */
export const everyEditable = (schedule: Extract<Schedule, { type: "interval" }>) =>
  schedule.everyMs % UNIT_MS.minutes === 0;

// ---- Turning it back into what T3 stores ----

/** The schedule the form says, or the one it was given when nothing about it changed. Null while it has errors. */
export function scheduleOf(draft: RoutineDraft, now: number): Schedule | null {
  const kept = draft.kept;
  const { time, days: noDays, onceAt, every } = draftErrors(draft, now);
  if (time || noDays || onceAt || every) return null;
  const byKinbot = startedByKinbot(kept);
  switch (draft.frequency) {
    case "webhook":
      if (draft.event !== "webhook") return byKinbot ? kept : TRIGGER_SCHEDULE;
      return kept?.type !== "webhook" ? { type: "webhook", signature: null } : byKinbot ? PLAIN_WEBHOOK : kept;
    case "once":
      return kept?.type === "once" && keptOnce(draft)
        ? kept
        : { type: "once", runAt: new Date(instantIn(draft.onceAt, draft.zone)).toISOString() };
    case "interval": {
      if (kept?.type === "interval" && !everyEditable(kept)) return kept;
      return { type: "interval", everyMs: Number(draft.every) * UNIT_MS[draft.unit] };
    }
    case "daily":
    case "weekly": {
      const days = draft.frequency === "daily" ? [0, 1, 2, 3, 4, 5, 6] : draft.days;
      // The same days at the same time: leave the stored trigger alone (T3 may have stored no days for "every day").
      if (kept?.type === "fixed_time" && padTime(kept.timeOfDay) === draft.time && daysOf(kept).join() === days.join())
        return kept;
      return { type: "fixed_time", timeOfDay: draft.time, ...(days.length === 7 ? {} : { weekdays: days }) };
    }
  }
}

// ---- Previewing ----

/** The next instants a daily or weekly routine runs at, on the draft's zone's clock, as T3 runs it. */
export function nextRuns(draft: Pick<RoutineDraft, "frequency" | "days" | "time" | "zone">, now: number, count = 3) {
  if ((draft.frequency !== "daily" && draft.frequency !== "weekly") || !TIME.test(draft.time)) return [];
  const days = draft.frequency === "daily" ? [0, 1, 2, 3, 4, 5, 6] : draft.days;
  if (!days.length) return [];
  const today = wall(now, draft.zone);
  const out: number[] = [];
  for (let offset = 0; offset < 14 && out.length < count; offset++) {
    const day = new Date(Date.UTC(today.year, today.month, today.day + offset));
    const stamp = `${day.toISOString().slice(0, 10)}T${draft.time}`;
    const at = instantIn(stamp, draft.zone);
    if (at > now && days.includes(day.getUTCDay())) out.push(at);
  }
  return out;
}

/** The line under the trigger: "Next: Mon Dec 7 · Tue Dec 8 · Wed Dec 9", "Próximas: seg 7, ter 8 e qua 9". Null when the form has nothing to preview yet. */
export function previewText(draft: RoutineDraft, now: number): string | null {
  switch (draft.frequency) {
    case "daily":
    case "weekly": {
      const runs = nextRuns(draft, now);
      return runs.length
        ? t("routines.preview.next", { list: listText(runs.map((at) => dayText(at, draft.zone))) })
        : null;
    }
    case "once": {
      const at = instantIn(draft.onceAt, draft.zone);
      return Number.isNaN(at)
        ? null
        : t("routines.preview.once", { day: dayText(at, draft.zone), time: clockText(draft.onceAt.slice(11, 16)) });
    }
    case "interval": {
      const schedule = scheduleOf(draft, now);
      return schedule?.type === "interval" ? everyText(schedule.everyMs) : null;
    }
    case "webhook":
      return draft.event === "webhook" ? t("routines.preview.webhook") : null;
  }
}

// ---- Changed? ----

const optionsKey = (m: ModelSelection) =>
  (m.options ?? [])
    .map((o) => `${o.id}:${String(o.value)}`)
    .toSorted()
    .join("|");

const sameModel = (a: ModelSelection | null, b: ModelSelection | null) => {
  if (!a || !b) return a === b;
  return a.instanceId === b.instanceId && a.model === b.model && optionsKey(a) === optionsKey(b);
};

/** Whether the form differs from the one it was opened with. */
export function isDirty(draft: RoutineDraft, base: RoutineDraft) {
  const { model: modelA, ...restA } = draft;
  const { model: modelB, ...restB } = base;
  return !sameModel(modelA, modelB) || JSON.stringify(restA) !== JSON.stringify(restB);
}

export { sameModel };

/** The fields of the trigger: they move as one, since a time means nothing without its days. */
const TRIGGER = ["frequency", "time", "days", "onceAt", "every", "unit", "kept", "event", "quiet", "app"] as const;

/**
 * The form after the routine changed underneath it (a save from another device): what the person changed since `base`
 * stays, every field they left alone takes `latest`'s value, so Save never writes back an old value nobody chose.
 */
export function rebase(draft: RoutineDraft, base: RoutineDraft, latest: RoutineDraft): RoutineDraft {
  const side = <K extends keyof RoutineDraft>(...keys: K[]) => {
    const changed = keys.some((key) =>
      key === "model" ? !sameModel(draft.model, base.model) : JSON.stringify(draft[key]) !== JSON.stringify(base[key]),
    );
    const from = changed ? draft : latest;
    return Object.fromEntries(keys.map((key) => [key, from[key]])) as Pick<RoutineDraft, K>;
  };
  return {
    ...latest,
    ...side("title"),
    ...side("prompt"),
    ...side("botSlug"),
    ...side("notifyFinished"),
    ...side("model"),
    ...side("answer"),
    ...side(...TRIGGER),
  };
}

/** The weekday toggles in the order the design draws them: M T W T F S S. */
export const DAY_TOGGLES = WEEK_ORDER.map((day) => ({
  day,
  get letter() {
    return t(`routines.dayLetter.${day}` as MessageKey);
  },
  get name() {
    return t(`routines.dayName.${day}` as MessageKey);
  },
}));
