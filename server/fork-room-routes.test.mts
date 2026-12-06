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
import { createRoomDiscussionFlow, createRoomDiscussionRoutes } from "./fork-room-routes.mts";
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
  const launched: any[] = [];
  const sent: { roomId: string; message: any }[] = [];
  const rpc = {
    async call(tag: string, payload: any): Promise<any> {
      if (tag === "orchestration.launchThread") launched.push(payload);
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
    send: async (roomId: string, message: any) => {
      sent.push({ roomId, message });
      return { turn: { id: "t" }, queued: false };
    },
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
  const flow = createRoomDiscussionFlow({
    rooms,
    discussions,
    engine,
    rpc,
    bots: async () => bots,
    launch: async () => ({ runtimeMode: "auto" }),
  });
  const discussionRoutes = createRoomDiscussionRoutes({
    rooms,
    discussions,
    flow,
    engine,
    send,
    readBody: async (req: FakeRequest) => req.body,
    requireJson: () => {},
    checkOrigin: () => true,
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
    const req = request(method, body);
    const target = new URL(`http://bot.example${p}`);
    // The gateway asks the discussion routes first, then the room routes.
    if (!(await discussionRoutes.handle(req, res, target))) await routes.handle(req, res, target);
    return res;
  };
  return { rooms, discussions, file, deleted, stopped, busy, call, channelWithDiscussion, launched, sent, flow };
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

test("New discussion opens a child room, launches a thread per participant and sends the first message", async (t) => {
  const { call, rooms, launched, sent, file } = await setup(t);
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  const opened = await call("POST", `/api/rooms/${channel.id}/discussions`, {
    title: "Server update",
    members: ["beta", "gamma"],
    text: "Plan the upgrade",
  });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const summary = opened.body.discussion;
  assert.deepEqual(
    [summary.title, summary.state.state, summary.follow, summary.anchor],
    ["Server update", "active", "following", null],
  );
  assert.deepEqual(
    summary.members.map((member: any) => member.slug),
    ["beta", "gamma"],
  );
  assert.ok(
    summary.members.every((member: any) => typeof member.threadId === "string"),
    "a thread each",
  );
  assert.deepEqual(
    launched.map((payload) => payload.title),
    ["#infra › Server update", "#infra › Server update"],
  );
  assert.deepEqual(launched.map((payload) => payload.projectId).toSorted(), ["project-beta", "project-gamma"]);
  assert.deepEqual(
    sent.map((entry) => [entry.roomId === summary.id, entry.message.text]),
    [[true, "Plan the upgrade"]],
  );
  const child = await rooms.get(summary.id);
  assert.deepEqual([child?.parentId, child?.settings.mode, child?.settings.lead], [channel.id, "roundtable", "beta"]);
  assert.equal(JSON.parse(await readFile(file, "utf8")).discussions[summary.id].openedBy.kind, "user");
  // With no members named, the channel's own members take part; no text, no first message.
  const bare = await call("POST", `/api/rooms/${channel.id}/discussions`, { title: "Second" });
  assert.equal(bare.status, 201, JSON.stringify(bare.body));
  assert.deepEqual(
    bare.body.discussion.members.map((member: any) => member.slug),
    ["alpha", "beta"],
  );
  assert.equal(sent.length, 1);
});

test("New discussion refuses a bad title, an unknown bot, a discussion room and an eleventh open discussion", async (t) => {
  const { call, rooms, sent, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  const post = (id: string, body: unknown) => call("POST", `/api/rooms/${id}/discussions`, body);
  assert.equal((await post(channel.id, { title: " " })).status, 400);
  assert.equal((await post(channel.id, { title: "x".repeat(61) })).status, 400);
  assert.match(
    (await post(channel.id, { title: "Ghost", members: ["nobody", "alpha"] })).body.error,
    /unknown Bot: nobody/,
  );
  assert.equal((await post(channel.id, { title: "Ghost", members: [] })).status, 400);
  assert.equal((await post("missing", { title: "Lost" })).status, 404);
  assert.equal((await post(child.id, { title: "Nested" })).status, 404, "a discussion is not a channel");
  assert.equal((await rooms.list()).length, 2, "nothing was created by the refusals");
  for (let index = 0; index < 9; index += 1)
    assert.equal((await post(channel.id, { title: `Job ${index}` })).status, 201);
  const over = await post(channel.id, { title: "One too many" });
  assert.equal(over.status, 409);
  assert.equal(over.body.error, "This room already has 10 open discussions; resolve one first.");
  assert.equal(sent.length, 0);
});

test("the user resolves, reopens and mutes a discussion; asking for the state it has is not an error", async (t) => {
  const { call, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  const patch = (body: unknown, id = child.id) => call("PATCH", `/api/rooms/${channel.id}/discussions/${id}`, body);
  const resolved = await patch({ state: "resolved", summary: "All done" });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.deepEqual(
    [resolved.body.discussion.state.state, resolved.body.discussion.state.summary, resolved.body.discussion.state.by],
    ["resolved", "All done", { kind: "user" }],
  );
  const again = await patch({ state: "resolved", summary: "Again" });
  assert.equal(again.status, 200);
  assert.equal(again.body.discussion.state.summary, "All done", "the first resolution stands");
  const reopened = await patch({ state: "active" });
  assert.equal(reopened.body.discussion.state.state, "active");
  assert.equal("summary" in reopened.body.discussion.state, false);
  const muted = await patch({ follow: "muted" });
  assert.equal(muted.body.discussion.follow, "muted");
  assert.equal(muted.body.discussion.state.state, "active", "following a discussion does not change its state");
  assert.equal((await patch({ follow: "loud" })).status, 400);
  assert.equal((await patch({ state: "done" })).status, 400);
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ follow: "muted" }, "missing")).status, 404);
  assert.equal((await call("PATCH", `/api/rooms/other/discussions/${child.id}`, { follow: "muted" })).status, 404);
});
