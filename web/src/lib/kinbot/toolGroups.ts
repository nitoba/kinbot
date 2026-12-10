// Consecutive calls of one kind become one row (issue #117): "Read 6 files", "Ran 4 commands", "Searched the web 3 times".
// A group is open while one of its calls runs or waits and when one failed; it closes itself when everything is done.
import { t } from "../i18n.ts";
import { callTime, wordsFor, type StepKind, type StepState } from "./toolCall.ts";
import type { WorkStep } from "./workLog.ts";

/** Two or more calls in a row of one kind. A subagent is a card of its own, and a call waiting on an approval is always its own row: one approval, one row. */
export function groupCalls(steps: readonly WorkStep[]): WorkStep[][] {
  const groups: WorkStep[][] = [];
  for (const step of steps) {
    const last = groups.at(-1);
    if (
      last &&
      step.kind !== "agent" &&
      step.state !== "waiting" &&
      last[0]!.state !== "waiting" &&
      last[0]!.kind === step.kind
    )
      last.push(step);
    else groups.push([step]);
  }
  return groups;
}

const DONE: Record<StepKind, (n: number) => string> = {
  command: (n) => t("tg.command", { count: n }),
  edit: (n) => t("tg.edit", { count: n }),
  read: (n) => t("tg.read", { count: n }),
  search: (n) => t("tg.search", { count: n }),
  web: (n) => t("tg.web", { count: n }),
  fetch: (n) => t("tg.fetch", { count: n }),
  tool: (n) => t("tg.tool", { count: n }),
  app: (n) => t("tg.app", { count: n }),
  agent: (n) => t("log.helperGroup", { count: n }),
};

const LIVE: Record<StepKind, () => string> = {
  command: () => t("tg.liveCommand"),
  edit: () => t("tg.liveEdit"),
  read: () => t("tg.liveRead"),
  search: () => t("tg.liveSearch"),
  web: () => t("tg.liveWeb"),
  fetch: () => t("tg.liveFetch"),
  tool: () => t("tg.liveTool"),
  app: () => t("tg.liveApp"),
  agent: () => t("tg.liveAgent"),
};

export type GroupSummary = {
  state: StepState;
  label: string;
  /** The chip: the call going now while it runs, else the first one. */
  chip: string | null;
  /** How many more than the chip's call. */
  more: number;
  running: number;
  failed: number;
  /** The right side: how many calls while they run, the total time when they are done. */
  meta: string | null;
};

/** What a group's row says: its state, its words, its chip and what is on its right. */
export function summarize(steps: readonly WorkStep[], elapsed: (ms: number) => string): GroupSummary {
  const kind = steps[0]!.kind;
  const count = (state: StepState) => steps.filter((step) => step.state === state).length;
  const running = count("running");
  const failed = count("failed");
  const waiting = count("waiting");
  const stopped = count("stopped");
  const state: StepState = waiting
    ? "waiting"
    : running
      ? "running"
      : failed
        ? "failed"
        : stopped === steps.length
          ? "stopped"
          : "done";
  const current = steps.findLast((step) => step.state === "running" || step.state === "waiting");
  const shown = state === "running" || state === "waiting" ? (current ?? steps[0]!) : steps[0]!;
  const label =
    state === "running"
      ? LIVE[kind]()
      : state === "waiting"
        ? wordsFor(shown.words, "waiting")
        : DONE[kind](steps.length);
  let meta: string | null = null;
  if (running || waiting) meta = String(steps.length);
  else if (failed) meta = t("tools.group.failedCount", { count: failed });
  else {
    const starts = steps.map((step) => step.startMs).filter((value): value is number => value !== null);
    const ends = steps.map((step) => step.endMs).filter((value): value is number => value !== null);
    if (starts.length === steps.length && ends.length === steps.length)
      meta = callTime(Math.max(...ends) - Math.min(...starts), elapsed);
  }
  return { state, label, chip: shown.chip, more: steps.length - 1, running, failed, meta };
}
