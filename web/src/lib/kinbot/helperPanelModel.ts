// What a helper's panel shows, worked out from the records T3 really sends (issue #220 part 2; board "37 · Helpers · Panel").
// Pure: no store, no React. The helper's own conversation gives the steps, the text it is writing and the files it changed; its
// record gives what was asked, the answer, the model and (for a Workflow) the tokens. Nothing is invented: a step T3 did not
// record is not shown, a cost is never shown, and every text a helper wrote is plain text (`helperBlock`), never markup.
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { getTriggerDisplayModelName } from "../modelTraits";
import type { Provider, TurnItem } from "../types";
import { plainText, withoutDirectionMarks } from "../../../../shared/theme.mts";
import { helperBlock, helperTail, type HelperRecord } from "./helpers";
import { stepRows, stepsByRun, type StepKind, type StepState, type WorkStep } from "./workLog";

// ---------- steps in plain words ----------

type Words = { done: MessageKey; live: MessageKey; wants: MessageKey; stopped: MessageKey; failed: MessageKey };

const WORDS: Record<StepKind, Words> = {
  command: {
    done: "panel.step.command.done",
    live: "panel.step.command.live",
    wants: "panel.step.command.wants",
    stopped: "panel.step.command.stopped",
    failed: "panel.step.command.failed",
  },
  edit: {
    done: "panel.step.edit.done",
    live: "panel.step.edit.live",
    wants: "panel.step.edit.wants",
    stopped: "panel.step.edit.stopped",
    failed: "panel.step.edit.failed",
  },
  read: {
    done: "panel.step.read.done",
    live: "panel.step.read.live",
    wants: "panel.step.read.wants",
    stopped: "panel.step.read.stopped",
    failed: "panel.step.read.failed",
  },
  search: {
    done: "panel.step.search.done",
    live: "panel.step.search.live",
    wants: "panel.step.search.wants",
    stopped: "panel.step.search.stopped",
    failed: "panel.step.search.failed",
  },
  web: {
    done: "panel.step.web.done",
    live: "panel.step.web.live",
    wants: "panel.step.web.wants",
    stopped: "panel.step.web.stopped",
    failed: "panel.step.web.failed",
  },
  fetch: {
    done: "panel.step.fetch.done",
    live: "panel.step.fetch.live",
    wants: "panel.step.fetch.wants",
    stopped: "panel.step.fetch.stopped",
    failed: "panel.step.fetch.failed",
  },
  tool: {
    done: "panel.step.tool.done",
    live: "panel.step.tool.live",
    wants: "panel.step.tool.wants",
    stopped: "panel.step.tool.stopped",
    failed: "panel.step.tool.failed",
  },
  app: {
    done: "panel.step.app.done",
    live: "panel.step.app.live",
    wants: "panel.step.app.wants",
    stopped: "panel.step.app.stopped",
    failed: "panel.step.app.failed",
  },
  agent: {
    done: "panel.step.agent.done",
    live: "panel.step.agent.live",
    wants: "panel.step.agent.wants",
    stopped: "panel.step.agent.stopped",
    failed: "panel.step.agent.failed",
  },
};

/** The sentence for a step, in the tense of its state: "Searched the web", "Searching the web", "Wants to run a command". */
export const stepWords = (kind: StepKind, state: StepState): MessageKey => {
  const words = WORDS[kind];
  return state === "running"
    ? words.live
    : state === "waiting"
      ? words.wants
      : state === "stopped"
        ? words.stopped
        : state === "failed"
          ? words.failed
          : words.done;
};

const unmarked = (value: unknown): unknown =>
  typeof value === "string"
    ? withoutDirectionMarks(value)
    : Array.isArray(value)
      ? value.map(unmarked)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([name, held]) => [name, unmarked(held)]))
        : value;

const plainSteps = new WeakMap<WorkStep, WorkStep>();
/** A step with no direction marks in anything it shows or copies: they can disguise a file's extension or a command. */
function plainStep(step: WorkStep): WorkStep {
  let plain = plainSteps.get(step);
  if (!plain) plainSteps.set(step, (plain = unmarked(step) as WorkStep));
  return plain;
}

/** Every step of the helper's conversation, in the order T3 recorded them; a helper's own helpers are the card's, not rows. */
export const stepsOf = (items: readonly TurnItem[]): WorkStep[] =>
  stepRows([...stepsByRun(items).values()].flat())
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .map(plainStep);

/** How many steps came to an end (done, failed or stopped): "4 done". */
export const finishedSteps = (steps: readonly WorkStep[]) =>
  steps.filter((step) => step.state === "done" || step.state === "failed" || step.state === "stopped").length;

// ---------- what it is writing, what it answered ----------

const messages = (items: readonly TurnItem[]) =>
  items
    .filter((item) => item.type === "assistant_message" && !item.parentItemId && typeof item.text === "string")
    .toSorted((a, b) => a.ordinal - b.ordinal);

/** How much of the text being written is shown: its end, so it never stands still however long it gets. */
const WRITING_CAP = 4000;

/** The message the helper is writing right now: the one T3 marks as streaming. Null when it is not writing. */
export function writingNow(items: readonly TurnItem[]): { id: string; text: string } | null {
  const live = messages(items).findLast((item) => item.streaming === true);
  if (!live) return null;
  const text = helperTail(live.text, WRITING_CAP);
  return text.trim() ? { id: live.id, text } : null;
}

/** The last thing it wrote that is finished: its answer when the record does not carry one (a conversation read in full). */
export function lastAnswer(items: readonly TurnItem[]): string {
  const done = messages(items).findLast((item) => item.streaming !== true);
  return done ? helperBlock(done.text) : "";
}

/** What the bot asked: the record's prompt, else the first message in the helper's own conversation. */
export function askedOf(record: Pick<HelperRecord, "prompt">, items: readonly TurnItem[]): string {
  if (record.prompt) return record.prompt;
  const first = items
    .filter((item) => item.type === "user_message" && !item.parentItemId && typeof item.text === "string")
    .toSorted((a, b) => a.ordinal - b.ordinal)[0];
  return first ? helperBlock(first.text, 4000) : "";
}

/** The answer to show: the record's, else the last finished message of its conversation. */
export const answerOf = (record: Pick<HelperRecord, "report">, items: readonly TurnItem[]): string =>
  record.report || lastAnswer(items);

/** Past this many lines a request is folded: "Show all". The panel never grows because of what was asked. */
export const ASK_LINES = 4;

// ---------- files ----------

export type FileRow = {
  path: string;
  added: number;
  removed: number;
  /** Every change to it, in order: opened, each shows its comparison, so they add up to the numbers on the row. */
  steps: WorkStep[];
  created: boolean;
};

/** The files it changed, once each, with what it added and removed over all its edits of that file. Nothing from the steps that failed. */
export function filesOf(steps: readonly WorkStep[]): FileRow[] {
  const rows = new Map<string, FileRow>();
  for (const step of steps) {
    if (step.kind !== "edit" || !step.target || (step.state !== "done" && step.state !== "running")) continue;
    const held = rows.get(step.target);
    const created = step.body?.type === "edit" && step.body.created;
    rows.set(step.target, {
      path: step.target,
      added: (held?.added ?? 0) + (step.changes?.added ?? 0),
      removed: (held?.removed ?? 0) + (step.changes?.removed ?? 0),
      steps: [...(held?.steps ?? []), step],
      created: held ? held.created : created,
    });
  }
  return [...rows.values()];
}

/** A path as a name and the folder it is in: "linode.md", "notas/linode.md". */
export function splitPath(path: string): { name: string; folder: string } {
  const clean = plainText(path).replace(/\/+$/, "");
  const at = clean.lastIndexOf("/");
  return at < 0 ? { name: clean, folder: "" } : { name: clean.slice(at + 1), folder: clean.slice(0, at) };
}

// ---------- the panel's mood ----------

export type PanelNotice =
  | "archived"
  | "offline"
  | "gone"
  | "away" // the computer it runs on is off
  | "remote" // it runs on another computer that can be reached
  | "silent"
  | "failed"
  | "stopped"
  | null;

/**
 * The line that says what is special about the helper, from the strongest cause to the weakest. Only one is shown; the others
 * are still true (a stopped helper in an archived conversation is archived first: nothing there can be done).
 */
export function noticeOf(input: {
  archived: boolean;
  offline: boolean;
  gone: boolean;
  machine: string | null;
  seeable: boolean;
  kind: string;
}): PanelNotice {
  if (input.archived) return "archived";
  if (input.gone) return "gone";
  if (input.machine && !input.seeable) return "away";
  if (input.offline) return "offline";
  if (input.kind === "failed") return "failed";
  if (input.kind === "stopped" || input.kind === "interrupted") return "stopped";
  if (input.kind === "silent") return "silent";
  if (input.machine) return "remote";
  return null;
}

/** Which tabs have something to show: the files tab is always there; it says why it is empty. */
export type PanelTab = "work" | "result" | "files";
export const TABS: readonly PanelTab[] = ["work", "result", "files"];

/** The tab keys move with the arrows, wrapping, as in a tab list. */
export function nextTab(current: PanelTab, key: string): PanelTab | null {
  const at = TABS.indexOf(current);
  if (key === "ArrowRight") return TABS[(at + 1) % TABS.length]!;
  if (key === "ArrowLeft") return TABS[(at + TABS.length - 1) % TABS.length]!;
  if (key === "Home") return TABS[0]!;
  if (key === "End") return TABS.at(-1)!;
  return null;
}

/** Where a state sits in the list of ten or more: who needs the person first (0), then what failed, then what is stuck, waits or works, then what finished and what stopped. */
const listRank = (kind: string) =>
  kind === "needs-you"
    ? 0
    : kind === "failed"
      ? 1
      : kind === "silent" || kind === "retrying"
        ? 2
        : kind === "waits-bot" || kind === "waiting"
          ? 3
          : kind === "working" || kind === "starting" || kind === "queued"
            ? 4
            : kind === "done"
              ? 5
              : 6;

/** The list of ten or more: who needs the person first, then what failed, then what works, then what finished and what stopped. */
export function listOrder(kinds: readonly string[]): number[] {
  return kinds.map((_, at) => at).toSorted((a, b) => listRank(kinds[a]!) - listRank(kinds[b]!) || a - b);
}

// ---------- the model ----------

/** The model a helper ran on, by its display name when the providers list knows it ("Sonnet 5.5"), else as T3 wrote it. */
export function modelLabel(slug: string | null, providers: readonly Provider[] | null | undefined): string | null {
  if (!slug) return null;
  for (const provider of providers ?? []) {
    const model = provider.models.find((candidate) => candidate.slug === slug);
    if (model) return getTriggerDisplayModelName(model, provider.driver) || slug;
  }
  return slug;
}

// ---------- what it asks ----------

/** The question a helper has put and nobody has answered, in its own words (plain text); "" when it has none. */
export function pendingAsk(items: readonly TurnItem[]): string {
  const open = items
    .filter(
      (item) =>
        (item.type === "user_input_request" || item.type === "secret_request") &&
        item.status !== "completed" &&
        item.status !== "failed" &&
        item.status !== "cancelled" &&
        item.status !== "expired",
    )
    .toSorted((a, b) => b.ordinal - a.ordinal)[0];
  if (!open) return "";
  const first = Array.isArray(open.questions) ? open.questions[0] : undefined;
  const question = typeof first?.question === "string" ? first.question : "";
  return helperBlock(question || (open.type === "secret_request" && open.reason) || open.title, 600);
}
