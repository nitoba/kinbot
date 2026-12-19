// (organizations stage 2.5, 2.6, 2.7) The gate in front of what a person is served of a room: the live channel, the room's files, and
// the discussions of a room they may open. Fake principals and a registry of two organizations, the real route table.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, anonymous, bot, gateFor, membership, person, serverOwner, world } from "./fake-gate.mts";
import type { GateWorld } from "./gate.mts";
import { requestClass } from "./route-classes.mts";

const KEY = "0123456789abcdef0123456789abcdef";
/** A discussion belongs to a channel; it is a room of its own in the registry, so nobody is ever "given" it. */
const withDiscussions: GateWorld = {
  ...world,
  roomOrg: (id) =>
    ({ roomA1: ORG_A, roomA2: ORG_A, roomB1: ORG_B, discA1: ORG_A, discA2: ORG_A, discB1: ORG_B })[id] ?? null,
  roomParent: (id) => ({ discA1: "roomA1", discA2: "roomA2", discB1: "roomA1" })[id] ?? null, // discB1 claims a channel of another organization
};

const outcome = async (who: ReturnType<typeof gateFor>, method: string, address: string) => {
  const verdict = await who.ask(method, address);
  return verdict.allow ? "allow" : verdict.status;
};
const member = () => gateFor(person(membership(ORG_A, "member", ["roomA1"])), { world: withDiscussions });
const visitor = () => gateFor(person(membership(ORG_A, "visitor", ["roomA1"])), { world: withDiscussions });

test("the live channel and the files are the room's: every role that may read, the rooms given, nobody else", async () => {
  for (const who of [member(), visitor(), gateFor(person(membership(ORG_A, "admin")), { world: withDiscussions })])
    assert.equal(await outcome(who, "GET", "/api/room-live"), "allow");
  assert.equal(await outcome(gateFor(anonymous), "GET", "/api/room-live"), 401);
  assert.equal(await outcome(gateFor(bot), "GET", "/api/room-live"), 401);
  assert.equal(await outcome(gateFor(serverOwner), "GET", "/api/room-live"), "allow");
  assert.equal(
    await outcome(gateFor(person()), "GET", "/api/room-live"),
    404,
    "a person with no role anywhere hears nothing",
  );
  assert.equal(
    await outcome(gateFor(person(membership(ORG_B, "member", ["roomB1"]))), "GET", "/api/room-live"),
    "allow",
  );
  assert.equal(await outcome(member(), "POST", "/api/room-live"), 404, "it is only read");
  assert.equal(requestClass("/api/room-live"), "org");
  assert.equal(requestClass(`/api/rooms/roomA1/files/${KEY}`), "org");
});

test("a member puts a file in a room they were given and reads its files; a visitor only reads", async () => {
  assert.equal(await outcome(member(), "POST", "/api/rooms/roomA1/files"), "allow");
  assert.equal(await outcome(member(), "GET", `/api/rooms/roomA1/files/${KEY}`), "allow");
  assert.equal(await outcome(visitor(), "GET", `/api/rooms/roomA1/files/${KEY}`), "allow");
  assert.equal(
    await outcome(visitor(), "POST", "/api/rooms/roomA1/files"),
    404,
    "a visitor reads; a file in is talking",
  );
  for (const who of [member(), visitor()])
    for (const room of ["roomA2", "roomB1", "nowhere"]) {
      assert.equal(await outcome(who, "POST", `/api/rooms/${room}/files`), 404, room);
      assert.equal(await outcome(who, "GET", `/api/rooms/${room}/files/${KEY}`), 404, room);
    }
  // Only a key names a file: nothing else is a route, so T3's ids and paths are never one.
  for (const key of [
    "thread-a:att-1",
    "..%2F..%2Fetc%2Fpasswd",
    "0123",
    `${KEY}0`,
    `${KEY}/x`,
    "%30123456789abcdef0123456789abcdef",
  ])
    assert.equal(await outcome(member(), "GET", `/api/rooms/roomA1/files/${key}`), 404, key);
  assert.equal(await outcome(gateFor(anonymous), "GET", `/api/rooms/roomA1/files/${KEY}`), 401);
  assert.equal(await outcome(gateFor(bot), "GET", `/api/rooms/roomA1/files/${KEY}`), 401);
});

test("a discussion opens for whoever may open its channel, in the same organization, and for nobody else", async () => {
  for (const who of [member(), visitor()]) {
    assert.equal(await outcome(who, "GET", "/api/rooms/discA1"), "allow", "the channel was given");
    assert.equal(await outcome(who, "GET", `/api/rooms/discA1/files/${KEY}`), "allow");
    assert.equal(await outcome(who, "GET", "/api/rooms/discA2"), 404, "the channel wasn't");
    assert.equal(
      await outcome(who, "GET", "/api/rooms/discB1"),
      404,
      "another organization's, whatever channel it names",
    );
  }
  assert.equal(
    await outcome(member(), "POST", "/api/rooms/discA1/messages"),
    "allow",
    "talking in a discussion is a member's",
  );
  assert.equal(await outcome(visitor(), "POST", "/api/rooms/discA1/messages"), 404);
  const verdict = await member().ask("GET", "/api/rooms");
  assert.ok(verdict.allow && verdict.scope);
  assert.deepEqual(
    await Promise.all(
      ["roomA1", "discA1", "roomA2", "discA2", "discB1"].map((id) => verdict.scope!.mayOpenRoom({ id })),
    ),
    [true, true, false, false, false],
  );
  assert.equal(
    await verdict.scope!.mayOpenRoom({ id: "discA1", parentId: "roomA2" }),
    false,
    "the channel the room says it has counts",
  );
  // An admin opens every room of the organization, discussions too; the world that can't tell a parent changes nothing.
  const admin = gateFor(person(membership(ORG_A, "admin")), { world: withDiscussions });
  assert.equal(await outcome(admin, "GET", "/api/rooms/discA2"), "allow");
  assert.equal(
    await outcome(gateFor(person(membership(ORG_A, "member", ["roomA1"])), { world }), "GET", "/api/rooms/discA1"),
    404,
  );
});
