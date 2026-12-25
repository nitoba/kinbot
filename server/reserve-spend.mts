// What an account paid by use cost this month (#423): the usage ledger's turns on it, those that ended since it last looked, and what the
// answers going now have used, step by step (reserve-meter.mts). Of a turn two of them know, the higher count holds. A turn with no
// known price makes the sum unknown, and an unknown sum holds the reserve back: the limit is never a guess.
import { monthKey, priceTokens, type PriceBook, type Rate, type Tokens } from "../shared/spend.mts";
import type { UsageEntry } from "./bot-usage.mts";
import type { Metered } from "./reserve-meter.mts";
import type { PaidUse } from "./reserve.mts";
import { liveRunFromProjection, type LiveProjection, type LiveTurn } from "./spend-live.mts";

/** An answer stops this close to the limit, and before a step that would cross it. */
const MARGIN = 0.97;
/** Claude's helpers inside an answer are said only when it ends (`otherUsage`), so what they use isn't seen before: more is left. */
const MARGIN_UNSEEN = 0.85;
export const atLimit = (used: PaidUse, limit: number, driver?: string) =>
  used.usd + (used.next ?? 0) >= limit * (driver === "claudeAgent" ? MARGIN_UNSEEN : MARGIN);
/** The same before an answer begins: its first step costs as the last one there was. Without it, an answer stopped just under the limit would go on at once. */
export const roomFor = (used: PaidUse, limit: number, driver?: string) =>
  !atLimit({ ...used, next: (used.next ?? 0) + (used.step ?? 0) }, limit, driver);

/** The turns of a conversation that haven't finished, with what each used so far. */
export const reserveLiveTurns = (projection: LiveProjection | null): LiveTurn[] =>
  (projection?.runs ?? []).flatMap((run) => liveRunFromProjection(projection, String(run?.id ?? ""))?.turns ?? []);

export function paidUseOf({
  entries,
  running,
  metered = [],
  prices,
  price,
  instanceId,
  model,
  today,
}: {
  entries: readonly UsageEntry[];
  /** The conversations answering on the account now: turns that ended (the ledger may not have them yet) and those going. */
  running: readonly { finished: readonly UsageEntry[]; live: readonly LiveTurn[] }[];
  metered?: readonly Metered[];
  prices: PriceBook;
  /** What `model` cost when the owner accepted the limit, for when T3 has no price for it any more. */
  price?: Rate;
  instanceId: string;
  model: string;
  today: string;
}): PaidUse {
  const rate = (name: string) => prices[name] ?? (name === model ? price : undefined);
  const turns = new Map<string, number>();
  let unpriced = false;
  /** One more step of each answer going now, by turn: together they may cross the limit when none would alone. */
  const next = new Map<string, number>();
  let step = 0;
  const cost = (name: string, tokens: Tokens): number => {
    if (tokens.input + tokens.cached + tokens.cacheWrite + tokens.output === 0) return 0;
    const usd = priceTokens(tokens, rate(name));
    if (usd === null) unpriced = true;
    return usd ?? 0;
  };
  /** The cost of tokens not told by kind yet: what was read anew may be a cache write, which can cost more. */
  const atMost = (name: string, tokens: Tokens): number => {
    const known = cost(name, tokens);
    const written = rate(name)?.cacheWrite ?? 0;
    return known + (tokens.input * Math.max(0, written - (rate(name)?.input ?? 0))) / 1e6;
  };
  const add = (key: string, usd: number) => turns.set(key, Math.max(turns.get(key) ?? 0, usd));
  const oneMore = (key: string, usd: number) => next.set(key, Math.max(next.get(key) ?? 0, usd));
  const thisMonth = (day: string) => monthKey(day) === monthKey(today);
  for (const entry of [...entries, ...running.flatMap((run) => run.finished)]) {
    // An entry from before accounts were written down counts when it is this model's.
    if (!thisMonth(entry.day) || (entry.instance ? entry.instance !== instanceId : entry.model !== model)) continue;
    add(entry.key, cost(entry.model, entry));
  }
  for (const turn of running.flatMap((run) => run.live)) {
    add(turn.key, atMost(turn.model, turn.tokens));
    oneMore(turn.key, atMost(turn.model, turn.tokens));
  }
  for (const turn of metered) {
    if (!thisMonth(turn.day)) continue;
    add(turn.key, turn.exact ? cost(turn.model, turn.tokens) : atMost(turn.model, turn.tokens));
    const last = atMost(turn.model, turn.last);
    if (turn.running) oneMore(turn.key, last);
    if (last) step = last; // in the order they came
  }
  let usd = 0;
  for (const one of turns.values()) usd += one;
  const more = [...next.values()].reduce((sum, one) => sum + one, 0);
  return { usd, unpriced, ...(more ? { next: more } : {}), ...(step ? { step } : {}) };
}
