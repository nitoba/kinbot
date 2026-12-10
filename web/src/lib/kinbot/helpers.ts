// A bot's helpers (what T3 calls subagents), read for the team card (docs/design, board "37 · Helpers"). Pure: no store, no
// React, so every rule here has a test. The record comes from the gateway and T3, and a helper writes its own title,
// progress and result, so every field is read defensively and every text goes through `plainText` (one line, no control
// or direction characters) before anything draws it. Nothing is invented: a count, a step or a token is shown only when
// the record carries it.
import type { ThreadShell } from "../types";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { plainLine, plainText } from "../../../../shared/theme.mts";

/** A record held to what it can really say. Times are epoch milliseconds, text is one safe line. */
export type HelperRecord = {
  id: string;
  title: string;
  status: string;
  runId: string | null;
  childThreadId: string | null;
  remote: { threadId: string; environmentId: string; label: string } | null;
  progress: string;
  result: string;
  /** What the bot asked it, and what it answered, kept as paragraphs for the panel (the card shows only the first line). */
  prompt: string;
  report: string;
  startedAt: number | null;
  completedAt: number | null;
  updatedAt: number | null;
  model: string | null;
  /** From the workflow: how many tool calls it made, the tokens it used and the attempt it is on. Null when T3 did not say. */
  steps: number | null;
  tokens: number | null;
  attempt: number | null;
};

/** Claude's placeholder when a helper's report went to its bot as a message. It is not a result. */
const HANDBACK_NOTE = /^This agent's report was delivered to you as a message\b/;
/** A helper may write a book; the card shows a line. */
const TEXT_CAP = 600;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const count = (value: unknown): number | null => {
  const n = finite(value);
  return n !== null && n >= 0 ? n : null;
};
const when = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** One line of plain text from what a helper wrote: its first non-empty line, cut, controls and direction marks gone. */
export function helperLine(value: unknown): string {
  const raw = text(value).slice(0, TEXT_CAP * 4);
  const first = raw.split(/\r?\n/).find((line) => plainText(line) !== "") ?? "";
  const line = plainText(first);
  return line.length > TEXT_CAP ? `${line.slice(0, TEXT_CAP)}…` : line;
}

/** A helper picks its own name, so where the name stands next to Kinbot's own words it is short. */
const NAME_CAP = 60;

/** A helper's name as one short line. */
export function helperName(value: unknown): string {
  const line = helperLine(value);
  return line.length > NAME_CAP ? `${line.slice(0, NAME_CAP).trimEnd()}…` : line;
}

/** A value a bot chose, as Kinbot shows it in a card of its own (the name of the key it asks for): one line, short. */
export function dataLine(value: unknown, cap = 120): string {
  const line = helperLine(value).trim();
  return line.length > cap ? `${line.slice(0, cap).trimEnd()}…` : line;
}

/** The thread is a helper's own: another conversation started it (on this computer or another). */
export const isHelperShell = (shell: Pick<ThreadShell, "lineage" | "delegatedFrom"> | undefined): boolean =>
  shell?.lineage?.relationshipToParent === "subagent" || !!shell?.delegatedFrom;

/** The panel shows a helper's whole answer; it is still bounded. */
export const BLOCK_CAP = 20_000;

const cleanLines = (raw: string): string =>
  raw
    .split(/\r\n|\r|\n|\u2028|\u2029/)
    .map(plainLine)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");

/**
 * What a helper wrote, as paragraphs of plain text: control and direction characters gone (as `helperLine`), line breaks
 * and the spaces of a line kept (code stays code), long runs of blank lines squeezed, cut at `cap` (`wasCut` says so).
 * Never markup: the panel draws it as text.
 */
export function helperBlock(value: unknown, cap = BLOCK_CAP): string {
  const raw = text(value);
  const block = cleanLines(raw.slice(0, cap * 2));
  return block.length > cap || raw.length > cap * 2 ? `${block.slice(0, cap).padEnd(cap)}…` : block;
}

/** A block from `helperBlock` that is only the start of what was written. */
export const wasCut = (block: string, cap = BLOCK_CAP): boolean => block.length > cap;

/** The end of a text that is still being written: what it says now, not the start it wrote long ago. */
export function helperTail(value: unknown, cap: number): string {
  const raw = text(value);
  const block = cleanLines(raw.slice(-cap * 2));
  return block.length > cap || raw.length > cap * 2 ? `…${block.slice(-cap)}` : block;
}

const sum = (values: (number | null)[]): number | null =>
  values.length > 0 && values.every((value) => value !== null)
    ? (values as number[]).reduce((total, value) => total + value, 0)
    : null;

/** Steps, tokens and the highest attempt of a workflow's agents still working. Each is null unless T3 said it. */
function fromWorkflow(workflow: unknown): Pick<HelperRecord, "steps" | "tokens" | "attempt"> {
  const flow = record(workflow);
  if (!flow) return { steps: null, tokens: null, attempt: null };
  const agents = (Array.isArray(flow.agents) ? flow.agents : []).flatMap((agent) => {
    const one = record(agent);
    return one ? [one] : [];
  });
  const running = agents.filter((agent) => agent.state === "running" || agent.state === "queued");
  const attempts = running.flatMap((agent) => {
    const n = count(agent.attempt);
    return n === null ? [] : [n];
  });
  return {
    steps: count(flow.toolCalls) ?? sum(agents.map((agent) => count(agent.toolCalls))),
    tokens: count(flow.totalTokens) ?? sum(agents.map((agent) => count(agent.totalTokens))),
    attempt: attempts.length ? Math.max(...attempts) : null,
  };
}

// The records are never changed in place, so each is read once: an update of one helper doesn't read its siblings' answers again.
const read = new WeakMap<object, HelperRecord>();

/** What a record says, held to what it can say. `value` is a subagent record or the turn item that carries one. */
export function readHelper(value: unknown): HelperRecord {
  const raw = record(value) ?? {};
  const held = read.get(raw);
  if (held) return held;
  const made = recordOf(raw);
  read.set(raw, made);
  return made;
}

function recordOf(raw: Record<string, unknown>): HelperRecord {
  const remote = record(raw.remoteChild);
  const model =
    text(raw.executedModel) ||
    text(raw.model) ||
    text(record(raw.modelSelection)?.model) ||
    null; /* the one it really ran on */
  const result = text(raw.result);
  return {
    id: text(raw.subagentId) || text(raw.id),
    title: helperLine(raw.title),
    status: text(raw.status) || "unknown",
    runId: text(raw.runId) || null,
    childThreadId: text(raw.childThreadId) || null,
    remote:
      remote && text(remote.threadId) && text(remote.environmentId)
        ? {
            threadId: text(remote.threadId),
            environmentId: text(remote.environmentId),
            label: helperLine(remote.label),
          }
        : null,
    progress: helperLine(raw.progress),
    result: HANDBACK_NOTE.test(result) ? "" : helperLine(result),
    prompt: helperBlock(raw.prompt, 4000),
    report: HANDBACK_NOTE.test(result) ? "" : helperBlock(result),
    startedAt: when(raw.startedAt),
    completedAt: when(raw.completedAt),
    updatedAt: when(raw.updatedAt),
    model: model ? helperLine(model) || null : null,
    ...fromWorkflow(raw.workflow),
  };
}

/** The newer of a turn item and the subagent record the thread holds for it (a record that is as new wins, as in the Details list). */
export function mergeRecord<T extends { updatedAt?: unknown }>(item: T, update: { updatedAt?: unknown } | undefined) {
  return update && text(update.updatedAt) >= text(item.updatedAt) ? { ...item, ...update } : item;
}

// ---------- state ----------

export type HelperKind =
  | "queued"
  | "starting"
  | "working"
  | "retrying"
  | "silent"
  | "needs-you"
  | "waits-bot"
  | "waiting"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted";

/** What the helper's own thread says it waits on: the person's approval, the person's question, or the bot's to answer. */
export type HelperQuestion = "approval" | "person" | "bot" | null;

/** How long a helper may go without any news before the card says so. */
export const SILENT_MS = 10 * 60_000;

const ACTIVE = new Set<HelperKind>([
  "queued",
  "starting",
  "working",
  "retrying",
  "silent",
  "waits-bot",
  "waiting",
  "needs-you",
]);
/** The helpers that count as "working" in a tally. */
const LIVE = new Set<HelperKind>(["starting", "working", "retrying", "silent"]);

export type HelperState = {
  kind: HelperKind;
  /** Nothing more will come from it. */
  terminal: boolean;
  /** It can still be stopped. */
  active: boolean;
  /** The attempt T3 reported, when it is a second one or later. */
  attempt: number | null;
  /** How long it has been silent, for the "No news for" line. */
  silentMs: number | null;
};

/**
 * The state of one helper. `status` is the resolved one (the record's, or its thread's: lib/threadFamily agentStatus),
 * `question` what its thread waits on, `lastNewsAt` the latest time anything about it changed.
 * Waiting on an approval or on a question for the person is "needs-you" (amber); a question the bot answers is "waits-bot"
 * (not amber: it isn't the person's); a helper that says waiting without a request to read is just "waiting".
 */
export function helperState(input: {
  status: string;
  record: HelperRecord;
  question: HelperQuestion;
  lastNewsAt: number | null;
  now: number;
}): HelperState {
  const { status, record: rec, question, lastNewsAt, now } = input;
  let kind: HelperKind;
  switch (status) {
    case "waiting":
      kind =
        question === "bot" ? "waits-bot" : question === "approval" || question === "person" ? "needs-you" : "waiting";
      break;
    case "pending":
    case "queued":
      kind = rec.startedAt === null ? "queued" : "starting";
      break;
    case "preparing":
    case "starting":
      kind = "starting";
      break;
    case "running":
      kind = rec.attempt !== null && rec.attempt > 1 ? "retrying" : "working";
      break;
    case "idle":
      kind = rec.completedAt !== null || rec.result ? "done" : "queued";
      break;
    case "completed":
      kind = "done";
      break;
    case "failed":
      kind = "failed";
      break;
    case "cancelled":
      kind = "stopped";
      break;
    case "interrupted":
    case "rolled_back":
      kind = "interrupted";
      break;
    default:
      kind = "waiting";
  }
  let silentMs: number | null = null;
  if (LIVE.has(kind) || kind === "queued") {
    if (lastNewsAt !== null && now - lastNewsAt >= SILENT_MS) {
      kind = "silent";
      silentMs = now - lastNewsAt;
    }
  }
  return {
    kind,
    terminal: !ACTIVE.has(kind),
    active: ACTIVE.has(kind),
    attempt: kind === "retrying" ? rec.attempt : null,
    silentMs,
  };
}

// ---------- the team ----------

export type TeamTier = "one" | "tree" | "compact" | "summary";

/** 1: one line; 2 to 4: a tree of cards; 5 to 9: compact cards; 10 or more: a summary with every face. */
export const tierOf = (size: number): TeamTier =>
  size <= 1 ? "one" : size <= 4 ? "tree" : size <= 9 ? "compact" : "summary";

export type TeamStats = {
  total: number;
  done: number;
  failed: number;
  /** Stopped by the person, and stopped some other way. */
  cancelled: number;
  interrupted: number;
  working: number;
  needs: number;
  waits: number;
  queued: number;
  /** Not finished: anything that could still be stopped. */
  active: number;
};

export function teamStats(kinds: readonly HelperKind[]): TeamStats {
  const n = (...wanted: HelperKind[]) => kinds.filter((kind) => wanted.includes(kind)).length;
  return {
    total: kinds.length,
    done: n("done"),
    failed: n("failed"),
    cancelled: n("stopped"),
    interrupted: n("interrupted"),
    working: kinds.filter((kind) => LIVE.has(kind)).length,
    needs: n("needs-you"),
    waits: n("waits-bot", "waiting"),
    queued: n("queued"),
    active: kinds.filter((kind) => ACTIVE.has(kind)).length,
  };
}

/** live: helpers still go; joining: all back, the bot is writing; receipt: all back and the bot has answered. */
export type TeamPhase = "live" | "joining" | "receipt";

export function teamPhase(stats: TeamStats, botAnswered: boolean): TeamPhase {
  if (stats.active > 0 || stats.total === 0) return "live";
  return botAnswered ? "receipt" : "joining";
}

export type TeamTone = "live" | "warn" | "danger" | "quiet";

/** The tone of the card's header and border: amber while a helper needs the person, red when every one failed, grey when stopped. */
export function teamTone(stats: TeamStats): TeamTone {
  if (stats.needs > 0) return "warn";
  if (stats.total > 0 && stats.failed === stats.total) return "danger";
  if (stats.active === 0 && stats.cancelled + stats.interrupted > 0 && stats.done === 0) return "quiet";
  return "live";
}

/** The title's message and its values. `{bot}` and `{count}` are the caller's. `neutral`: it doesn't say who needs the person (the count does). */
export function teamTitle(stats: TeamStats, neutral = false): { key: MessageKey; count: number } {
  if (stats.needs > 0 && !neutral) return { key: "team.title.needs", count: stats.needs };
  if (stats.total > 0 && stats.failed === stats.total)
    return { key: stats.total === 1 ? "team.title.failedOne" : "team.title.failedAll", count: stats.total };
  if (stats.total > 0 && stats.cancelled === stats.total) return { key: "team.title.stopped", count: stats.total };
  return { key: stats.total === 1 ? "team.title.one" : "team.title.many", count: stats.total };
}

/** The segment under the header, one per helper: what to draw, and whether it fills, moves or stays empty. */
export type Segment = {
  tone: "ok" | "live" | "warn" | "danger" | "quiet";
  fill: "full" | "moving" | "waiting" | "none";
};

export function segmentOf(kind: HelperKind): Segment {
  switch (kind) {
    case "done":
      return { tone: "ok", fill: "full" };
    case "failed":
      return { tone: "danger", fill: "full" };
    case "stopped":
    case "interrupted":
      return { tone: "quiet", fill: "full" };
    case "needs-you":
    case "retrying":
    case "silent":
      return { tone: "warn", fill: "full" };
    case "queued":
      return { tone: "live", fill: "none" };
    case "waits-bot":
    case "waiting":
      return { tone: "live", fill: "waiting" }; // it stands still: dim, nothing moves
    default:
      return { tone: "live", fill: "moving" };
  }
}

/** The face's mood for a state: engine states of shared/avatar-config.json. */
export function faceOf(
  kind: HelperKind,
): "sleeping" | "waking" | "working" | "waiting" | "idle" | "happy" | "failed" | "confused" {
  switch (kind) {
    case "queued":
    case "stopped":
    case "interrupted":
      return "sleeping";
    case "starting":
      return "waking";
    case "working":
    case "retrying":
      return "working";
    case "needs-you":
      return "waiting";
    case "waits-bot":
    case "waiting":
      return "idle"; // eyes open, a speech bubble for a badge (the engine's "thinking" hides the face behind dots)
    case "done":
      return "happy";
    case "failed":
      return "failed";
    case "silent":
      return "confused";
  }
}

// ---------- grouping ----------

/**
 * Helpers called close together are one team: the bot called them for the same job. A later batch in the same turn is
 * another card. A card never regroups while its helpers start, work and finish, so the rule reads only what can't change:
 *  - the same run (`runId`) and nothing drawn between them in the conversation (no message, approval or plan); and
 *  - the work recorded between two helpers (their order is T3's `ordinal`) went on for `BATCH_GAP_MS` at most.
 * T3 keeps no creation time on a helper, and its `startedAt` is empty while it waits in line, so a helper's own start never
 * cuts it off: two batches with nothing recorded between them can't be told from one whose last helper waited, and are one card.
 * The team's key is its first helper's id, so the card keeps its place and does not remount as the others arrive.
 */
export const BATCH_GAP_MS = 30_000;

type Member = { runId: unknown; startedAt: unknown };
type Recorded = { startedAt: unknown };

/** Whether `next` belongs to a team whose members are `team` (in order). `between` is what was recorded since the last of them. */
export function joinsTeam(team: readonly Member[], next: Member, between: readonly Recorded[] = []): boolean {
  const last = team.at(-1);
  if (!last || (last.runId ?? null) !== (next.runId ?? null)) return false;
  const times = between.map((item) => when(item.startedAt)).filter((at): at is number => at !== null);
  if (times.length === 0) return true;
  // The last helper was called before all of them. Once any is recorded, a start it still lacks can only be later, so this holds.
  const called = Math.min(when(last.startedAt) ?? Infinity, ...times);
  return Math.max(...times) - called <= BATCH_GAP_MS;
}

/** Cuts helpers into teams, reading their conversation's `items` for what was recorded between them. */
export function splitTeams<T extends Member & { ordinal?: number }>(
  helpers: readonly T[],
  items: readonly (Recorded & { type: string; ordinal: number })[] = [],
): T[][] {
  const others = items.filter((item) => item.type !== "subagent");
  const teams: T[][] = [];
  for (const helper of helpers) {
    const open = teams.at(-1);
    const from = open?.at(-1)?.ordinal ?? Infinity;
    const to = helper.ordinal ?? -Infinity;
    const between = others.filter((item) => item.ordinal > from && item.ordinal < to);
    if (open && joinsTeam(open, helper, between)) open.push(helper);
    else teams.push([helper]);
  }
  return teams;
}

// ---------- time ----------

const two = (n: number) => String(n).padStart(2, "0");

/** "0:38", "12:05", "1:02:09": the clock a helper's card shows. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** A length of time as the header says it, without seconds past the first minute: "há 38 s", "há 2 min". */
export const coarse = (ms: number) => (ms < 60_000 ? ms : Math.floor(ms / 60_000) * 60_000);

/** Nobody is at work yet: every helper is in line or starting. The card is "splitting up the tasks". */
export const isOpening = (stats: TeamStats, kinds: readonly HelperKind[]) =>
  stats.total > 0 && kinds.every((kind) => kind === "queued" || kind === "starting");

/** How long a helper has worked, or went: from its start to its end (or to `now` while it goes). Null without a start. */
export function helperElapsed(rec: Pick<HelperRecord, "startedAt" | "completedAt">, terminal: boolean, now: number) {
  if (rec.startedAt === null) return null;
  const end = terminal ? (rec.completedAt ?? null) : now;
  return end === null ? null : Math.max(0, end - rec.startedAt);
}

// ---------- the receipt ----------

export type ReceiptFacts = {
  total: number;
  done: number;
  failed: number;
  cancelled: number;
  /** From the first start to the last end, when every helper has both. */
  durationMs: number | null;
  /** The tokens of the helpers that finished, only when every one of them says its own. */
  tokens: number | null;
  /** The first failure, to say why. */
  failure: { name: string; reason: string } | null;
};

export function receiptOf(
  helpers: readonly { record: HelperRecord; state: HelperState; name: string }[],
): ReceiptFacts {
  const stats = teamStats(helpers.map((helper) => helper.state.kind));
  const starts = helpers.map((helper) => helper.record.startedAt);
  const ends = helpers.map((helper) => helper.record.completedAt);
  const known = starts.every((at) => at !== null) && ends.every((at) => at !== null);
  const finished = helpers.filter((helper) => helper.state.kind === "done");
  const tokens = finished.length > 0 ? sum(finished.map((helper) => helper.record.tokens)) : null;
  const failed = helpers.find((helper) => helper.state.kind === "failed");
  return {
    total: stats.total,
    done: stats.done,
    failed: stats.failed,
    cancelled: stats.cancelled + stats.interrupted,
    durationMs:
      known && helpers.length > 0
        ? Math.max(0, Math.max(...(ends as number[])) - Math.min(...(starts as number[])))
        : null,
    tokens,
    failure: failed ? { name: failed.name, reason: failed.record.progress || failed.record.result } : null,
  };
}

// ---------- stopping ----------

/** What `subagent.stop` needs to name one helper. */
export type StopTarget = { threadId: string; runId: string; subagentId: string };

/**
 * The helpers a "Stop all" in this card may stop: the ones still going that are in this card, and only those. A helper
 * without a run id cannot be named to T3, so it is left out (the card says how many it could not reach).
 */
export function stopTargets(
  parentThreadId: string,
  helpers: readonly { record: HelperRecord; state: HelperState }[],
): { targets: StopTarget[]; unreachable: number } {
  const targets: StopTarget[] = [];
  let unreachable = 0;
  for (const helper of helpers) {
    if (!helper.state.active) continue;
    if (helper.record.runId && helper.record.id)
      targets.push({ threadId: parentThreadId, runId: helper.record.runId, subagentId: helper.record.id });
    else unreachable += 1;
  }
  return { targets, unreachable };
}

export type StopOutcome = { stopped: number; failed: StopTarget[] };

/**
 * Sends `subagent.stop` for each target, all at once, and says how many went through and which did not. A target keeps its
 * command id across attempts (`ids`), so trying again after a partial failure never stops anything twice.
 */
export async function stopAll(
  targets: readonly StopTarget[],
  send: (command: { type: "subagent.stop"; commandId: string } & StopTarget) => Promise<unknown>,
  ids: Map<string, string>,
  newId: () => string,
): Promise<StopOutcome> {
  const results = await Promise.allSettled(
    targets.map((target) => {
      let commandId = ids.get(target.subagentId);
      if (!commandId) {
        commandId = newId();
        ids.set(target.subagentId, commandId);
      }
      return send({ type: "subagent.stop", commandId, ...target });
    }),
  );
  const failed = targets.filter((_, at) => results[at]!.status === "rejected");
  return { stopped: targets.length - failed.length, failed };
}
