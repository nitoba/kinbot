// fork: a routine run whose time passed without a run is "missed", found from T3's own timestamps when the gateway
// starts (and on every task snapshot), saved so it is found once, and served with the health dots (#58).
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createDatabase } from "./db.mts";
import {
  createRoutineHistory,
  createRoutineHistoryRoutes,
  type RoutineHistoryRow,
  type RoutineTask,
} from "./routine-history.mts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-07T08:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();
/** A daily 03:00 routine as T3 shows it: its next run, and the last one it recorded. */
const task = (over: Partial<RoutineTask> = {}): RoutineTask => ({
  id: "task-1",
  projectId: "project",
  threadId: "thread",
  title: "Daily brief",
  enabled: true,
  schedule: { type: "fixed_time" },
  nextRunAt: at(180),
  lastRunAt: at(-1260),
  lastRunStatus: "succeeded",
  runCount: 12,
  ...over,
});

async function root(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "routine-missed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
/** One gateway life: a history on `file` whose clock reads `minutes` after T0, and the slots it reported missed. */
function life(file: string, minutes: number, options: { db?: ReturnType<typeof createDatabase> } = {}) {
  const missed: Array<{ row: RoutineHistoryRow; task: RoutineTask }> = [];
  let changes = 0;
  const history = createRoutineHistory({
    file,
    now: () => at(minutes),
    onMissed: (row, found) => missed.push({ row, task: found }),
    onChange: () => (changes += 1),
    ...options,
  });
  return { history, missed, changes: () => changes };
}

test("a slot that passed while the service was stopped is missed when it comes back, once", async (t) => {
  const file = join(await root(t), "history.json");
  // Before the stop: T3 says the next run is at 3:00 (180 minutes after T0).
  const before = life(file, 120);
  await before.history.consumeTasks([task()]);
  assert.deepEqual(before.missed, [], "nothing passed yet");
  // The service stops. It comes back at 7:00 with T3 having moved on to tomorrow without running 3:00.
  const back = life(file, 420);
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.equal(back.missed.length, 1);
  assert.deepEqual(
    {
      id: back.missed[0].row.id,
      taskId: back.missed[0].row.taskId,
      at: back.missed[0].row.at,
      status: back.missed[0].row.status,
      source: back.missed[0].row.source,
      threadId: back.missed[0].row.threadId,
    },
    {
      id: `missed:task-1:${at(180)}`,
      taskId: "task-1",
      at: at(180),
      status: "missed",
      source: "reconcile",
      threadId: null,
    },
  );
  assert.equal(back.missed[0].task.title, "Daily brief");
  assert.ok(back.changes() > 0, "the open pages are told");
  assert.deepEqual(
    (await back.history.get("task-1")).rows.map((row) => row.status),
    ["missed"],
  );
  // Seeing the same snapshot again, or another start, says nothing twice.
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  const again = life(file, 430);
  await again.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.deepEqual([back.missed.length, again.missed.length], [1, 0]);
  assert.equal((await again.history.get("task-1")).rows.length, 1, "and it is kept across the start");
});

test("a slot T3 ran is not missed, whatever else happened", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 120).history.consumeTasks([task()]);
  const back = life(file, 420);
  // T3 ran 3:00's slot a few seconds late and moved on.
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440), lastRunAt: at(180.1), runCount: 13 })]);
  assert.deepEqual(back.missed, []);
});

test("a counter or a status that says succeeded is not evidence: only timestamps are (T3 #17889)", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 120).history.consumeTasks([task()]);
  const back = life(file, 420);
  // The run counter went up and the last status is "succeeded", but the last run is from yesterday, before the slot.
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440), runCount: 50, lastRunStatus: "succeeded" })]);
  assert.equal(back.missed.length, 1);
});

test("a slot inside the grace is T3 catching up, not a miss", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 120).history.consumeTasks([task()]);
  const back = life(file, 181);
  await back.history.consumeTasks([task()]);
  assert.deepEqual(back.missed, []);
});

test("a scheduler that is not firing is found without an earlier sighting: its next run is already past", async (t) => {
  const file = join(await root(t), "history.json");
  const first = life(file, 420);
  await first.history.consumeTasks([task()]);
  assert.equal(first.missed.length, 1);
  assert.equal(first.missed[0].row.at, at(180));
});

test("a paused, blocked or webhook routine has nothing to miss, and pausing forgets what it expected", async (t) => {
  const file = join(await root(t), "history.json");
  const seeing = life(file, 120);
  await seeing.history.consumeTasks([task()]);
  // Paused before the slot: T3 shows no next run, and the pause clears the expectation.
  await seeing.history.consumeTasks([task({ enabled: false, nextRunAt: null })]);
  const back = life(file, 420);
  await back.history.consumeTasks([
    task({ enabled: false, nextRunAt: null }),
    task({ id: "blocked", blockedByPolicy: "no" }),
    task({ id: "hook", schedule: { type: "webhook" }, nextRunAt: null }),
  ]);
  assert.deepEqual(back.missed, []);
  // Resumed later with a next run ahead: nothing is owed for the time it slept.
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.deepEqual(back.missed, []);
});

test("without the next-run fields a task is never judged (older T3 versions, the old counter test)", async (t) => {
  const file = join(await root(t), "history.json");
  const bare = {
    id: "task-1",
    projectId: "project",
    threadId: "thread",
    lastRunAt: at(-1260),
    lastRunStatus: "succeeded",
    runCount: 12,
  };
  const back = life(file, 420);
  await back.history.consumeTasks([bare]);
  await back.history.consumeTasks([{ ...bare, runCount: 99 }]);
  assert.deepEqual(back.missed, []);
});

test("a missed slot is saved in the database with the runs already there, and the expectation survives a restart", async (t) => {
  const dir = await root(t);
  const db = createDatabase(join(dir, "t.db"));
  t.after(() => db.close());
  const file = join(dir, "history.json");
  const before = life(file, 120, { db });
  await before.history.consumeTasks([task()]);
  // A real run of another day is already in the table.
  await before.history.consumeProjection(
    {
      messages: [{ id: "scheduled-task-message:task-1:1:scheduled", scheduledTaskId: "task-1" }],
      runs: [
        {
          id: "run-0",
          threadId: "thread",
          userMessageId: "scheduled-task-message:task-1:1:scheduled",
          requestedAt: at(-1260),
          startedAt: at(-1260),
          status: "completed",
        },
      ],
    },
    new Set(["task-1"]),
  );
  const back = life(file, 420, { db });
  await back.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.equal(back.missed.length, 1);
  const stored = db.raw.prepare("SELECT id, status, source FROM routine_history ORDER BY at").all() as Array<{
    id: string;
    status: string;
    source: string;
  }>;
  assert.deepEqual(
    stored.map((row) => [row.status, row.source]),
    [
      ["completed", "execution"],
      ["missed", "reconcile"],
    ],
    "the table was rewritten with both, the earlier run not lost",
  );
  // A third life reads both from the table.
  const third = life(file, 430, { db });
  assert.deepEqual(
    (await third.history.get("task-1")).rows.map((row) => row.status),
    ["missed", "completed"],
  );
  await third.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.deepEqual(third.missed, [], "found once");
});

test("removing a routine forgets its missed slots and what it expected", async (t) => {
  const file = join(await root(t), "history.json");
  const seeing = life(file, 420);
  await seeing.history.consumeTasks([task()]);
  await seeing.history.remove("task-1");
  assert.deepEqual((await seeing.history.get("task-1")).rows, []);
  const next = life(file, 430);
  await next.history.consumeTasks([task({ nextRunAt: at(180 + 1440) })]);
  assert.deepEqual(next.missed, [], "nothing is expected of a routine that was removed");
});

// ---- the gateway routes ----

type Handler = (event: unknown) => void;
function t3(
  tasks: () => RoutineTask[],
  projections: Record<string, unknown> = {},
  threads: Array<{ id: string; projectId: string; updatedAt: string }> = [],
) {
  const listeners = new Map<string, Handler>();
  return {
    listeners,
    client: {
      stream(tag: string, _payload: unknown, onItem: Handler) {
        listeners.set(tag, onItem);
        queueMicrotask(() =>
          onItem(tag === "scheduledTasks.subscribe" ? { tasks: tasks() } : { kind: "snapshot", snapshot: { threads } }),
        );
        return { cancel() {}, done: new Promise<never>(() => {}) };
      },
      async call(_tag: string, payload: Record<string, unknown>) {
        return projections[payload.threadId as string] ?? { messages: [], runs: [] };
      },
    },
  };
}
async function serve(t: TestContext, routes: ReturnType<typeof createRoutineHistoryRoutes>) {
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://localhost")))) {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    routes.close();
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/routine-history`;
}
const message = (n: number, tail: string) => ({
  id: `scheduled-task-message:task-1:${n}:${tail}`,
  scheduledTaskId: "task-1",
});
const waitFor = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("timed out waiting");
};

test("start() connects to T3 on its own and finds a slot that passed, before any page asks", async (t) => {
  const file = join(await root(t), "history.json");
  const fake = t3(() => [task({ nextRunAt: at(180) })]);
  const found: string[] = [];
  const routes = createRoutineHistoryRoutes({
    rpc: async () => fake.client,
    file,
    now: () => at(420),
    onMissed: (row) => found.push(row.id),
    watchMs: 20,
  });
  const base = await serve(t, routes);
  routes.start();
  await waitFor(() => found.length > 0);
  assert.deepEqual(found, [`missed:task-1:${at(180)}`]);
  // A page that asks later sees it, as a dot and as a run waiting on a person.
  const health = await (await fetch(`${base}/health?tasks=task-1`)).json();
  assert.deepEqual(
    health.tasks["task-1"].dots.map((dot: { state: string }) => dot.state),
    ["missed"],
  );
  assert.equal(health.tasks["task-1"].missed, at(180));
});

test("start() tries again until T3 is there, and never throws", async (t) => {
  const file = join(await root(t), "history.json");
  const fake = t3(() => [task({ nextRunAt: at(180) })]);
  let up = false;
  const found: string[] = [];
  const routes = createRoutineHistoryRoutes({
    rpc: async () => {
      if (!up) throw new Error("T3 is not up yet");
      return fake.client;
    },
    file,
    now: () => at(420),
    onMissed: (row) => found.push(row.id),
    watchMs: 20,
  });
  await serve(t, routes);
  routes.start();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(found, []);
  up = true;
  await waitFor(() => found.length > 0);
});

test("the health route says each of the five states, and a run T3 filed as success but that failed is failed", async (t) => {
  const file = join(await root(t), "history.json");
  const execution = (id: string, n: number, minutes: number, status: string, tail = "scheduled") => ({
    id,
    threadId: "thread",
    userMessageId: `scheduled-task-message:task-1:${n}:${tail}`,
    requestedAt: at(minutes),
    startedAt: at(minutes),
    status,
  });
  const projection = {
    messages: [
      message(1, "scheduled"),
      message(2, "scheduled"),
      message(3, "scheduled"),
      message(4, "scheduled"),
      message(5, "scheduled"),
    ],
    runs: [
      execution("ok", 1, -4000, "completed"),
      execution("quiet", 2, -3000, "completed"),
      execution("failed", 3, -2000, "failed"),
      execution("first", 4, -60, "completed"),
      execution("second", 5, -59, "completed"),
    ],
    turnItems: [{ type: "assistant_message", runId: "quiet", text: "Nothing new. (pass)" }],
  };
  // T3's own task summary says every dispatch succeeded.
  const fake = t3(
    () => [task({ nextRunAt: at(180), lastRunAt: at(-59), lastRunStatus: "succeeded" })],
    { thread: projection },
    [{ id: "thread", projectId: "project", updatedAt: at(-59) }],
  );
  const routes = createRoutineHistoryRoutes({ rpc: async () => fake.client, file, now: () => at(420), watchMs: 20 });
  const base = await serve(t, routes);
  routes.start();
  // A slot that passed too.
  await waitFor(
    async () => ((await (await fetch(`${base}/health?tasks=task-1`)).json()).tasks["task-1"]?.dots.length ?? 0) >= 6,
  );
  const health = await (await fetch(`${base}/health?tasks=task-1`)).json();
  assert.deepEqual(
    health.tasks["task-1"].dots.map((dot: { id: string; state: string }) => dot.state),
    ["ok", "quiet", "failed", "ok", "duplicated", "missed"],
  );
  const detail = await (await fetch(`${base}?task=task-1`)).json();
  const states = Object.fromEntries(
    detail.rows.map((row: { runId: string | null; id: string; state: string }) => [row.runId ?? row.id, row.state]),
  );
  assert.equal(states.failed, "failed", "T3 said the task succeeded; the run itself failed");
  assert.equal(states.second, "duplicated");
  assert.equal(states.quiet, "quiet");
  assert.equal(states[`missed:task-1:${at(180)}`], "missed");
});

test("the health route refuses bad ids and clamps the number of dots", async (t) => {
  const file = join(await root(t), "history.json");
  const routes = createRoutineHistoryRoutes({ rpc: async () => t3(() => []).client, file });
  const base = await serve(t, routes);
  assert.equal((await fetch(`${base}/health`)).status, 400);
  assert.equal((await fetch(`${base}/health?tasks=${encodeURIComponent("../x y")}`)).status, 400);
  assert.equal((await fetch(`${base}/health?tasks=a`, { method: "POST" })).status, 405);
  const body = await (await fetch(`${base}/health?tasks=a&n=9999`)).json();
  assert.deepEqual(body.tasks.a, { dots: [], missed: null });
});
