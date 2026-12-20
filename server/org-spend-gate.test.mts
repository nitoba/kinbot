// (organizations stage 3) A limit stops a person's turn where it starts: the room's post (429 `spend-limit`), the bot that answers
// it, and the bot another one brings in (a delegation), but never the server owner's own turn.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { realT3 } from "../scripts/t3-methods.mts";
import type { SpendDecision, SpendLimitRefusal, TurnAttribution } from "../shared/room-people.mts";
import { bots, fakeRuntime, roomWith, roster, waitFor } from "./fake-room-runtime.mts";
import type { MessageAuthor } from "./room-author.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRoomRoutes } from "./rooms-routes.mts";
import { createRooms, validateMembers } from "./rooms.mts";

const ORG = "org_aaaaaaaaaaaa";
const ana: MessageAuthor = { personId: "ana-id", name: "Ana", serverOwner: false, role: "member" };
const bruno: MessageAuthor = { personId: "bruno-id", name: "Bruno", serverOwner: true, role: null };
const RESETS = "2027-01-01T00:00:00.000Z";

/** A gate a test turns: `stopAfter` bots may run, then every ask is refused with `reason`. */
function limit(stopAfter = 0, reason: "person-limit" | "room-limit" | "org-limit" = "person-limit") {
  const asked: TurnAttribution[] = [];
  return {
    asked,
    check: async (attribution: TurnAttribution): Promise<SpendDecision> => {
      asked.push(attribution);
      return asked.length > stopAfter ? { ok: false, reason, resetsAt: RESETS } : { ok: true };
    },
    orgOf: () => ORG,
  };
}

test("a bot of a person's message does not run past a limit, and the turn says which one held it", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const gate = limit(0, "room-limit");
  const rooms = createRooms({ file });
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: gate,
  });
  await engine.send(room.id, { text: "hi @Alpha", mentions: ["alpha"], author: ana });
  await waitFor(async () => (await rooms.get(room.id))!.turns[0]!.status !== "running", "the turn ends");
  assert.equal(runtime.dispatched.length, 0, "no bot ran");
  assert.deepEqual((await rooms.get(room.id))!.turns[0]!.skipped, [{ slug: "alpha", reasons: ["room-limit"] }]);
  // It asked about this person, in this room: never a message's text or a thread.
  assert.deepEqual(gate.asked, [{ orgId: ORG, roomId: room.id, personId: "ana-id", privateChat: false }]);
  await engine.stop(room.id);
  await done();
});

test("a delegation (a bot another brings in) is stopped when the limit is reached between the two", async () => {
  const { room, file, done } = await roomWith({ mode: "roundtable", allowCrossMentions: true, maxWaves: 3 });
  const runtime = fakeRuntime();
  const gate = limit(1, "person-limit"); // Alpha may run; Beta, brought in by Alpha, may not
  const rooms = createRooms({ file });
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: gate,
  });
  await engine.send(room.id, { text: "@Alpha start", mentions: ["alpha"], author: ana });
  await waitFor(() => runtime.dispatched.length === 1, "alpha");
  runtime.complete("thread-alpha", "@Beta your turn");
  await waitFor(async () => (await rooms.get(room.id))!.turns[0]!.status === "done", "the turn");
  assert.equal(runtime.dispatched.length, 1, "beta never ran for the person");
  assert.deepEqual((await rooms.get(room.id))!.turns[0]!.skipped, [{ slug: "beta", reasons: ["person-limit"] }]);
  await engine.stop(room.id);
  await done();
});

test("the server owner's own turn is never asked, whatever the limits say", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const gate = limit(0);
  const engine = createRoomEngine({
    rooms: createRooms({ file }),
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    spend: gate,
  });
  await engine.send(room.id, { text: "hi @Alpha", mentions: ["alpha"], author: bruno });
  await waitFor(() => runtime.dispatched.length === 1, "alpha");
  assert.deepEqual(gate.asked, []);
  await engine.stop(room.id);
  await done();
});

// ---------- the route: 429 spend-limit ----------

type Res = { status: number; body: unknown };
const send = (res: Res, status: number, body: unknown) => Object.assign(res, { status, body });
const post = (body: unknown) => ({
  method: "POST",
  body,
  headers: {
    host: "kin.example",
    origin: "https://kin.example",
    "content-type": "application/json",
  } as IncomingHttpHeaders,
});

test("a person's post at a limit is refused 429 with the reason and when it turns; the owner's and a key's go through", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "org-spend-route-"));
  try {
    const rooms = createRooms({ file: path.join(dir, "rooms.json") });
    const sent: any[] = [];
    const gate = limit(0, "org-limit");
    const routes = createRoomRoutes({
      rooms,
      engine: {
        isBusy: () => false,
        send: async (_id: string, message: any) => {
          sent.push(message);
          return { turn: { id: "t" }, queued: false };
        },
      } as never,
      rpc: realT3({ call: async () => ({}), dispatch: async () => ({}) }) as never,
      bots: async () => roster.map((bot) => ({ ...bot, projectId: "p", mainThreadId: "m" })),
      launch: async () => ({}),
      send: send as never,
      readBody: (async (req: { body: unknown }) => req.body) as never,
      requireJson: () => {},
      checkOrigin: () => true,
      spend: gate,
    });
    const made = await rooms.create({ name: "Real", members: validateMembers(["alpha", "beta"], roster) });
    const url = new URL(`http://x/api/rooms/${made.id}/messages`);
    const person: Res = { status: 0, body: null };
    await routes.handle(post({ text: "hello" }) as never, person as never, url, { author: ana });
    assert.equal(person.status, 429);
    const refusal = person.body as SpendLimitRefusal;
    assert.equal(refusal.code, "spend-limit");
    assert.equal(refusal.reason, "org-limit");
    assert.equal(refusal.resetsAt, RESETS);
    assert.deepEqual(sent, [], "the message was not taken");
    assert.deepEqual(gate.asked, [{ orgId: ORG, roomId: made.id, personId: "ana-id", privateChat: false }]);

    // The server owner's message is not asked, and a program's (an access key) isn't either.
    gate.asked.length = 0;
    const owner: Res = { status: 0, body: null };
    await routes.handle(post({ text: "hello" }) as never, owner as never, url, { author: bruno });
    assert.equal(owner.status, 202);
    const key: Res = { status: 0, body: null };
    await routes.handle(post({ text: "hello" }) as never, key as never, url, {
      key: { name: "bridge", pace: (deliver: () => unknown) => deliver() } as never,
    });
    assert.equal(key.status, 202);
    assert.deepEqual(gate.asked, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
