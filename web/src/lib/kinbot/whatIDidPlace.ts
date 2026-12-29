// Where each turn's "What I did" block goes in the conversation, and what it is built from (issue #64). One pass over
// the conversation's items gives, for every turn that has ended, its evidence and its final answer; the block then sits after
// the last entry on screen that belongs to the turn, so it reads after the answer's last line and never in the middle of
// another turn. A turn still going has no block yet: the work log's rows show it.
import type { Run, TurnItem } from "../types.ts";
import { sameList } from "../sameParts.ts";
import { runIsActive } from "./workLog.ts";
import { collectEvidence, hasEvidence, type Evidence } from "./whatIDid.ts";

export type TurnEvidence = {
  evidence: Evidence;
  /** The words of the turn's last message: what it says it did. */
  answer: string;
};

/** Turn items by run, in T3's order. Items with no run (the person's own messages sent outside one) are left out. */
export function itemsByRun(items: readonly TurnItem[]): Map<string, TurnItem[]> {
  const out = new Map<string, TurnItem[]>();
  for (const item of items) {
    if (!item.runId) continue;
    const list = out.get(item.runId);
    if (list) list.push(item);
    else out.set(item.runId, [item]);
  }
  return out;
}

const finalAnswer = (list: readonly TurnItem[]): string => {
  let last: TurnItem | null = null;
  for (const item of list)
    if (
      item.type === "assistant_message" &&
      !item.parentItemId &&
      typeof item.text === "string" &&
      item.text.trim() &&
      (!last || item.ordinal > last.ordinal)
    )
      last = item;
  return last?.text ?? "";
};

/** The evidence of every turn that has ended and did something. */
export function evidenceByRun(
  runs: readonly Run[],
  grouped: ReadonlyMap<string, readonly TurnItem[]>,
  options: { workspaceRoot: string; nameOfThread?: (threadId: string) => string | undefined },
): Map<string, TurnEvidence> {
  const out = new Map<string, TurnEvidence>();
  for (const run of runs) {
    if (runIsActive(run)) continue;
    const list = grouped.get(run.id);
    if (!list) continue;
    const evidence = collectEvidence(list, run.id, options);
    if (hasEvidence(evidence)) out.set(run.id, { evidence, answer: finalAnswer(list) });
  }
  return out;
}

const kept = new WeakMap<
  Run,
  { root: string; nameOf: unknown; items: readonly TurnItem[]; turn: TurnEvidence | undefined }
>();
/** `evidenceByRun`, each turn's read once while its run and its items are the same objects: a word written now redoes no other turn. */
export function keptEvidence(
  runs: readonly Run[],
  grouped: ReadonlyMap<string, readonly TurnItem[]>,
  options: Parameters<typeof evidenceByRun>[2],
): Map<string, TurnEvidence> {
  const out = new Map<string, TurnEvidence>();
  for (const run of runs) {
    const items = grouped.get(run.id);
    if (!items || runIsActive(run)) continue;
    let known = kept.get(run);
    if (
      !known ||
      known.root !== options.workspaceRoot ||
      known.nameOf !== options.nameOfThread ||
      !sameList(known.items, items)
    ) {
      const turn = evidenceByRun([run], new Map([[run.id, items]]), options).get(run.id);
      kept.set(run, (known = { root: options.workspaceRoot, nameOf: options.nameOfThread, items, turn }));
    }
    if (known.turn) out.set(run.id, known.turn);
  }
  return out;
}

/** The turn that ended last (its last item is the latest): the only one whose block may open by itself. */
export function latestTurn(
  turns: ReadonlyMap<string, TurnEvidence>,
  grouped: ReadonlyMap<string, readonly TurnItem[]>,
): string | null {
  let latest: string | null = null;
  let end = -Infinity;
  for (const runId of turns.keys())
    for (const item of grouped.get(runId) ?? [])
      if (item.ordinal > end) {
        end = item.ordinal;
        latest = runId;
      }
  return latest;
}

/**
 * The entry each block goes after: the last entry on screen recorded at or before the turn's last item, and only when that
 * entry belongs to the turn (a turn with nothing of its own on screen has no place, and no block).
 */
export function blockAnchors(
  turns: ReadonlyMap<string, unknown>,
  grouped: ReadonlyMap<string, readonly TurnItem[]>,
  entries: readonly { id: string; ordinal: number; runId: string | null }[],
): Map<string, string> {
  const out = new Map<string, string>(); // entry id -> run id
  const known = entries.toSorted((a, b) => a.ordinal - b.ordinal);
  for (const runId of turns.keys()) {
    const list = grouped.get(runId) ?? [];
    let end = -1;
    for (const item of list) if (item.type !== "user_message" && item.ordinal > end) end = item.ordinal;
    let low = 0;
    let high = known.length - 1;
    let at = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (known[mid]!.ordinal <= end) {
        at = mid;
        low = mid + 1;
      } else high = mid - 1;
    }
    let anchor = at >= 0 ? known[at]! : null;
    if (!anchor || anchor.runId !== runId) continue;
    // (#297, #300) An earlier entry of the turn the chat drew under its words (a change, an app card) comes before the block.
    for (let next = entries.indexOf(anchor) + 1; next < entries.length; next++) {
      const entry = entries[next]!;
      if (entry.runId !== runId || entry.ordinal > end) break;
      anchor = entry;
    }
    out.set(anchor.id, runId);
  }
  return out;
}
