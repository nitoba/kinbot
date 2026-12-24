// What an account paid by use cost this month (#423): the usage ledger's turns on it, and what the answers going now have used.
// A turn with no known price makes the sum unknown, and an unknown sum holds the reserve back: the limit is never a guess.
import { monthKey, priceTokens, type PriceBook } from "../shared/spend.mts";
import type { UsageEntry } from "./bot-usage.mts";
import type { PaidUse } from "./reserve.mts";
import { liveRunFromProjection, type LiveProjection, type LiveTurn } from "./spend-live.mts";

/** The turns of a conversation that haven't finished, with what each used so far. */
export const reserveLiveTurns = (projection: LiveProjection | null): LiveTurn[] =>
  (projection?.runs ?? []).flatMap((run) => liveRunFromProjection(projection, String(run?.id ?? ""))?.turns ?? []);

export function paidUseOf({
  entries,
  running,
  prices,
  instanceId,
  model,
  today,
}: {
  entries: readonly UsageEntry[];
  /** The conversations answering on the account now: turns that ended (the ledger may not have them yet) and those going. */
  running: readonly { finished: readonly UsageEntry[]; live: readonly LiveTurn[] }[];
  prices: PriceBook;
  instanceId: string;
  model: string;
  today: string;
}): PaidUse {
  const known = new Set(entries.map((entry) => entry.key));
  const all = [...entries, ...running.flatMap((run) => run.finished).filter((entry) => !known.has(entry.key))];
  let usd = 0;
  let unpriced = false;
  const add = (name: string, tokens: LiveTurn["tokens"]) => {
    if (tokens.input + tokens.cached + tokens.cacheWrite + tokens.output === 0) return;
    const cost = priceTokens(tokens, prices[name]);
    if (cost === null) unpriced = true;
    else usd += cost;
  };
  for (const entry of all) {
    // An entry from before accounts were written down counts when it is this model's.
    if (
      monthKey(entry.day) !== monthKey(today) ||
      (entry.instance ? entry.instance !== instanceId : entry.model !== model)
    )
      continue;
    add(entry.model, entry);
  }
  for (const turn of running.flatMap((run) => run.live)) add(turn.model, turn.tokens);
  return { usd, unpriced };
}
