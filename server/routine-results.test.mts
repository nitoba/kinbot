// What a finished routine run says is handed on once, for Home's "To read" (#292): a result with words, never a quiet
// "(pass)", never a run still going, and never kept by the history itself. And the notice's start of a result.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRoutineHistory, type RoutineResult } from "./routine-history.mts";
import { startOfResult } from "./push.mts";
import { later } from "./test-cleanup.mts";

const projection = (status: string, reply: string | null) => ({
  messages: [{ id: "scheduled-task-message:task-1:123:scheduled", scheduledTaskId: "task-1" }],
  runs: [
    {
      id: "run-1",
      threadId: "thread",
      userMessageId: "scheduled-task-message:task-1:123:scheduled",
      requestedAt: "2026-12-12T07:30:00Z",
      startedAt: "2026-12-12T07:30:01Z",
      status,
    },
  ],
  turnItems: reply === null ? [] : [{ type: "assistant_message", runId: "run-1", text: reply }],
});

async function watched(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "routine-results-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const file = join(root, "history.json");
  const results: RoutineResult[] = [];
  const history = createRoutineHistory({ file, onResult: (result) => void results.push(result) });
  return { file, history, results };
}

test("a completed run with words is handed on with its thread, run and time; the history file keeps none of them", async (t) => {
  const { history, results, file } = await watched(t);
  await history.consumeProjection(projection("completed", "Bom dia! Três coisas hoje."), new Set(["task-1"]));
  assert.deepEqual(results, [
    {
      taskId: "task-1",
      threadId: "thread",
      runId: "run-1",
      at: "2026-12-12T07:30:01Z",
      text: "Bom dia! Três coisas hoje.",
    },
  ]);
  assert.ok(!(await readFile(file, "utf8")).includes("Bom dia"));
});

test("a quiet pass, an empty reply, a run still going and a failed one are no result", async (t) => {
  const { history, results } = await watched(t);
  const ids = new Set(["task-1"]);
  await history.consumeProjection(projection("completed", "(pass)"), ids);
  await history.consumeProjection(projection("completed", "   "), ids);
  await history.consumeProjection(projection("completed", null), ids);
  await history.consumeProjection(projection("running", "Working on it…"), ids);
  await history.consumeProjection(projection("failed", "Something broke"), ids);
  assert.deepEqual(results, []);
});

test("a reader that throws never stops the history", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "routine-results-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const history = createRoutineHistory({
    file: join(root, "history.json"),
    onResult: () => {
      throw new Error("list broke");
    },
  });
  await history.consumeProjection(projection("completed", "Done."), new Set(["task-1"]));
  assert.equal((await history.get("task-1")).rows.length, 1);
});

test("a notice carries the start of the result, cut after a whole word", () => {
  assert.equal(startOfResult("  Bom dia! Três coisas hoje.  "), "Bom dia! Três coisas hoje.");
  const long = startOfResult(
    "Bom dia! Três coisas hoje: o dentista mudou para 16h30, a conta de luz vence sexta e a Ana respondeu sobre a viagem, e ainda tem mais um assunto de que falar.",
  );
  assert.ok(long.length <= 140 && long.endsWith("…"), long);
  assert.ok(!/\s…$/u.test(long));
  assert.match(long, /^Bom dia! Três coisas hoje: o dentista mudou para 16h30, a conta de luz vence sexta e a Ana /u);
  assert.ok(!long.endsWith("sobre a viagem, e ainda tem mais um assunto de que falar."));
  assert.equal(startOfResult("x".repeat(300)).length, 140, "one long word is cut where it stands");
});
