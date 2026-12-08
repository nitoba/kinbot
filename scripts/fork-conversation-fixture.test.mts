// fork: the `conversation` fixture scenario (frames 01 and 02 of the visual audit). The fake T3 alone, no gateway: what
// each chat holds, that the two chats that don't open at once behave that way, and that the approval can be answered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withFake<T>(run: (rpc: T3Client) => Promise<T>) {
  const fake = await startFakeT3("/unused", 0, { scenario: "conversation" });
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

test(
  "conversation scenario: Alpha has the chats of the frames, each in the state it shows",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      const snapshot = await new Promise<Json>((resolve) => {
        rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
          if (event.kind === "snapshot") resolve(event.snapshot);
        });
      });
      const byTitle = (title: string) => snapshot.threads.find((thread: Json) => thread.title === title);
      assert.deepEqual(
        snapshot.threads
          .filter((thread: Json) => thread.tags?.includes("kinbot:chat"))
          .map((thread: Json) => thread.title)
          .toSorted(),
        [
          "Ana's birthday · restaurant + gift",
          "Backup job report",
          "Broken chat",
          "Budget check",
          "Choose a monitor",
          "Compare VPS providers",
          "Every kind of call",
          "Fix flaky CI",
          "Gift ideas for Ana",
          "Kitchen renovation",
          "Login refactor",
          "Migrate to pnpm",
          "New chat",
          "Notes from standup",
          "Plan the week",
          "Production server",
          "Reading list",
          "Rewrite the README for the open-source release",
          "Shrink the Docker image",
          "Slow chat",
          "Trip packing",
          "Trip to Floripa",
        ],
      );
      assert.equal(byTitle("Production server").pendingRuntimeRequest.kind, "command", "an approval waits");
      assert.equal(
        byTitle("Fix flaky CI").pendingRuntimeRequest.kind,
        "command",
        "and a second one, so Needs you is a group",
      );
      assert.equal(byTitle("Compare VPS providers").status, "running", "one is working");
      assert.equal(byTitle("Plan 4 days in Florianópolis"), undefined, "the archived chat is not in the live shell");
      assert.equal(
        snapshot.threads.filter(
          (thread: Json) => thread.lineage.relationshipToParent === "subagent" && thread.status === "running",
        ).length,
        1,
        "a subagent is working",
      );
      const archived = (await rpc.call("orchestration.getArchivedShellSnapshot", {})) as Json;
      assert.deepEqual(
        archived.threads.map((thread: Json) => thread.title),
        ["Plan 4 days in Florianópolis"],
      );
    });
  },
);

test(
  "conversation scenario: Production server holds a run with steps, a subagent with progress and an approval",
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      const projection = (await rpc.call("orchestration.getThreadProjection", {
        threadId: "thread-conv-prod",
      })) as Json;
      const types = projection.turnItems.map((item: Json) => item.type);
      // Board `12 · Tool calls`: six reads, a command, a database tool, an edit, the subagent, a command running, the answer, then the
      // command the approval is for and the approval.
      assert.deepEqual(types, [
        "user_message",
        ...Array(6).fill("dynamic_tool"),
        "command_execution",
        "dynamic_tool",
        "file_change",
        "subagent",
        "command_execution",
        "assistant_message",
        "command_execution",
        "approval_request",
      ]);
      const waiting = projection.turnItems.filter((item: Json) => item.nativeItemRef?.nativeId === "conv-revert");
      assert.deepEqual(
        waiting.map((item: Json) => item.type),
        ["command_execution", "approval_request"],
        "the call and its approval share T3's id for the call",
      );
      assert.equal(projection.turnItems.find((item: Json) => item.type === "subagent").progress, "6 of ~10 routes");
      assert.deepEqual(
        projection.runs.map((run: Json) => run.status),
        ["completed", "waiting"],
      );
      assert.equal(projection.runtimeRequests[0].status, "pending");
      const queued = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-conv-vps" })) as Json;
      assert.deepEqual(
        queued.runs.map((run: Json) => [run.status, run.queuePosition ?? null]),
        [
          ["running", null],
          ["queued", 1],
        ],
      );
      // T3 keeps a queued prompt as a message and a queued run: no turn item draws it twice.
      assert.ok(!queued.turnItems.some((item: Json) => item.text === "Also check if the backup job ran."));
      assert.ok(
        queued.messages.some(
          (message: Json) => message.id === "conv-vps-m2" && message.text === "Also check if the backup job ran.",
        ),
      );
      const empty = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-conv-empty" })) as Json;
      assert.deepEqual(empty.turnItems, []);
    });
  },
);

test("conversation scenario: answering the approval resolves it", { timeout: 20000 }, async () => {
  await withFake(async (rpc) => {
    await rpc.call("orchestration.dispatchCommand", {
      commandId: crypto.randomUUID(),
      type: "runtime-request.respond",
      threadId: "thread-conv-prod",
      requestId: "conv-request",
      decision: "accept",
    });
    const projection = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-conv-prod" })) as Json;
    assert.equal(projection.runtimeRequests[0].status, "resolved");
    assert.equal(projection.thread.pendingRuntimeRequest, null);
  });
});

test(
  'conversation scenario: "Broken chat" never opens and "Slow chat" does not open at once',
  { timeout: 20000 },
  async () => {
    await withFake(async (rpc) => {
      const snapshots: string[] = [];
      const failure = await new Promise<string>((resolve) => {
        rpc
          .stream("orchestration.subscribeThread", { threadId: "thread-conv-broken" }, () => snapshots.push("broken"))
          .done.then(
            () => resolve(""),
            (error: Error) => resolve(error.message),
          );
      });
      assert.match(failure, /orchestration\.getThread timeout/);
      rpc
        .stream("orchestration.subscribeThread", { threadId: "thread-conv-slow" }, (event: Json) => {
          if (event.kind === "snapshot") snapshots.push("slow");
        })
        .done.catch(() => {});
      await wait(500);
      assert.deepEqual(snapshots, [], "nothing yet: the page shows its skeleton");
    });
  },
);
