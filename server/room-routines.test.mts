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
    keepAlone: async (id, personId) => void it.saves.push(`${id} is ${personId}'s alone`),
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
  assert.deepEqual(await routines.moveOut(room), { left: [] });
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
    keepAlone: async () => {},
  });
  await assert.rejects(failing.moveOut(room), { status: 409 });
  assert.deepEqual(
    it.tasks.map((one) => one.threadId),
    ["room-atlas", "room-atlas"],
  );
});

test("a move T3 said it made and didn't is no move", async () => {
  const { routines } = world([task("brief", "room-atlas")], { upsert: async () => {} });
  await assert.rejects(routines.moveOut(room), { status: 409 });
});

test("what is bound to a person's own chat never goes to the owner's, even when nothing says whose it is", async () => {
  const { it, routines } = world([task("anas", "dm"), task("nobodys", "dm")]);
  await routines.moveOut([{ threadId: "dm", slug: "atlas" }], { personal: "ana" });
  assert.deepEqual(
    it.saves,
    ["anas is ana's alone", "anas", "nobodys is ana's alone", "nobodys"],
    "said before it moves",
  );
  assert.deepEqual(
    it.tasks.map((one) => [one.threadId, one.threadMode]),
    [
      [null, "new_thread"],
      [null, "new_thread"],
    ],
  );
});

test("a machine that is away keeps the conversations and is named; one taken out of Kinbot doesn't", async () => {
  let linked = true;
  const { it, routines } = world([], {
    tasks: async (slug) => {
      if (slug === "gone") throw new Error("no answer");
      return it.tasks;
    },
    upsert: async (_slug, save) => {
      it.tasks = it.tasks.map((one) => ({ ...one, ...save, id: one.id }));
    },
    unlinked: async () => !linked,
    nameOf: async () => "Nina",
  });
  it.tasks = [task("brief", "room-atlas")];
  await assert.rejects(routines.moveOut(room), (error: Error & { status?: number }) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /Nina.*didn't answer/);
    return true;
  });
  assert.equal(it.tasks[0]!.threadId, "room-atlas", "and what had moved went back");
  linked = false;
  assert.deepEqual(await routines.moveOut(room), { left: ["room-gone"] });
  assert.equal(it.tasks[0]!.threadId, "atlas-main");
});
