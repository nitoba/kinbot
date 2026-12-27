import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueueActions } from "../src/lib/kinbot/queueActions.ts";

class Refused extends Error {}

/** T3 as it answers these commands (checked against the installed one): what isn't queued is refused, and an id once refused stays so. */
function fakeT3(status: Record<string, string>) {
  const receipts = new Map<string, "taken" | "refused">();
  const world = {
    status,
    sent: [] as Record<string, unknown>[],
    lose: false,
    away: false,
    steers: true,
    paused: false,
    ids: 0,
    delivered: 0,
  };
  const actions = createQueueActions({
    id: () => `id-${++world.ids}`,
    refresh: () => {},
    refused: (error) => error instanceof Refused,
    paused: (error) => error instanceof Refused && error.message.includes("paused"),
    runs: async () => {
      if (world.away) throw new Error("connection lost");
      return Object.entries(world.status).map(([id, now]) => ({ id, status: now }));
    },
    dispatch: async (_thread, command) => {
      world.sent.push(command);
      const id = String(command.commandId);
      const before = receipts.get(id);
      const run = String(command.runId ?? command.queuedRunId);
      const no = (message: string) => {
        receipts.set(id, "refused");
        throw new Refused(message);
      };
      if (before === "refused") no("Previously rejected.");
      if (before !== "taken") {
        if (world.status[run] !== "queued") no(`Run ${run} is not queued.`);
        if (command.type === "queued-message.promote-to-steer" && !world.steers) no("This provider can't be steered.");
        if (world.paused && command.type !== "queued-run.edit") no("Atlas is paused.");
        if (command.type !== "queued-run.edit") delete world.status[run];
        if (command.type === "queued-message.promote-to-steer" || command.type === "queued-run.start")
          world.delivered += 1;
        receipts.set(id, "taken");
      }
      if (world.lose) throw new Error("no answer");
    },
  });
  return { world, actions };
}

test("sent into the answer under way; with none, its turn is now", async () => {
  const busy = fakeT3({ a: "running", b: "queued" });
  assert.equal(await busy.actions.sendNow("t", "b"), "done");
  assert.deepEqual(busy.world.sent, [
    { type: "queued-message.promote-to-steer", queuedRunId: "b", targetRunId: "a", commandId: "id-1" },
  ]);
  const held = fakeT3({ a: "interrupted", b: "queued" });
  assert.equal(await held.actions.sendNow("t", "b"), "done");
  assert.equal(held.world.sent[0]!.type, "queued-run.start");
});

test("what has just gone is said, whatever the button, and nothing goes again", async () => {
  const { world, actions } = fakeT3({ a: "completed", b: "running" });
  assert.equal(await actions.sendNow("t", "b"), "gone");
  assert.equal(world.sent.length, 0, "nothing to ask T3 for");
  assert.equal(await actions.edit("t", "b", "new words"), "gone");
  assert.equal(await actions.remove("t", "b"), "gone");
  assert.equal(world.delivered, 0);
});

test("one taken out on another device isn't said to have been sent", async () => {
  const { world, actions } = fakeT3({ a: "running" });
  assert.equal(await actions.sendNow("t", "b"), "left");
  assert.equal(await actions.edit("t", "b", "new words"), "left");
  assert.equal(world.delivered, 0);
});

test("an answer that never came: the same id again, one delivery", async () => {
  const { world, actions } = fakeT3({ a: "running", b: "queued" });
  world.lose = true;
  assert.equal(await actions.remove("t", "b"), "unknown");
  world.lose = false;
  assert.equal(await actions.remove("t", "b"), "done");
  assert.deepEqual(
    world.sent.map((one) => one.commandId),
    ["id-1", "id-1"],
  );
  const other = fakeT3({ a: "running", b: "queued" });
  other.world.lose = true;
  assert.equal(await other.actions.sendNow("t", "b"), "unknown");
  other.world.lose = false;
  // The same command again: T3 answers that it took it, and it isn't sent a second time.
  assert.equal(await other.actions.sendNow("t", "b"), "done");
  assert.equal(other.world.delivered, 1);
});

test("back to a change whose answer was lost, after another one was saved: it is a new change", async () => {
  const { world, actions } = fakeT3({ a: "running", b: "queued" });
  world.lose = true;
  assert.equal(await actions.edit("t", "b", "A"), "unknown");
  assert.equal(await actions.edit("t", "b", "A"), "unknown");
  world.lose = false;
  assert.equal(await actions.edit("t", "b", "B"), "done");
  assert.equal(await actions.edit("t", "b", "A"), "done");
  assert.deepEqual(
    world.sent.map(({ text, commandId }) => [text, commandId]),
    [
      ["A", "id-1"],
      ["A", "id-1"],
      ["B", world.sent[2]!.commandId],
      ["A", world.sent[3]!.commandId],
    ],
  );
  assert.equal(new Set(world.sent.map(({ commandId }) => commandId)).size, 3);
});

test("refused while still in line: it stays there, and the next press has a new id", async () => {
  const { world, actions } = fakeT3({ a: "running", b: "queued" });
  world.steers = false;
  assert.equal(await actions.sendNow("t", "b"), "refused");
  world.steers = true;
  assert.equal(await actions.sendNow("t", "b"), "done");
  assert.notEqual(world.sent[0]!.commandId, world.sent[1]!.commandId);
});

test("sent now while its bot is paused: it stays in line, and why is said", async () => {
  const { world, actions } = fakeT3({ b: "queued" });
  world.paused = true;
  assert.equal(await actions.sendNow("t", "b"), "paused");
  assert.equal(world.status.b, "queued");
  assert.equal(await actions.edit("t", "b", "Other words"), "done", "changing it starts nothing");
  world.paused = false;
  assert.equal(await actions.sendNow("t", "b"), "done");
  assert.equal(world.delivered, 1);
});

test("T3 away: nothing is claimed", async () => {
  const { world, actions } = fakeT3({ b: "queued" });
  world.away = true;
  assert.equal(await actions.sendNow("t", "b"), "unknown");
  assert.equal(world.sent.length, 0);
});
