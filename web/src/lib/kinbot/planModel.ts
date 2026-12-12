// What Settings › Usage and limits draws (issue #290), decided in one pure place: from what T3 reports for each provider
// (`QuotaRow`) and what the gateway read out of its ledger (`PlanUsageView`), the plans with their sentence, the providers
// paid by use, the "your plan already paid for itself" band (only with enough data), this month in money, and who used most.
// The components draw this and decide nothing.
import {
  daysOfData,
  forecastPlan,
  savingsOf,
  sharesOf,
  todayIndex,
  weekHeights,
  type Forecast,
  type PlanWindow,
  type Savings,
  type Share,
} from "../../../../shared/plan-forecast.mts";
import {
  currencyOf,
  makerOfProvider,
  toUsd,
  type Currency,
  type Money,
  type PlanUsageView,
} from "../../../../shared/plan-usage.mts";
import { getLocale } from "../i18n.ts";
import type { QuotaRow } from "./quota";
import { planSays, type PlanSays } from "./planWords";

export type PlanItem =
  | {
      kind: "plan";
      id: string;
      name: string;
      driver: string;
      /** How much of the lead window is used, 0 to 100. */
      percent: number;
      forecast: Forecast;
      says: PlanSays;
      /** The week's use, Monday to Sunday: heights 0 to 1, and which day is today. */
      bars: { heights: number[]; today: number; days: string[] };
    }
  | { kind: "no-data"; id: string; name: string; driver: string; lastPercent: number | null };

export type ApiItem = {
  id: string;
  name: string;
  driver: string;
  /** This month's priced use, in dollars; null when nothing has a price. */
  spentUsd: number | null;
  limit: Money | null;
  limitUsd: number | null;
  /** How much of the limit is used, whole percent; null with no limit or no known cost. */
  percent: number | null;
};

export type PaidBand = Savings & { month: string; plans: number; priceMoney: Money };
export type MonthRow = { spentUsd: number; priceUsd: number; percent: number };

export type PlanModel = {
  plans: PlanItem[];
  api: ApiItem[];
  paid: (Savings & { plans: number }) | null;
  month: MonthRow | null;
  shares: Share[];
  sharesBy: "usd" | "tokens";
  /** The money the page counts in outside "% of the plan": reais or dollars. */
  currency: Currency;
};

export function buildPlanModel(input: {
  rows: readonly QuotaRow[];
  view: PlanUsageView;
  now: number;
  /** "Renews Sunday at 9:00 AM" for a moment. */
  renewal: (iso: string | null) => string;
}): PlanModel {
  const { rows, view, now, renewal } = input;
  const { settings, rate, facts } = view;
  const locale = getLocale();
  const plans: PlanItem[] = [];
  const api: ApiItem[] = [];

  for (const row of rows) {
    const maker = makerOfProvider(row.kind, row.name);
    const makerFacts = facts.makers[maker];
    if (row.noData && !row.lastKnown) {
      // A provider that has never reported a plan is paid by use: what it cost this month, and the limit the person set.
      const unknown = makerFacts.monthUsd === 0 && makerFacts.monthUnpricedTokens > 0;
      const limit = settings.apiLimits[row.id] ?? null;
      const limitUsd = limit ? toUsd(limit, rate) : null;
      const spentUsd = unknown ? null : makerFacts.monthUsd;
      api.push({
        id: row.id,
        name: row.name,
        driver: row.kind,
        spentUsd,
        limit,
        limitUsd,
        percent: limitUsd && spentUsd !== null ? Math.round((spentUsd / limitUsd) * 100) : null,
      });
      continue;
    }
    if (row.noData) {
      plans.push({
        kind: "no-data",
        id: row.id,
        name: row.name,
        driver: row.kind,
        lastPercent: row.lastKnown?.percent ?? null,
      });
      continue;
    }
    const windows: PlanWindow[] = row.rings.map((ring) => ({
      id: ring.id,
      label: ring.label,
      percent: ring.percent,
      resetsAt: ring.resetsAt,
      lengthMs: ring.lengthMs ?? null,
    }));
    const forecast = forecastPlan(windows, now, settings.warnAt)!;
    const renewsAt = "renewsAt" in forecast ? forecast.renewsAt : null;
    const says = planSays(forecast, {
      name: row.name,
      now,
      renews: renewsAt === null ? null : renewal(new Date(renewsAt).toISOString()),
    });
    plans.push({
      kind: "plan",
      id: row.id,
      name: row.name,
      driver: row.kind,
      percent: forecast.percent,
      forecast,
      says,
      bars: {
        heights: weekHeights(makerFacts.week),
        today: todayIndex(facts.weekDays, facts.today),
        days: facts.weekDays,
      },
    });
  }

  // The plans that have a price: what they cost, and what their makers' use would have cost at API prices this month.
  const priced = rows.filter((row) => !row.noData && settings.plans[row.id]);
  const priceUsd = priced.reduce((sum, row) => sum + toUsd(settings.plans[row.id]!, rate), 0);
  const makers = new Set(priced.map((row) => makerOfProvider(row.kind, row.name)));
  const apiUsd = [...makers].reduce((sum, maker) => sum + facts.makers[maker].monthUsd, 0);
  const days = daysOfData(facts.since, facts.today);
  const saved = savingsOf({ apiUsd, priceUsd, days });
  const { shares, by } = sharesOf(facts.bots);
  return {
    plans,
    api,
    paid: saved ? { ...saved, plans: priced.length } : null,
    month:
      settings.unit !== "percent" && priceUsd > 0 && apiUsd > 0
        ? { spentUsd: apiUsd, priceUsd, percent: Math.round((apiUsd / priceUsd) * 100) }
        : null,
    shares,
    sharesBy: by,
    currency: currencyOf(settings.unit, locale),
  };
}
