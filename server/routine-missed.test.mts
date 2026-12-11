// a routine slot T3 passed over, read from T3's own words and timestamps when the gateway starts (and on every task
// snapshot), saved so it is found once, and served with the health dots (#58). This models T3's real scheduler (read in
// its code): only a fixed-time task is marked missed, after 10 minutes' grace, by T3 itself; an interval or one-time task
// runs when T3 is back; a slot whose previous run is still queued is skipped; an edit, a pause and a resume recompute the
// next run from now and are no miss.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { T3_HELD_ERROR, T3_MISSED_ERROR } from "../shared/routine-run-state.mts";
import { createDatabase } from "./db.mts";
import {
  createRoutineHistory,
  createRoutineHistoryRoutes,
  type RoutineHistoryRow,
  type RoutineTask,
} from "./routine-history.mts";
import { later } from "./test-cleanup.mts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-07T08:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();
/** A daily 09:00 routine as T3 shows it: the slot is at(60); it last ran yesterday. */
const task = (over: Partial<RoutineTask> = {}): RoutineTask => ({
  id: "task-1",
  projectId: "project",
  threadId: "thread",
  title: "Daily brief",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  nextRunAt: at(60),
  lastRunAt: at(-1380),
  lastRunStatus: "succeeded",
  lastRunError: null,
  updatedAt: at(-1380),
  runCount: 12,
  ...over,
});
/** What T3 writes when it is back 40 minutes late: the slot moves a day on, the last run stays, its words are set. */
const t3Missed = (over: Partial<RoutineTask> = {}): RoutineTask =>
  task({
    nextRunAt: at(60 + 1440),
    lastRunStatus: "failed",
    lastRunError: T3_MISSED_ERROR,
    updatedAt: at(100),
    ...over,
  });

async function root(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "routine-missed-"));
  later(t, () => rm(dir, { recursive: true, force: true }));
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
const statuses = async (history: ReturnType<typeof life>["history"], taskId = "task-1") =>
  (await history.get(taskId)).rows.map((row) => row.status);

test("T3 wrote that it missed the slot while the gateway was away: one miss at that slot, found once, across starts", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 30).history.consumeTasks([task()]); // before the stop: the slot is at 09:00
  const back = life(file, 420); // the gateway is back at 15:00; T3 was back at 08:40 and wrote its words
  await back.history.consumeTasks([t3Missed()]);
  assert.equal(back.missed.length, 1);
  const row = back.missed[0].row;
  assert.deepEqual(
    {
      id: row.id,
      taskId: row.taskId,
      at: row.at,
      status: row.status,
      source: row.source,
      threadId: row.threadId,
      meta: row.meta,
    },
    {
      id: `missed:task-1:${at(60)}`,
      taskId: "task-1",
      at: at(60),
      status: "missed",
      source: "reconcile",
      threadId: null,
      meta: { proof: "t3", count: 1 },
    },
  );
  assert.equal(back.missed[0].task.title, "Daily brief");
  assert.ok(back.changes() > 0, "the open pages are told");
  await back.history.consumeTasks([t3Missed()]);
  const again = life(file, 430);
  await again.history.consumeTasks([t3Missed()]);
  assert.deepEqual([back.missed.length, again.missed.length], [1, 0]);
  assert.deepEqual(await statuses(again.history), ["missed"], "and it is kept across the start");
});

test("a slot 2 to 10 minutes late is only late: no miss, no push, before or after T3 runs it", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 30).history.consumeTasks([task()]);
  // A laptop wakes at 09:05 for a 09:00 routine: the gateway reconnects (a new life) and T3 has not run it yet.
  const wake = life(file, 65);
  await wake.history.consumeTasks([task()]);
  await life(file, 69).history.consumeTasks([task()]);
  assert.deepEqual(wake.missed, []);
  assert.deepEqual(await statuses(wake.history), []);
  // T3 runs it late, and moves on.
  const after = life(file, 66);
  await after.history.consumeTasks([
    task({ nextRunAt: at(60 + 1440), lastRunAt: at(65.2), lastRunStatus: "running", updatedAt: at(65.2) }),
  ]);
  await after.history.consumeTasks([
    task({
      nextRunAt: at(60 + 1440),
      lastRunAt: at(65.2),
      lastRunStatus: "succeeded",
      updatedAt: at(66),
      runCount: 13,
    }),
  ]);
  assert.deepEqual(after.missed, []);
  assert.deepEqual(
    (await after.history.get("task-1")).rows.map((row) => row.status),
    ["dispatched"],
    "only the dispatch, no missed row",
  );
});

test("T3 not firing at all is found only after its grace and a margin, and taken back if a run follows", async (t) => {
  const file = join(await root(t), "history.json");
  const first = life(file, 70);
  await first.history.consumeTasks([task()]);
  assert.deepEqual(first.missed, [], "10 minutes late: T3 still has time");
  const stalled = life(file, 74);
  await stalled.history.consumeTasks([task()]);
  assert.equal(stalled.missed.length, 1);
  assert.deepEqual([stalled.missed[0].row.at, stalled.missed[0].row.meta?.proof], [at(60), "inferred"]);
  // T3 was only slow: it runs the slot. The inferred miss goes.
  const slow = life(file, 80);
  await slow.history.consumeTasks([
    task({ nextRunAt: at(60 + 1440), lastRunAt: at(76), lastRunStatus: "running", updatedAt: at(76) }),
  ]);
  assert.deepEqual(await statuses(slow.history), [], "the row is taken back, and nothing is announced twice");
  assert.deepEqual(slow.missed, []);
});

test("an inferred miss T3 then confirms in its own words is upgraded, not announced again", async (t) => {
  const file = join(await root(t), "history.json");
  const stalled = life(file, 74);
  await stalled.history.consumeTasks([task()]);
  assert.equal(stalled.missed.length, 1);
  await stalled.history.consumeTasks([t3Missed()]);
  const rows = (await stalled.history.get("task-1")).rows;
  assert.deepEqual(
    rows.map((row) => [row.status, row.meta?.proof]),
    [["missed", "t3"]],
  );
  assert.equal(stalled.missed.length, 1, "one push");
});

test("a task whose next run is stale but that T3 is running, or an interval one, is not missed", async (t) => {
  const file = join(await root(t), "history.json");
  const back = life(file, 600);
  await back.history.consumeTasks([
    task({ id: "running", lastRunStatus: "running" }),
    task({ id: "every", schedule: { type: "interval", everyMs: 3_600_000 } }),
    task({ id: "once", schedule: { type: "once" } }),
  ]);
  assert.deepEqual(back.missed, [], "T3 runs an interval or one-time task when it is back; a running one is not due");
});

test("T3's own missed words leave the previous run's dispatch row as it was (no old run rewritten as failed)", async (t) => {
  const file = join(await root(t), "history.json");
  const back = life(file, 30);
  // Yesterday's run was dispatched and went well.
  await back.history.consumeTasks([task({ lastRunStatus: "running" })]);
  await back.history.consumeTasks([task({ lastRunStatus: "succeeded" })]);
  assert.deepEqual(await statuses(back.history), ["dispatched"]);
  // Today T3 passes the slot over: failed, its words, the same lastRunAt.
  await back.history.consumeTasks([t3Missed()]);
  const rows = (await back.history.get("task-1")).rows;
  assert.deepEqual(rows.map((row) => [row.id.split(":")[0], row.status]).toSorted(), [
    ["dispatch", "dispatched"],
    ["missed", "missed"],
  ]);
  assert.equal(back.missed.length, 1);
});

test("an edit or a pause and resume while the gateway was away is no miss, even with T3's old words still on the task", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 30).history.consumeTasks([task()]);
  // Edited to 10:00 while away: the next run is from now, updatedAt is after the slot we remembered.
  const edited = life(file, 120);
  await edited.history.consumeTasks([
    task({ schedule: { type: "fixed_time", timeOfDay: "10:00" }, nextRunAt: at(120 + 1440), updatedAt: at(100) }),
  ]);
  assert.deepEqual(edited.missed, []);
  // Paused and resumed while away (what a spend cap does): the same.
  await life(file, 125).history.consumeTasks([task()]);
  const resumed = life(file, 300);
  await resumed.history.consumeTasks([task({ nextRunAt: at(1440 + 60), updatedAt: at(200) })]);
  assert.deepEqual(resumed.missed, []);
  // An old miss still written on the task, then edited or resumed: its words are not new.
  const old = life(file, 500);
  await old.history.consumeTasks([t3Missed()]);
  assert.equal(old.missed.length, 1, "control: the first sight of T3's words is a miss");
  const afterwards = life(file, 900);
  await afterwards.history.consumeTasks([t3Missed({ nextRunAt: at(60 + 2880), updatedAt: at(800) })]);
  await afterwards.history.consumeTasks([
    t3Missed({ schedule: { type: "fixed_time", timeOfDay: "11:00" }, nextRunAt: at(180 + 2880), updatedAt: at(850) }),
  ]);
  assert.equal(afterwards.missed.length, 0);
});

test("a spend cap's pause and resume is no miss: the pause forgets the slot, the resume expects the next one", async (t) => {
  const file = join(await root(t), "history.json");
  const seen = life(file, 30);
  await seen.history.consumeTasks([task()]);
  await seen.history.consumeTasks([task({ enabled: false, nextRunAt: null, updatedAt: at(35) })]); // the cap pauses it
  const afterwards = life(file, 700); // long after the slot
  await afterwards.history.consumeTasks([task({ enabled: false, nextRunAt: null, updatedAt: at(35) })]);
  await afterwards.history.consumeTasks([task({ nextRunAt: at(60 + 1440), updatedAt: at(699) })]); // the cap lifts: next run from now
  await afterwards.history.consumeTasks([task({ nextRunAt: at(60 + 1440), updatedAt: at(699) })]);
  assert.deepEqual(afterwards.missed, []);
  assert.deepEqual(await statuses(afterwards.history), []);
});

test("a slot skipped because the previous run was still queued is no miss; a held one is a skip, with no push", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 30).history.consumeTasks([task()]);
  // Queued: T3 moves the slot on at its time and writes nothing else.
  const queued = life(file, 62);
  await queued.history.consumeTasks([task({ nextRunAt: at(60 + 1440), updatedAt: at(60) })]);
  await life(file, 900).history.consumeTasks([task({ nextRunAt: at(60 + 1440), updatedAt: at(60) })]);
  assert.deepEqual(queued.missed, []);
  assert.deepEqual(await statuses(queued.history), []);
  // Held: T3 writes its other words.
  const file2 = join(await root(t), "history.json");
  await life(file2, 30).history.consumeTasks([task()]);
  const held = life(file2, 62);
  await held.history.consumeTasks([
    task({ nextRunAt: at(60 + 1440), lastRunStatus: "failed", lastRunError: T3_HELD_ERROR, updatedAt: at(60) }),
  ]);
  assert.deepEqual(await statuses(held.history), ["skipped"]);
  assert.deepEqual(held.missed, [], "no push for a skip");
  const routes = (await held.history.health(["task-1"], 7, () => 300_000)) as Record<
    string,
    { dots: Array<{ state: string }>; missed: string | null }
  >;
  assert.deepEqual(
    [routes["task-1"].dots.map((dot) => dot.state), routes["task-1"].missed],
    [["skipped"], null],
    "a dot, never an open miss",
  );
});

test("a miss older than a week is kept in the runs but nobody is pushed about it", async (t) => {
  const file = join(await root(t), "history.json");
  await life(file, 30).history.consumeTasks([task()]);
  const back = life(file, 8 * 1440);
  await back.history.consumeTasks([t3Missed({ updatedAt: at(8 * 1440 - 10) }), task({ id: "other" })]);
  assert.deepEqual(back.missed, [], "no push");
  assert.deepEqual(await statuses(back.history), ["missed"], "still a row");
  const health = (await back.history.health(["task-1"], 7, () => 300_000))["task-1"];
  assert.equal(health.missed, null, "and not waiting on anyone");
  // A recent one pushes.
  const fresh = life(file, 8 * 1440);
  await fresh.history.consumeTasks([t3Missed({ id: "fresh", updatedAt: at(8 * 1440 - 10) })]);
  assert.equal(fresh.missed.length, 1);
});

test("several days passed while T3 was off are one miss with the number of slots, in T3's zone", async (t) => {
  const file = join(await root(t), "history.json");
  const slot = "2026-12-01T12:00:00.000Z"; // 09:00 in America/Fortaleza
  const daily = { type: "fixed_time", timeOfDay: "09:00" };
  const watching = createRoutineHistory({ file, now: () => "2026-11-30T20:00:00.000Z" });
  await watching.consumeTasks(
    [
      task({
        schedule: daily,
        nextRunAt: slot,
        lastRunAt: "2026-11-30T12:00:00.000Z",
        updatedAt: "2026-11-30T12:00:00.000Z",
      }),
    ],
    "America/Fortaleza",
  );
  const missed: RoutineHistoryRow[] = [];
  const back = createRoutineHistory({
    file,
    now: () => "2026-12-03T20:30:00.000Z",
    onMissed: (row) => missed.push(row),
  });
  await back.consumeTasks(
    [
      task({
        schedule: daily,
        nextRunAt: "2026-12-04T12:00:00.000Z",
        lastRunAt: "2026-11-30T12:00:00.000Z",
        lastRunStatus: "failed",
        lastRunError: T3_MISSED_ERROR,
        updatedAt: "2026-12-03T20:00:00.000Z",
      }),
    ],
    "America/Fortaleza",
  );
  assert.deepEqual([missed.length, missed[0].at, missed[0].meta?.count], [1, slot, 3]);
  const health = (await back.health(["task-1"], 7, () => 300_000))["task-1"];
  assert.equal(health.missedCount, 3);
});

/** A history whose clock the test moves, with a missed row of `task-1` already in it. */
async function watched(t: TestContext) {
  const file = join(await root(t), "history.json");
  let minutes = 120;
  const missed: RoutineHistoryRow[] = [];
  const history = createRoutineHistory({ file, now: () => at(minutes), onMissed: (row) => missed.push(row) });
  const list = (...tasks: RoutineTask[]) => history.consumeTasks(tasks);
  await list(task(), task({ id: "task-2" }));
  await list(t3Missed(), task({ id: "task-2" }));
  assert.deepEqual(await statuses(history), ["missed"], "control: the routine has history");
  return { file, history, list, missed, clock: (to: number) => void (minutes = to) };
}

test("an empty snapshot keeps the history: T3 sends [] while it starts, and that is not 'all deleted'", async (t) => {
  const { history, list, clock } = await watched(t);
  for (const minute of [121, 125, 200, 400]) {
    clock(minute);
    await list();
  }
  assert.deepEqual(await statuses(history), ["missed"]);
  // And it is not a run of snapshots that counts: an empty one between breaks it.
  clock(500);
  await list(task({ id: "task-2" }));
  clock(501);
  await list();
  clock(640);
  await list(task({ id: "task-2" }));
  assert.deepEqual(
    await statuses(history),
    ["missed"],
    "one absence before and one after an empty list is not two in a row",
  );
});

test("one partial snapshot keeps the history, and so do many inside two minutes; the routine coming back starts over", async (t) => {
  const { history, list, clock } = await watched(t);
  clock(121);
  await list(task({ id: "task-2" })); // task-1 is left out once
  assert.deepEqual(await statuses(history), ["missed"]);
  clock(121.5);
  await list(task({ id: "task-2" }));
  clock(122.5);
  await list(task({ id: "task-2" })); // three in a row, but not two minutes
  assert.deepEqual(await statuses(history), ["missed"]);
  clock(300);
  await list(t3Missed(), task({ id: "task-2" })); // it is back: whatever happened before is forgotten
  clock(301);
  await list(task({ id: "task-2" }));
  clock(302.5);
  await list(task({ id: "task-2" }));
  assert.deepEqual(
    await statuses(history),
    ["missed"],
    "the absence began again at 301: two snapshots, but only a minute and a half",
  );
});

test("a real deletion, absent from two snapshots over two minutes, clears the rows and what was remembered", async (t) => {
  const { file, history, list, clock } = await watched(t);
  clock(121);
  await list(task({ id: "task-2" }));
  assert.deepEqual(await statuses(history), ["missed"]);
  clock(123.5); // two minutes and a half after the first sight of its absence
  await list(task({ id: "task-2" }));
  assert.deepEqual(await statuses(history), [], "gone");
  const next = life(file, 130);
  await next.history.consumeTasks([task({ id: "task-1", nextRunAt: at(60 + 1440) }), task({ id: "task-2" })]);
  assert.deepEqual(next.missed, [], "nothing is remembered of the deleted routine");
  assert.deepEqual(await statuses(next.history), [], "and nothing was kept on disk");
});

test("an explicit delete (remove) clears a routine at once, whatever the snapshots say", async (t) => {
  const { history } = await watched(t);
  await history.remove("task-1");
  assert.deepEqual(await statuses(history), []);
});

test("without the fields T3 sends a task is never judged (older T3 versions, the old counter test)", async (t) => {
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

test("a missed slot is saved in the database with the runs already there, and what is remembered survives a restart", async (t) => {
  const dir = await root(t);
  const db = createDatabase(join(dir, "t.db"));
  later(t, () => db.close());
  const file = join(dir, "history.json");
  const before = life(file, 30, { db });
  await before.history.consumeTasks([task()]);
  // A real run of another day is already in the table, with its dispatch time.
  const ms = Date.parse(at(-1380));
  await before.history.consumeProjection(
    {
      messages: [{ id: `scheduled-task-message:task-1:${ms}:scheduled`, scheduledTaskId: "task-1" }],
      runs: [
        {
          id: "run-0",
          threadId: "thread",
          userMessageId: `scheduled-task-message:task-1:${ms}:scheduled`,
          requestedAt: at(-1380),
          startedAt: at(-1379),
          status: "completed",
        },
      ],
    },
    new Set(["task-1"]),
  );
  const back = life(file, 420, { db });
  await back.history.consumeTasks([t3Missed()]);
  assert.equal(back.missed.length, 1);
  const stored = db.raw.prepare("SELECT status, source, meta FROM routine_history ORDER BY at").all() as Array<{
    status: string;
    source: string;
    meta: string | null;
  }>;
  assert.deepEqual(
    stored.map((row) => [row.status, row.source, JSON.parse(row.meta ?? "{}")]),
    [
      ["completed", "execution", { dispatchedAt: at(-1380) }],
      ["missed", "reconcile", { proof: "t3", count: 1 }],
    ],
    "the table was rewritten with both, the earlier run not lost, and each keeps what it carries",
  );
  const third = life(file, 430, { db });
  assert.deepEqual(await statuses(third.history), ["missed", "completed"]);
  await third.history.consumeTasks([t3Missed()]);
  assert.deepEqual(third.missed, [], "found once");
});

test("a table from before the numbers a run carries gets its column, and its rows stay", async (t) => {
  const dir = await root(t);
  const old = new DatabaseSync(join(dir, "t.db"));
  old.exec(
    "CREATE TABLE routine_history (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, trigger_type TEXT NOT NULL, thread_id TEXT, run_id TEXT, source TEXT NOT NULL)",
  );
  old
    .prepare(
      "INSERT INTO routine_history VALUES ('execution:t:r', 'task-1', ?, 'completed', 'scheduled', 't', 'r', 'execution')",
    )
    .run(at(-60));
  old.close();
  const db = createDatabase(join(dir, "t.db"));
  later(t, () => db.close());
  const history = createRoutineHistory({ file: join(dir, "h.json"), db, now: () => at(0) });
  assert.deepEqual(await statuses(history), ["completed"]);
  await history.consumeTasks([t3Missed()]);
  assert.deepEqual(await statuses(history), ["missed", "completed"]);
});

test("removing a routine forgets its missed slots and what it expected", async (t) => {
  const file = join(await root(t), "history.json");
  const seeing = life(file, 420);
  await seeing.history.consumeTasks([t3Missed()]);
  await seeing.history.remove("task-1");
  assert.deepEqual((await seeing.history.get("task-1")).rows, []);
  const next = life(file, 430);
  await next.history.consumeTasks([t3Missed()]);
  assert.equal(next.missed.length, 1, "a new routine with the same id starts again, from what T3 says now");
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
  later(t, () => {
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
  assert.deepEqual(body.tasks.a, { dots: [], missed: null, missedCount: 0 });
});

test("the health route reads when T3 dispatched a run: queued runs an interval apart are not 'ran twice', a slot run twice is", async (t) => {
  const file = join(await root(t), "history.json");
  const ms = (minutes: number) => Date.parse(at(minutes));
  const run = (id: string, taskId: string, dispatched: number, started: number) => ({
    id,
    threadId: "thread",
    userMessageId: `scheduled-task-message:${taskId}:${ms(dispatched)}:scheduled`,
    requestedAt: at(dispatched),
    startedAt: at(started),
    status: "completed",
  });
  const msg = (taskId: string, dispatched: number) => ({
    id: `scheduled-task-message:${taskId}:${ms(dispatched)}:scheduled`,
    scheduledTaskId: taskId,
  });
  const projection = {
    // Every 30 minutes: the first run held the thread for 29 minutes, so the second started right after it.
    messages: [msg("queued", -60), msg("queued", -30), msg("twice", -60), msg("twice", -59.5)],
    runs: [
      run("q1", "queued", -60, -60),
      run("q2", "queued", -30, -1),
      run("t1", "twice", -60, -60),
      run("t2", "twice", -59.5, -59.4),
    ],
  };
  const every = { type: "interval", everyMs: 30 * MIN };
  const fake = t3(
    () => [
      task({ id: "queued", schedule: every, nextRunAt: at(300) }),
      task({ id: "twice", schedule: every, nextRunAt: at(300) }),
    ],
    { thread: projection },
    [{ id: "thread", projectId: "project", updatedAt: at(-1) }],
  );
  const routes = createRoutineHistoryRoutes({ rpc: async () => fake.client, file, now: () => at(20), watchMs: 20 });
  const base = await serve(t, routes);
  routes.start();
  await waitFor(async () => {
    const health = await (await fetch(`${base}/health?tasks=queued,twice`)).json();
    return (health.tasks.queued?.dots.length ?? 0) === 2 && (health.tasks.twice?.dots.length ?? 0) === 2;
  });
  const health = await (await fetch(`${base}/health?tasks=queued,twice`)).json();
  assert.deepEqual(
    health.tasks.queued.dots.map((dot: { state: string }) => dot.state),
    ["ok", "ok"],
  );
  assert.deepEqual(
    health.tasks.twice.dots.map((dot: { state: string }) => dot.state),
    ["ok", "duplicated"],
  );
});
