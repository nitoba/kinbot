// fork: the `never-silent` fixture scenario (#57). The fake T3 alone, no gateway: the stuck chat is one the watchdog flags, the
// empty chat is one the conversation says finished without replying, `run.interrupt` ends the stuck run, and a message sent
// again with the same command id is kept once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { detectStuckThread } from "../server/watchdog.mts";
import { silentTurn } from "../web/src/lib/fork/silentTurn.ts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withFake<T>(run: (rpc: T3Client) => Promise<T>) {
  const fake = await startFakeT3("/unused", 0, { scenario: "never-silent" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  try {
    await Promise.race([
      rpc.connect(),
      wait(5000).then(() => {
        throw new Error("the fake T3 did not answer");
      }),
    ]);
    return await run(rpc);
  } finally {
    rpc.close();
    await fake.close();
  }
}
const projection = (rpc: T3Client, threadId: string) =>
  rpc.call("orchestration.getThreadProjection", { threadId }) as Promise<Json>;

test(
  "never-silent scenario: the stuck chat is flagged by the watchdog, the others are not",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      assert.deepEqual(detectStuckThread((await projection(rpc, "thread-silent-stuck")) as never)?.signal, "quiet");
      assert.equal(detectStuckThread((await projection(rpc, "thread-silent-empty")) as never), null);
      assert.equal(detectStuckThread((await projection(rpc, "thread-silent-fine")) as never), null);
    });
  },
);

test(
  "never-silent scenario: only the empty chat finished without replying, and it can send its message again",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      const read = async (threadId: string) => {
        const data = await projection(rpc, threadId);
        return silentTurn(data.runs, data.turnItems);
      };
      assert.equal((await read("thread-silent-empty"))?.message?.text, "Summarise my inbox for today.");
      assert.equal(await read("thread-silent-fine"), null);
      assert.equal(await read("thread-silent-stuck"), null, "still running: not a finished turn");
    });
  },
);

test(
  "never-silent scenario: Stop ends the stuck run, and a message sent again once is kept once",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      await rpc.dispatch({ type: "run.interrupt", threadId: "thread-silent-stuck", runId: "silent-stuck-1" });
      const stopped = await projection(rpc, "thread-silent-stuck");
      assert.equal(stopped.runs[0].status, "interrupted");
      assert.equal(detectStuckThread(stopped as never), null, "a stopped run is not stuck");
      const retry = {
        commandId: "silent-empty-1-message-retry1",
        messageId: "silent-empty-1-message-retry1",
        type: "message.dispatch",
        threadId: "thread-silent-empty",
        text: "Summarise my inbox for today.",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      };
      await rpc.dispatch(retry);
      await rpc.dispatch(retry);
      const after = await projection(rpc, "thread-silent-empty");
      assert.equal(
        after.turnItems.filter((item: Json) => item.messageId === retry.messageId).length,
        1,
        "T3 keeps a command's id",
      );
    });
  },
);
