// What "Usage and limits" keeps and reads (issue #290): the person's choices (the unit limits are counted in, when to warn,
// when to pause, what each plan costs), the exchange rate that turns dollars into reais, and the facts the gateway reads
// out of its usage ledger. Server and web import it, so no place validates a choice or converts money on its own.
//
// Money is stored in the currency the person typed it in, and every limit stays a number of dollars in the gateway
// (spend caps are in USD, #56). Reais are only ever an approximation: the rate is a day's quote, never promised.

export type Unit = "percent" | "brl" | "usd";
export const UNITS: readonly Unit[] = ["percent", "brl", "usd"];
export type Currency = "BRL" | "USD";
export type Money = { amount: number; currency: Currency };

/** The choices Settings › Usage and limits keeps. */
export type PlanSettings = {
  /** How a limit is counted and shown: as a share of the plan, in reais, or in dollars. */
  unit: Unit;
  /** A limit warns at this share of itself (50 to 95), and a plan reads "near the limit" from it. */
  warnAt: number;
  /** A limit pauses its bot or routine at this share of itself (60 to 100). 100 is the limit itself, as before. */
  pauseAt: number;
  /** What each plan costs a month, by provider id. */
  plans: Record<string, Money>;
  /** A monthly limit for a provider that is paid by use (an API key), by provider id. A line here: it stops nothing. */
  apiLimits: Record<string, Money>;
};

export const DEFAULT_PLAN_SETTINGS: PlanSettings = {
  unit: "percent",
  warnAt: 80,
  pauseAt: 100,
  plans: {},
  apiLimits: {},
};

export const WARN_CHOICES: readonly number[] = [70, 80, 90];
export const PAUSE_CHOICES: readonly number[] = [90, 95, 100];
const MAX_MONEY = 10_000_000;
const MAX_ENTRIES = 24;
const ID = /^[\w.:-]{1,80}$/;

/** The share of a limit, 0 to 1, at which it warns and at which it pauses. What the cap state machine is given. */
export const thresholdsOf = (settings: Pick<PlanSettings, "warnAt" | "pauseAt">) => ({
  warn: settings.warnAt / 100,
  pause: settings.pauseAt / 100,
});

const isMoney = (value: unknown): value is Money => {
  if (!value || typeof value !== "object") return false;
  const { amount, currency } = value as Record<string, unknown>;
  return (
    typeof amount === "number" &&
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= MAX_MONEY &&
    (currency === "BRL" || currency === "USD")
  );
};

const cleanMoney = (value: Money): Money => ({
  amount: Math.round(value.amount * 100) / 100,
  currency: value.currency,
});

/** A map of provider id to money; `null` for an id removes it. Anything else is an error. */
function moneyMap(patch: unknown, current: Record<string, Money>, what: string): Record<string, Money> | string {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return `${what} must be an object.`;
  const next = { ...current };
  for (const [id, value] of Object.entries(patch)) {
    if (!ID.test(id)) return `${what} has a provider id that isn't valid.`;
    if (value === null) delete next[id];
    else if (isMoney(value)) next[id] = cleanMoney(value);
    else return `${what}: an amount is a number above zero, in BRL or USD.`;
  }
  return Object.keys(next).length > MAX_ENTRIES ? `${what} holds too many providers.` : next;
}

/** `current` with the fields of `patch` that are present, or what is wrong with it. Unknown fields are ignored. */
export function applyPlanPatch(current: PlanSettings, patch: unknown): PlanSettings | { error: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { error: "Send an object." };
  const body = patch as Record<string, unknown>;
  const next = { ...current };
  if ("unit" in body) {
    if (!UNITS.includes(body.unit as Unit)) return { error: "unit must be percent, brl or usd." };
    next.unit = body.unit as Unit;
  }
  for (const [field, min, max] of [
    ["warnAt", 50, 95],
    ["pauseAt", 60, 100],
  ] as const) {
    if (!(field in body)) continue;
    const value = body[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      return { error: `${field} must be a whole number from ${min} to ${max}.` };
    next[field] = value;
  }
  if (next.warnAt >= next.pauseAt) return { error: "The warning has to come before the pause." };
  for (const field of ["plans", "apiLimits"] as const) {
    if (!(field in body)) continue;
    const map = moneyMap(body[field], current[field], field);
    if (typeof map === "string") return { error: map };
    next[field] = map;
  }
  return next;
}

/** What a saved file holds, read leniently: anything wrong falls back to the default, so a bad file never blocks the page. */
export function readPlanSettings(raw: unknown): PlanSettings {
  const base = { ...DEFAULT_PLAN_SETTINGS, plans: {}, apiLimits: {} };
  if (!raw || typeof raw !== "object") return base;
  const { plans, apiLimits, ...scalars } = raw as Record<string, unknown>;
  // One field at a time, so a warning of 5% costs the page that one choice and not the unit beside it.
  let settings: PlanSettings = base;
  for (const field of ["unit", "warnAt", "pauseAt"] as const) {
    if (!(field in scalars)) continue;
    const next = applyPlanPatch(settings, { [field]: scalars[field] });
    if (!("error" in next)) settings = next;
  }
  for (const [field, value] of [
    ["plans", plans],
    ["apiLimits", apiLimits],
  ] as const) {
    const map = value && typeof value === "object" ? moneyMap(value, {}, field) : null;
    if (map && typeof map !== "string") settings[field] = map;
  }
  return settings;
}

// ---- Money ----

/** A day's quote of one dollar in reais. `source`: `live` was read today, `saved` is the last one read, `default` was never read. */
export type Rate = { usdBrl: number; at: string; source: "live" | "saved" | "default" };
/** Used until a quote has been read, so a number in reais is never missing, only approximate. */
export const DEFAULT_RATE: Rate = { usdBrl: 5.5, at: "2026-12-01T00:00:00.000Z", source: "default" };

export const toUsd = (money: Money, rate: Rate): number =>
  money.currency === "USD" ? money.amount : money.amount / rate.usdBrl;
export const fromUsd = (usd: number, currency: Currency, rate: Rate): number =>
  currency === "USD" ? usd : usd * rate.usdBrl;

/** The currency a unit counts in. "Percent of the plan" still needs one for the amounts around it: the person's language decides. */
export const currencyOf = (unit: Unit, locale: string): Currency =>
  unit === "brl" ? "BRL" : unit === "usd" ? "USD" : locale === "pt-BR" ? "BRL" : "USD";

// ---- What the gateway reads out of its ledger ----

/** Whose model a turn ran on. The ledger keeps model names, not providers, and a model's name says its maker. */
export type Maker = "claude" | "openai" | "gemini" | "other";

export function makerOfModel(model: string): Maker {
  const name = model.toLowerCase();
  if (/claude|opus|sonnet|haiku/.test(name)) return "claude";
  if (/gpt|codex|chatgpt|(^|[-_/ ])o\d(\b|[-_])/.test(name)) return "openai";
  if (/gemini/.test(name)) return "gemini";
  return "other";
}

/** The maker a provider's driver or name stands for (`claudeAgent`, `codex`, "Gemini CLI"), or `other`. */
export function makerOfProvider(kind: string, name = ""): Maker {
  const text = `${kind} ${name}`.toLowerCase();
  if (text.includes("claude")) return "claude";
  if (/codex|openai|chatgpt/.test(text)) return "openai";
  if (text.includes("gemini")) return "gemini";
  return "other";
}

export type MakerFacts = {
  /** This calendar month's use, priced where T3 states a price (API-equivalent dollars). */
  monthUsd: number;
  monthTokens: number;
  monthUnpricedTokens: number;
  /** Tokens on each day of this week, Monday to Sunday. Days after today are 0. */
  week: number[];
};

export type BotFacts = { bot: string; tokens: number; usd: number; unpricedTokens: number };

/** What `GET /api/plan-usage` carries about use. Counts only, like the ledger it comes from. */
export type PlanFacts = {
  today: string;
  zone: string;
  /** The first day the ledger has anything for, or null when it is empty. */
  since: string | null;
  /** Monday to Sunday of the week `today` is in. */
  weekDays: string[];
  makers: Record<Maker, MakerFacts>;
  /** This week's use by bot, most first. */
  bots: BotFacts[];
};

export type PlanUsageView = { settings: PlanSettings; rate: Rate; facts: PlanFacts };
