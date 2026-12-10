// The `generative-ui` fixture scenario (#204). The fake T3 alone, no gateway: every card of board 26 and every state of its state
// sheet has a chat, each recorded as a `ui_show` call the page can read; a message a card sends is kept with the id the card gave
// it (so the page finds it again after a reload), and the "not sent" chat refuses the answer like a dropped connection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { checkUiSpec } from "../shared/ui-spec.mts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withFake<T>(run: (rpc: T3Client) => Promise<T>) {
  const fake = await startFakeT3("/unused", 0, { scenario: "generative-ui" });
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
const calls = (data: Json) => (data.turnItems as Json[]).filter((item) => String(item.toolName).endsWith("ui_show"));

test("every card of the examples is a valid ui_show call in its chat", { timeout: 20000 }, async () => {
  await withFake(async (rpc) => {
    for (const id of ["plans", "schedule", "incident", "flights", "migration", "spending", "pieces", "form"]) {
      const [call] = calls(await projection(rpc, `thread-ui-${id}`));
      assert.ok(call, id);
      assert.equal(checkUiSpec(call.input.spec).ok, true, id);
    }
  });
});

test(
  "each state has its chat: drawing, answered, queued, moved on, refused, archived",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      assert.equal(calls(await projection(rpc, "thread-ui-drawing"))[0].status, "running");
      const answered = await projection(rpc, "thread-ui-answered");
      const card = calls(answered)[0];
      assert.ok(
        (answered.turnItems as Json[]).some(
          (item) => item.type === "user_message" && item.messageId === `ui-answer:${card.id}`,
        ),
        "the answer is the message with the card's id",
      );
      const queued = await projection(rpc, "thread-ui-queued");
      assert.ok(
        (queued.runs as Json[]).some(
          (run) => run.status === "queued" && run.userMessageId === `ui-answer:${calls(queued)[0].id}`,
        ),
      );
      const moved = await projection(rpc, "thread-ui-moved");
      const shown = calls(moved)[0];
      assert.ok(
        (moved.turnItems as Json[]).some((item) => item.type === "user_message" && item.ordinal > shown.ordinal),
      );
      const refused = calls(await projection(rpc, "thread-ui-failed"))[0];
      assert.equal(refused.status, "failed");
      assert.match(String(refused.output), /The card wasn't drawn/);
      assert.equal(checkUiSpec(refused.input.spec).ok, false, "the gateway would refuse it");
      const archived = (await rpc.call("orchestration.getThreadProjection", {
        threadId: "thread-ui-archived",
      })) as Json;
      assert.ok(archived.thread.archivedAt);
    });
  },
);

test(
  "a card's answer is stored with the id the card gave it; the offline chat drops it",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      const send = (threadId: string, messageId: string) =>
        rpc.dispatch(
          {
            type: "message.dispatch",
            threadId,
            messageId,
            commandId: messageId,
            text: "Vou com o Plano B",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            deliveryIntent: "auto",
            dispatchMode: { type: "start_immediately" },
          },
          { timeoutMs: 5000 },
        );
      const card = calls(await projection(rpc, "thread-ui-plans"))[0];
      await send("thread-ui-plans", `ui-answer:${card.id}`);
      const after = await projection(rpc, "thread-ui-plans");
      assert.ok(
        (after.turnItems as Json[]).some(
          (item) => item.type === "user_message" && item.messageId === `ui-answer:${card.id}`,
        ),
      );
      await assert.rejects(send("thread-ui-offline", "ui-answer:thread-ui-offline-3"), /Offline/);
    });
  },
);
