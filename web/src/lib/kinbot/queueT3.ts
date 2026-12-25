// The buttons of a message in line (queueActions.ts), on T3.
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
});
