// The app's reading of spend and caps (issues #55 and #56): words for a cost, the standing of a cap, and which bots
// the budget has paused. Everything here is pure; `spendStore.ts` fetches the data and the components draw it.
import { capKey, capPercent, type CapState, type PauseCause } from "../../../../shared/spend-cap.mts";
import { costState, type CapView, type Spend, type SpendView } from "../../../../shared/spend.mts";
import { fmt, getLocale, t } from "../i18n.ts";
import { formatTokens } from "../usageApi.ts";

export type { CapView, Spend, SpendView };

/** `US$ 0,42`, without the cents from a thousand up. */
const dollarsPt = (value: number) => fmt.money(value, "USD", value >= 1000 ? { maximumFractionDigits: 0 } : undefined);

/** `$0.42`, `$12.30`, `$1,204`, and `<$0.01` for something real but tiny; `US$ 0,42` in Portuguese. */
export function formatUsd(usd: number): string {
  if (getLocale() === "pt-BR") return usd > 0 && usd < 0.005 ? `<${dollarsPt(0.01)}` : dollarsPt(usd);
  if (usd > 0 && usd < 0.005) return "<$0.01";
  if (usd >= 1000) return `$${Math.round(usd).toLocaleString("en-US")}`;
  return `$${usd.toFixed(2)}`;
}

/** The two lines a spend shows: the money (or the honest lack of it) and the tokens. */
export type SpendText = { money: string; tokens: string; detail: string | null };

/**
 * Money first when T3 priced the model. When it did not, the tokens lead and the line says "cost unknown": no price is
 * guessed. A mix shows the priced part with a plus sign and says the rest is unpriced.
 */
export function spendText(spend: Spend): SpendText {
  const tokens = t("spend.tokens", { n: formatTokens(spend.tokens) });
  switch (costState(spend)) {
    case "none":
      return { money: formatUsd(0), tokens: t("spend.tokens", { n: "0" }), detail: null };
    case "known":
      return { money: formatUsd(spend.usd), tokens, detail: null };
    case "partial":
      return {
        money: `${formatUsd(spend.usd)}+`,
        tokens,
        detail: t("spend.tokensUnknown", { n: formatTokens(spend.unpricedTokens) }),
      };
    case "unknown":
      return { money: t("spend.costUnknown"), tokens, detail: null };
  }
}

/** Whether nothing of a spend has a price. */
export const costUnknown = (spend: Spend) => costState(spend) === "unknown";

/** One line: "$1.20 · 340k tokens", or "340k tokens · cost unknown". */
export function spendLine(spend: Spend): string {
  const text = spendText(spend);
  if (costUnknown(spend)) return `${text.tokens} · ${t("spend.costUnknownLower")}`;
  return `${text.money} · ${text.tokens}${text.detail ? ` · ${text.detail}` : ""}`;
}

export const botCapKey = (slug: string) => capKey({ kind: "bot", bot: slug });
export const routineCapKey = (task: string) => capKey({ kind: "routine", task });

/**
 * A limit in dollars over usage that has no price counts nothing: "$0 of $20" is then not good news, it is a cap that
 * isn't working. True when the period has tokens, none of them priced.
 */
export const capNotCounting = (cap: CapView): boolean => cap.spentUsd === 0 && cap.unpricedTokens > 0;

/** Why a cap stopped work, in the person's language (the push says it in `pauseReason`'s English). */
export function pauseText(cause: PauseCause): string {
  if (cause.kind === "budget") return t("spend.paused.budget");
  return t(cause.why === "stalled" ? "spend.paused.stalled" : "spend.paused.heavy");
}

/** The cap's standing in words, for its row. */
export function capStanding(cap: CapView): { percent: number; tone: "ok" | "warn" | "paused"; text: string } {
  const percent = capPercent(cap.spentUsd, cap.limitUsd);
  // Some of the period has no price, so the spend is at least what is shown: the plus a mixed cost carries everywhere else.
  const atLeast = cap.unpricedTokens > 0 && cap.spentUsd > 0 ? "+" : "";
  const of = t("spend.of", { spent: `${formatUsd(cap.spentUsd)}${atLeast}`, limit: formatUsd(cap.limitUsd) });
  const { state } = cap;
  if (state.phase === "ok" && capNotCounting(cap))
    return { percent, tone: "warn", text: t("spend.notCounting", { of }) };
  if (state.phase === "paused") return { percent, tone: "paused", text: `${pauseText(state.cause)} · ${of}` };
  if (state.phase === "continued") return { percent, tone: "warn", text: t("spend.continuing", { of }) };
  if (state.phase === "warned") return { percent, tone: "warn", text: t("spend.used", { percent, of }) };
  return { percent, tone: "ok", text: `${of} · ${percent}%` };
}

export type PausedCap = CapView & { state: Extract<CapState, { phase: "paused" }> };

/**
 * What a bot's status line says while its cap holds it ("Paused by budget"), in place of "Asleep" or "Ready when you are";
 * null when it isn't paused. Amber, like the card that explains it.
 */
export function pausedLine(cap: CapView | null | undefined): { text: string; tone: "waiting" } | null {
  return isCapPaused(cap) ? { text: pauseText(cap.state.cause), tone: "waiting" } : null;
}
export const isCapPaused = (cap: CapView | null | undefined): cap is PausedCap => cap?.state.phase === "paused";

/** The bots whose own cap has stopped them, with the cap that did. */
export function pausedBots(view: SpendView | null): Map<string, CapView> {
  const paused = new Map<string, CapView>();
  for (const cap of Object.values(view?.caps ?? {})) {
    if (cap.key.startsWith("bot:") && cap.state.phase === "paused") paused.set(cap.key.slice(4), cap);
  }
  return paused;
}

/**
 * One thing in the Needs you list that the budget put there. `paused`: a bot or routine its cap has stopped. `warning`:
 * a cap at 80% of its limit that the person hasn't seen (once per period; "Dismiss" marks it seen).
 */
export type BudgetNeed = {
  key: string;
  kind: "paused" | "warning";
  scope: "bot" | "routine";
  subject: string;
  cap: CapView;
  at: string;
};

export function budgetNeeds(view: SpendView | null): BudgetNeed[] {
  const needs: BudgetNeed[] = [];
  for (const cap of Object.values(view?.caps ?? {})) {
    const { state } = cap;
    const kind = state.phase === "paused" ? "paused" : state.phase === "warned" && !cap.warnSeenAt ? "warning" : null;
    if (!kind || (state.phase !== "paused" && state.phase !== "warned")) continue;
    const scope = cap.key.startsWith("bot:") ? "bot" : "routine";
    needs.push({ key: cap.key, kind, scope, subject: cap.key.slice(scope === "bot" ? 4 : 8), cap, at: state.at });
  }
  // What has stopped work comes before what is only close, then the newest.
  return needs.toSorted(
    (a, b) => Number(b.kind === "paused") - Number(a.kind === "paused") || b.at.localeCompare(a.at),
  );
}

/** What a person types for a limit: dollars, with or without a sign. null is "no limit"; undefined is not a number. */
export function parseLimit(text: string): number | null | undefined {
  const bare = text.trim().replace(/^(?:US)?\$\s*/i, "");
  // "12,50" is twelve and a half, the way it is written in Portuguese; "1,250" is a thousand.
  const clean = /^\d+,\d{1,2}$/.test(bare) ? bare.replace(",", ".") : bare.replace(/,/g, "");
  if (clean === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return undefined;
  const value = Number(clean);
  return value > 0 && value <= 1_000_000 ? value : undefined;
}

export const MIN_STALL = 1;
