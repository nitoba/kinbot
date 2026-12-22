// (#296, #299) What one row of a routine's History says, in words: "Mon 7:30 AM · Ran" and the line under it. A run its check
// held is "Nothing new · Without spending the plan"; a missed run says what the computer was doing then ("The computer was off
// from 2:00 AM to 7:10 AM"); a run that started late says why it waited. Pure: the page draws it, the tests read it.
import type { RunCause } from "../../../../shared/routine-triggers.mts";
import { t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import type { AwakeWhy, DotState, RunMeta } from "../../../../shared/routine-run-state.mts";
import { clockText, dateText, wall, weekdayName, upperFirst } from "./routines.ts";

/** `state` is which of the five the gateway says the run was (null for a run that is no result, such as one the person cancelled); `reconcile` rows are the slots T3 never ran. */
export type RoutineHistoryRow = {
  id: string;
  taskId: string;
  at: string;
  status: string;
  trigger: string;
  threadId: string | null;
  runId: string | null;
  source: "execution" | "dispatch" | "delivery" | "reconcile" | "check";
  state: DotState | null;
  /** (#296, #299) What the gateway adds: the check's line, why a run was missed or late, and when it was dispatched. */
  meta?: RunMeta;
};

/** How a run reads: what the gateway says it was, else where its own record says it stands. */
export type RunKind =
  | DotState
  | "waiting"
  | "queued"
  | "starting"
  | "cancelled"
  | "dispatched"
  | "unknown"
  /** (#296) Its check found nothing new: no model ran. */
  | "nothing-new"
  /** (#296) Its check failed, and the run went anyway. */
  | "check-failed"
  /** (#299) It ran, later than its time, for a reason the journal knows. */
  | "late";

const OF_STATUS: Partial<Record<string, RunKind>> = {
  waiting: "waiting",
  queued: "queued",
  preparing: "starting",
  starting: "starting",
  cancelled: "cancelled",
  dispatched: "dispatched",
  dispatching: "dispatched",
};

/** A run that goes on is one state to the gateway ("running"); its record says whether it waits for the person or in line. */
export function runKind(row: Pick<RoutineHistoryRow, "state" | "status" | "meta" | "source">): RunKind {
  if (row.status === "nothing_new") return "nothing-new";
  const base: RunKind =
    row.state && row.state !== "running" ? row.state : (OF_STATUS[row.status] ?? row.state ?? "unknown");
  // Only a run that ended well says more about how it started: a failure says that first.
  if (base === "ok" || base === "quiet") {
    if (row.meta?.check?.outcome === "failed") return "check-failed";
    if (row.meta?.late) return "late";
  }
  return base;
}

const MIN = 60_000;
const DAY = 86_400_000;
const dayNumber = (ms: number, zone: string) => {
  const w = wall(ms, zone);
  return Math.round(Date.UTC(w.year, w.month, w.day) / DAY);
};

/** "Mon 7:30 AM" within the week, else "Dec 5 7:30 AM": the day a run belongs to, as the History's lines start. */
export function runDay(iso: string, now: number, zone: string) {
  const at = Date.parse(iso);
  const w = wall(at, zone);
  const time = clockText(`${w.hour}:${w.minute}`);
  const apart = dayNumber(now, zone) - dayNumber(at, zone);
  const day = apart >= 0 && apart < 7 ? weekdayName(w.weekday) : dateText(w);
  return upperFirst(t("routines.dayAt", { day, time }));
}

/** "2:00 AM", or "Dec 5 2:00 AM" when it isn't the day of `ref`: a span's ends read next to the run they explain. */
function spanTime(iso: string, ref: number, zone: string) {
  const at = Date.parse(iso);
  const w = wall(at, zone);
  const time = clockText(`${w.hour}:${w.minute}`);
  return dayNumber(at, zone) === dayNumber(ref, zone) ? time : t("routines.dayAt", { day: dateText(w), time });
}

/** Why a missed run didn't run, in a sentence: "The computer was off from 2:00 AM to 7:10 AM". */
export function missedWhy(why: AwakeWhy, slot: number, zone: string) {
  // A span under a minute long or longer than a day says no times: they'd say nothing useful.
  const long = Date.parse(why.to) - Date.parse(why.from) > DAY || Date.parse(why.to) - Date.parse(why.from) < MIN;
  if (why.kind === "asleep" && long) return t("gate.why.asleep");
  if (long) return t(`gate.why.${why.kind}` as MessageKey);
  return t(`gate.why.${why.kind}Span` as MessageKey, {
    from: spanTime(why.from, slot, zone),
    to: spanTime(why.to, slot, zone),
  });
}

/** Why a run started late: "Waited for the internet to come back", "The computer was asleep until 7:40 AM". */
export function lateWhy(why: AwakeWhy, slot: number, zone: string) {
  if (why.kind === "offline") return t("gate.late.offline");
  return t(`gate.late.${why.kind}` as MessageKey, { to: spanTime(why.to, slot, zone) });
}

const KIND_WORDS: Partial<Record<RunKind, MessageKey>> = {
  ok: "routines.state.ok",
  quiet: "routines.state.quiet",
  failed: "routines.state.failed",
  missed: "routines.state.missed",
  duplicated: "routines.state.duplicated",
  running: "routines.state.running",
  skipped: "routines.state.skipped",
  waiting: "routines.history.waiting",
  queued: "routines.history.queued",
  starting: "routines.history.starting",
  cancelled: "routines.history.cancelled",
  dispatched: "routines.history.dispatched",
  unknown: "routines.history.unknown",
  "nothing-new": "gate.run.nothingNew",
  "check-failed": "gate.run.checkFailed",
  late: "gate.run.late",
};
const NOTE: Partial<Record<RunKind, MessageKey>> = {
  failed: "routines.stateNote.failed",
  missed: "routines.stateNote.missed",
  duplicated: "routines.stateNote.duplicated",
  skipped: "routines.stateNote.skipped",
  "check-failed": "gate.run.checkFailedNote",
};

/** What a row says: its kind's words, and the line under them (the check's own line, why it was missed or late). */
export function runWords(row: Pick<RoutineHistoryRow, "state" | "status" | "meta" | "source" | "at">, zone: string) {
  const kind = runKind(row);
  const slot = Date.parse(row.at);
  let note: string | null = NOTE[kind] ? t(NOTE[kind]!) : null;
  if (kind === "nothing-new")
    note = row.meta?.summary
      ? t("gate.run.nothingNewSaid", { summary: row.meta.summary })
      : t("gate.run.nothingNewNote");
  else if (kind === "missed" && row.meta?.why) note = missedWhy(row.meta.why, slot, zone);
  else if (kind === "late" && row.meta?.late) note = lateWhy(row.meta.late.why, Date.parse(row.meta.late.slot), zone);
  else if ((kind === "ok" || kind === "quiet") && row.meta?.check?.outcome === "new" && row.meta.check.summary)
    note = row.meta.check.summary;
  return { kind, title: t(KIND_WORDS[kind] ?? "routines.history.unknown"), note };
}

const WHY_KINDS = new Set(["off", "stopped", "asleep", "t3", "offline"]);
function parseWhy(value: unknown): AwakeWhy | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  return typeof v.kind === "string" && WHY_KINDS.has(v.kind) && typeof v.from === "string" && typeof v.to === "string"
    ? { kind: v.kind as AwakeWhy["kind"], from: v.from, to: v.to }
    : undefined;
}
/** The parts of a history row's meta the page reads (`GET /api/routine-history`); anything else is left out. */
export function parseRunMeta(value: unknown): RunMeta | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const meta: RunMeta = {};
  if (typeof v.dispatchedAt === "string") meta.dispatchedAt = v.dispatchedAt;
  if (typeof v.count === "number") meta.count = v.count;
  if (typeof v.summary === "string") meta.summary = v.summary;
  const check = v.check as Record<string, unknown> | undefined;
  if (check && (check.outcome === "new" || check.outcome === "failed"))
    meta.check = { outcome: check.outcome, ...(typeof check.summary === "string" ? { summary: check.summary } : {}) };
  const why = parseWhy(v.why);
  if (why) meta.why = why;
  const late = v.late as Record<string, unknown> | undefined;
  const waited = parseWhy(late?.why);
  if (late && typeof late.slot === "string" && waited) meta.late = { slot: late.slot, why: waited };
  const cause = v.cause as Record<string, unknown> | undefined;
  if (cause?.kind === "quiet" || cause?.kind === "mail" || cause?.kind === "calendar")
    meta.cause = {
      kind: cause.kind,
      ...(typeof cause.count === "number" ? { count: cause.count } : {}),
      ...(cause.byHand === true ? { byHand: true } : {}),
    };
  return Object.keys(meta).length ? meta : undefined;
}
/** What started a run Kinbot started: "The conversation went quiet", "You pressed Run now". */
export const causeText = ({ kind, byHand, count = 1 }: RunCause) =>
  t(byHand ? "routines.cause.byHand" : `routines.cause.${kind}`, { count });
