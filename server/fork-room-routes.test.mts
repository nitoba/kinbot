// fork: the room routes with discussions: the channel list nests them, and a delete or a reset removes them.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { IncomingHttpHeaders } from "node:http";
import { createRooms, type Room } from "./rooms.mts";
import { createRoomRoutes } from "./rooms-routes.mts";
import { createRoomDiscussions } from "./fork-room-discussions.mts";
import type { RoomEngine } from "./room-turn.mts";

type FakeResponse = { status: number; body: any };
type FakeRequest = { method: string; headers: IncomingHttpHeaders; body: unknown };

const send = (res: FakeResponse, status: number, body: unknown) => {
  res.status = status;
  res.body = body;
};
const request = (method = "GET", body?: unknown): FakeRequest => ({
  method,
  body,
  headers: { host: "bot.example", origin: "https://bot.example", "content-type": "application/json" },
});

const bots = ["alpha", "beta", "gamma"].map((slug) => ({
  slug,
  name: slug[0].toUpperCase() + slug.slice(1),
  label: "",
  color: "teal",
  shape: "sphere",
  avatarImage: null,
  projectId: `project-${slug}`,
  mainThreadId: `main-${slug}`,
}));
const ALPHA = bots[0];
const BETA = bots[1];

async function setup(t: TestContext, options: { freshContext?: boolean } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "fork-room-routes-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const deleted: string[] = [];
  const stopped: string[] = [];
  const rpc = {
    async call(): Promise<any> {
      return { thread: { runtimeMode: "auto", modelSelection: "model-1" } };
    },
    async dispatch(command: any) {
      if (command.type === "thread.delete") deleted.push(command.threadId);
      return { ok: true };
    },
  };
  const busy = new Set<string>();
  const engine = {
    isBusy: (id: string) => busy.has(id),
    send: async () => ({ turn: { id: "t" }, queued: false }),
    stop: async (id: string) => {
      stopped.push(id);
      return true;
    },
    recover: async () => [],
  } as unknown as RoomEngine;
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const file = path.join(dir, "room-discussions.json");
  const discussions = createRoomDiscussions({ rooms, root: dir, file });
  const routes = createRoomRoutes({
    rooms,
    engine,
    rpc,
    bots: async () => bots,
    launch: async () => ({ runtimeMode: "auto" }),
    freshContext: async () => options.freshContext ?? true,
    send,
    readBody: async (req: FakeRequest) => req.body,
    requireJson: () => {},
    checkOrigin: () => true,
    log: () => {},
    discussions, // fork
  });
  /** A channel with threads for both members and one discussion that has threads too. */
  async function channelWithDiscussion() {
    const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
    for (const slug of ["alpha", "beta"])
      await rooms.setMember(channel.id, slug, { threadId: `channel-${slug}`, status: "ready" });
    const opened = await discussions.open({
      parentRoomId: channel.id,
      title: "Server update",
      members: [ALPHA, BETA],
      opener: { kind: "bot", slug: "alpha" },
      anchor: { turnId: "t1", slug: "alpha" },
    });
    for (const slug of ["alpha", "beta"])
      await rooms.setMember(opened.room.id, slug, { threadId: `child-${slug}`, status: "ready" });
    return { channel, child: opened.room, discussion: opened.discussion };
  }
  const call = async (method: string, p: string, body?: unknown) => {
    const res: FakeResponse = { status: 0, body: null };
    await routes.handle(request(method, body), res, new URL(`http://bot.example${p}`));
    return res;
  };
  return { rooms, discussions, file, deleted, stopped, busy, call, channelWithDiscussion };
}

const names = (list: Room[]) => list.map((room) => room.name);

test("the channel list nests discussions under their channel and shows no discussion room beside it", async (t) => {
  const { call, rooms, busy, discussions, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  await rooms.appendTurn(child.id, {
    id: "c1",
    at: "2026-01-01T00:00:00.000Z",
    text: "go",
    mentions: [],
    replyTo: null,
    status: "done",
    runs: [{ slug: "alpha", runId: "r1", status: "replied" }],
  });
  busy.add(child.id);
  const join = await discussions.addJoin(channel.id, "gamma", "t9");
  const listed = await call("GET", "/api/rooms");
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.rooms.map((entry: any) => entry.name),
    ["infra"],
    "the discussion's room is not a channel",
  );
  const entry = listed.body.rooms[0];
  assert.equal(entry.discussions.length, 1);
  const summary = entry.discussions[0];
  assert.deepEqual(
    [summary.id, summary.title, summary.state.state, summary.follow],
    [child.id, "Server update", "active", "following"],
  );
  assert.deepEqual(summary.anchor, { turnId: "t1", slug: "alpha" });
  assert.deepEqual(summary.members, [
    { slug: "alpha", threadId: "child-alpha" },
    { slug: "beta", threadId: "child-beta" },
  ]);
  assert.equal(summary.replies, 1);
  assert.equal(summary.running, true, "the engine is working in it");
  assert.equal(summary.lastActivityAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(
    entry.joins.map((item: any) => [item.id, item.slug, item.canUndo]),
    [[join.id, "gamma", false]],
    "gamma is not a member of the channel",
  );
  // The discussion is still a room: the page opens it by its id.
  const opened = await call("GET", `/api/rooms/${child.id}`);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.room.parentId, channel.id);
  assert.deepEqual(names((await rooms.list()).filter((room) => room.parentId)), ["infra › Server update"]);
});

test("deleting a channel deletes its discussions: runs stopped, threads deleted, rooms and records gone", async (t) => {
  const { call, rooms, discussions, deleted, stopped, file, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  await discussions.addJoin(channel.id, "alpha", "t1");
  const removed = await call("DELETE", `/api/rooms/${channel.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(deleted.toSorted(), ["channel-alpha", "channel-beta", "child-alpha", "child-beta"]);
  assert.ok(stopped.includes(child.id), "the discussion's runs are stopped first");
  assert.deepEqual(await rooms.list(), []);
  const onDisk = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual([Object.keys(onDisk.discussions), onDisk.joins], [[], []]);
});

for (const freshContext of [true, false]) {
  test(`start over removes the discussions (${freshContext ? "threads kept" : "threads relaunched"})`, async (t) => {
    const { call, rooms, discussions, deleted, file, channelWithDiscussion } = await setup(t, { freshContext });
    const { channel, child } = await channelWithDiscussion();
    const reset = await call("POST", `/api/rooms/${channel.id}/reset`, {});
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.ok(
      deleted.includes("child-alpha") && deleted.includes("child-beta"),
      "the discussion's threads are deleted",
    );
    assert.equal(
      deleted.includes("channel-alpha"),
      !freshContext,
      "the channel's own threads stay unless T3 cannot start a fresh session",
    );
    assert.deepEqual(names(await rooms.list()), ["infra"]);
    assert.equal(await rooms.get(child.id), null);
    assert.deepEqual(await discussions.discussions(channel.id), []);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8")).discussions), []);
  });
}

test("deleting a discussion's own room forgets its record", async (t) => {
  const { call, rooms, deleted, file, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  assert.equal((await call("DELETE", `/api/rooms/${child.id}`)).status, 200);
  assert.deepEqual(deleted.toSorted(), ["child-alpha", "child-beta"]);
  assert.deepEqual(names(await rooms.list()), ["infra"]);
  assert.equal((await rooms.get(channel.id))?.members.length, 2);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8")).discussions), []);
});
