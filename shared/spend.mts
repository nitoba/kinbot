// What a bot's work cost, as one model (issue #55). The gateway's ledger records tokens per turn; this file turns
// them into spend: per bot, per chat and per routine run, in tokens and estimated USD, over a time window. Server and
// web import it, so no place prices a turn on its own.
//
// Prices are never invented. A model has a price only when T3 states one (see `priceBookFromT3`); every other model
// is "cost unknown", and its tokens are counted but never turned into dollars.

import type { CapState } from "./spend-cap.mts";

/** The four kinds of tokens a turn is charged for. `input` is the uncached part; cache reads and writes are apart. */
export type Tokens = { input: number; cached: number; cacheWrite: number; output: number };

/** What a turn belongs to. A ledger entry carries only the ids that apply (`task` and `run` for a routine run). */
export type SpendEntry = {
  bot: string;
  day: string;
  model: string;
  tokens: Tokens;
  thread?: string;
  task?: string;
  run?: string;
};

/** The thing spend is asked about: a whole bot, one of its chats, or one run of a routine. */
export type SpendScope =
  | { kind: "bot"; bot: string }
  | { kind: "chat"; bot: string; thread: string }
  | { kind: "routine-run"; task: string; run: string };

export const scopeKey = (scope: SpendScope): string =>
  scope.kind === "bot"
    ? `bot:${scope.bot}`
    : scope.kind === "chat"
      ? `chat:${scope.bot}:${scope.thread}`
      : `run:${scope.task}:${scope.run}`;

export const inScope = (entry: SpendEntry, scope: SpendScope): boolean =>
  scope.kind === "bot"
    ? entry.bot === scope.bot
    : scope.kind === "chat"
      ? entry.bot === scope.bot && entry.thread === scope.thread
      : entry.task === scope.task && entry.run === scope.run;

// ---- Time windows ----

/** Today, the last 7 calendar days (today included), and the calendar month so far. Days are `YYYY-MM-DD` in the person's zone. */
export type SpendWindow = "today" | "week" | "month";
export const SPEND_WINDOWS: readonly SpendWindow[] = ["today", "week", "month"];

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `day` moved by `by` calendar days. */
export function shiftDay(day: string, by: number): string {
  const [, y, m, d] = DAY.exec(day) ?? [];
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + by));
  return date.toISOString().slice(0, 10);
}

/** The first day of a window that ends `today`. Every window ends today. */
export function windowSince(window: SpendWindow, today: string): string {
  return window === "today" ? today : window === "week" ? shiftDay(today, -6) : `${today.slice(0, 7)}-01`;
}

export const inWindow = (day: string, window: SpendWindow, today: string): boolean =>
  day >= windowSince(window, today) && day <= today;

/** The month a bot's cap counts: `2026-12`. */
export const monthKey = (day: string): string => day.slice(0, 7);

// ---- What the gateway answers (GET /api/spend) ----

export type CapView = {
  key: string;
  limitUsd: number;
  /** The month (`2026-12`) for a bot, the run id for a routine. */
  period: string;
  state: CapState;
  /** What the cap's period has cost in priced dollars. */
  spentUsd: number;
  /** Tokens of the period that have no price: the cap cannot count them. */
  unpricedTokens: number;
  /**
   * A routine's cap only: whether its provider reports usage while a run goes (`reported`: the cap can stop the run that
   * passes it) or only when a turn ends (`none`: it applies from the next run). Absent until a run has been looked at.
   */
  live?: "reported" | "none";
  /** When the person saw this period's 80% warning, so Needs you stops listing it. */
  warnSeenAt?: string;
};

export type SpendView = {
  today: string;
  zone: string;
  /** How many models have a price from T3. 0 means every cost is unknown. */
  pricedModels: number;
  bots: Record<string, Record<SpendWindow, Spend>>;
  /** Per chat, the last 30 days. */
  chats: Record<string, { bot: string; spend: Spend }>;
  /** Per routine, the spend of each of its latest runs. */
  runs: Record<string, Record<string, Spend>>;
  caps: Record<string, CapView>;
  stallMinutes: number;
  /** How money is shown and typed (Settings › Usage and limits, #290). Absent from a gateway older than that: dollars. */
  display?: SpendDisplay;
};

/**
 * The unit the person counts limits in and the quote that turns dollars into reais. `planUsd` is what their plans cost a
 * month, in dollars at that quote (null while no plan has a price): what "% of the plan" is a share of.
 */
export type SpendDisplay = { unit: "percent" | "brl" | "usd"; usdBrl: number; planUsd: number | null };

// ---- Prices ----

/** USD per million tokens. A cache rate T3 does not state is absent, and a turn that used that kind is unpriced. */
export type Rate = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
/** Model name → rate. Plain data, so it travels as JSON. */
export type PriceBook = Record<string, Rate>;
export const EMPTY_PRICES: PriceBook = {};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * The prices T3 states, from two places it already holds:
 *
 * 1. `usagePriceOverrides` in T3's server settings (`server.getConfig().settings`): the person's own price per model,
 *    `{ inputCostPerMillionTokens, outputCostPerMillionTokens, cacheReadCostPerMillionTokens?, cacheWriteCostPerMillionTokens? }`,
 *    with `usageModelAliases` mapping other names onto them. Settings › Usage in T3 Code edits them.
 * 2. The buckets of `server.getUsageSummary`, which T3 priced itself: each carries a `model`, its token totals and, when
 *    T3 split the cost, `categoryCostUsd { input, cacheRead, cacheWrite, output }`. A category's rate is that cost over
 *    that category's tokens, so it is T3's own number, never a table kept here. A bucket T3 did not split gives no rate.
 *
 * An override wins over a bucket for the same model.
 */
export function priceBookFromT3(input: { overrides?: unknown; aliases?: unknown; buckets?: unknown }): PriceBook {
  const book: PriceBook = {};
  for (const bucket of Array.isArray(input.buckets) ? input.buckets : []) {
    const b = record(bucket);
    const cost = record(b?.categoryCostUsd);
    const totals = record(b?.totals);
    if (!b || !cost || !totals || typeof b.model !== "string" || !b.model) continue;
    const per = (usd: unknown, tokens: unknown): number | null =>
      finite(usd) && finite(tokens) && tokens > 0 ? (usd / tokens) * 1e6 : null;
    // T3 could not price some of this bucket's records, so its split cost covers fewer tokens than it counts: a rate from
    // it would be lower than the real one and a cap would under-count. Better no price than a low one.
    if (typeof b.unpricedRecords === "number" && b.unpricedRecords > 0) continue;
    const rate = per(cost.input, totals.uncachedInputTokens);
    const output = per(cost.output, totals.outputTokens);
    // Input and output are the two rates every priced turn needs; without both the bucket says nothing.
    if (rate === null || output === null) continue;
    const cacheRead = per(cost.cacheRead, totals.cachedInputTokens);
    const cacheWrite = per(cost.cacheWrite, totals.cacheCreationTokens);
    book[b.model] = {
      input: rate,
      output,
      ...(cacheRead === null ? {} : { cacheRead }),
      ...(cacheWrite === null ? {} : { cacheWrite }),
    };
  }
  const overrides = record(input.overrides) ?? {};
  for (const [model, value] of Object.entries(overrides)) {
    const price = record(value);
    if (!price || !finite(price.inputCostPerMillionTokens) || !finite(price.outputCostPerMillionTokens)) continue;
    book[model] = {
      input: price.inputCostPerMillionTokens,
      output: price.outputCostPerMillionTokens,
      ...(finite(price.cacheReadCostPerMillionTokens) ? { cacheRead: price.cacheReadCostPerMillionTokens } : {}),
      ...(finite(price.cacheWriteCostPerMillionTokens) ? { cacheWrite: price.cacheWriteCostPerMillionTokens } : {}),
    };
  }
  for (const [alias, target] of Object.entries(record(input.aliases) ?? {})) {
    if (typeof target === "string" && !book[alias] && book[target]) book[alias] = book[target]!;
  }
  return book;
}

/** USD for a turn's tokens at a model's rate, or null when the model has no price or a kind it used has none. */
export function priceTokens(tokens: Tokens, rate: Rate | undefined): number | null {
  if (!rate) return null;
  if (tokens.cached > 0 && rate.cacheRead === undefined) return null;
  if (tokens.cacheWrite > 0 && rate.cacheWrite === undefined) return null;
  const usd =
    tokens.input * rate.input +
    tokens.output * rate.output +
    tokens.cached * (rate.cacheRead ?? 0) +
    tokens.cacheWrite * (rate.cacheWrite ?? 0);
  return usd / 1e6;
}

export const tokenTotal = (tokens: Tokens): number => tokens.input + tokens.cached + tokens.cacheWrite + tokens.output;

// ---- Spend ----

/**
 * What a set of turns cost. `usd` is the sum of the turns that have a price; `unpricedTokens` is what could not be
 * priced. Both are kept, never merged into a guess: "cost unknown" means `pricedTokens === 0` and `tokens > 0`.
 */
export type Spend = { tokens: number; usd: number; pricedTokens: number; unpricedTokens: number; turns: number };
export const NO_SPEND: Spend = { tokens: 0, usd: 0, pricedTokens: 0, unpricedTokens: 0, turns: 0 };

export type CostState = "none" | "known" | "partial" | "unknown";
/** `none`: nothing spent yet. `known`: all of it priced. `partial`: some tokens have no price. `unknown`: none has. */
export function costState(spend: Spend): CostState {
  if (spend.tokens === 0) return "none";
  if (spend.unpricedTokens === 0) return "known";
  return spend.pricedTokens === 0 ? "unknown" : "partial";
}

export function spendOf(entries: Iterable<Pick<SpendEntry, "model" | "tokens">>, prices: PriceBook): Spend {
  const total = { ...NO_SPEND };
  for (const entry of entries) {
    const tokens = tokenTotal(entry.tokens);
    const usd = priceTokens(entry.tokens, prices[entry.model]);
    total.tokens += tokens;
    total.turns += 1;
    if (usd === null) total.unpricedTokens += tokens;
    else {
      total.usd += usd;
      total.pricedTokens += tokens;
    }
  }
  return total;
}

/** A bot's spend in each window ending `today`. One pass over its entries. */
export function windowSpend(
  entries: readonly SpendEntry[],
  prices: PriceBook,
  today: string,
): Record<SpendWindow, Spend> {
  return {
    today: spendOf(
      entries.filter((entry) => inWindow(entry.day, "today", today)),
      prices,
    ),
    week: spendOf(
      entries.filter((entry) => inWindow(entry.day, "week", today)),
      prices,
    ),
    month: spendOf(
      entries.filter((entry) => inWindow(entry.day, "month", today)),
      prices,
    ),
  };
}

/** Spend per run of one routine, newest data last. Only entries that carry a run id. */
export function spendByRun(entries: readonly SpendEntry[], prices: PriceBook, task: string): Record<string, Spend> {
  const runs = new Map<string, SpendEntry[]>();
  for (const entry of entries) {
    if (entry.task !== task || !entry.run) continue;
    const list = runs.get(entry.run) ?? [];
    list.push(entry);
    runs.set(entry.run, list);
  }
  return Object.fromEntries([...runs].map(([run, list]) => [run, spendOf(list, prices)]));
}
