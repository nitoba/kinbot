// a bot's work log as a step timeline (frames 01 and 02 of the audit). T3 records every tool call as a turn item of
// the run; Kinbot showed none of them. This turns a run's items into steps (an icon kind, a label, a code chip, how
// long it took) and the run's own times into "worked for 1 min 3 s". It reads items and runs as they are: nothing is
// invented, so a call the data cannot describe is a step with only its tool's name.
import { t } from "../i18n.ts";
import type { Run, TurnItem } from "../types.ts";
import { domainOf, isBrowserItem, safePath, toolOf } from "./browserActions.ts";
import {
  describeCall,
  elideMiddle,
  chipOf,
  stateOf,
  waitingCalls,
  wordsFor,
  type CallDescription,
  type StepBody,
  type StepKind,
  type StepState,
} from "./toolCall.ts";

export type { StepBody, StepKind, StepState };
export type WorkStep = {
  id: string;
  kind: StepKind;
  /** The label once the call is done; `words` has the others (running, waiting, stopped). */
  label: string;
  words: CallDescription["words"];
  /** The command, path or query the step worked on, short enough for a chip. */
  chip: string | null;
  /** The same, whole: the opened row and the copy button use it. */
  target: string | null;
  state: StepState;
  /** How long the step took, once it finished. */
  ms: number | null;
  /** When it started and ended, for the live counter and for a group's total. */
  startMs: number | null;
  endMs: number | null;
  /** Where T3 recorded it in the conversation: the steps and the bot's messages of a run interleave by it. */
  ordinal: number;
  runId: string;
  changes: CallDescription["changes"];
  exitCode: number | null;
  error: string | null;
  found: string | null;
  body: StepBody | null;
  /** The approval item this call waits on: its card is in the transcript, so the row need not open itself. */
  approvalId: string | null;
};

const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** A call's chip: a path is elided in its middle, anything else cut at the end. */
function chipFor(call: CallDescription): string | null {
  if (!call.target) return null;
  return call.kind === "edit" || call.kind === "read" ? chipOf(elideMiddle(call.target)) : chipOf(call.target);
}

/**
 * (#119) a browser call is a line of the Browser card's timeline, not a step; only opening a page stays, as "Opened", with the
 * page's domain and its path with anything token-like hidden (never the query).
 */
function browserCall(item: TurnItem): CallDescription | null {
  const call = describeCall(item);
  if (!call || !isBrowserItem(item)) return call;
  if (toolOf(item) !== "preview_navigate") return null;
  const input = item.input && typeof item.input === "object" ? (item.input as Record<string, unknown>) : {};
  const url = typeof input.url === "string" ? input.url : "";
  const domain = url ? domainOf(url) : null;
  if (!domain) return null;
  const path = safePath(url)?.replace(/\/$/, "") ?? "";
  return {
    ...call,
    kind: "fetch",
    words: {
      done: t("workLog.opened"),
      live: t("workLog.opening"),
      wants: t("workLog.wants"),
      stopped: t("workLog.stopped"),
    },
    target: `${domain}${path}`,
    body: null,
  };
}

// An item object is replaced when it changes, so its step is worked out once per version of it.
const stepCache = new WeakMap<TurnItem, WorkStep | null>();
function cachedStep(item: TurnItem): WorkStep | null {
  if (stepCache.has(item)) return stepCache.get(item)!;
  const call = item.runId && !item.parentItemId ? browserCall(item) : null;
  let step: WorkStep | null = null;
  if (call) {
    const start = time(item.startedAt);
    const end = time(item.completedAt);
    const state = stateOf(item);
    const ended = state !== "running" && state !== "waiting" ? end : null;
    step = {
      id: item.id,
      kind: call.kind,
      label: wordsFor(call.words, "done"),
      words: call.words,
      chip: chipFor(call),
      target: call.target,
      state,
      ms: ended !== null && start !== null ? Math.max(0, ended - start) : null,
      startMs: start,
      endMs: ended,
      ordinal: item.ordinal,
      runId: item.runId!,
      changes: call.changes,
      exitCode: call.exitCode,
      error: call.error,
      found: call.found,
      body: call.body,
      approvalId: null,
    };
  }
  stepCache.set(item, step);
  return step;
}

/** Every run's steps, in the order T3 recorded them. Only the step items are sorted, not the whole conversation. */
export function stepsByRun(items: readonly TurnItem[]): Map<string, WorkStep[]> {
  const found: WorkStep[] = [];
  // A call held on an approval is "waiting", which only the approval knows: the item itself still says it runs.
  const waiting = waitingCalls(items);
  for (const item of items) {
    const step = cachedStep(item);
    if (step)
      found.push(waiting.has(item.id) ? { ...step, state: "waiting", approvalId: waiting.get(item.id)! } : step);
  }
  found.sort((a, b) => a.ordinal - b.ordinal);
  const out = new Map<string, WorkStep[]>();
  for (const step of found) {
    const list = out.get(step.runId);
    if (list) list.push(step);
    else out.set(step.runId, [step]);
  }
  return out;
}

/**
 * The steps drawn as rows. A helper is not one: the team card in the chat is where it shows (lib/kinbot/helpers.ts). A call
 * held on an approval stays, whatever it is, because its row carries the request.
 */
export const stepRows = (steps: readonly WorkStep[]): WorkStep[] =>
  steps.filter((step) => step.kind !== "agent" || step.approvalId !== null);

/** A bot message with something to show: T3 records one a moment before its first words, and the chat draws nothing for it. */
export const wroteSomething = (item: TurnItem): boolean =>
  item.type === "assistant_message" && Boolean(item.text || item.attachments?.length);

/** A run's first bot message: it wears the run's head, and the steps recorded before it go under that head. */
export type RunHead = { id: string; ordinal: number };

/** The first bot message of every run. */
export function headsByRun(items: readonly TurnItem[]): Map<string, RunHead> {
  const out = new Map<string, RunHead>();
  for (const item of items) {
    if (!wroteSomething(item) || !item.runId || item.parentItemId) continue;
    const held = out.get(item.runId);
    if (!held || item.ordinal < held.ordinal) out.set(item.runId, { id: item.id, ordinal: item.ordinal });
  }
  return out;
}

/**
 * Where each step of a run that has written goes, so the conversation reads once, top to bottom, in the order things
 * happened: a step recorded before the run's first message sits under that message's head; any later one sits right
 * after the entry on screen recorded before it (a message, an approval, a subagent's card). `entries` is what the
 * conversation shows, in order, with the ordinal of the item behind each (none for a date or a line of its own).
 * The steps of a run that has not written yet are not placed: the live block draws them.
 */
export function stepPlaces(
  entries: readonly { id: string; ordinal: number | undefined }[],
  steps: ReadonlyMap<string, readonly WorkStep[]>,
  heads: ReadonlyMap<string, RunHead>,
): Map<string, WorkStep[]> {
  const known = entries.filter((entry): entry is { id: string; ordinal: number } => entry.ordinal !== undefined);
  const out = new Map<string, WorkStep[]>();
  for (const [runId, list] of steps) {
    const head = heads.get(runId);
    if (!head) continue;
    for (const step of list) {
      if (step.ordinal < head.ordinal) continue;
      // The last entry recorded before the step (the entries are in the conversation's order).
      let low = 0;
      let high = known.length - 1;
      let at = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (known[mid]!.ordinal < step.ordinal) {
          at = mid;
          low = mid + 1;
        } else high = mid - 1;
      }
      if (at < 0) continue;
      const id = known[at]!.id;
      const placed = out.get(id);
      if (placed) placed.push(step);
      else out.set(id, [step]);
    }
  }
  return out;
}

/** "4 s", "18 s", "1 min 3 s", "1 h 2 min": the way the frames write a duration. */
export function elapsed(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

const ACTIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** How long a run has been going or went: from its start to its end, or to `now` while it runs. */
export function runElapsed(
  run: Pick<Run, "status" | "startedAt" | "requestedAt" | "completedAt"> | undefined,
  now: number,
): number | null {
  if (!run) return null;
  const start = time(run.startedAt) ?? time(run.requestedAt);
  if (start === null) return null;
  const end = ACTIVE.has(run.status) ? now : time(run.completedAt);
  return end === null ? null : Math.max(0, end - start);
}

export const runIsActive = (run: Pick<Run, "status"> | undefined) => !!run && ACTIVE.has(run.status);
/** The run goes on by itself: its counter ticks and the face acts the work out. A run that waits on the person does not. */
export const runIsWorking = (run: Pick<Run, "status"> | undefined) => runIsActive(run) && run!.status !== "waiting";

/**
 * The line beside the bot's name: "worked for 1 min 3 s", or just the clock ("38 s") while it goes: what the bot is
 * doing is the loading line's to say (`WorkingLine`), and the chat has one.
 */
export function workedLine(run: Parameters<typeof runElapsed>[0], now: number): string | null {
  // A run held on the person (an approval, a question) is not working: its clock stops reading until it goes on.
  if (run?.status === "waiting") return t("chat.worked.waiting");
  const ms = runElapsed(run, now);
  if (ms === null) return null;
  if (runIsActive(run)) return elapsed(ms);
  return ms >= 1000 ? t("chat.worked.done", { time: elapsed(ms) }) : null;
}

/** The phone's collapsed row: "4 steps · 1 helper · 1 min 3 s". Null when there is nothing to fold. */
export function stepsSummary(steps: readonly WorkStep[], ms: number | null): string | null {
  if (steps.length === 0) return null;
  const agents = steps.filter((step) => step.kind === "agent").length;
  // Each step counts once: a helper's is a helper even while it waits on an approval, when it is also a row (`stepRows`).
  const rows = steps.length - agents;
  return [
    rows ? t("log.stepsFold", { count: rows }) : null,
    agents ? t("log.helperFold", { count: agents }) : null,
    ms !== null && ms >= 1000 ? elapsed(ms) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
