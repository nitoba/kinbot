// What Usage and limits says (issue #290), in the person's language: the one sentence a plan gets, when "until Saturday at 11 PM"
// is, how much room is left, and money in the currency they count in. Pure: the forecast is `shared/plan-forecast.mts`, and
// the components only draw these words.
import { fmt, getLocale, t } from "../i18n.ts";
import type { Forecast } from "../../../../shared/plan-forecast.mts";
import { fromUsd, type Currency, type Rate } from "../../../../shared/plan-usage.mts";
import { clock } from "./home.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/**
 * "today at 11:00 PM", "tomorrow morning", "Saturday at 11:00 PM". `round` is for a moment that is a forecast: it is said to
 * the hour, and tomorrow to the part of the day, because a forecast that says 11:37 is claiming more than it knows.
 */
export function whenText(at: number, now: number, round = false): string {
  const moment = round ? Math.round(at / HOUR) * HOUR : at;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = clock(moment, zone);
  const apart = Math.round((startOfDay(moment) - startOfDay(now)) / DAY);
  if (apart <= 0) return t("plan.when.today", { time });
  if (apart === 1) {
    if (!round) return t("plan.when.tomorrow", { time });
    const hour = new Date(moment).getHours();
    return t(
      hour < 6
        ? "plan.when.tomorrow.dawn"
        : hour < 12
          ? "plan.when.tomorrow.morning"
          : hour < 18
            ? "plan.when.tomorrow.afternoon"
            : "plan.when.tomorrow.night",
    );
  }
  // A week or more away a weekday alone would name the wrong one.
  if (apart >= 7) return t("plan.when.date", { date: fmt.date(moment, "monthDay"), time });
  return t("plan.when.day", {
    day: new Intl.DateTimeFormat(getLocale(), { weekday: "long" }).format(moment),
    time,
  });
}

/** How much room is left past renewal: "1 day", "5 hours", "more than a week"; null when it is less than an hour or unknown. */
export function slackText(ms: number | null): string | null {
  if (ms === null || ms < HOUR) return null;
  if (ms >= 7 * DAY) return t("plan.slack.week");
  if (ms >= DAY) return t("plan.slack.days", { count: Math.floor(ms / DAY) });
  return t("plan.slack.hours", { count: Math.floor(ms / HOUR) });
}

/** How a plan reads: `limit` is used up, `near` is past the warning, `quiet` has too little to say, `ok` is the rest. */
export type PlanTone = "ok" | "near" | "limit" | "quiet";

export type PlanSays = { headline: string; detail: string | null; tone: PlanTone };

/** The sentence for a plan, and the line under it. `renews` is "Renews Sunday at 9:00 AM", worded where the date is known. */
export function planSays(forecast: Forecast, input: { name: string; now: number; renews: string | null }): PlanSays {
  const { name, now, renews } = input;
  switch (forecast.state) {
    case "at-limit":
      return {
        headline:
          forecast.returnsAt === null
            ? t("plan.says.atLimitUnknown", { name })
            : t("plan.says.atLimit", { name, when: whenText(forecast.returnsAt, now) }),
        detail: null,
        tone: "limit",
      };
    case "little-data":
      return { headline: t("plan.says.little"), detail: t("plan.detail.little"), tone: "quiet" };
    case "near":
      return {
        headline:
          forecast.endsAt === null
            ? t("plan.says.nearLasts")
            : t("plan.says.near", { when: whenText(forecast.endsAt, now, true) }),
        detail: renews,
        tone: "near",
      };
    case "ends":
      return {
        headline: t("plan.says.ends", { name, when: whenText(forecast.endsAt, now, true) }),
        detail: renews,
        tone: "ok",
      };
    case "lasts": {
      const slack = slackText(forecast.slackMs);
      return {
        headline: t("plan.says.lasts", { name }),
        detail: [renews, slack && t("plan.detail.slack", { slack })].filter(Boolean).join(" ") || null,
        tone: "ok",
      };
    }
  }
}

/** The single letter of each weekday of a week (`2026-12-07`…), in the page's language: S T Q Q S S D, or M T W T F S S. */
export function weekdayLetters(days: readonly string[]): string[] {
  const format = new Intl.DateTimeFormat(getLocale(), { weekday: "narrow", timeZone: "UTC" });
  return days.map((day) => format.format(new Date(`${day}T12:00:00Z`)));
}

/** A number of dollars written in `currency`: the same money at the quote, so reais are only ever approximate. */
export function moneyIn(usd: number, currency: Currency, rate: Rate): string {
  const value = fromUsd(usd, currency, rate);
  // An approximation says no cents: R$ 1.164, not R$ 1.163,87. Below ten, the cents are what is left to say.
  return fmt.money(value, currency, value >= 10 ? { maximumFractionDigits: 0 } : undefined);
}

/** An amount as it was typed, written in its own currency, without cents when it has none (`R$ 550`, `$49.90`). */
export function amountText(amount: number, currency: Currency): string {
  return fmt.money(
    amount,
    currency,
    Number.isInteger(amount) ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : undefined,
  );
}

/** `2,1` and `2.1`, one decimal, and none when it is a whole number. */
export const ratioText = (ratio: number): string =>
  fmt.number(ratio, { maximumFractionDigits: 1, minimumFractionDigits: 0 });
