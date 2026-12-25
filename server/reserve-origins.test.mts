// The runs an answer went on from (#423) stay in what T3 says of a conversation, though its window drops them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { continuedRun, continueId, originRun } from "../shared/reserve.mts";
import { windowOf } from "../scripts/t3-rules.mts";
import { withOrigins } from "./reserve-origins.mts";

const steps = (runId: string, count: number, from: number) =>
  Array.from({ length: count }, (_, at) => ({
    id: `${runId}-${at}`,
    type: "command_execution",
    runId,
    ordinal: from + at,
  }));
const conversation = (more: object[] = []) => ({
  runs: [
    { id: "r1", ordinal: 1, status: "failed", userMessageId: "room-message" },
    { id: "r2", ordinal: 2, status: "failed", userMessageId: continueId("r1") },
    { id: "r3", ordinal: 3, status: "running", userMessageId: continueId("r2") },
    ...more,
  ],
  messages: [{ id: "room-message", runId: "r1", scheduledTaskId: "task" }],
  turnItems: [...steps("r1", 5, 0), ...steps("r2", 5, 5), ...steps("r3", 90, 10)],
});

function client(whole: ReturnType<typeof conversation>, failing = false) {
  const asked = { whole: 0 };
  return {
    asked,
    call: async (_tag: string, _payload?: object): Promise<any> => windowOf(whole),
    stream: (_tag: string, _payload: object, onItem: (frame: unknown) => void) => {
      asked.whole++;
      if (!failing) queueMicrotask(() => onItem({ kind: "snapshot", projection: whole }));
      return { done: failing ? Promise.reject(new Error("gone")) : new Promise(() => {}), cancel: () => {} };
    },
  };
}

test("a room, a chat app and a routine still find the run they wait for, and T3 is asked for all of it once", async () => {
  const t3 = client(conversation());
  assert.deepEqual(
    (await t3.call("")).runs.map((run: { id: string }) => run.id),
    ["r3"],
    "what T3 alone says",
  );
  const { call, asked } = withOrigins(t3);
  for (let look = 0; look < 3; look++) {
    const seen = await call("orchestration.getThreadProjection", { threadId: "t1" });
    const first = seen.runs.find((run: { userMessageId: string }) => run.userMessageId === "room-message");
    assert.equal(continuedRun(seen.runs, first.id), "r3");
    assert.equal(originRun(seen.runs, seen.runs.at(-1)).id, "r1");
    assert.equal(seen.messages[0].scheduledTaskId, "task");
  }
  assert.equal(asked.whole, 1);
});

test("a conversation with nothing that goes on is never read whole, and a failure says what T3 said", async () => {
  const usual = client({ ...conversation(), runs: [{ id: "r3", ordinal: 1, status: "running", userMessageId: "m" }] });
  await withOrigins(usual).call("orchestration.getThreadProjection", { threadId: "t1" });
  assert.equal(usual.asked.whole, 0);
  const gone = withOrigins(client(conversation(), true));
  assert.equal((await gone.call("orchestration.getThreadProjection", { threadId: "t1" })).runs.length, 1);
});
