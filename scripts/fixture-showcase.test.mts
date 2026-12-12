// The `showcase` fixture scenario (the landing page's screenshots): five bots with their own names, long invented
// conversations, an approval and a question waiting, a room, and none of the fixture's placeholder words on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { SHOWCASE_SAMPLES, seedShowcaseRoom, showcaseRoomReply } from "./fixture-showcase.mts";

type Json = any;

test(
  "showcase scenario: five named bots, work waiting, a quiet room, and no placeholder words",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "showcase" });
    try {
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      assert.deepEqual(bots.map((bot) => bot.name).toSorted(), SHOWCASE_SAMPLES.map((bot) => bot.name).toSorted());
      assert.doesNotMatch(JSON.stringify(bots), /Sample|Fixture|Disposable|Alpha|Beta|Gamma/);
      const settings = (await fixture.request("/api/settings")).body;
      assert.equal(settings.userName, "Sam");
      assert.equal(settings.theme, "dark");
      await seedShowcaseRoom(fixture); // like the other room scenarios, made through the gateway after it starts (not by createFixture)
      const rooms = (await fixture.request("/api/rooms")).body.rooms as Json[];
      assert.deepEqual(
        rooms.map((room) => room.name),
        ["offsite"],
      );
    } finally {
      await fixture.close();
    }
  },
);

test("showcase scenario: a room member answers in the bot's own words, never the fixture's scripted line", () => {
  for (const name of ["Atlas", "Nina", "Finanças", "Someone else"]) {
    const reply = showcaseRoomReply(name, "Plan the offsite");
    assert.ok(reply.length > 80, `${name}: a long reply`);
    assert.doesNotMatch(reply, /scripted|fixture/i);
  }
});
