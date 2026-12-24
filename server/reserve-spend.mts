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
export const atLimit = (used: PaidUse, limit: number) => used.usd + (used.next ?? 0) >= limit * MARGIN;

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
  let next = 0;
  const cost = (name: string, tokens: Tokens): number => {
    if (tokens.input + tokens.cached + tokens.cacheWrite + tokens.output === 0) return 0;
    const usd = priceTokens(tokens, rate(name));
    if (usd === null) unpriced = true;
    return usd ?? 0;
  };
  const add = (key: string, name: string, tokens: Tokens) =>
    turns.set(key, Math.max(turns.get(key) ?? 0, cost(name, tokens)));
  const thisMonth = (day: string) => monthKey(day) === monthKey(today);
  for (const entry of [...entries, ...running.flatMap((run) => run.finished)]) {
    // An entry from before accounts were written down counts when it is this model's.
    if (!thisMonth(entry.day) || (entry.instance ? entry.instance !== instanceId : entry.model !== model)) continue;
    add(entry.key, entry.model, entry);
  }
  for (const turn of running.flatMap((run) => run.live)) {
    add(turn.key, turn.model, turn.tokens);
    next = Math.max(next, cost(turn.model, turn.tokens));
  }
  for (const turn of metered) {
    if (!thisMonth(turn.day)) continue;
    add(turn.key, turn.model, turn.tokens);
    if (turn.running) next = Math.max(next, cost(turn.model, turn.last));
  }
  let usd = 0;
  for (const one of turns.values()) usd += one;
  return { usd, unpriced, ...(next ? { next } : {}) };
}
