// fork: "Try again" and "Stop" for a turn that got nowhere (#57): one that ended with no reply, one the watchdog says is stuck.
// Two things matter more than the buttons.
//  - They act on the run the notice was about, and only while it is the run going now. A notice can be minutes old, or on
//    another device; by then the thread may be on a retry's run, and stopping "the active run" would kill it. What a press
//    does is decided from the thread as T3 holds it right now (`planTryAgain`), never from the notice on screen.
//  - The message goes once. Its id comes from the message it repeats (`retryMessageId`), T3 keeps a command's id, and this page
//    remembers what it just asked, so a double click, a reconnect or a second device cannot make two. And it goes only after
//    the stuck run has left the going state: a stop is accepted before the run is gone, and a message sent into a run that is
//    still dying would be swallowed with it.
import { interrupt, sendMessage, threadClient, threadTarget, toast, useApp } from "../../store";
import type { Bot, Run, TurnItem } from "../types";
import { markStuckHandled } from "./watchdog";
import { planTryAgain, readProjection, retryMessageId, runGoing, type ResendableMessage } from "./silentTurn";

export type TryResult = "sent" | "already" | "moved" | "finished" | "nothing";
export type StopResult = "stopped" | "moved" | "finished";

/** How long a stop may take to show, and how often it is looked at. Tests shorten it. */
export const STOP_WAIT = { timeoutMs: 10_000, pollMs: 300 };
/** What this page asked for lately is "already" without asking T3 again; after this the thread itself says. */
const ASKED_MS = 15_000;

type Thread = { runs: Run[]; items: TurnItem[] };
const asked = new Map<string, { sent: Promise<TryResult>; at: number }>();
const trying = new Map<string, Promise<TryResult>>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The thread as T3 holds it now; what this page holds only when T3 does not answer. Null when neither knows it. */
async function readThread(threadId: string): Promise<Thread | null> {
  const projection = await threadClient(threadId)
    .call<{ runs?: unknown; messages?: unknown; turnItems?: unknown }>("orchestration.getThreadProjection", {
      threadId: threadTarget(threadId).threadId,
    })
    .catch(() => null);
  if (projection && Array.isArray(projection.runs)) return readProjection(projection);
  const held = useApp.getState().threadData[threadId];
  return held?.loaded ? { runs: Object.values(held.runs), items: Object.values(held.items) } : null;
}

/** Sends `message` again as `id`. Asking again for the same one is "already", never a second message. */
function sendRetry(
  bot: Pick<Bot, "slug">,
  threadId: string,
  message: ResendableMessage,
  id: string,
): Promise<TryResult> {
  const key = `${threadId}:${id}`;
  const before = asked.get(key);
  if (before && Date.now() - before.at < ASKED_MS) return before.sent.then(() => "already");
  const environmentId = threadTarget(threadId).environmentId;
  const sent = sendMessage(
    bot.slug,
    message.text,
    message.attachments.map((attachment) => ({ ...attachment, ...(environmentId ? { environmentId } : {}) })),
    threadId,
    id,
  ).then(
    (): TryResult => "sent",
    (error: unknown) => {
      asked.delete(key);
      throw error;
    },
  );
  asked.set(key, { sent, at: Date.now() });
  return sent;
}

/**
 * Stops `runId` and waits until it is no longer going. `interrupt` resolves when T3 accepts the stop, not when the run is
 * gone. "finished": the run ended by itself (before or while the press), so there was nothing to stop and the caller leaves
 * the thread alone. A run that will not stop in time is an error: nothing is sent into it.
 */
async function stopAndWait(threadId: string, runId: string): Promise<StopResult> {
  try {
    await interrupt(threadId, runId);
  } catch (error) {
    const now = await readThread(threadId);
    const run = now?.runs.find((entry) => entry.id === runId);
    if (now && (!run || !runGoing(run))) return "finished"; // it ended while the press was on its way: not an error
    throw error;
  }
  const deadline = Date.now() + STOP_WAIT.timeoutMs;
  for (;;) {
    const now = await readThread(threadId);
    const run = now?.runs.find((entry) => entry.id === runId);
    if (now && run && !runGoing(run)) return run.status === "completed" ? "finished" : "stopped";
    if (Date.now() >= deadline) throw new Error("The run didn't stop in time");
    await sleep(STOP_WAIT.pollMs);
  }
}

const MOVED_ON = "That run isn't the latest in this chat any more, so nothing was changed.";
const ENDED = "It finished on its own, so there was nothing to stop.";

/**
 * "Try again": the person's message goes once more, for the run `runId` (the one the notice is about). `stop`: the run is
 * still going (stuck), so it is stopped first and the message waits until it is gone. One press at a time per thread.
 */
export function tryAgain(
  bot: Pick<Bot, "slug" | "name">,
  threadId: string,
  { stop = false, runId }: { stop?: boolean; runId?: string } = {},
): Promise<TryResult> {
  const going = trying.get(threadId);
  if (going) return going;
  const attempt = (async (): Promise<TryResult> => {
    const thread = await readThread(threadId);
    if (!thread) throw new Error("Couldn't read the chat");
    const plan = planTryAgain({ ...thread, runId, stop });
    if (plan.kind === "nothing") {
      toast(`There's nothing to send ${bot.name} again here. Open the chat and write it again.`);
      return "nothing";
    }
    if (plan.kind === "moved" || plan.kind === "finished" || plan.kind === "already") {
      markStuckHandled(threadId, runId);
      if (plan.kind === "moved") toast(MOVED_ON);
      if (plan.kind === "finished") toast(ENDED);
      return plan.kind;
    }
    if (plan.kind === "stop") throw new Error("unreachable");
    if (plan.stopRunId && (await stopAndWait(threadId, plan.stopRunId)) === "finished") {
      markStuckHandled(threadId, runId);
      toast(ENDED);
      return "finished";
    }
    const result = await sendRetry(bot, threadId, plan.message, plan.id);
    markStuckHandled(threadId, runId); // sent: the notice about the run that was stuck is over, now and not a scan from now
    return result;
  })().finally(() => trying.delete(threadId));
  trying.set(threadId, attempt);
  return attempt;
}

/** "Stop" on a stuck run: only that run, only while it is the one going. */
export async function stopRun(threadId: string, runId: string | undefined): Promise<StopResult> {
  const thread = await readThread(threadId);
  if (!thread) throw new Error("Couldn't read the chat");
  const plan = planTryAgain({ ...thread, runId, stop: true, resend: false });
  if (plan.kind === "moved" || plan.kind === "finished") {
    markStuckHandled(threadId, runId);
    toast(plan.kind === "moved" ? MOVED_ON : ENDED);
    return plan.kind;
  }
  if (plan.kind !== "stop") return "finished";
  const result = await stopAndWait(threadId, plan.runId);
  markStuckHandled(threadId, runId);
  return result;
}

export { retryMessageId };
