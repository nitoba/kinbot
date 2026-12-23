import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoomRoutines, type BoundTask } from "./room-routines.mts";

const task = (id: string, threadId: string | null, more: object = {}): BoundTask => ({
  id,
  threadId,
  title: id,
  prompt: `do ${id}`,
  enabled: true,
  threadMode: "continue",
  schedule: { type: "fixed_time", timeOfDay: "07:30" },
  projectId: "p",
  ...more,
});
function world(tasks: BoundTask[], over: Partial<Parameters<typeof createRoomRoutines>[0]> = {}) {
  const it = { tasks, saves: [] as string[] };
  const routines = createRoomRoutines({
    tasks: async () => it.tasks,
    upsert: async (_thread, save) => {
      it.saves.push(String(save.id));
      it.tasks = it.tasks.map((one) => (one.id === save.id ? { ...one, ...save, id: one.id } : one));
    },
    mainThread: async (slug) => (slug === "atlas" ? "atlas-main" : null),
    isPersons: (id) => id === "anas",
    ...over,
  });
  return { it, routines };
}
const room = [
  { threadId: "room-atlas", slug: "atlas" },
  { threadId: "room-gone", slug: "gone" },
];

test("every routine bound to a conversation being deleted moves out whole; the others aren't touched", async () => {
  const webhook = { type: "webhook", signature: null };
  const { it, routines } = world([
    task("brief", "room-atlas"),
    task("quiet", "room-atlas", { schedule: webhook, enabled: false }),
    task("anas", "room-atlas"),
    task("orphan", "room-gone"),
    task("other", "elsewhere"),
  ]);
  await routines.moveOut(room);
  assert.deepEqual(
    it.tasks.map((one) => [one.id, one.threadId, one.threadMode, one.enabled]),
    [
      ["brief", "atlas-main", "continue", true],
      ["quiet", "atlas-main", "continue", false],
      // The bot's chat is the owner's: a person's routine never runs in it.
      ["anas", null, "new_thread", true],
      ["orphan", null, "new_thread", true],
      ["other", "elsewhere", "continue", true],
    ],
  );
  assert.deepEqual([it.tasks[0]!.prompt, it.tasks[1]!.schedule], ["do brief", webhook]);
  assert.ok(!it.saves.includes("other"));
});

test("when one can't be moved the others go back, and it says so", async () => {
  const it = { tasks: [task("brief", "room-atlas"), task("digest", "room-atlas")] };
  const upsert = async (_thread: string, save: Record<string, unknown>) => {
    if (save.id === "digest" && save.threadId !== "room-atlas") throw new Error("T3 is away");
    it.tasks = it.tasks.map((one) => (one.id === save.id ? { ...one, ...save, id: one.id } : one));
  };
  const failing = createRoomRoutines({
    tasks: async () => it.tasks,
    upsert,
    mainThread: async () => "atlas-main",
    isPersons: () => false,
  });
  await assert.rejects(failing.moveOut(room), /away/);
  assert.deepEqual(
    it.tasks.map((one) => one.threadId),
    ["room-atlas", "room-atlas"],
  );
});

test("a move T3 said it made and didn't is no move", async () => {
  const { routines } = world([task("brief", "room-atlas")], { upsert: async () => {} });
  await assert.rejects(routines.moveOut(room), /still bound/);
});
