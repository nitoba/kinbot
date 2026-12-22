// (#306) A room's members are all in its organization: the store refuses a room that would mix them, on create and on a
// change of members, and leaves the rest of the room as it was; the engine asks again before it takes a message.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { roomMembersProblem } from "./organizations.mts";
import { createRoomDiscussions } from "./room-discussions.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, RoomsError } from "./rooms.mts";

const orgs: Record<string, string> = { ana: "home", bia: "home", fin: "work" };

function rooms(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-rooms-orgs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const asked: string[] = [];
  const store = createRooms({
    file: path.join(dir, "rooms.json"),
    checkMembers: (room, members) => {
      asked.push(room.id);
      return roomMembersProblem("home", members, (slug) => orgs[slug] ?? null);
    },
  });
  return { store, asked };
}

const identity = (slug: string) => ({ slug, name: slug });

test("a room is made only with members of its organization", async (t) => {
  const { store } = rooms(t);
  await assert.rejects(
    store.create({ name: "Mixed", members: [identity("ana"), identity("fin")] }),
    (error: RoomsError) => error.status === 409 && /room's organization/.test(error.message),
  );
  assert.deepEqual(await store.list(), []);
  const room = await store.create({ name: "Home", members: [identity("ana"), identity("bia")] });
  assert.equal(room.members.length, 2);
});

test("a change of members is refused the same way, and the room stays as it was", async (t) => {
  const { store, asked } = rooms(t);
  const room = await store.create({ name: "Home", members: [identity("ana"), identity("bia")] });
  await assert.rejects(store.update(room.id, { members: [identity("ana"), identity("fin")] }), RoomsError);
  assert.deepEqual(
    (await store.get(room.id))!.members.map((member) => member.slug),
    ["ana", "bia"],
  );
  asked.length = 0;
  await store.update(room.id, { name: "Casa" });
  assert.deepEqual(asked, [], "a change that keeps the members asks nothing");
});

test("a room that mixes organizations (written by an older version) doesn't run, and keeps no turn", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-rooms-orgs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createRooms({ file: path.join(dir, "rooms.json") }); // an older version checked nothing
  const room = await store.create({ name: "Mixed", members: [identity("ana"), identity("fin")] });
  const engine = createRoomEngine({
    rooms: store,
    rpc: {
      call: async () => assert.fail("T3 is never asked"),
      dispatch: async () => assert.fail("nothing is sent"),
    },
    bots: async () => new Map(),
    defaults: async () => ({}),
    mayRun: (current) => roomMembersProblem("home", current.members, (slug) => orgs[slug] ?? null),
  });
  await assert.rejects(engine.send(room.id, { text: "hi" }), (error: RoomsError) => error.status === 409);
  assert.deepEqual((await store.get(room.id))!.turns, []);
});

const taken = (error: RoomsError) => error.status === 409 && /already exists/.test(error.message);

test("a room's name is taken inside its organization only: another's is never told, nor changes a discussion's name", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-rooms-orgs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home: Record<string, string> = {};
  let current = "home";
  const store = createRooms({
    file: path.join(dir, "rooms.json"),
    homeOf: (room) => home[room.id] ?? (room.parentId ? home[room.parentId]! : current),
  });
  const make = async (name: string, org: string) => {
    current = org;
    const room = await store.create({ name, members: [identity("ana"), identity("bia")] });
    home[room.id] = org;
    return room;
  };
  const secret = await make("Aquisição", "work");
  const mine = await make("aquisição", "home");
  await assert.rejects(make("AQUISIÇÃO", "home"), taken);
  const other = await make("Geral", "home");
  await assert.rejects(store.update(other.id, { name: "Aquisição" }), taken);
  await make("Fusão", "work");
  assert.equal((await store.update(other.id, { name: "Fusão" })).name, "Fusão");

  const discussions = createRoomDiscussions({ rooms: store, root: dir, file: path.join(dir, "discussions.json") });
  const open = (parentRoomId: string) =>
    discussions.open({ parentRoomId, title: "Plano", members: [identity("ana")], opener: { kind: "user" } });
  const first = await open(secret.id);
  const second = await open(mine.id);
  assert.equal(second.room.name.toLowerCase(), first.room.name.toLowerCase(), "no suffix that tells of the other's");
  assert.notEqual((await open(mine.id)).room.name, second.room.name);
});
