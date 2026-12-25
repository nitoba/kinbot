// The All chats page's data (delivery 5; "05 · All chats" in docs/design). Every bot's chats in one list: the main
// conversation and the tagged chats, never a routine, side chat, drawing or subagent (`botChats` decides that, like the
// bot's own list). This file only filters, sorts, groups and plans bulk actions; it reads no store and calls no RPC.
import { spokenText } from "./voiceNote.ts";
import { botChats, chatActivity, type ChatPreviews, type ChatRow, type ChatThread } from "./chats.ts";
import { titleMatches, type ChatHit } from "./chatSearch.ts";
import { parseChatRefs } from "./chatRefs.ts";
import { parseRedo } from "./redo.ts";
import { fromPerson } from "../../../../shared/turn.mts";
import { roomMessage } from "../../../../server/room-preamble.mts";
import type { KeyLike } from "./needsYou.ts";
import { hasOpenOverlay } from "./overlayExit.ts";
import type { QuietPass } from "./chatStatus.ts";
import type { Bot, ThreadShell } from "../types.ts";
import { t, getLocale } from "../i18n.ts";

export type ChatState = "running" | "approval" | "question" | "failed" | "plan";
export type ChatShell = ChatThread &
  Partial<
    Pick<
      ThreadShell,
      | "status"
      | "activityRunStatus"
      | "pendingRuntimeRequest"
      | "lastVisitedAt"
      | "latestRunCompletedAt"
      | "latestRunId"
      | "lastErrorClass"
    >
  >;

export type AllChatRow = ChatRow & {
  slug: string;
  botName: string;
  /** What the chat is doing for you right now. Null when nothing is going on. */
  state: ChatState | null;
  unread: boolean;
  createdAt: string | null;
};

const WORKING = ["pending", "preparing", "queued", "starting", "running"];

function stateOf(thread: ChatShell | undefined): ChatState | null {
  if (!thread) return null;
  if (thread.pendingRuntimeRequest) {
    const kind = thread.pendingRuntimeRequest.kind;
    return !kind || kind === "user_input" || kind === "auth_refresh" ? "question" : "approval";
  }
  const status = thread.activityRunStatus ?? thread.status ?? "idle";
  if (WORKING.includes(status) || status === "waiting") return "running";
  if (status === "plan-wait") return "plan"; // (#423) its message waits for the AI plan
  if (status === "plan-ask") return "question";
  return status === "failed" ? "failed" : null;
}

function unreadOf(thread: ChatShell | undefined, quiet?: QuietPass) {
  if (!thread || quiet?.(thread as ThreadShell)) return false; // a routine's quiet pass is not news
  const last = thread.latestVisibleMessage;
  const completed = thread.latestRunCompletedAt;
  const at = completed === undefined ? (last?.role === "assistant" ? last.updatedAt : null) : completed;
  return !!at && (!thread.lastVisitedAt || at > thread.lastVisitedAt);
}

/** Every chat of every bot, archived ones included; `filters` choose what shows. */
/** A redo shows as its note in a list, never as the block the bot reads (#64). */
const redoWords = (text: string) => {
  const { redo, note } = parseRedo(text);
  return redo ? note.trim() || t("words.markedNotRight") : text;
};

export function allChatRows(
  bots: readonly Bot[],
  threads: Record<string, ChatShell>,
  previews: ChatPreviews = {},
  quiet?: QuietPass,
): AllChatRow[] {
  return bots.flatMap((bot) => {
    const { main, open, archived } = botChats(bot, threads, previews);
    return [...(main ? [main] : []), ...open, ...archived].map((row) => {
      const thread = threads[row.threadId];
      return {
        ...row,
        slug: bot.slug,
        botName: bot.name,
        state: stateOf(thread),
        unread: unreadOf(thread, quiet),
        createdAt: thread?.createdAt ?? null,
      };
    });
  });
}

export type StateFilter = "open" | "archived" | "all";
export type PeriodFilter = "any" | "today" | "week" | "month";
export type SortKey = "recent" | "title";
export type Filters = { bots: string[]; state: StateFilter; period: PeriodFilter; sort: SortKey };

export const DEFAULT_FILTERS: Filters = { bots: [], state: "open", period: "any", sort: "recent" };
export const STATE_OPTIONS: { id: StateFilter; label: string }[] = [
  {
    id: "open",
    get label() {
      return t("words.openFilter");
    },
  },
  {
    id: "archived",
    get label() {
      return t("words.archived");
    },
  },
  {
    id: "all",
    get label() {
      return t("words.all");
    },
  },
];
export const PERIOD_OPTIONS: { id: PeriodFilter; label: string }[] = [
  {
    id: "any",
    get label() {
      return t("allChats.anyTime");
    },
  },
  {
    id: "today",
    get label() {
      return t("words.today");
    },
  },
  {
    id: "week",
    get label() {
      return t("words.thisWeek");
    },
  },
  {
    id: "month",
    get label() {
      return t("allChats.thisMonth");
    },
  },
];
export const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  {
    id: "recent",
    get label() {
      return t("allChats.lastActivity");
    },
  },
  {
    id: "title",
    get label() {
      return t("words.title");
    },
  },
];

const DAY = 86_400_000;
const startOfDay = (now: number) => {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

export function isFiltered(filters: Filters) {
  return (
    filters.bots.length > 0 ||
    filters.state !== DEFAULT_FILTERS.state ||
    filters.period !== DEFAULT_FILTERS.period ||
    filters.sort !== DEFAULT_FILTERS.sort
  );
}

/** The rows the filters keep, in the order the sort gives. */
export function applyFilters(rows: readonly AllChatRow[], filters: Filters, now: number): AllChatRow[] {
  const today = startOfDay(now);
  const since = { any: -Infinity, today, week: today - 6 * DAY, month: today - 29 * DAY }[filters.period];
  const kept = rows.filter(
    (row) =>
      (filters.bots.length === 0 || filters.bots.includes(row.slug)) &&
      (filters.state === "all" || (filters.state === "archived") === row.archived) &&
      Date.parse(row.at) >= since,
  );
  return filters.sort === "title"
    ? kept.toSorted((a, b) => a.title.localeCompare(b.title) || b.at.localeCompare(a.at))
    : kept.toSorted((a, b) => b.at.localeCompare(a.at) || a.threadId.localeCompare(b.threadId));
}

export type RowGroup = { id: string; label: string; rows: AllChatRow[] };

function monthLabel(at: string, now: number) {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(getLocale(), sameYear ? { month: "long" } : { month: "long", year: "numeric" });
}

/**
 * Today, Yesterday, This week, Earlier for open chats; one group per month when only archived ones show; a single
 * list when sorted by title. The input order is kept inside a group, so a caller can freeze it.
 */
export function groupRows(rows: readonly AllChatRow[], filters: Filters, now: number): RowGroup[] {
  if (filters.sort === "title") return rows.length ? [{ id: "title", label: t("allChats.aToZ"), rows: [...rows] }] : [];
  const today = startOfDay(now);
  const groups: RowGroup[] = [];
  const put = (id: string, label: string, row: AllChatRow) => {
    const group = groups.find((candidate) => candidate.id === id);
    if (group) group.rows.push(row);
    else groups.push({ id, label, rows: [row] });
  };
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (filters.state === "archived")
      put(`archived-${row.at.slice(0, 7)}`, t("allChats.archivedMonth", { month: monthLabel(row.at, now) }), row);
    else if (at >= today) put("today", t("words.today"), row);
    else if (at >= today - DAY) put("yesterday", t("words.yesterday"), row);
    else if (at >= today - 6 * DAY) put("week", t("words.thisWeek"), row);
    else put("earlier", t("words.earlier"), row);
  }
  return groups;
}

/** The titles and message hits that match, as one row per chat with what to show under its title. */
export type SearchRow = { row: AllChatRow; count: number; titleMatch: boolean; snippets: string[]; messageId?: string };

/** Rows whose title matches, or that T3 found text in. Order follows `rows` (the sort the caller chose). */
export function searchRows(rows: readonly AllChatRow[], query: string, hits: readonly ChatHit[]): SearchRow[] {
  const byThread = new Map(hits.map((hit) => [hit.threadId, hit]));
  return rows.flatMap((row) => {
    const hit = byThread.get(row.threadId);
    const titleMatch = titleMatches(row.title, query);
    if (!hit && !titleMatch) return [];
    return [
      {
        row,
        count: hit?.count ?? 0,
        titleMatch,
        snippets: hit?.matches.map((match) => match.snippet) ?? [],
        messageId: hit?.matches.find((match) => match.messageId)?.messageId,
      },
    ];
  });
}

export type Cursor = "next" | "previous";

/** The id the arrow keys land on: the first or last row when nothing is there yet, else the neighbour (staying at the ends). */
export function stepCursor(order: readonly string[], current: string | null, direction: Cursor) {
  if (!order.length) return null;
  const at = current ? order.indexOf(current) : -1;
  if (at < 0) return direction === "next" ? order[0]! : order.at(-1)!;
  return order[Math.max(0, Math.min(order.length - 1, at + (direction === "next" ? 1 : -1)))]!;
}

/** Shift-click: every id between two rows in the order shown. */
export function rangeBetween(order: readonly string[], from: string, to: string) {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

export type BulkPlan = {
  archive: AllChatRow[];
  reopen: AllChatRow[];
  remove: AllChatRow[];
  pin: AllChatRow[];
  /** Pin turns into Unpin when everything it would touch is pinned already. */
  unpin: boolean;
  read: AllChatRow[];
};

/**
 * What each bulk action does to a selection. A bot's main conversation is never archived, pinned or deleted from here
 * (its own menu offers none of those), so it is left out of them. Deleting is only for archived chats.
 */
export function bulkPlan(selected: readonly AllChatRow[]): BulkPlan {
  const chats = selected.filter((row) => !row.main);
  const open = chats.filter((row) => !row.archived);
  return {
    archive: open,
    reopen: chats.filter((row) => row.archived),
    remove: chats.filter((row) => row.archived),
    pin: open,
    unpin: open.length > 0 && open.every((row) => row.pinned),
    read: selected.filter((row) => row.unread),
  };
}

export type BulkResult = { done: string[]; failed: { threadId: string; message: string }[] };

/** Runs `action` for each id, a few at a time. One failing id never stops the others. */
export async function runBulk(
  ids: readonly string[],
  action: (threadId: string) => Promise<unknown>,
  pool = 3,
): Promise<BulkResult> {
  const result: BulkResult = { done: [], failed: [] };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(pool, ids.length) }, async () => {
      while (next < ids.length) {
        const threadId = ids[next++]!;
        try {
          await action(threadId);
          result.done.push(threadId);
        } catch (error) {
          result.failed.push({ threadId, message: error instanceof Error ? error.message : t("words.failed") });
        }
      }
    }),
  );
  return result;
}

const chats = (count: number) => t("allChats.chats", { count });

const BULK_ACTION: Record<string, string> = { "mark as read": "read" };

/** The toast after a bulk action: what happened and how many didn't. */
export function bulkSummary(verb: { past: string; base: string }, asked: number, result: BulkResult) {
  const ok = result.done.length;
  const action = BULK_ACTION[verb.base] ?? verb.base;
  if (!result.failed.length) return t("allChats.bulk.done", { action, count: ok });
  if (!ok) return t("allChats.bulk.failed", { action, count: asked });
  return t("allChats.bulk.partial", { action, ok, count: asked, failed: result.failed.length });
}

/** The page's subtitle: how many chats there are, or how many results a search found. */
export function subtitle(
  rows: readonly AllChatRow[],
  search: { query: string; results: number; chats: number; archived: boolean; capped?: boolean } | null,
) {
  if (search) {
    const results = t("allChats.results", { count: search.results, chats: chats(search.chats) });
    // T3 stops at its message limit: the counts shown stay exact, and the subtitle says there may be more.
    return t("allChats.searched", {
      results,
      archived: search.archived ? "yes" : "no",
      capped: search.capped ? "yes" : "no",
    });
  }
  const open = rows.filter((row) => !row.archived).length;
  const bots = new Set(rows.map((row) => row.slug)).size;
  const archived = rows.length - open;
  return (
    t("allChats.across", { chats: chats(open), bots }) +
    (archived ? t("allChats.archivedCount", { count: archived }) : "")
  );
}

/**
 * The layout to keep on screen while the pointer is over the list: the groups and rows as they were, each row read
 * again from `fresh` (a new reply updates its text, not its place). A row that is gone leaves; a new one waits.
 */
export function freezeLayout(frozen: readonly RowGroup[], fresh: readonly AllChatRow[]): RowGroup[] {
  const byId = new Map(fresh.map((row) => [row.threadId, row]));
  return frozen
    .map((group) => ({ ...group, rows: group.rows.flatMap((row) => byId.get(row.threadId) ?? []) }))
    .filter((group) => group.rows.length > 0);
}

/** The date cell: "now", the time today, "Yesterday", the weekday this week, else the date. */
export function rowTime(at: string, now: number) {
  const then = new Date(at);
  const today = startOfDay(now);
  const when = then.getTime();
  if (now - when < 45_000) return t("words.now");
  if (when >= today) return then.toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" });
  if (when >= today - DAY) return t("words.yesterday");
  if (when >= today - 6 * DAY) return then.toLocaleDateString(getLocale(), { weekday: "short" });
  const sameYear = then.getFullYear() === new Date(now).getFullYear();
  return then.toLocaleDateString(
    getLocale(),
    sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
  );
}

export type ListKey = "search" | "next" | "previous" | "open" | "preview" | "select" | "escape";

/**
 * What a key does on the page, or null when it isn't the page's: typing and any open menu or dialog keep their keys, and
 * a focused button keeps Enter and Space (a chat's own row button, `data-row`, is not one: Enter there opens it).
 */
export function listKey(
  event: KeyLike & { target?: object | null },
  root: Pick<ParentNode, "querySelectorAll">,
): ListKey | null {
  if (hasOpenOverlay(root) || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return null;
  const target = event.target as
    | { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null }
    | null
    | undefined;
  const tag = target?.tagName?.toUpperCase();
  if ((tag && ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) || target?.isContentEditable) return null;
  const onButton = !!tag && ["BUTTON", "A", "SUMMARY"].includes(tag) && target?.getAttribute?.("data-row") == null;
  switch (event.key) {
    case "/":
      return "search";
    case "ArrowDown":
    case "j":
      return "next";
    case "ArrowUp":
    case "k":
      return "previous";
    case "Enter":
      return onButton ? null : "open";
    case " ":
      return onButton ? null : "preview";
    case "x":
      return "select";
    case "Escape":
      return "escape";
    default:
      return null;
  }
}

/** `fromKey`: the access key of the owner's program that sent it to a room, when the person didn't. */
export type PreviewMessage = { id: string; role: "user" | "assistant"; text: string; fromKey?: string };

/**
 * The last `limit` messages of a thread for the preview, oldest first, and how many there are in all. `room`: a room
 * member's thread, whose user messages are the room's framed prompts: they show the person's words.
 */
export function previewMessages(
  items: Readonly<Record<string, { id: string; type: string; ordinal: number; text?: unknown }>>,
  limit = 6,
  room = false,
) {
  const messages = Object.values(items)
    .flatMap((item): (PreviewMessage & { ordinal: number })[] => {
      if ((item.type !== "user_message" && item.type !== "assistant_message") || typeof item.text !== "string")
        return [];
      const role = item.type === "user_message" ? "user" : "assistant";
      const framed = room && role === "user" ? roomMessage(item.text) : null;
      const said = framed ? framed.words : item.text;
      if (!said.trim()) return [];
      // The @conversation blocks show as chips, never as text.
      return [
        {
          id: item.id,
          role,
          text: spokenText(
            role === "user" && fromPerson(item) ? redoWords(parseChatRefs(said).text) : parseChatRefs(said).text,
          )
            .trim()
            .slice(0, 600),
          ordinal: item.ordinal,
          ...(framed?.fromKey ? { fromKey: framed.fromKey } : {}),
        },
      ];
    })
    .toSorted((a, b) => a.ordinal - b.ordinal);
  return {
    total: messages.length,
    messages: messages.slice(-limit).map(({ ordinal: _ordinal, ...message }): PreviewMessage => message),
  };
}

export type ChatResult = {
  threadId: string;
  projectId: string;
  title: string;
  /** A chat of the page (a main or tagged chat), as opposed to any other thread a bot has. */
  chat: boolean;
  archived: boolean;
  at: string | null;
  /** How many messages matched. Zero when only the title did. */
  count: number;
  titleMatch: boolean;
  snippets: string[];
  messageId?: string;
};

type AnyThread = { id: string; projectId: string; title: string; archivedAt: string | null } & Parameters<
  typeof chatActivity
>[0];

/**
 * The chats ⌘K lists for a query: those whose title matches (first, newest first), then the chats T3 found text in, in
 * T3's order. A thread that isn't one of the page's chats (a routine, a side chat) still shows when T3 found text in it,
 * as it did before, but it never matches by title.
 */
export function chatResults(
  rows: readonly AllChatRow[],
  threads: Readonly<Record<string, AnyThread>>,
  hits: readonly ChatHit[],
  query: string,
): ChatResult[] {
  const byThread = new Map(rows.map((row) => [row.threadId, row]));
  const results = new Map<string, ChatResult>();
  for (const row of rows.toSorted((a, b) => b.at.localeCompare(a.at))) {
    if (titleMatches(row.title, query)) {
      results.set(row.threadId, {
        threadId: row.threadId,
        projectId: threads[row.threadId]?.projectId ?? "",
        title: row.title,
        chat: true,
        archived: row.archived,
        at: row.at,
        count: 0,
        titleMatch: true,
        snippets: [],
      });
    }
  }
  for (const hit of hits) {
    const row = byThread.get(hit.threadId);
    const thread = threads[hit.threadId];
    const known = results.get(hit.threadId);
    const result: ChatResult = known ?? {
      threadId: hit.threadId,
      projectId: hit.projectId,
      title: row?.title ?? thread?.title ?? t("words.conversation"),
      chat: !!row,
      archived: row?.archived ?? !!thread?.archivedAt,
      at: row?.at ?? (thread ? chatActivity(thread) : null),
      count: 0,
      titleMatch: false,
      snippets: [],
    };
    result.count = hit.count;
    result.snippets = hit.matches.map((match) => match.snippet);
    result.messageId = hit.matches.find((match) => match.messageId)?.messageId;
    results.set(hit.threadId, result);
  }
  // Chats first, then hits in other threads of a bot's project (routines, side chats), which ⌘K groups apart.
  const all = [...results.values()];
  return [...all.filter((result) => result.chat), ...all.filter((result) => !result.chat)];
}
