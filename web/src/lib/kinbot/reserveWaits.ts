// A conversation whose message is kept until its AI plan is back (#423) didn't fail. T3 only knows it stopped, and calls it `failed`;
// every place that draws a bot or a chat reads that word (the sidebar, the lists, the face's badge, Home, the bot map…). So it is put
// right once, where they all read it: the thread in the store says `plan-wait`, or `plan-ask` when a person has to look first.
import type { ReserveView } from "../../../../shared/reserve.mts";
import type { ThreadShell } from "../types.ts";

type Waits = Pick<ReserveView, "threads"> | null | undefined;
const kept = (view: Waits, thread: ThreadShell) => {
  const waiting = view?.threads[thread.id]?.waiting;
  return waiting && waiting.runId === thread.latestRunId ? waiting : null;
};

/** The threads as the app shows them, or the same object when nothing changes. `ask`: what one that needs a person says. */
export function withWaits(threads: Record<string, ThreadShell>, view: Waits, ask: string): Record<string, ThreadShell> {
  let next = threads;
  const put = (thread: ThreadShell) => {
    if (next === threads) next = { ...threads };
    next[thread.id] = thread;
  };
  for (const id of Object.keys(view?.threads ?? {})) {
    const thread = threads[id];
    const waiting = thread && kept(view, thread);
    if (!waiting || (thread.status !== "failed" && !thread.planWait)) continue;
    const status = waiting.unsure ? "plan-ask" : "plan-wait";
    if (thread.status === status) continue;
    const was = thread.planWait ?? { error: thread.lastError ?? null, errorClass: thread.lastErrorClass ?? null };
    put({
      ...thread,
      status,
      activityRunStatus: thread.activityRunStatus ? status : thread.activityRunStatus,
      lastError: waiting.unsure ? ask : null,
      lastErrorClass: null,
      planWait: was,
    });
  }
  for (const thread of Object.values(threads)) {
    if (!thread.planWait || kept(view, thread)) continue;
    const { planWait: was, ...rest } = thread;
    // T3 said something newer: only its own words stay. Otherwise it is what T3 had said, a stop.
    const still = thread.status === "plan-wait" || thread.status === "plan-ask";
    put(
      still
        ? {
            ...rest,
            status: "failed",
            activityRunStatus: rest.activityRunStatus ? "failed" : rest.activityRunStatus,
            lastError: was.error,
            lastErrorClass: was.errorClass,
          }
        : rest,
    );
  }
  return next;
}

/** Whether a plan's limit in a conversation is the reserve's to say: it goes on there, or waits with its own card. */
export const limitTaken = (view: Waits, threadId: string, runId: string | null) =>
  !!runId && view?.threads[threadId]?.took === runId;
