// A conversation whose message is kept until its AI plan is back (#423) didn't fail. T3 only knows it stopped, and calls it `failed`;
// every place that draws a bot or a chat reads that word (the sidebar, the lists, the face's badge, Home, the bot map…). So it is put
// right once, where they all read it: the thread in the store says `plan-wait`, or `plan-ask` when a person has to look first.
import type { ReserveView } from "../../../../shared/reserve.mts";
import type { ThreadShell } from "../types.ts";

type Waits = Pick<ReserveView, "threads"> | null | undefined;
/** Whether a kept message goes only when a person says so: an app call was cut, it already went twice, or T3 doesn't take it. */
export const asksPerson = (waiting: { unsure?: string[]; ask?: string; yes?: true } | undefined) =>
  !!waiting && !!(waiting.unsure || (waiting.ask && !waiting.yes)); // `yes`: they said it, and only the bot's pause holds it
/** `plan-wait`, `plan-ask`, or `interrupted` for one the person cancelled: they stopped it, and nothing went wrong. */
const kept = (view: Waits, thread: ThreadShell): "plan-wait" | "plan-ask" | "interrupted" | null => {
  const here = view?.threads[thread.id];
  if (here?.waiting?.runId === thread.latestRunId) return asksPerson(here!.waiting!) ? "plan-ask" : "plan-wait";
  const last = here?.events.at(-1);
  if (!last || !("runId" in last) || last.runId !== thread.latestRunId) return null;
  // One that waited too long didn't go wrong either: it is the person's to write again.
  return last.kind === "cancelled" ? "interrupted" : last.kind === "expired" ? "plan-ask" : null;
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
    const status = thread && kept(view, thread);
    if (!status || (thread.status !== "failed" && !thread.planWait) || thread.status === status) continue;
    const was = thread.planWait ?? { error: thread.lastError ?? null, errorClass: thread.lastErrorClass ?? null };
    put({
      ...thread,
      status,
      activityRunStatus: thread.activityRunStatus ? status : thread.activityRunStatus,
      lastError: status === "plan-ask" ? ask : null,
      lastErrorClass: null,
      planWait: was,
    });
  }
  for (const thread of Object.values(threads)) {
    if (!thread.planWait || kept(view, thread)) continue;
    const { planWait: was, ...rest } = thread;
    // T3 said something newer: only its own words stay. Otherwise it is what T3 had said, a stop.
    const still = ["plan-wait", "plan-ask", "interrupted"].includes(thread.status);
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
