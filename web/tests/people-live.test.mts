// (organizations stage 2.5, 2.6) What the page does with the gateway's live events for a room it has open: the pure part. A new or
// changed message, one bot's part of an answer at its place, the words of a reply when the event carries only their tail, and a
// request to read the room again when the page can't follow.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RoomLiveEvent } from "../../shared/room-people.mts";
import { applyLive, replyText } from "../src/lib/kinbot/people/roomLiveModel.ts";
import { replyShows } from "../src/lib/kinbot/people/roomFeed.ts";

const reply = (over: object = {}) => ({
  slug: "alpha",
  name: "Alpha",
  status: "working" as const,
  text: "",
  startedAt: null,
  at: null,
  progress: null,
  files: [],
  ...over,
});
const turn = (id: string, over: object = {}) => ({
  id,
  at: "2026-12-18T20:00:00.000Z",
  text: `message ${id}`,
  mentions: [],
  replyTo: null,
  status: "running" as const,
  runs: [{ slug: "alpha" }],
  attachments: [],
  replies: [],
  ...over,
});
type Room = { id: string; name: string; turns: ReturnType<typeof turn>[] };
const room = (turns: object[] = []) => ({ id: "r1", name: "Casa", turns }) as unknown as Room;
const event = (e: object) => e as RoomLiveEvent;

test("a message that is new is added at the end; one that changed keeps the replies the page has", () => {
  const first = applyLive(room(), event({ type: "turn", roomId: "r1", turn: turn("t1") }));
  assert.deepEqual(
    first.room.turns.map((one) => one.id),
    ["t1"],
  );
  const withReply = applyLive(
    first.room,
    event({ type: "reply", roomId: "r1", turnId: "t1", index: 0, reply: reply({ text: "hi" }) }),
  );
  const changed = applyLive(
    withReply.room,
    event({ type: "turn", roomId: "r1", turn: turn("t1", { status: "done" }) }),
  );
  assert.equal(changed.room.turns[0]!.status, "done");
  assert.equal(
    changed.room.turns[0]!.replies?.[0]?.text,
    "hi",
    "the answer is not lost when the message's status changes",
  );
  const second = applyLive(changed.room, event({ type: "turn", roomId: "r1", turn: turn("t2") }));
  assert.deepEqual(
    second.room.turns.map((one) => one.id),
    ["t1", "t2"],
  );
});

test("an event of another room changes nothing", () => {
  const before = room([turn("t1")]);
  assert.equal(applyLive(before, event({ type: "turn", roomId: "other", turn: turn("t9") })).room, before);
  assert.equal(
    applyLive(before, event({ type: "reply", roomId: "other", turnId: "t1", index: 0, reply: reply() })).room,
    before,
  );
  assert.equal(applyLive(before, event({ type: "requests", roomId: "r1", requests: [] })).room, before);
});

test("a bot's part is set at its place, its words come whole or as a tail, and a tail that doesn't follow asks to read the room again", () => {
  let now = room([turn("t1")]);
  const say = (index: number, over: object) => {
    const applied = applyLive(now, event({ type: "reply", roomId: "r1", turnId: "t1", index, reply: over }));
    now = applied.room;
    return applied;
  };
  say(
    0,
    reply({
      status: "working",
      progress: { steps: [{ kind: "read", count: 3 }], tools: [], now: "read", waitingOn: null },
    }),
  );
  assert.equal(now.turns[0]!.replies![0]!.progress?.steps[0]?.count, 3);
  say(0, reply({ text: "Deu R$ 12", partial: true }));
  const tail = say(0, { ...reply(), text: undefined, textFrom: 9, textAppend: ".400" });
  assert.equal(tail.resync, undefined);
  assert.equal(now.turns[0]!.replies![0]!.text, "Deu R$ 12.400");
  assert.ok(!("textFrom" in now.turns[0]!.replies![0]!), "what is kept is a reply, not a delta");
  say(1, reply({ slug: "beta", name: "Beta", status: "done", text: "ok" }));
  assert.deepEqual(
    now.turns[0]!.replies!.map((one) => one.slug),
    ["alpha", "beta"],
  );
  const rewritten = say(0, reply({ status: "done", text: "Deu R$ 12.400 no mês." }));
  assert.equal(rewritten.resync, undefined);
  assert.equal(now.turns[0]!.replies![0]!.text, "Deu R$ 12.400 no mês.");
  // A tail after words the page doesn't have, a reply to a message it doesn't have, a place that skips one: read the room again.
  assert.equal(say(0, { ...reply(), text: undefined, textFrom: 99, textAppend: "x" }).resync, true);
  assert.equal(
    applyLive(now, event({ type: "reply", roomId: "r1", turnId: "nope", index: 0, reply: reply() })).resync,
    true,
  );
  assert.equal(say(5, reply()).resync, true);
});

test("the words of a reply event: whole, or the tail after what the page has", () => {
  assert.equal(replyText(undefined, { ...reply(), text: "whole" }), "whole");
  assert.equal(replyText("abc", { ...reply(), text: undefined, textFrom: 3, textAppend: "def" }), "abcdef");
  assert.equal(replyText("abcdef", { ...reply(), text: undefined, textFrom: 3, textAppend: "XY" }), "abcXY");
  assert.equal(replyText("ab", { ...reply(), text: undefined, textFrom: 3, textAppend: "def" }), null);
  assert.equal(replyText(undefined, { ...reply(), text: undefined, textFrom: 0, textAppend: "x" }), null);
  assert.equal(replyText("a", { ...reply(), text: undefined }), null);
});

test("a reply is drawn when it has words, files, or the bot is at work; one a bot could not reach is told by the message", () => {
  assert.equal(replyShows(reply({ status: "working" })), true);
  assert.equal(replyShows(reply({ status: "done", text: "hi" })), true);
  assert.equal(replyShows(reply({ status: "done", files: [{ id: "k" }] })), true);
  assert.equal(replyShows(reply({ status: "failed" })), true);
  assert.equal(replyShows(reply({ status: "done", why: "passed" })), true);
  assert.equal(replyShows(reply({ status: "skipped", reasons: ["codex"] })), false);
  assert.equal(replyShows(reply({ status: "done" })), false);
});
