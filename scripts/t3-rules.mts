// How the installed T3 behaves where a kinder fake hides a mistake (read in its server bundle and tried on it, nightly 0.1.17 of
// 2026-12-17). The fakes of the tests and the fixture share it:
//  - `orchestration.getThreadProjection` answers a window: the newest 75 items, or 1 MB of them, and the requests that still wait. The
//    messages and the runs are the ones those items are of, the runs still going and the newest run with all their messages. An older
//    run or message isn't there, and nothing says so. `orchestration.subscribeThread` opens with the whole conversation unless it is
//    asked for a bounded one.
export const WINDOW_ITEMS = 75;
export const WINDOW_BYTES = 1_048_576;

type Item = { id?: unknown; type?: unknown; status?: unknown; runId?: unknown; messageId?: unknown; ordinal?: unknown };
type Seen = {
  turnItems?: Item[] | null;
  visibleTurnItems?: { item: Item }[] | null;
  messages?: unknown[] | null;
  runs?: { id?: unknown; status?: unknown; userMessageId?: unknown }[] | null;
};

const LIVE = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const ASKS = new Set(["approval_request", "user_input_request"]);
const place = (item: Item) => (typeof item.ordinal === "number" ? item.ordinal : 0);

/** What `getThreadProjection` gives of a conversation. */
export function windowOf<T extends Seen>(whole: T): T {
  const items = (whole.turnItems ?? []).toSorted((a, b) => place(a) - place(b));
  const kept = new Set<Item>();
  let bytes = 0;
  for (const item of items.toReversed()) {
    bytes += JSON.stringify(item).length;
    if (kept.size === WINDOW_ITEMS || (kept.size > 0 && bytes > WINDOW_BYTES)) break;
    kept.add(item);
  }
  if (kept.size === items.length) return whole;
  for (const item of items) if (ASKS.has(String(item.type)) && item.status === "waiting") kept.add(item);
  const messages = new Set([...kept].map((item) => item.messageId));
  const ran = new Set([...kept].map((item) => item.runId));
  const live = new Set((whole.runs ?? []).filter((run) => LIVE.has(String(run.status))).map((run) => run.id));
  const newest = whole.runs?.at(-1);
  const full = new Set(newest ? [...live, newest.id] : live);
  return {
    ...whole,
    turnItems: whole.turnItems!.filter((item) => kept.has(item)),
    ...(whole.visibleTurnItems ? { visibleTurnItems: whole.visibleTurnItems.filter((row) => kept.has(row.item)) } : {}),
    ...(whole.runs ? { runs: whole.runs.filter((run) => ran.has(run.id) || full.has(run.id)) } : {}),
    ...(whole.messages
      ? {
          messages: (whole.messages as { id?: unknown; runId?: unknown }[]).filter(
            (message) => messages.has(message.id) || full.has(message.runId),
          ),
        }
      : {}),
  };
}
