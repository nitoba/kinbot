// fork: how full a chat's context window is (issue #65), read the way T3 Code's own meter reads it.
//
// Which number is "how full the window is"? Not what the chat has cost so far (`totalProcessedTokens`, or the sum of
// every turn's tokens): each turn re-sends the whole conversation, so the sum counts the same messages again and again
// and passes the window long before the chat is full. The number is the context the provider held at its LAST turn:
// `providerTurns[].tokenUsage.usedTokens` of the newest turn (T3's running snapshot while a turn works, its final one
// after), against that snapshot's `maxTokens`, the model's window as T3 reports it. T3's own web app does the same
// (`deriveLatestContextWindowSnapshot`). Two fallbacks, in T3's order: the provider thread's `contextUsage` when no turn
// carries usage, and a compaction item's `afterTokenCount` when it is newer than every usage (right after a summary the
// next turn has not reported yet, and the meter should already show the drop).
//
// A model whose window T3 doesn't know has no `maxTokens`: the reading is tokens only, never a guessed percentage.
import { fromPerson } from "../../../../shared/fork-turn.mts";
import type { TurnItem } from "../types.ts";

/** What one reading of T3's usage says: tokens held, the window (null when unknown) and when T3 wrote it. */
export type UsageSnapshot = { used: number; max: number | null; at: string };
/** The two places a snapshot lives in T3's projection, kept as the latest of each. */
export type UsageFacts = { turn: UsageSnapshot | null; thread: UsageSnapshot | null };

export const NO_FACTS: UsageFacts = { turn: null, thread: null };

export type Band = "calm" | "warm" | "hot";
export type ContextReading =
  /** A new chat: nothing has been answered yet. */
  | { kind: "none" }
  /** A turn finished and T3 reported no usage for it. */
  | { kind: "unreadable" }
  /** Tokens held, but the model's window is unknown: no percentage. */
  | { kind: "tokens"; used: number }
  | { kind: "ok"; used: number; max: number; pct: number; band: Band };

/** Neutral under 60 %, amber from 60 to 80, red above 80: on the rounded number the person reads. */
export const AMBER_AT = 60;
export const RED_AFTER = 80;
/** A dismissed strip comes back at this much. */
export const STRIP_AGAIN_AT = 90;

export const bandOf = (pct: number): Band => (pct > RED_AFTER ? "hot" : pct >= AMBER_AT ? "warm" : "calm");

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const time = (value: string) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
};

/** One T3 usage object (`usedTokens`, `maxTokens`) as a snapshot, or null when it holds no token count. */
export function snapshotOf(raw: unknown, at: unknown): UsageSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as Record<string, unknown>;
  const used = count(usage.usedTokens);
  if (used === null) return null;
  const max = count(usage.maxTokens);
  return { used, max: max !== null && max > 0 ? max : null, at: text(usage.updatedAt) ?? text(at) ?? "" };
}

const newer = (a: UsageSnapshot | null, b: UsageSnapshot | null) => (!a || (b && time(b.at) >= time(a.at)) ? b : a);

/** The usage a thread projection carries: the newest turn's snapshot and the newest provider thread's. */
export function factsFromProjection(projection: unknown): UsageFacts {
  const p = (projection ?? {}) as { providerTurns?: unknown; providerThreads?: unknown };
  let turn: UsageSnapshot | null = null;
  let thread: UsageSnapshot | null = null;
  if (Array.isArray(p.providerTurns))
    for (const row of p.providerTurns as Record<string, unknown>[])
      turn = newer(turn, snapshotOf(row?.tokenUsage, row?.updatedAt));
  if (Array.isArray(p.providerThreads))
    for (const row of p.providerThreads as Record<string, unknown>[])
      thread = newer(thread, snapshotOf(row?.contextUsage, row?.updatedAt));
  return { turn, thread };
}

/** A stream event, folded in: `provider-turn.updated` and `provider-thread.updated` are the only ones that carry usage. */
export function factsWithEvent(prev: UsageFacts | undefined, event: { type?: unknown; payload?: unknown }): UsageFacts {
  const base = prev ?? NO_FACTS;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.type === "provider-turn.updated") {
    const turn = newer(base.turn, snapshotOf(payload.tokenUsage, payload.updatedAt));
    return turn === base.turn ? base : { ...base, turn };
  }
  if (event.type === "provider-thread.updated") {
    const thread = newer(base.thread, snapshotOf(payload.contextUsage, payload.updatedAt));
    return thread === base.thread ? base : { ...base, thread };
  }
  return base;
}

const cachedSnapshot = (value: unknown): UsageSnapshot | null => {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const used = count(v.used);
  const max = count(v.max);
  return used === null ? null : { used, max: max !== null && max > 0 ? max : null, at: text(v.at) ?? "" };
};

/** A cached or streamed value is only trusted in the shape this file writes. */
export function parseFacts(raw: unknown): UsageFacts {
  const r = (raw ?? {}) as Record<string, unknown>;
  return { turn: cachedSnapshot(r.turn), thread: cachedSnapshot(r.thread) };
}

type ItemLike = Pick<TurnItem, "type"> & Record<string, any>;
type RunLike = { id: string; status: string; userMessageId?: string };

/** The `/compact` T3 runs as its own turn: a user message that says only that. */
export const isCompactMessage = (item: { type?: unknown; text?: unknown; attachments?: unknown }) =>
  item.type === "user_message" &&
  typeof item.text === "string" &&
  item.text.trim().toLowerCase() === "/compact" &&
  !(Array.isArray(item.attachments) && item.attachments.length > 0);

/**
 * T3's own idle compaction: the server posts `/compact` as an agent when a chat sat idle (T3's `idleCompaction` setting).
 * Nobody asked for it on screen, so it draws only its divider.
 */
export const isIdleCompaction = (item: Record<string, unknown>) =>
  isCompactMessage(item) &&
  item.createdBy === "agent" &&
  item.creationSource === "server" &&
  !item.senderThreadId &&
  !item.scheduledTaskId;

const DONE = new Set(["completed", "failed", "interrupted", "cancelled"]);

/** The reading for one chat: its usage facts, its turn items (a compaction can be newer) and its runs. */
export function readContext(
  facts: UsageFacts | undefined,
  items: readonly ItemLike[],
  runs: readonly RunLike[],
): ContextReading {
  const usage = facts?.turn ?? facts?.thread ?? null;
  // The window is the model's, whichever snapshot carries it: a turn may report tokens without it.
  const windowSize = usage?.max ?? facts?.turn?.max ?? facts?.thread?.max ?? null;
  let compaction: { used: number; at: string } | null = null;
  for (const item of items) {
    if (item.type !== "compaction" || item.status !== "completed") continue;
    const used = count(item.afterTokenCount);
    if (used === null) continue;
    const at = text(item.completedAt) ?? text(item.updatedAt) ?? text(item.startedAt) ?? "";
    if (!compaction || time(at) >= time(compaction.at)) compaction = { used, at };
  }
  let used: number | null = null;
  let max: number | null = null;
  if (compaction && (!usage || time(compaction.at) > time(usage.at))) {
    used = compaction.used;
    max = windowSize;
  } else if (usage) {
    used = usage.used;
    max = windowSize;
  }
  if (used === null) {
    const answered = runs.some((run) => DONE.has(run.status) && run.status !== "cancelled");
    return answered ? { kind: "unreadable" } : { kind: "none" };
  }
  if (max === null || max <= 0) return { kind: "tokens", used };
  const pct = Math.min(100, Math.round((used / max) * 100));
  return { kind: "ok", used, max, pct, band: bandOf(pct) };
}

/**
 * What summarizing is doing in this chat, from the `/compact` turn T3 ran for it. `automatic`: the person didn't ask for
 * it (T3's idle compaction, another bot, a routine), so a failure is not theirs to retry and says nothing.
 */
export type Summarizing =
  { state: "idle" } | { state: "running"; automatic?: true } | { state: "failed"; runId: string };

export function summarizingOf(items: readonly ItemLike[], runs: readonly RunLike[]): Summarizing {
  let last: ItemLike | null = null;
  let after = false;
  for (const item of items.toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))) {
    if (isCompactMessage(item)) {
      last = item;
      after = false;
    } else if (last && item.type === "user_message") after = true;
  }
  if (!last || typeof last.runId !== "string") return { state: "idle" };
  const automatic = !fromPerson(last);
  const run = runs.find((entry) => entry.id === last!.runId);
  const compaction = items.find((item) => item.type === "compaction" && item.runId === last!.runId);
  if (compaction?.status === "completed") return { state: "idle" };
  if (compaction?.status === "failed")
    return after || automatic ? { state: "idle" } : { state: "failed", runId: last.runId };
  if (!run || run.status === "completed") return { state: "idle" };
  if (DONE.has(run.status)) return after || automatic ? { state: "idle" } : { state: "failed", runId: run.id };
  return automatic ? { state: "running", automatic: true } : { state: "running" };
}

/** What the strip above the composer says, or null when it stays hidden. `dismissedAt` is the percentage at Dismiss. */
export function stripOf(reading: ContextReading, dismissedAt: number | null): "getting-full" | "ninety" | null {
  if (reading.kind !== "ok" || reading.pct <= RED_AFTER) return null;
  if (dismissedAt !== null && !(reading.pct >= STRIP_AGAIN_AT && dismissedAt < STRIP_AGAIN_AT)) return null;
  return reading.pct >= STRIP_AGAIN_AT ? "ninety" : "getting-full";
}

/** 168000 → "168k", 12400 → "12k", 1_250_000 → "1.2M", 840 → "840". */
export function tokensLabel(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(Math.round(tokens));
}

/** The fullest of several chats' readings (a room): the percentage first, then the tokens when no window is known. */
export function fullest<T extends { reading: ContextReading }>(rows: readonly T[]): T | null {
  let best: T | null = null;
  const rank = (row: T) => (row.reading.kind === "ok" ? row.reading.pct : row.reading.kind === "tokens" ? -1 : -2);
  for (const row of rows) if (!best || rank(row) > rank(best)) best = row;
  return best;
}
