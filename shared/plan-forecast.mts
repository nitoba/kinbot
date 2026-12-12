// "Will my plan last?" (issue #290), as numbers: from what T3 reports for a plan's windows (how much is used, when it renews)
// and how long the window has been running, the pace so far and the moment the plan would run out at that pace. The
// words, and the colours, are the app's; this file only decides which of five situations a plan is in. Pure.
//
// The pace is the window's own: used so far over time so far. It is the real recent use, with nothing assumed. A plan that
// has been used for less than two days (or a third of a short window) has no pace worth trusting, and says so.
import type { BotFacts } from "./plan-usage.mts";

/** `lengthMs` is the window's length when the caller already knows it (from T3's own words for it); absent, it is read from `id` and `label`. */
export type PlanWindow = {
  id: string;
  label: string;
  percent: number;
  resetsAt: string | null;
  lengthMs?: number | null;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A window's length, from what T3 calls it. The 5-hour session and the weekly window are the two there are; others are unknown. */
export function windowLength(window: Pick<PlanWindow, "id" | "label">): number | null {
  const text = `${window.label} ${window.id}`.toLowerCase();
  if (/week|7[- ]?day/.test(text)) return 7 * DAY;
  if (/session|5h|5[- ]?hour|five/.test(text)) return 5 * HOUR;
  const hours = /(\d+)[- ]?(?:h\b|hour)/.exec(text);
  return hours ? Number(hours[1]) * HOUR : null;
}

/**
 * Where a plan stands:
 *
 * - `at-limit`: a window is used up; it gives the moment it gives the plan back.
 * - `little-data`: too early in the window to know the pace.
 * - `near`: past the warning line; `endsAt` is when it would run out, null when it would last until renewal.
 * - `ends`: at this pace the plan runs out `endsAt`, before it renews.
 * - `lasts`: at this pace it lasts until it renews, with `slackMs` to spare (null when nothing has been used).
 */
export type Forecast =
  | { state: "at-limit"; percent: number; returnsAt: number | null }
  | { state: "little-data"; percent: number; usedMs: number }
  | { state: "near"; percent: number; endsAt: number | null; renewsAt: number | null }
  | { state: "ends"; percent: number; endsAt: number; renewsAt: number }
  | { state: "lasts"; percent: number; renewsAt: number; slackMs: number | null };

/** A window is used up from here: T3 rounds, and 99.6 reads as a full meter. */
export const FULL_PERCENT = 99.5;
/** The shortest stretch a pace is read from: two days, or a third of a window that is shorter than that. */
const lengthOf = (window: PlanWindow) => (window.lengthMs !== undefined ? window.lengthMs : windowLength(window));
export const minUsed = (lengthMs: number) => Math.min(2 * DAY, lengthMs / 3);

const at = (iso: string | null): number | null => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

export function forecastPlan(windows: readonly PlanWindow[], now: number, warnAt: number): Forecast | null {
  if (windows.length === 0) return null;
  const full = windows.filter((window) => window.percent >= FULL_PERCENT);
  if (full.length) {
    // The plan is back when the last of the used-up windows is.
    const times = full.map((window) => at(window.resetsAt));
    const returnsAt = times.every((time) => time !== null) ? Math.max(...(times as number[])) : null;
    return { state: "at-limit", percent: 100, returnsAt };
  }
  // The longest window decides: a 5-hour session that is half used says little about a week.
  const lead = windows.toSorted((a, b) => (lengthOf(b) ?? 0) - (lengthOf(a) ?? 0) || b.percent - a.percent)[0]!;
  const percent = Math.round(lead.percent);
  const renewsAt = at(lead.resetsAt);
  const length = lengthOf(lead);
  if (renewsAt === null || length === null) {
    return percent >= warnAt
      ? { state: "near", percent, endsAt: null, renewsAt }
      : { state: "little-data", percent, usedMs: 0 };
  }
  const usedMs = Math.min(length, Math.max(0, now - (renewsAt - length)));
  if (usedMs < minUsed(length)) {
    return percent >= warnAt
      ? { state: "near", percent, endsAt: null, renewsAt }
      : { state: "little-data", percent, usedMs };
  }
  const pace = lead.percent / usedMs; // percent per millisecond
  const endsAt = pace > 0 ? now + (100 - lead.percent) / pace : null;
  if (percent >= warnAt)
    return { state: "near", percent, endsAt: endsAt !== null && endsAt < renewsAt ? endsAt : null, renewsAt };
  if (endsAt !== null && endsAt < renewsAt) return { state: "ends", percent, endsAt, renewsAt };
  return { state: "lasts", percent, renewsAt, slackMs: endsAt === null ? null : endsAt - renewsAt };
}

// ---- The week's bars ----

/** Heights, 0 to 1, of a week's tokens (Monday to Sunday). The tallest day is 1; a day with nothing is 0. */
export function weekHeights(week: readonly number[]): number[] {
  const top = Math.max(0, ...week);
  return week.map((tokens) => (top > 0 ? tokens / top : 0));
}

/** Position of `today` in `weekDays`, or -1. */
export const todayIndex = (weekDays: readonly string[], today: string) => weekDays.indexOf(today);

// ---- Who used most ----

export type Share = { bot: string; percent: number; fraction: number };

/**
 * Each bot's share of the week. In dollars when every bot that did anything has a price (so a bot on a cheap model doesn't
 * outweigh one on an expensive one); in tokens when any has none, since prices are never guessed. The top bot is `fraction` 1,
 * so the bars read against the leader and the percentages against the total.
 */
export function sharesOf(bots: readonly BotFacts[]): { shares: Share[]; by: "usd" | "tokens" } {
  const active = bots.filter((bot) => bot.tokens > 0);
  const priced = active.length > 0 && active.every((bot) => bot.unpricedTokens === 0 && bot.usd > 0);
  const value = (bot: BotFacts) => (priced ? bot.usd : bot.tokens);
  const total = active.reduce((sum, bot) => sum + value(bot), 0);
  const top = Math.max(0, ...active.map(value));
  const shares = active
    .toSorted((a, b) => value(b) - value(a))
    .map((bot) => ({
      bot: bot.bot,
      percent: total > 0 ? Math.round((value(bot) / total) * 100) : 0,
      fraction: top > 0 ? value(bot) / top : 0,
    }));
  return { shares, by: priced ? "usd" : "tokens" };
}

// ---- "Your plan already paid for itself" ----

/** The band needs a week of ledger and a price for the plan: before that a month's worth is a guess. */
export const SAVINGS_MIN_DAYS = 7;

export type Savings = { apiUsd: number; priceUsd: number; ratio: number };

/** Whole days from `since` to `today`, both included (YYYY-MM-DD). 0 for an empty ledger. */
export function daysOfData(since: string | null, today: string): number {
  if (!since) return 0;
  const apart = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / DAY;
  return Number.isFinite(apart) && apart >= 0 ? Math.floor(apart) + 1 : 0;
}

/**
 * The band, or null when it must stay hidden: less than a week of data, no price for the plan, nothing priced, or a plan
 * that has not (yet) cost less than what was used. A plan that hasn't paid for itself is not told it has.
 */
export function savingsOf(input: { apiUsd: number; priceUsd: number; days: number }): Savings | null {
  const { apiUsd, priceUsd, days } = input;
  if (days < SAVINGS_MIN_DAYS || !(priceUsd > 0) || !(apiUsd > 0)) return null;
  const ratio = apiUsd / priceUsd;
  return ratio >= 1 ? { apiUsd, priceUsd, ratio } : null;
}
