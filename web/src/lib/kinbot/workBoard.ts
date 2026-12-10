// The Work board (delivery 7; "06 · Work" in docs/design). What the bots opened (subagents, delegated threads,
// worktrees, routine runs and room replies) in three columns: Needs you, Working, Done. This file is the data shape and
// nothing else: a typed item whose `column` is a small state machine, built by pure functions from the Work overview's
// rows (`WorkRow`), what each row's own shell and subagent said (`RowFacts`) and the machines list. Nothing here reads
// the store or the clock; the page hands both in.
import { fmt, t } from "../i18n.ts";
import { labels } from "./labels.ts";
import type { ModelSelection, Bot, Machine, Subagent, ThreadShell } from "../types.ts";
import type { WorkRow } from "../workOverview.ts";
import type { Dismissed } from "./needsDismissed.ts";
import { needsItems, needsKindOf, type NeedsKind, type RequestInfo } from "./needsYou.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ---- What a row is ----

/** What opened it. `chat` is the bot's own conversation (main thread, chats): the user's, not work a bot opened. */
export type BoardKind = "subagent" | "worktree" | "delegated" | "routine" | "room" | "chat";

/** What opened it, in plain words: a helper, another bot's request, a project copy (not subagent, delegated, worktree). */
export const KIND_LABEL = labels(
  ["subagent", "worktree", "delegated", "routine", "room", "chat"] as const satisfies readonly BoardKind[],
  (kind) => `work.kind.${kind}`,
);

/** What the app can read about a row beyond what `WorkRow` says. Nothing in it is invented: absent means unknown. */
export type RowFacts = {
  kind: BoardKind;
  /** The model's display name, when the thread or its subagent record names one. */
  model: string | null;
  /** The worktree's branch. */
  branch: string | null;
  /** The item's own status text (a subagent's `progress`). The only source of a progress line. */
  progress: string | null;
  /** The machine it runs on, when that is not this one. */
  machine: { id: string; label: string } | null;
  /** "#infra": the room it answers in. */
  room: string | null;
  /** The title of the conversation that opened it: what the work is for. */
  parent?: string | null;
  startedAt: string | null;
  /** Why it failed, in the words its own record gave. */
  error: string | null;
  /** The scheduled task that opened it, when T3 labelled the run with one (the Routines page matches on it). */
  taskId?: string;
};

type ShellLike = Pick<ThreadShell, "lineage" | "modelSelection"> &
  Partial<
    Pick<
      ThreadShell,
      "delegatedFrom" | "worktreePath" | "environmentId" | "lastError" | "latestRunStartedAt" | "activityRunStartedAt"
    >
  > & {
    /** T3's shell carries the branch; Kinbot's type doesn't list it. */
    branch?: string | null;
  };
type AgentLike = Pick<Subagent, "status" | "startedAt"> &
  Partial<Pick<Subagent, "remoteChild" | "model" | "providerInstanceId" | "progress" | "result">>;

export type FactsInput = {
  shell: ShellLike | undefined;
  agent: AgentLike | undefined;
  /** The thread belongs to a routine run (T3 labels the dispatch in the projection). */
  routine: boolean;
  /** The task that run came from, when the label says. */
  taskId?: string;
  /** The room the thread answers in, as "#name". */
  room: string | null;
  /** The title of the conversation that opened it. */
  parent?: string | null;
  modelName: (selection: ModelSelection) => string;
  machineLabel: (environmentId: string) => string;
};

const firstLine = (text: string | null | undefined, max = 80) => {
  const line =
    (text ?? "")
      .split("\n")
      .find((candidate) => candidate.trim())
      ?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The branch a worktree thread works on: what T3's shell says, else the folder's own name. */
function branchOf(shell: ShellLike | undefined) {
  const named = shell?.branch?.trim();
  if (named) return named;
  const path = shell?.worktreePath?.replace(/[\\/]+$/, "");
  return path ? (path.split(/[\\/]/).pop() ?? null) : null;
}

export function boardKind({
  shell,
  agent,
  routine,
  room,
}: Pick<FactsInput, "shell" | "agent" | "routine" | "room">): BoardKind {
  if (routine) return "routine";
  if (shell?.delegatedFrom || agent?.remoteChild || shell?.environmentId) return "delegated";
  if (shell?.worktreePath) return "worktree";
  if (shell?.lineage?.relationshipToParent === "subagent" || agent) return "subagent";
  return room ? "room" : "chat";
}

/** One row's facts, from its own shell and the subagent record its parent holds. */
export function rowFacts(input: FactsInput): RowFacts {
  const { shell, agent, modelName, machineLabel } = input;
  const kind = boardKind(input);
  const environmentId = agent?.remoteChild?.environmentId ?? shell?.environmentId;
  const selection: ModelSelection | null = agent?.model
    ? { instanceId: agent.providerInstanceId ?? shell?.modelSelection?.instanceId ?? "", model: agent.model }
    : (shell?.modelSelection ?? null);
  return {
    kind,
    model: selection?.model ? modelName(selection) : null,
    branch: kind === "worktree" ? branchOf(shell) : null,
    progress: firstLine(agent?.progress) || null,
    machine: environmentId
      ? { id: environmentId, label: agent?.remoteChild?.label ?? machineLabel(environmentId) }
      : null,
    room: input.room,
    ...(input.parent ? { parent: input.parent } : {}),
    startedAt: shell?.activityRunStartedAt ?? shell?.latestRunStartedAt ?? agent?.startedAt ?? null,
    error: firstLine(shell?.lastError) || (agent?.status === "failed" ? firstLine(agent.result, 60) : "") || null,
    ...(input.taskId ? { taskId: input.taskId } : {}),
  };
}

/** A thread's room, "#name", for every member thread of a channel and of its discussions. */
export function roomNames(
  rooms: readonly {
    name: string;
    members: readonly { threadId?: string | null; removed?: boolean }[];
    discussions?: readonly { members: readonly { threadId?: string | null }[] }[];
  }[],
) {
  const names = new Map<string, string>();
  for (const room of rooms) {
    const add = (member: { threadId?: string | null; removed?: boolean }) => {
      if (member.threadId && !member.removed && !names.has(member.threadId))
        names.set(member.threadId, `#${room.name}`);
    };
    room.members.forEach(add);
    for (const discussion of room.discussions ?? []) discussion.members.forEach(add);
  }
  return names;
}

// ---- Columns: the state machine ----

export type BoardColumn = "needs" | "working" | "done";

const emptyFacts: RowFacts = {
  kind: "chat",
  model: null,
  branch: null,
  progress: null,
  machine: null,
  room: null,
  startedAt: null,
  error: null,
};
export const factsOf = (row: WorkRow): RowFacts => row.facts ?? emptyFacts;

/**
 * Where a row stands, and the only place that says so.
 *
 *   working ──request──▶ needs ──answered──▶ working
 *   working ──ends────▶ done (completed | cancelled)
 *   working ──fails───▶ needs   while the Needs you page lists the failure (recent, not archived)
 *   working ──fails───▶ done    once it is older than the page keeps, or archived
 *
 * Needs you is the Needs you page's own set (`needsKindOf`), so the column, the page and the badges agree and a card
 * is never in Needs you and Done at once. Chats and room replies that merely finished are the user's own conversation,
 * not work: they are on no column.
 */
export function columnOf(row: WorkRow, now: number, dismissed?: Dismissed): BoardColumn | null {
  const { kind } = factsOf(row);
  if (needsKindOf(row, now, dismissed)) return "needs";
  if (row.group === "working") return kind === "chat" ? null : "working";
  return kind === "chat" && row.status !== "Failed" ? null : "done";
}

// ---- Time ----

export type BoardRange = "today" | "week" | "month";
export const RANGES: { id: BoardRange; readonly label: string; readonly since: string }[] = (
  ["today", "week", "month"] as const
).map((id) => ({
  id,
  get label() {
    return t(`work.range.${id}`);
  },
  get since() {
    return t(`work.since.${id}`);
  },
}));

/** The earliest time a range shows: the start of today (this machine's day), or that many days back. */
export function rangeStart(range: BoardRange, now: number) {
  if (range === "week") return now - 7 * DAY;
  if (range === "month") return now - 30 * DAY;
  return dayStart(now);
}

/** How many older parent threads the board loads at a time for 7 and 30 days. */
export const OLDER_PAGE = 20;

/**
 * The parent threads whose projections Done needs for a range that reaches past the last day. A native subagent's
 * outcome lives only in its parent's projection, and the overview follows only the parents of the last day's work, so
 * this is each parent of a subagent thread last touched between the range's start and a day ago, newest first, at most
 * `limit` of them; `left` is how many more the range holds. A parent that also has work from the last day is already
 * followed and is not counted.
 */
export function olderParents(
  children: Iterable<{ parent: string; at: string }>,
  range: BoardRange,
  now: number,
  limit: number,
) {
  const since = rangeStart(range, now);
  const latest = new Map<string, string>();
  const followed = new Set<string>();
  for (const { parent, at } of children) {
    const time = Date.parse(at);
    if (time >= now - DAY) followed.add(parent);
    else if (time >= since && at > (latest.get(parent) ?? "")) latest.set(parent, at);
  }
  const ids = [...latest]
    .filter(([id]) => !followed.has(id))
    .toSorted(([a, aAt], [b, bAt]) => bAt.localeCompare(aAt) || a.localeCompare(b))
    .map(([id]) => id);
  return { ids: ids.slice(0, limit), left: Math.max(0, ids.length - limit) };
}

/** How long ago, as a unit and a count: the one reading both "2 min" and "há 2 min". */
function ageOf(at: string, now: number): { unit: "now" | "min" | "h" | "d"; n: number } {
  const ms = Math.max(0, now - Date.parse(at));
  if (ms < MIN) return { unit: "now", n: 0 };
  if (ms < HOUR) return { unit: "min", n: Math.floor(ms / MIN) };
  if (ms < DAY) return { unit: "h", n: Math.floor(ms / HOUR) };
  return { unit: "d", n: Math.floor(ms / DAY) };
}

/** "just now", "2 min", "1 h", "3 d" ("agora", "há 2 min"): how long a card has waited. */
export function ageText(at: string, now: number) {
  const { unit, n } = ageOf(at, now);
  return unit === "now" ? t("time.justNow") : t(`work.age.${unit}`, { n });
}

/** "Last seen 12 min ago": the card's chip beside it names the machine. */
export function lastSeenText(at: string, now: number) {
  const { unit, n } = ageOf(at, now);
  return unit === "now" ? t("work.lastSeenNow") : t("work.lastSeen", { age: t(`work.ago.${unit}`, { n }) });
}

/** A running clock: "41 s", then whole minutes ("21 min", "1 h 4 min"): a page of clocks shouldn't tick every second. */
export function elapsedText(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return t("work.seconds", { n: seconds });
  return minutesText(Math.floor(seconds / 60));
}

function minutesText(minutes: number) {
  if (minutes < 60) return t("time.min", { n: minutes });
  const rest = minutes % 60;
  return rest ? t("time.hMin", { h: Math.floor(minutes / 60), m: rest }) : t("time.h", { h: Math.floor(minutes / 60) });
}

/** How long a finished run took: "<1 min", "17 min", "1 h 4 min". */
export function durationText(ms: number) {
  const minutes = Math.round(ms / MIN);
  return minutes < 1 ? t("time.lessThanMin") : minutesText(minutes);
}

/** The time a card finished. Its day is the heading over it. */
export const finishedText = (at: string) => fmt.date(new Date(at), "time");

/** Midnight of an instant's day, on this machine's clock. */
function dayStart(ms: number) {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** "Today", "Yesterday", "Dec 5": the heading of a day of finished work. */
export function dayLabel(day: number, now: number) {
  const today = dayStart(now);
  if (day === today) return t("work.day.today");
  // Yesterday is the day that held the moment before today began: a clock change makes it 23 or 25 hours long.
  if (day === dayStart(today - 1)) return t("work.day.yesterday");
  return fmt.date(new Date(day), "monthDay");
}

// ---- Progress: only what the item said ----

export type BoardProgress = {
  /** The item's own words ("6 of ~10 routes"). */
  text: string;
  /** 0 to 1 when the words hold a count ("6 of ~10", "64/112"); null otherwise, and then the bar says no amount. */
  fraction: number | null;
};

// "6 of ~10 routes", "64/112", and the Portuguese a bot writes: "6 de umas 10 páginas", "Lendo o 7º de 12".
const COUNT = /(?<![\d.,/-])(\d+)\s*º?\s*(of|de|\/)\s*(?:~|umas?\s+|cerca de\s+|about\s+)?\s*(\d+)(?![\d/]|[.,]\d)/i;
// The words a date follows: "on 5/12", "em 5/12", "dia 5 de 12".
const BEFORE_DATE =
  /(?:^|[^\p{L}])(?:on|by|until|since|before|after|em|no|dia|até|desde|antes|depois|para)\s+(?:dia\s+|de\s+)?$/iu;

/** A fraction, when the line holds a count and not a date ("5/12", "dia 5 de 12", "10 de 2026") or a nonsense ("15 of 10"). */
function countOf(line: string): number | null {
  const match = COUNT.exec(line);
  if (!match) return null;
  const [at, total] = [Number(match[1]), Number(match[3])];
  if (!(total > 0) || at > total) return null;
  const yearLike = match[3].length === 4 && total >= 1900 && total <= 2100;
  if (yearLike || BEFORE_DATE.test(line.slice(0, match.index))) return null;
  if (match[2] === "/") {
    // "05/12" is how a date is written; "5/12" alone says nothing either way, so it needs a word around it to be a count.
    if (/^0\d$/.test(match[1]) || /^0\d$/.test(match[3])) return null;
    const around = line.slice(0, match.index) + line.slice(match.index + match[0].length);
    if (total <= 12 && !/\p{L}{2,}/u.test(around)) return null;
  }
  return at / total;
}

/** A progress line from an item's own status text. No text, no progress: nothing is guessed. */
export function parseProgress(text: string | null | undefined): BoardProgress | null {
  const line = firstLine(text);
  return line ? { text: line, fraction: countOf(line) } : null;
}

// ---- The board ----

export type BoardMachine = { label: string; offline: boolean; lastSeenAt: string | null };

type Base = {
  id: string;
  bot: Bot;
  /** What it is called: the request's own title for a card that needs you, else the thread's. */
  title: string;
  kind: BoardKind;
  /** The line after the bot's name: where it was asked, what it runs on, or how it ended. */
  meta: string;
  /** False when it only exists on another machine and opens in T3 Code. */
  inApp: boolean;
  machine: BoardMachine | null;
};

export type BoardItem = Base &
  (
    | { column: "needs"; ask: NeedsKind; at: string; requestId: string | null; taskId: string | null }
    | { column: "working"; at: string | null; progress: BoardProgress | null }
    | { column: "done"; outcome: "completed" | "failed" | "cancelled"; at: string }
  );
export type NeedsCard = Extract<BoardItem, { column: "needs" }>;
export type WorkingCard = Extract<BoardItem, { column: "working" }>;
export type DoneCard = Extract<BoardItem, { column: "done" }>;

export type Board = { needs: NeedsCard[]; working: WorkingCard[]; done: DoneCard[] };

const ASKS = ["approval", "question", "failed", "stuck", "missed"] as const satisfies readonly NeedsKind[];
export const ASK_LABEL = labels(ASKS, (ask) => `needs.kindLabel.${ask}`);
// The board is made of threads; a missed run has none, so only Needs you draws it.
const ASK_TITLE = labels(ASKS, (ask) => `needs.defaultTitle.${ask}`);

const byNewest = (a: { at: string | null; id: string }, b: { at: string | null; id: string }) =>
  (b.at ?? "").localeCompare(a.at ?? "") || a.id.localeCompare(b.id);

/** What a finished card says after the bot's name: where it ran and how long, or how it failed. */
function doneMeta(row: Extract<WorkRow, { group: "done" }>, facts: RowFacts) {
  const where = facts.room ?? KIND_LABEL[facts.kind];
  if (row.status === "Failed") return [t("work.meta.failed", { where }), facts.error].filter(Boolean).join(" · ");
  if (row.status === "Cancelled") return `${where} · ${t("work.meta.stopped")}`;
  const started = facts.startedAt ? Date.parse(facts.startedAt) : NaN;
  const took = Date.parse(row.at) - started;
  return [where, Number.isFinite(took) && took >= 0 ? durationText(took) : null].filter(Boolean).join(" · ");
}

/** What a card that is working is for: what opened it, and the conversation (or the room, or the branch) it belongs to. */
function workingMeta(row: WorkRow, facts: RowFacts) {
  const parent = facts.parent && facts.parent !== row.title && facts.parent !== row.bot.name ? facts.parent : null;
  return [KIND_LABEL[facts.kind], facts.room ?? parent ?? facts.branch].filter(Boolean).join(" · ");
}

export type BoardInput = {
  rows: readonly WorkRow[];
  machines: readonly Machine[];
  now: number;
  range: BoardRange;
  /** The title a request's own thread items give ("Revert pool on prod"), when they are loaded. */
  requestInfo?: (row: WorkRow) => RequestInfo | undefined;
  /** The failures dismissed from Needs you: they are Done, with their red badge (the gateway keeps the list). */
  dismissed?: Dismissed;
};

/**
 * The board for one range. Needs you and Working are what is live, so the range doesn't hide them: a request that has
 * waited since yesterday still needs you. Done is bounded by when each item finished.
 */
export function buildBoard({ rows, machines, now, range, requestInfo, dismissed }: BoardInput): Board {
  const machineOf = (facts: RowFacts): BoardMachine | null => {
    if (!facts.machine) return null;
    const known = machines.find((machine) => machine.environmentId === facts.machine?.id);
    return {
      label: known?.label ?? facts.machine.label,
      offline: !!known && known.status !== "online",
      lastSeenAt: known?.lastSeenAt ?? null,
    };
  };
  // Needs you is exactly the Needs you page's list.
  const asks = new Map(needsItems(rows, now, dismissed).map((item) => [item.id, item]));
  const since = rangeStart(range, now);
  const board: Board = { needs: [], working: [], done: [] };
  for (const row of rows) {
    if (!columnOf(row, now, dismissed)) continue;
    const facts = factsOf(row);
    const base = { id: row.id, bot: row.bot, kind: facts.kind, inApp: row.inApp, machine: machineOf(facts) };
    const ask = asks.get(row.id);
    if (ask) {
      board.needs.push({
        ...base,
        column: "needs",
        ask: ask.kind,
        at: ask.at,
        requestId: ask.requestId,
        taskId: ask.taskId,
        // A failed run is known by its name, and what matters under it is why; a request by what it asks, and where.
        ...(ask.kind === "failed"
          ? { title: row.title, meta: facts.error ?? ASK_TITLE.failed }
          : { title: requestInfo?.(row)?.title ?? ASK_TITLE[ask.kind], meta: row.title }),
      });
    } else if (row.group === "working") {
      board.working.push({
        ...base,
        column: "working",
        at: row.at,
        progress: parseProgress(facts.progress),
        title: row.title,
        meta: workingMeta(row, facts),
      });
    } else if (row.group === "done" && Date.parse(row.at) >= since) {
      board.done.push({
        ...base,
        column: "done",
        outcome: row.status === "Failed" ? "failed" : row.status === "Cancelled" ? "cancelled" : "completed",
        at: row.at,
        title: row.title,
        meta: doneMeta(row, facts),
      });
    }
  }
  // A failed run is red and comes first in the column; approvals and questions follow, newest first.
  board.needs.sort((a, b) => Number(b.ask === "failed") - Number(a.ask === "failed") || byNewest(a, b));
  board.working.sort(byNewest);
  // Done goes day by day, newest first, with each day's failures on top: what went wrong is read before what went well.
  board.done.sort(
    (a, b) =>
      dayStart(Date.parse(b.at)) - dayStart(Date.parse(a.at)) ||
      Number(b.outcome === "failed") - Number(a.outcome === "failed") ||
      byNewest(a, b),
  );
  return board;
}

// ---- Paging ----

/** Done shows this many at first and this many more at a time. */
export const DONE_PAGE = 6;

/** A list already in order, cut into its days. */
export function doneDays(done: readonly DoneCard[]) {
  const days: { day: number; cards: DoneCard[] }[] = [];
  for (const card of done) {
    const day = dayStart(Date.parse(card.at));
    const last = days[days.length - 1];
    if (last?.day === day) last.cards.push(card);
    else days.push({ day, cards: [card] });
  }
  return days;
}

/** The first `pages` pages of Done, and how many are left. */
export function pageDone(done: readonly DoneCard[], pages: number) {
  const shown = done.slice(0, Math.max(1, pages) * DONE_PAGE);
  const remaining = done.length - shown.length;
  return { shown, remaining, more: Math.min(DONE_PAGE, remaining) };
}
