// Routines that start when something happens, through the real gateway and a fake T3 that takes a webhook routine's calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { seedRoutineTriggers } from "./fixture-routine-triggers.mts";

const until = async (what: string, done: () => Promise<boolean>) => {
  for (let tries = 0; tries < 100; tries++) {
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(what);
};

test("a routine that watches a room answers in it, handed what was said there as data", async (t) => {
  const fixture = await createFixture({ scenario: "routine-triggers" });
  t.after(() => fixture.close());
  const { financeiro } = await seedRoutineTriggers(fixture);
  const { triggers } = (await fixture.request("/api/routine-triggers")).body;
  assert.equal(triggers["routine-decided"].place, "Financeiro");
  assert.equal(triggers["routine-decided"].quiet.state, "counting");

  assert.equal((await fixture.request("/api/routine-triggers/routine-decided/run", "POST", {})).status, 200);
  const room = async () => (await fixture.request(`/api/rooms/${financeiro}`)).body.room;
  await until("the answer reaches the room", async () =>
    (await room()).turns.some((turn: { routine?: object }) => turn.routine),
  );
  const turn = (await room()).turns.find((one: { routine?: object }) => one.routine);
  assert.equal(turn.fromKey, "Resumir o que ficou decidido");
  assert.equal(turn.runs[0].slug, "alpha");
  // T3's side: one call, with the room's words, and the routine's own prompt without them.
  const seen = (await fixture.request("/t3/fixture/interactions")).body;
  const calls = seen.calls.filter((call: { tag: string }) => call.tag === "hook");
  assert.equal(calls.length, 1);
  assert.match(calls[0].about, /pago a AWS hoje/);
  const task = seen.tasks.find((one: { id: string }) => one.id === "routine-decided");
  assert.doesNotMatch(task.prompt, /pago a AWS/);
  // The answer isn't somebody writing: the count goes on from the same message.
  const after = (await fixture.request("/api/routine-triggers")).body.triggers["routine-decided"].quiet;
  assert.equal(after.since, triggers["routine-decided"].quiet.since);
  const history = (await fixture.request("/api/routine-history?task=routine-decided")).body.rows;
  assert.deepEqual(history.find((row: { source: string }) => row.source === "execution").meta.cause, {
    kind: "quiet",
    byHand: true,
  });

  // A room that is deleted, and a bot that isn't in a room.
  assert.equal(
    (
      await fixture.request("/api/routine-triggers/routine-inbox", "PUT", {
        bot: "saude",
        trigger: { kind: "quiet", where: { type: "room", id: financeiro }, minutes: 30 },
      })
    ).status,
    409,
  );
  // One with a time of day answers in the room too, as a bot in it may make one.
  const inRoom = task.threadId;
  assert.equal((await room()).members.find((one: { slug: string }) => one.slug === "alpha").threadId, inRoom);
  const listed = async () => (await fixture.request("/t3/fixture/interactions")).body.tasks as Record<string, any>[];
  const find = async (id: string) => (await listed()).find((one) => one.id === id);
  await fixture.request("/t3/fixture/bind", "POST", { id: "routine-inbox", threadId: inRoom });
  await fixture.request("/t3/fixture/bind", "POST", { stuck: true });
  const refused = await fixture.request(`/api/rooms/${financeiro}`, "DELETE");
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /routine/);
  assert.ok((await room()).members.length, "the room is whole");
  await fixture.request("/t3/fixture/bind", "POST", { stuck: false });
  assert.equal((await fixture.request(`/api/rooms/${financeiro}`, "DELETE")).status, 200);
  assert.equal((await find("routine-inbox"))?.threadId, "thread-alpha");
  assert.equal((await find("routine-decided"))?.threadId, "thread-alpha");
  assert.match((await find("routine-decided"))?.prompt, /Resuma o que foi decidido/);
  await until("the routine says its room is gone", async () => {
    const view = (await fixture.request("/api/routine-triggers")).body.triggers["routine-decided"];
    return view.problem?.why === "gone";
  });
});
