// What a deleted room left in T3 is stopped and deleted by Kinbot (left-cleanup.mts), and shown with a button when it won't go.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { healthNeeds } from "../shared/health.mts";
import type { LateThread } from "./late-work.mts";
import { createLeftCleanup } from "./left-cleanup.mts";
import { createLeftThreads } from "./left-threads.mts";
import { testDir } from "./testdirs.mts";

async function setup(ids = ["room-thread"]) {
  const file = path.join(testDir("left-cleanup-"), "left-threads.json");
  const left = createLeftThreads(file);
  await left.add(ids.map((threadId) => ({ threadId, slug: "ops" })));
  const world = {
    threads: [] as LateThread[],
    held: new Set<string>(),
    /** What T3 refuses. */
    refuse: new Set<string>(),
    down: false,
    bound: false,
    sent: [] as string[],
  };
  const cleanup = createLeftCleanup({
    left,
    threads: async () => {
      if (world.down) throw new Error("T3 timed out");
      return world.threads.map((thread) => ({ ...thread }));
    },
    held: async () => world.held,
    moveRoutines: async () => {
      if (world.bound) throw new Error("a routine is still bound");
    },
    dispatch: async ({ type, threadId }) => {
      world.sent.push(`${type} ${threadId}`);
      const thread = world.threads.find(({ id }) => id === threadId);
      if (!thread || world.refuse.has(type)) throw new Error("T3 refused");
      if (type === "run.interrupt") thread.status = "idle";
      else world.threads = world.threads.filter((one) => one !== thread);
    },
    pauseMs: 0,
    log: () => {},
  });
  return { world, left, cleanup, file };
}
const live = (id: string, more: Partial<LateThread> = {}): LateThread => ({
  id,
  title: "#Finance",
  status: "running",
  activeRunId: `run-${id}`,
  ...more,
});

test("what still runs is stopped with its helpers, then deleted; it stays on record, over a restart too", async () => {
  const { world, left, cleanup, file } = await setup();
  world.threads = [
    live("room-thread"),
    live("helper", { lineage: { parentThreadId: "room-thread" } }),
    live("owners", { title: "Mine" }),
  ];
  await cleanup.pass();
  assert.deepEqual(world.sent, ["run.interrupt room-thread", "run.interrupt helper", "thread.delete room-thread"]);
  assert.equal(world.threads.find(({ id }) => id === "owners")!.status, "running", "nothing else is touched");
  assert.deepEqual(cleanup.checks(), []);
  for (const one of [left, createLeftThreads(file)])
    assert.deepEqual([one.has("room-thread"), one.list()[0]!.gone], [true, true]);
  world.sent = [];
  await cleanup.pass();
  assert.deepEqual(world.sent, [], "deleted once");
});

test("a thread a room still has is never touched, nor any while T3 or the rooms can't be read", async () => {
  const { world, cleanup } = await setup();
  world.threads = [live("room-thread")];
  world.held.add("room-thread");
  await cleanup.pass();
  world.held.clear();
  world.down = true;
  await cleanup.pass();
  assert.deepEqual(world.sent, []);
});

test("one that won't go waits in Needs you, named, with a button that ends it once T3 lets it", async () => {
  const { world, cleanup } = await setup();
  world.threads = [live("room-thread")];
  world.refuse = new Set(["run.interrupt", "thread.delete"]);
  assert.equal(await cleanup.clear(), false);
  const [need] = healthNeeds({ checks: cleanup.checks() });
  assert.match(need!.message, /“#Finance”/);
  assert.doesNotMatch(JSON.stringify(need), /T3/);
  assert.deepEqual(need!.action, { id: "clear-left", label: "Stop and delete" });
  world.down = true;
  await cleanup.pass();
  assert.equal(cleanup.checks().length, 1, "not known to be gone");
  world.down = false;
  world.refuse.clear();
  assert.equal(await cleanup.clear(), true);
  assert.deepEqual(cleanup.checks(), []);
});

test("a routine that can't be moved out keeps the conversation; a private chat's name is never shown; one T3 lacks is done", async () => {
  const { world, left, cleanup } = await setup(["dm", "nowhere"]);
  world.threads = [live("dm", { title: "#a-sos-0123456789ab" })];
  world.bound = true;
  world.refuse.add("run.interrupt");
  await cleanup.pass();
  assert.deepEqual(world.sent, ["run.interrupt dm"]);
  assert.match(cleanup.checks()[0]!.message, /^a private chat /);
  assert.deepEqual(
    left.list().map(({ gone }) => gone),
    [false, true],
  );
  world.refuse.clear();
  assert.equal(await cleanup.clear(), false, "stopped, not deleted yet");
  assert.deepEqual(cleanup.checks(), [], "but in nobody's way");
});
