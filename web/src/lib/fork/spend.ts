// fork: the app's reading of spend and caps (issues #55 and #56): words for a cost, the standing of a cap, and which bots
// the budget has paused. Everything here is pure; `spendStore.ts` fetches the data and the components draw it.
import { capKey, capPercent, pauseReason, type CapState } from "../../../../shared/spend-cap.mts";
import { costState, type CapView, type Spend, type SpendView } from "../../../../shared/spend.mts";
import { formatTokens } from "../usageApi.ts";

export type { CapView, Spend, SpendView };

/** `$0.42`, `$12.30`, `$1,204`, and `<$0.01` for something real but tiny. */
export function formatUsd(usd: number): string {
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
  const tokens = `${formatTokens(spend.tokens)} tokens`;
  switch (costState(spend)) {
    case "none":
      return { money: "$0.00", tokens: "0 tokens", detail: null };
    case "known":
      return { money: formatUsd(spend.usd), tokens, detail: null };
    case "partial":
      return {
        money: `${formatUsd(spend.usd)}+`,
        tokens,
        detail: `${formatTokens(spend.unpricedTokens)} tokens cost unknown`,
      };
    case "unknown":
      return { money: "Cost unknown", tokens, detail: null };
  }
}

/** One line: "$1.20 · 340k tokens", or "340k tokens · cost unknown". */
export function spendLine(spend: Spend): string {
  const text = spendText(spend);
  if (text.money === "Cost unknown") return `${text.tokens} · cost unknown`;
  return `${text.money} · ${text.tokens}${text.detail ? ` · ${text.detail}` : ""}`;
}

export const botCapKey = (slug: string) => capKey({ kind: "bot", bot: slug });
export const routineCapKey = (task: string) => capKey({ kind: "routine", task });

/**
 * A limit in dollars over usage that has no price counts nothing: "$0 of $20" is then not good news, it is a cap that
 * isn't working. True when the period has tokens, none of them priced.
 */
export const capNotCounting = (cap: CapView): boolean => cap.spentUsd === 0 && cap.unpricedTokens > 0;

/** The cap's standing in words, for its row. */
export function capStanding(cap: CapView): { percent: number; tone: "ok" | "warn" | "paused"; text: string } {
  const percent = capPercent(cap.spentUsd, cap.limitUsd);
  // Some of the period has no price, so the spend is at least what is shown: the plus a mixed cost carries everywhere else.
  const atLeast = cap.unpricedTokens > 0 && cap.spentUsd > 0 ? "+" : "";
  const of = `${formatUsd(cap.spentUsd)}${atLeast} of ${formatUsd(cap.limitUsd)}`;
  const { state } = cap;
  if (state.phase === "ok" && capNotCounting(cap))
    return { percent, tone: "warn", text: `Not counting: this usage has no price · ${of}` };
  if (state.phase === "paused") return { percent, tone: "paused", text: `${pauseReason(state.cause)} · ${of}` };
  if (state.phase === "continued") return { percent, tone: "warn", text: `Continuing past the limit · ${of}` };
  if (state.phase === "warned") return { percent, tone: "warn", text: `${percent}% used · ${of}` };
  return { percent, tone: "ok", text: `${of} · ${percent}%` };
}

export type PausedCap = CapView & { state: Extract<CapState, { phase: "paused" }> };

/**
 * What a bot's status line says while its cap holds it ("Paused by budget"), in place of "Asleep" or "Ready when you are";
 * null when it isn't paused. Amber, like the card that explains it.
 */
export function pausedLine(cap: CapView | null | undefined): { text: string; tone: "waiting" } | null {
  return isCapPaused(cap) ? { text: pauseReason(cap.state.cause), tone: "waiting" } : null;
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
  const clean = text.trim().replace(/^\$/, "").replace(/,/g, "");
  if (clean === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return undefined;
  const value = Number(clean);
  return value > 0 && value <= 1_000_000 ? value : undefined;
}

export const MIN_STALL = 1;
