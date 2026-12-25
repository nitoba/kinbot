// "The answer stopped here" in the app (section 54). The gateway says whether an answer was cut and why (server/cut-answer.mts); this
// only asks it, when the newest answer may have been.
import { useEffect } from "react";
import { create } from "zustand";
import type { CutAnswer, CutSaid } from "../../../../shared/cut-answer.mts";
import { apiRequest } from "../api";
import type { Run, TurnItem } from "../types.ts";

export const useCuts = create<{ cuts: Record<string, CutAnswer | null> }>(() => ({ cuts: {} }));
const put = (threadId: string, cut: CutAnswer | null) =>
  useCuts.setState(({ cuts }) => ({ cuts: { ...cuts, [threadId]: cut } }));

const ENDED_SHORT = new Set(["interrupted", "cancelled", "failed"]);
/** The newest answer, when T3 ended it before its time or its last words are an error's; asked about once each. */
export function maybeCut(runs: readonly Run[], items: readonly TurnItem[]): string | null {
  const newest = runs
    .filter((run) => run.status !== "queued")
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .at(-1);
  if (!newest) return null;
  if (ENDED_SHORT.has(newest.status)) return newest.id;
  const last = items.findLast((item) => item.type === "assistant_message" && item.runId === newest.id);
  return newest.status === "completed" && last?.text?.startsWith("API Error: ") ? newest.id : null;
}

/** The gateway hears of an answer's end a moment after the page may: a "no" is asked again. */
const AGAIN_MS = [0, 1_500, 6_000, 25_000];

/** Keeps what is known of a conversation's newest answer. `runId`: from `maybeCut`; null while nothing was cut. */
export function useWatchCut(threadId: string | null, runId: string | null) {
  useEffect(() => {
    if (!threadId) return;
    if (!runId) return void (useCuts.getState().cuts[threadId] && put(threadId, null));
    let live = true;
    const timers = AGAIN_MS.map((ms) =>
      setTimeout(() => {
        if (!live || useCuts.getState().cuts[threadId]?.runId === runId) return;
        apiRequest<{ cut?: CutAnswer | null }>(`/api/cut-answers/${encodeURIComponent(threadId)}`).then(
          ({ cut }) => live && put(threadId, cut?.runId === runId ? cut : null),
          () => {}, // nothing is said of an answer nobody could ask about
        );
      }, ms),
    );
    return () => {
      live = false;
      timers.forEach(clearTimeout);
    };
  }, [threadId, runId]);
}
export const useCut = (threadId: string | null | undefined): CutAnswer | null =>
  useCuts((state) => (threadId ? (state.cuts[threadId] ?? null) : null));

const post = (threadId: string, verb: "go-on" | "leave", body: object) =>
  apiRequest(`/api/cut-answers/${encodeURIComponent(threadId)}/${verb}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
export const goOnCut = (threadId: string, runId: string, said: CutSaid) => post(threadId, "go-on", { runId, said });
export async function leaveCut(threadId: string, runId: string) {
  await post(threadId, "leave", { runId });
  put(threadId, null);
}
