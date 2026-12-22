// What one run of a routine did, for the week's side panel: its words, how long it took and what it called, read from its conversation
// in T3 when it is opened. The words of a call are the chat's own (`describeCall`).
import { useEffect, useState } from "react";
import { threadClient, threadTarget } from "../../store";
import type { TurnItem } from "../types";
import { describeCall, stateOf, wordsFor } from "./toolCall.ts";

export type RunStep = { id: string; title: string; at: string | null; failed: boolean };
export type RunDetails = { startedAt: string | null; endedAt: string | null; text: string; steps: RunStep[] };
type Projection = {
  runs?: { id: string; startedAt?: string | null; completedAt?: string | null }[] | null;
  turnItems?: TurnItem[] | null;
};

export function detailsOf(projection: Projection, runId: string): RunDetails {
  const run = projection.runs?.find((one) => one.id === runId);
  const items = (projection.turnItems ?? []).filter((item) => item.runId === runId);
  const answer = items.findLast((item) => item.type === "assistant_message" && String(item.text ?? "").trim());
  const steps = items.flatMap((item): RunStep[] => {
    const call = describeCall(item);
    if (!call) return [];
    const state = stateOf(item);
    const at = typeof item.startedAt === "string" ? item.startedAt : null;
    return [{ id: item.id, title: wordsFor(call.words, state), at, failed: state === "failed" }];
  });
  return {
    startedAt: run?.startedAt ?? null,
    endedAt: run?.completedAt ?? null,
    text: String(answer?.text ?? "").trim(),
    steps,
  };
}

/** The details of a run; `undefined` while they are read, null when they can't be (its conversation is gone). */
export function useRunDetails(threadId: string | null, runId: string | null): RunDetails | null | undefined {
  const key = threadId && runId ? `${threadId}\n${runId}` : "";
  const [read, setRead] = useState<{ key: string; details: RunDetails | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let gone = false;
    const [thread = "", run = ""] = key.split("\n");
    threadClient(thread)
      .call<Projection>("orchestration.getThreadProjection", { threadId: threadTarget(thread).threadId })
      .then((projection) => detailsOf(projection, run))
      .catch(() => null)
      .then((details) => !gone && setRead({ key, details }));
    return () => {
      gone = true;
    };
  }, [key]);
  return !key ? null : read?.key === key ? read.details : undefined;
}
