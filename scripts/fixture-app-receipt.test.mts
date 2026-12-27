// The receipt through the real gateway (the `app-receipt` scenario): what it says of a chat, and an Undo that reaches the app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

test("app-receipt: a chat's receipt, and a press that puts the thing back in the app, once", async (t) => {
  const fixture = await createFixture({ scenario: "app-receipt" });
  t.after(() => fixture.close());
  const lines = async () => (await fixture.request("/api/receipts?thread=rcp-dentist")).body.lines as any[];
  const before = await lines();
  assert.deepEqual(
    before.map((line) => [line.what.kind, line.way]),
    [
      ["event", "undo"],
      ["mail-sent", "none"],
      ["sheet", "ask"],
      ["mail-marked", "undo"],
    ],
  );
  assert.ok(!JSON.stringify(before).includes("calendarId"), "what is kept to undo it isn't told");
  const [event, mail, , read] = before;
  const press = (line: any) => fixture.request(`/api/receipts/${line.id}/undo`, "POST", {});
  const [one, two] = await Promise.all([press(event), press(event)]);
  assert.deepEqual([one.body.line.undo.state, two.body.line.undo.state], ["done", "done"]);
  assert.equal((await press(read)).body.line.undo.state, "done");
  const refused = await press(mail);
  assert.deepEqual([refused.status, refused.body.code], [409, "cant"]);
  const { google } = fixture.receiptApps!;
  assert.equal(google.events.get("dentist")!.status, "cancelled");
  const [gym] = (await fixture.request("/api/receipts?thread=rcp-week")).body.lines;
  assert.equal((await press(gym)).body.line.undo.state, "done");
  assert.equal(google.events.get("gym")!.start.dateTime, gym.what.before.start.at, "a changed time goes back");
  assert.ok([...google.mails.values()].every(({ labelIds }) => labelIds.includes("UNREAD")));
  // It is still said after a restart.
  await fixture.restart();
  assert.deepEqual(
    (await lines()).map((line) => line.undo?.state ?? null),
    ["done", null, null, "done"],
  );
});

test("app-receipt: Undo is the person's, not the bot's: it works while the bot is paused", async (t) => {
  const fixture = await createFixture({ scenario: "app-receipt" });
  t.after(() => fixture.close());
  const [event] = (await fixture.request("/api/receipts?thread=rcp-dentist")).body.lines;
  const paused = await fixture.request(`/api/bots/${event.bot.slug}/pause`, "POST", { until: null, running: "finish" });
  assert.equal(paused.body.pause.phase, "paused", JSON.stringify(paused.body));
  const pressed = await fixture.request(`/api/receipts/${event.id}/undo`, "POST", {});
  assert.deepEqual([pressed.status, pressed.body.line.undo.state], [200, "done"]);
  assert.equal(fixture.receiptApps!.google.events.get("dentist")!.status, "cancelled");
});
