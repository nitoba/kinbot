// fork: a bot's work log as a step timeline (frames 01 and 02 of the audit). T3 records every tool call as a turn item of
// the run; Threebot showed none of them. This turns a run's items into steps (an icon kind, a label, a code chip, how
// long it took) and the run's own times into "worked for 1 min 3 s". It reads items and runs as they are: nothing is
// invented, so a call the data cannot describe is a step with only its tool's name.
import { shortToolName } from "../botMessages.ts";
import { domainOf, isBrowserItem } from "./browserActions.ts";
import type { Run, TurnItem } from "../types.ts";

export type StepKind = "command" | "edit" | "search" | "web" | "tool" | "agent";
export type StepState = "running" | "done" | "failed";
export type WorkStep = {
  id: string;
  kind: StepKind;
  label: string;
  /** The command, path or query the step worked on, short enough for a chip. */
  chip: string | null;
  state: StepState;
  /** How long the step took, once it finished. */
  ms: number | null;
  /** Where T3 recorded it in the conversation: the steps and the bot's messages of a run interleave by it. */
  ordinal: number;
  runId: string;
};

const CHIP_MAX = 44;

const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function chipOf(value: string): string | null {
  const line = value.split("\n")[0]!.trim();
  if (!line) return null;
  return line.length > CHIP_MAX ? `${line.slice(0, CHIP_MAX - 1).trimEnd()}…` : line;
}

/** "p95_probe_run" → "P95 probe run": a tool name with no title of its own, in words. */
export function humanize(name: string): string {
  const words = shortToolName(name).replace(/[_-]+/g, " ").trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : "Used a tool";
}

function toolInput(item: TurnItem): Record<string, unknown> | null {
  const raw = item.input;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

const tail = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/");

function stateOf(item: TurnItem): StepState {
  if (item.status === "failed") return "failed";
  return item.status === "completed" ? "done" : "running";
}

function stepOf(item: TurnItem): Omit<WorkStep, "id" | "state" | "ms" | "ordinal" | "runId"> | null {
  switch (item.type) {
    case "command_execution": {
      const title = text(item.title);
      if (title === "Workspace ready") return null;
      const command = text(item.input);
      return { kind: "command", label: title && title !== command ? title : "Ran a command", chip: chipOf(command) };
    }
    case "file_change":
      return { kind: "edit", label: "Changed a file", chip: chipOf(tail(text(item.fileName))) };
    case "file_search":
      return {
        kind: "search",
        label: "Searched the files",
        chip: chipOf(text(item.query) || text(item.pattern) || text(item.input)),
      };
    case "web_search":
      return { kind: "web", label: "Searched the web", chip: chipOf(text(item.query) || text(item.input)) };
    case "subagent":
      return { kind: "agent", label: text(item.title) || "Started a subagent", chip: null };
    case "dynamic_tool":
    case "mcp_tool_call": {
      // fork (#119): a browser call is a line of the Browser card's timeline, not of the steps; opening a page stays, as "Opened".
      if (isBrowserItem(item)) {
        const url = text(toolInput(item)?.url);
        const domain = url ? domainOf(url) : null;
        return item.toolName && String(item.toolName).endsWith("preview_navigate") && domain
          ? {
              kind: "web",
              label: "Opened",
              chip: chipOf(
                `${domain}${new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).pathname.replace(/\/$/, "")}`,
              ),
            }
          : null;
      }
      const name = text(item.toolName) || text(item.tool) || text(item.name);
      const input = toolInput(item);
      const query = text(input?.query) || text(input?.command) || text(input?.path) || text(input?.url);
      return { kind: "tool", label: text(item.title) || humanize(name), chip: chipOf(query) };
    }
    default:
      return null;
  }
}

// An item object is replaced when it changes, so its step is worked out once per version of it.
const stepCache = new WeakMap<TurnItem, WorkStep | null>();
function cachedStep(item: TurnItem): WorkStep | null {
  if (stepCache.has(item)) return stepCache.get(item)!;
  const base = item.runId && !item.parentItemId ? stepOf(item) : null;
  let step: WorkStep | null = null;
  if (base) {
    const start = time(item.startedAt);
    const end = time(item.completedAt);
    const state = stateOf(item);
    step = {
      ...base,
      id: item.id,
      state,
      ms: state !== "running" && start !== null && end !== null ? Math.max(0, end - start) : null,
      ordinal: item.ordinal,
      runId: item.runId!,
    };
  }
  stepCache.set(item, step);
  return step;
}

/** Every run's steps, in the order T3 recorded them. Only the step items are sorted, not the whole conversation. */
export function stepsByRun(items: readonly TurnItem[]): Map<string, WorkStep[]> {
  const found: WorkStep[] = [];
  for (const item of items) {
    const step = cachedStep(item);
    if (step) found.push(step);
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

/** A run's first bot message: it wears the run's head, and the steps recorded before it go under that head. */
export type RunHead = { id: string; ordinal: number };

/** The first bot message of every run. */
export function headsByRun(items: readonly TurnItem[]): Map<string, RunHead> {
  const out = new Map<string, RunHead>();
  for (const item of items) {
    if (item.type !== "assistant_message" || !item.runId || item.parentItemId) continue;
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

/** The line beside the bot's name: "worked for 1 min 3 s", or "working for 38 s" while it goes. */
export function workedLine(run: Parameters<typeof runElapsed>[0], now: number): string | null {
  // A run held on the person (an approval, a question) is not working: its clock stops reading until it goes on.
  if (run?.status === "waiting") return "waiting for you";
  const ms = runElapsed(run, now);
  if (ms === null) return null;
  if (runIsActive(run)) return `working for ${elapsed(ms)}`;
  return ms >= 1000 ? `worked for ${elapsed(ms)}` : null;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The phone's collapsed row: "4 steps · 1 subagent · 1 min 3 s". Null when there is nothing to fold. */
export function stepsSummary(steps: readonly WorkStep[], ms: number | null): string | null {
  if (steps.length === 0) return null;
  const agents = steps.filter((step) => step.kind === "agent").length;
  return [
    plural(steps.length, "step"),
    agents ? plural(agents, "subagent") : null,
    ms !== null && ms >= 1000 ? elapsed(ms) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
