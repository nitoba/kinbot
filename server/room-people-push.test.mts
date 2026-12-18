// (organizations stage 2.8 and 2.9) Push is per person: a device belongs to the account that subscribed, nobody hears what isn't
// theirs, a push with no audience is the server owner's alone, and a person who loses their last organization stops hearing.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { generateVAPIDKeys } from "web-push";
import { ORG_A, ORG_B, gateFor, membership, person } from "./fake-gate.mts";
import { createPushStore, hears } from "./push.mts";

const keys = generateVAPIDKeys();
const device = (n: number) => ({
  endpoint: `https://push.example/sub/${n}`,
  keys: { p256dh: `p256dh-value-12345678${n}`, auth: `auth-value-12345${n}` },
});
const note = (tag = "t") => ({
  title: "Room",
  body: "hi",
  tag,
  url: "/?room=r1",
  room: "r1",
  kind: "finished" as const,
});

async function kit() {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "kinbot-push-people-")), "push.json");
  const heard: string[] = [];
  const store = createPushStore({
    file,
    generateKeys: () => keys,
    sender: async (subscription) => {
      heard.push(subscription.endpoint.slice(-1));
    },
  });
  // 1: the server owner's. 2: Ana's. 3: Carla's.
  await store.subscribe(device(1).endpoint && device(1), undefined, undefined, undefined, null);
  await store.subscribe(device(2), undefined, undefined, undefined, "ana");
  await store.subscribe(device(3), undefined, undefined, undefined, "carla");
  return { store, heard, file };
}
const audience = (people: string[], owner = true) => ({ people: new Set(people), owner });

test("a push with no audience is the server owner's alone: nothing a sender forgot to scope reaches a person", async () => {
  const { store, heard } = await kit();
  await store.send(note());
  assert.deepEqual(heard, ["1"]);
});

test("a push reaches the people it names and the server owner, and nobody else", async () => {
  const { store, heard } = await kit();
  await store.send(note("a"), { audience: audience(["ana"]) });
  assert.deepEqual(heard.toSorted(), ["1", "2"]);
  heard.length = 0;
  await store.send(note("b"), { audience: audience(["carla"], false) }); // a failure is its author's, not the owner's
  assert.deepEqual(heard, ["3"]);
  heard.length = 0;
  await store.send(note("c"), { audience: audience([]) });
  assert.deepEqual(heard, ["1"]);
});

test("a device is its person's: nobody lists, tests, renews or removes another's, and the page can't say whose it is", async () => {
  const { store } = await kit();
  assert.equal(await store.devices("ana"), 1);
  assert.equal(await store.devices(null), 1);
  assert.equal(await store.devices(), 3);
  assert.equal(await store.has(device(2).endpoint, "ana"), true);
  assert.equal(await store.has(device(2).endpoint, "carla"), false);
  assert.equal(await store.has(device(2).endpoint, null), false);
  // Carla can't take Ana's device away, or renew (replace) it.
  await store.unsubscribe(device(2).endpoint, "carla");
  assert.equal(await store.has(device(2).endpoint, "ana"), true);
  const stolen = await store.subscribe(device(4), undefined, device(2).endpoint, undefined, "carla");
  assert.equal(stolen.ok, false);
  assert.equal(await store.has(device(2).endpoint, "ana"), true);
  // A subscription that says it is Ana's, sent by Carla, is Carla's.
  const claim = { ...device(5), personId: "ana" };
  await store.subscribe(claim, undefined, undefined, undefined, "carla");
  assert.equal(await store.has(device(5).endpoint, "carla"), true);
  assert.equal(await store.has(device(5).endpoint, "ana"), false);
  await store.unsubscribe(device(2).endpoint, "ana");
  assert.equal(await store.has(device(2).endpoint), false);
});

test("a person's page is known to its device only: another's presence reports nothing", async () => {
  const { store } = await kit();
  const mine = await store.presence(device(2).endpoint, "alpha", null, null, undefined, "ana");
  assert.deepEqual(mine, { ok: true, watching: true });
  const theirs = await store.presence(device(2).endpoint, "alpha", null, null, undefined, "carla");
  assert.deepEqual(theirs, { ok: true, watching: false });
});

test("a person who lost their last organization has no device left; the others' stay", async () => {
  const { store, heard } = await kit();
  assert.equal(await store.forgetPerson("ana"), 1);
  assert.equal(await store.devices("ana"), 0);
  await store.send(note(), { audience: audience(["ana", "carla"]) });
  assert.deepEqual(heard.toSorted(), ["1", "3"]);
});

test("subscriptions keep whose they are across a restart", async () => {
  const { file } = await kit();
  const again = createPushStore({ file, generateKeys: () => keys, sender: async () => {} });
  assert.equal(await again.devices("ana"), 1);
  assert.equal(await again.devices("carla"), 1);
  assert.equal(await again.devices(null), 1);
  assert.equal(hears({ personId: "ana" }, audience(["ana"])), true);
  assert.equal(hears({}, undefined), true);
  assert.equal(hears({ personId: "ana" }, undefined), false);
});

test("the gate lets a person reach their own push, Home and requests, and no more of the owner's", async () => {
  const member = gateFor(person(membership(ORG_A, "member", ["roomA1"])));
  const visitor = gateFor(person(membership(ORG_A, "visitor", ["roomA1"])));
  const admin = gateFor(person(membership(ORG_A, "admin")));
  const outcome = async (who: typeof member, method: string, address: string) => {
    const verdict = await who.ask(method, address);
    return verdict.allow ? "allow" : verdict.status;
  };
  for (const who of [member, visitor, admin])
    for (const [method, address] of [
      ["GET", "/api/home"],
      ["POST", "/api/home/seen"],
      ["GET", "/api/push"],
      ["POST", "/api/push/subscribe"],
      ["POST", "/api/push/unsubscribe"],
      ["POST", "/api/push/test"],
      ["GET", "/api/needs/dismissed"],
      ["POST", "/api/needs/dismissed"],
    ] as const)
      assert.equal(await outcome(who, method, address), "allow", `${method} ${address}`);
  assert.equal(await outcome(member, "POST", "/api/push/received"), 404); // the owner's phone step
  // Requests: a room they were given, and answering asks a member at least; the handler says why not in words.
  assert.equal(await outcome(visitor, "GET", "/api/rooms/roomA1/requests"), "allow");
  assert.equal(await outcome(visitor, "POST", "/api/rooms/roomA1/requests/q1/approve"), 404);
  assert.equal(await outcome(member, "POST", "/api/rooms/roomA1/requests/q1/approve"), "allow"); // 403 from the handler
  assert.equal(await outcome(member, "POST", "/api/rooms/roomA1/requests/q1/answer"), "allow");
  assert.equal(await outcome(member, "GET", "/api/rooms/roomA2/requests"), 404); // a room they weren't given
  assert.equal(await outcome(member, "GET", "/api/rooms/roomB1/requests"), 404); // another organization's
  assert.equal(await outcome(admin, "POST", "/api/rooms/roomB1/requests/q1/approve"), 404);
  assert.equal(await outcome(admin, "POST", "/api/rooms/roomA2/requests/q1/approve"), "allow");
  void ORG_B;
});
