// The "Needs you" page (delivery 4; "04 · Needs you" in docs/design). What is waiting on the user across
// every bot: approvals, questions, and work that failed. It reads Kinbot's Work overview (workState's `needs`
// group and its failed outcomes) and adds only the sorting, grouping and keys. Nothing here touches the store.
import { t } from "../i18n.ts";
import { isBotChat, type ChatThread } from "./chats.ts";
import { requestQuestions } from "../runtimeRequests.ts";
import type { Bot, ThreadShell, TurnItem } from "../types.ts";
import type { WorkRow } from "../workOverview.ts";
import { isDismissed, useDismissed, type Dismissed } from "./needsDismissed.ts";
import { isStuckSignal, type StuckMap } from "./watchdog.ts";

export type NeedsKind = "approval" | "question" | "failed" | "stuck" | "missed"; // missed: a routine's time passed and T3 did not run it (routineHealth.ts)
export type NeedsFilter = "all" | NeedsKind;
export const NEEDS_FILTERS: { id: NeedsFilter; label: string }[] = [
  {
    id: "all",
    get label() {
      return t("needs.filter.all");
    },
  },
  {
    id: "approval",
    get label() {
      return t("needs.filter.approval");
    },
  },
  {
    id: "question",
    get label() {
      return t("needs.filter.question");
    },
  },
  {
    id: "failed",
    get label() {
      return t("needs.filter.failed");
    },
  },
  {
    id: "stuck",
    get label() {
      return t("needs.filter.stuck");
    },
  },
  {
    id: "missed",
    get label() {
      return t("needs.filter.missed");
    },
  },
];

/** The filters worth a tab: "Stuck" and "Missed" only while something is (or is chosen), so a quiet week keeps the four it always had. */
export const visibleFilters = (counts: Record<NeedsFilter, number>, chosen: NeedsFilter) =>
  NEEDS_FILTERS.filter(({ id }) => (id !== "missed" && id !== "stuck") || counts[id] > 0 || chosen === id);

const DAY = 86_400_000;
/** A failure older than this is history, not something waiting on you. */
export const FAILED_WINDOW = 7 * DAY;

export type NeedsItem = {
  /** The thread the item belongs to (its id in the store); for a missed run, `missed:<routine id>`: it has no thread. */
  id: string;
  bot: Bot;
  kind: NeedsKind;
  /** The thread's title: where the bot is asking. */
  thread: string;
  at: string;
  /** The runtime request to answer, when it is on this machine. */
  requestId: string | null;
  /** Opens in the app; false for work that only exists on another machine. */
  inApp: boolean;
  /** The routine a failed or missed run came from, so "Try again" / "Run now" can run it; null for anything else. */
  taskId: string | null;
  /** For a missed run: how many slots that one event passed over (a routine whose server was off for days). */
  count?: number;
  /** What the watchdog saw ("No progress for over an hour"), for a stuck item; null for anything else. */
  detail?: string | null;
  /** The run a stuck item is about: Try again and Stop act on that run and no other (#57). */
  runId?: string | null;
};

/** The request an item is about: a thread can ask again, so its id alone doesn't say which one. */
export const requestKey = (item: Pick<NeedsItem, "id" | "requestId">) => `${item.id}:${item.requestId ?? ""}`;

/** What a dismissal of a stuck item is filed under: its thread, apart from the thread's failures (`at` is when the stuck run started). */
export const stuckKey = (threadId: string) => `stuck:${threadId}`;

/** A question asks for an answer; every other kind of pending request is an approval. Sign-in refreshes count as questions. */
export function requestKindOf(kind: string | null | undefined): "approval" | "question" {
  return !kind || kind === "user_input" || kind === "auth_refresh" ? "question" : "approval";
}
/** A linked thread waiting on you. `kind` is what the other machine's projection said the request is; null when it didn't say. */
export type LinkedRequest = { kind: string | null };

/** The kind to show for a linked thread's pending requests (id → kind): an approval wins, so it isn't filed under Questions. */
export function waitingKind(requests: ReadonlyMap<string, string>): LinkedRequest | undefined {
  if (!requests.size) return undefined;
  const kinds = [...requests.values()];
  return { kind: kinds.find((kind) => requestKindOf(kind) === "approval") ?? kinds[0] ?? null };
}

const requestKind = (thread: Pick<ThreadShell, "pendingRuntimeRequest"> | undefined) =>
  requestKindOf(thread?.pendingRuntimeRequest?.kind);

/**
 * A helper's question that its own bot answers (issue #63): T3 sends a subagent's (or a delegated task's) question to the bot that
 * started it, and only a question `userOnly` (a secret, a sign-in) or an approval is the person's. T3 must say `userOnly: false`. Such a thread is waiting on
 * another bot, not on you, so it isn't in Needs you; the page lists it apart so nothing waits without being seen.
 */
export function waitsOnBot(
  shell: Pick<ThreadShell, "pendingRuntimeRequest" | "lineage" | "delegatedFrom" | "archivedAt"> | undefined,
): boolean {
  const request = shell?.pendingRuntimeRequest;
  // Only an explicit `userOnly: false` says the bot answers it. A request that doesn't say (the installed T3's shell has no such field) stays in
  // Needs you: a question that vanishes is worse than one that is listed twice.
  if (!shell || !request || shell.archivedAt || request.kind !== "user_input" || request.userOnly !== false)
    return false;
  return shell.lineage?.relationshipToParent === "subagent" || !!shell.delegatedFrom;
}

/**
 * How long a helper's question may wait on its own bot before it is yours too. T3 sends a delegated task's question to the bot
 * that started it; when that never arrives (T3 #26527: a task delegated to another machine whose question never reaches its
 * parent) the question would wait forever on a bot that doesn't know. A parent that is working answers within a turn, so a
 * question still unanswered after this long is treated as orphaned and listed with the rest of Needs you.
 */
export const ORPHAN_MS = 10 * 60_000;

/** A question that waits on another bot and has waited past `ORPHAN_MS`: nobody answered it, so it is yours. */
export function isOrphaned(row: { group: string; at: string | null; waitsOnBot?: boolean }, now: number): boolean {
  if (row.group !== "needs" || !row.waitsOnBot || !row.at) return false;
  const since = Date.parse(row.at);
  return Number.isFinite(since) && now - since >= ORPHAN_MS;
}

/**
 * What a Work row says about the shell it came from: the kind of request and whether the thread is archived. A row
 * carries it, so a thread on another machine (not in the local store) is classified by its own shell.
 */
export function workFacts(
  shell: Pick<ThreadShell, "pendingRuntimeRequest" | "archivedAt" | "lineage" | "delegatedFrom"> | undefined,
) {
  return { requestKind: requestKind(shell), archived: !!shell?.archivedAt, waitsOnBot: waitsOnBot(shell) };
}

/**
 * What a Work row waits on you for, or null when it doesn't: everything in the overview's `needs` group (an approval
 * or a question), and a run of any kind that failed in the last week and wasn't archived. This is the one meaning of
 * "Needs you": the page, the board's column and the sidebar's counts all read it through `needsItems`. A run the
 * watchdog says is stuck (#57) waits on you too: it is still "working", but it is not going anywhere, and only you can
 * stop it or send it again.
 */
export function needsKindOf(
  row: WorkRow,
  now: number,
  dismissed: Dismissed = useDismissed.getState().dismissed,
  stuck: StuckMap = NO_STUCK,
): NeedsKind | null {
  const flagged = stuck[row.id];
  if (row.group === "working" && row.inApp && isStuckSignal(flagged)) {
    // Dismissed on the gateway, like a failure: for that stuck run only. A new stuck run of the thread comes back.
    return isDismissed(dismissed, stuckKey(row.id), flagged.since ?? row.at ?? "") ? null : "stuck";
  }
  // A linked request (another machine) keeps the kind its own projection gave, like an inline one.
  if (row.group === "needs") {
    // Waiting on another bot is not waiting on you (#63). A request the person dismissed (an old one, or one that can't be
    // answered any more) is history until the thread has news, like a dismissed failure.
    // One that has waited too long on that bot is an orphan (`isOrphaned`) and comes back to you.
    if ((row.waitsOnBot && !isOrphaned(row, now)) || isDismissed(dismissed, row.id, row.at)) return null;
    return row.requestKind ?? "question";
  }
  // An archived thread was put away on purpose: its old failure is not waiting on anyone.
  // One the person dismissed is history too (needsDismissed.ts), until the chat fails again.
  if (
    row.group === "done" &&
    row.status === "Failed" &&
    !row.archived &&
    Date.parse(row.at) >= now - FAILED_WINDOW &&
    !isDismissed(dismissed, row.id, row.at)
  )
    return "failed";
  return null;
}

const NO_STUCK: StuckMap = {};

/** Everything waiting on you, newest first; its length is the count every badge shows. */
export function needsItems(
  rows: readonly WorkRow[],
  now: number,
  dismissed: Dismissed = useDismissed.getState().dismissed,
  stuck: StuckMap = NO_STUCK,
  /** Items that are not a thread's: the routines' missed runs (routineHealth.ts), which count and sort with the rest. */
  more: readonly NeedsItem[] = [],
): NeedsItem[] {
  const items = rows.flatMap<NeedsItem>((row) => {
    const kind = needsKindOf(row, now, dismissed, stuck);
    if (!kind || (row.group === "working" && kind !== "stuck")) return [];
    const requestId = row.group === "needs" && row.request.kind === "inline" ? row.request.id : null;
    const taskId = kind === "failed" && row.facts?.kind === "routine" ? (row.facts.taskId ?? null) : null;
    const detail = kind === "stuck" ? (stuck[row.id]?.detail ?? null) : null;
    const runId = kind === "stuck" ? (stuck[row.id]?.runId ?? null) : null;
    // A run that is still going has no end to date it by: the item says since when it ran.
    const at = (kind === "stuck" ? stuck[row.id]?.since : undefined) ?? row.at ?? new Date(now).toISOString();
    return [
      { id: row.id, bot: row.bot, kind, thread: row.title, at, requestId, inApp: row.inApp, taskId, detail, runId },
    ];
  });
  return [...items, ...more].toSorted((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

export type WaitingOnBot = { id: string; bot: Bot; title: string; at: string; inApp: boolean };

/**
 * What waits on another bot rather than on you (see `waitsOnBot`): its own short list, newest first. With `now`, a question that
 * has waited past `ORPHAN_MS` is left out: it is in Needs you instead, and nothing is listed twice.
 */
export function waitingOnBots(rows: readonly WorkRow[], now?: number): WaitingOnBot[] {
  return rows
    .flatMap<WaitingOnBot>((row) =>
      row.group === "needs" && row.waitsOnBot && (now === undefined || !isOrphaned(row, now))
        ? [{ id: row.id, bot: row.bot, title: row.title, at: row.at, inApp: row.inApp }]
        : [],
    )
    .toSorted((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

export function needsCounts(items: readonly NeedsItem[]): Record<NeedsFilter, number> {
  const count = (kind: NeedsKind) => items.filter((item) => item.kind === kind).length;
  return {
    all: items.length,
    approval: count("approval"),
    question: count("question"),
    failed: count("failed"),
    stuck: count("stuck"),
    missed: count("missed"),
  };
}

export function filterNeeds(items: readonly NeedsItem[], filter: NeedsFilter) {
  return filter === "all" ? [...items] : items.filter((item) => item.kind === filter);
}

export type NeedsGroup<T extends { at: string } = NeedsItem> = {
  id: "today" | "earlier" | "undated";
  label: string;
  items: T[];
};

/** Today first, then everything older, then what has no time. Empty groups are left out. */
export function groupNeeds<T extends { at: string }>(items: readonly T[], now: number): NeedsGroup<T>[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  // What has no time (a size past its limit) is neither: it goes last, so it never takes the first place from a request.
  const undated = items.filter((item) => Number.isNaN(Date.parse(item.at)));
  const today = items.filter((item) => Date.parse(item.at) >= startOfToday.getTime());
  const earlier = items.filter((item) => Date.parse(item.at) < startOfToday.getTime());
  return (
    [
      { id: "today", label: t("needs.group.today"), items: today },
      { id: "earlier", label: t("needs.group.earlier"), items: earlier },
      { id: "undated", label: t("needs.group.undated"), items: undated },
    ] satisfies NeedsGroup<T>[]
  ).filter((group) => group.items.length > 0);
}

/** The order the keys walk: the groups' items top to bottom. */
export const needsOrder = <T extends { at: string }>(groups: readonly NeedsGroup<T>[]) =>
  groups.flatMap((group) => group.items);

/** The item to select after the list changes: the same one, else the one that took its place, else the first. */
export function keepSelection(
  order: readonly { id: string }[],
  previous: readonly { id: string }[],
  selected: string | null,
) {
  if (selected && order.some((item) => item.id === selected)) return selected;
  const index = previous.findIndex((item) => item.id === selected);
  return (order[Math.min(Math.max(index, 0), order.length - 1)] ?? null)?.id ?? null;
}

// ---- Keys ----

export type NeedsKey = "next" | "previous" | "open" | "back" | "approve" | "decline" | "reply";

export type KeyLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  /** An IME is composing: a key then belongs to it. */
  isComposing?: boolean;
  /** The key is held down: only the first press counts for ↵ and Esc. */
  repeat?: boolean;
  /** A DOM event's target, or a stand-in with the same few fields. */
  target?: object | null;
};
type KeyTarget = { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null };

const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const ACTIVATES = new Set(["BUTTON", "A", "SUMMARY"]);

/**
 * J and K move, R goes to the reply box, Enter opens and Escape goes back; while an approval waits on this page
 * (`approving`) Enter approves it and Escape declines it. Keys do nothing while someone is typing or composing, with a
 * modifier held, after something else handled them, while a dialog, popover or menu is open (`overlayOpen`), or (Enter)
 * on a button or link, which Enter already activates. A held ↵ or Esc (`repeat`) does nothing: the press that opened
 * the page, or answered the last request, must not answer the next one too.
 */
export function needsKey(
  event: KeyLike,
  { overlayOpen = false, approving = false }: { overlayOpen?: boolean; approving?: boolean } = {},
): NeedsKey | null {
  if (overlayOpen || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || event.isComposing)
    return null;
  const target = event.target as KeyTarget | null | undefined;
  const tag = target?.tagName?.toUpperCase();
  if ((tag && TYPING.has(tag)) || target?.isContentEditable) return null;
  const role = target?.getAttribute?.("role");
  switch (event.key) {
    case "j":
    case "J":
      return "next";
    case "k":
    case "K":
      return "previous";
    case "r":
    case "R":
      return "reply";
    case "Enter":
      if (event.repeat) return null;
      // A list row is a button, but Enter on it opens (or approves), like on the page's blank space.
      if ((tag && ACTIVATES.has(tag) && role !== "option") || role === "button" || role === "menuitem") return null;
      return approving ? "approve" : "open";
    case "Escape":
      if (event.repeat) return null;
      return approving ? "decline" : "back";
    default:
      return null;
  }
}

/** How long an approval card is on screen before ↵ and Esc answer it: a quick second press can't answer what it didn't see. */
export const APPROVAL_ARM_MS = 400;

/**
 * The keys the footer claims for the selected item: only ones that do something now. `decline` is the card's own word
 * for no ("Decline"), so the footer and the button agree; null when no approval takes the keys. `opens`: the item has a
 * chat or a routine ↵ opens (a sign-in or a limit has none).
 */
export function keyHints(decline: string | null, opens = true): { keys: string[]; label: string }[] {
  return [
    { keys: ["J"], label: t("needs.key.next") },
    { keys: ["K"], label: t("needs.key.previous") },
    ...(decline
      ? [{ keys: ["↵"], label: t("needs.key.approve") }]
      : opens
        ? [{ keys: ["↵"], label: t("needs.key.open") }]
        : []),
    decline ? { keys: ["Esc"], label: decline.toLowerCase() } : { keys: ["Esc"], label: t("needs.key.back") },
  ];
}

/** The id J or K lands on, never past either end. */
export function stepSelection(order: readonly { id: string }[], selected: string | null, key: "next" | "previous") {
  if (!order.length) return null;
  const index = order.findIndex((item) => item.id === selected);
  if (index === -1) return order[key === "next" ? 0 : order.length - 1].id;
  return order[Math.min(Math.max(index + (key === "next" ? 1 : -1), 0), order.length - 1)].id;
}

// ---- What a request says ----

export type RequestInfo = { title: string; detail: string };

const kindLabel = (kind: string | undefined): string | undefined =>
  kind === "command" ||
  kind === "file-change" ||
  kind === "file-read" ||
  kind === "permission" ||
  kind === "mcp-elicitation"
    ? t(`approval.kind.${kind}`)
    : undefined;

export const sameRequest = (item: TurnItem, requestId: string) =>
  typeof item.requestId === "string" &&
  (item.requestId === requestId || item.requestId.endsWith(requestId) || requestId.endsWith(item.requestId));

const first = (text: unknown) =>
  typeof text === "string" ? (text.split("\n").find((line) => line.trim()) ?? "").trim() : "";

/** A one-line title and a short detail for a pending request, from the thread's loaded items. */
export function requestInfo(
  items: Record<string, TurnItem> | undefined,
  requestId: string | null,
): RequestInfo | undefined {
  if (!items || !requestId) return undefined;
  const item = Object.values(items).find((candidate) => sameRequest(candidate, requestId));
  if (!item) return undefined;
  if (item.type === "approval_request") {
    return {
      title: item.title || kindLabel(item.requestKind) || t("approval.thisAction"),
      detail: first(item.prompt) || first(item.reason),
    };
  }
  if (item.type === "user_input_request") {
    const [question] = requestQuestions(item.questions);
    if (!question) return undefined;
    const options = question.options.map((option) => option.label);
    return {
      title: question.question,
      detail: options.length
        ? t("needs.options", {
            count: options.length,
            list: `${options.slice(0, 3).join(", ")}${options.length > 3 ? "…" : ""}`,
          })
        : t("needs.yourAnswer"),
    };
  }
  return undefined;
}

// ---- Where things belong ----

/**
 * The bot's chats, as work roots: a chat is a top-level thread of the bot's project, so the Work overview
 * would not find its owner by lineage. Without this a chat's approval would never reach Needs you.
 * Bots are indexed by project and the threads scanned once.
 */
export function addChatRoots(roots: Map<string, Bot>, bots: readonly Bot[], threads: Record<string, ChatThread>) {
  const byProject = new Map<string, Bot>();
  for (const bot of bots) if (bot.projectId && !byProject.has(bot.projectId)) byProject.set(bot.projectId, bot);
  for (const thread of Object.values(threads)) {
    const bot = thread.projectId ? byProject.get(thread.projectId) : undefined;
    if (bot && !roots.has(thread.id) && isBotChat(bot, thread)) roots.set(thread.id, bot);
  }
  return roots;
}

/**
 * A room's threads: each member answers in its own thread of its bot's project, so an approval there is the bot's. A
 * channel's discussions are rooms of their own with threads of their own, and the channel list nests them.
 */
export function addRoomRoots(
  roots: Map<string, Bot>,
  bots: readonly Bot[],
  rooms: readonly {
    members: readonly { slug: string; threadId?: string | null; removed?: boolean }[];
    discussions?: readonly { members: readonly { slug: string; threadId?: string | null }[] }[];
  }[],
) {
  const bySlug = new Map(bots.map((bot) => [bot.slug, bot]));
  const add = (member: { slug: string; threadId?: string | null; removed?: boolean }) => {
    const bot = bySlug.get(member.slug);
    if (bot && member.threadId && !member.removed && !roots.has(member.threadId)) roots.set(member.threadId, bot);
  };
  for (const room of rooms) {
    room.members.forEach(add);
    for (const discussion of room.discussions ?? []) discussion.members.forEach(add);
  }
  return roots;
}

export function addNeedsRoots(
  roots: Map<string, Bot>,
  bots: readonly Bot[],
  threads: Record<string, ChatThread>,
  rooms: Parameters<typeof addRoomRoots>[2],
) {
  return addRoomRoots(addChatRoots(roots, bots, threads), bots, rooms);
}

const retryDelay = (failures: number) => Math.min(2_000 * 2 ** (failures - 1), 30_000);

/**
 * Fetches each root's thread family once. A root counts as loaded only after its fetch succeeded: one that failed is
 * fetched again after a delay that grows with that root's own failures, by calling `retry` (which should run `sync`
 * again). Another root arriving, leaving or succeeding never shortens or resets a failing root's wait.
 * `sync` is called whenever the wanted roots change; `reset` forgets everything (a reconnect); `stop` ends the retries.
 */
export function createFamilyLoader({
  load,
  retry,
  delay = retryDelay,
}: {
  /** Resolves true when the family arrived. */
  load: (id: string) => Promise<boolean>;
  retry: () => void;
  delay?: (failures: number) => number;
}) {
  const loaded = new Set<string>();
  const loading = new Set<string>();
  /** Per root: how many fetches failed in a row, and the timer to the next try (the root waits until it fires). */
  const failures = new Map<string, number>();
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  let generation = 0;
  let stopped = false;
  const forget = (id: string) => {
    failures.delete(id);
    clearTimeout(waiting.get(id));
    waiting.delete(id);
  };
  function failed(id: string) {
    const count = (failures.get(id) ?? 0) + 1;
    failures.set(id, count);
    if (stopped) return;
    waiting.set(
      id,
      setTimeout(() => {
        waiting.delete(id);
        retry();
      }, delay(count)),
    );
  }
  return {
    sync(wanted: readonly string[]) {
      const current = new Set(wanted);
      for (const id of loaded) if (!current.has(id)) loaded.delete(id);
      for (const id of failures.keys()) if (!current.has(id)) forget(id);
      for (const id of current) {
        if (loaded.has(id) || loading.has(id) || waiting.has(id)) continue;
        loading.add(id);
        const mine = generation;
        void load(id)
          .catch(() => false)
          .then((ok) => {
            if (mine !== generation) return;
            loading.delete(id);
            if (ok) {
              loaded.add(id);
              forget(id);
            } else failed(id);
          });
      }
    },
    reset() {
      generation += 1;
      loaded.clear();
      loading.clear();
      for (const id of failures.keys()) forget(id);
    },
    stop() {
      stopped = true;
      for (const id of failures.keys()) forget(id);
    },
  };
}
