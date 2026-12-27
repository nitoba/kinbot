// The buttons of a message in line (queueActions.ts), on T3.
import { BOT_PAUSED } from "../../../../shared/bot-pause.mts";
import { decodeWorkProjection, runtimeWork } from "../runtimeApi";
import { T3RpcError, threadClient, threadTarget, uuid } from "../t3";
import { createQueueActions } from "./queueActions";

const projection = async (threadId: string) =>
  decodeWorkProjection(
    await threadClient(threadId).call<unknown>("orchestration.getThreadProjection", {
      threadId: threadTarget(threadId).threadId,
    }),
  );
export const queueActions = createQueueActions({
  dispatch: (threadId, command) =>
    threadClient(threadId).dispatch({ ...command, threadId: threadTarget(threadId).threadId }, { timeoutMs: 20_000 }),
  runs: async (threadId) => (await projection(threadId)).runs,
  refresh: (threadId) =>
    void runtimeWork(threadId)
      .refresh()
      .catch(() => {}),
  id: uuid,
  refused: (error) => error instanceof T3RpcError && error.cause !== undefined,
  paused: (error) => error instanceof T3RpcError && (JSON.stringify(error.cause) ?? "").includes(`"${BOT_PAUSED}"`),
});

const ASK_MS = 5_000;
/** The words a message that left the line went with; null when T3 doesn't say in time, or still has it in line. */
export async function tookText(threadId: string, runId: string, messageId: string): Promise<string | null> {
  const late = new Promise<null>((resolve) => setTimeout(resolve, ASK_MS, null));
  const now = await Promise.race([projection(threadId), late]);
  if (!now || now.runs.some((run) => run.id === runId && run.status === "queued")) return null;
  return now.messages.find((one) => one.id === messageId)?.text ?? null;
}
