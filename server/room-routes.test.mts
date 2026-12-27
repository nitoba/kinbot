// The room routes with discussions: the channel list nests them, and a delete or a reset removes them.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { IncomingHttpHeaders } from "node:http";
import { RoomsError, createRooms, type Room } from "./rooms.mts";
import { createRoomRoutes } from "./rooms-routes.mts";
import { createRoomDiscussions } from "./room-discussions.mts";
import { createRoomDiscussionFlow, createRoomDiscussionRoutes } from "./room-routes.mts";
import type { RoomEngine } from "./room-turn.mts";
import { realT3 } from "../scripts/t3-methods.mts";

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

const bots = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "alpha2"].map(
  (slug) => ({
    slug,
    name: slug === "alpha2" ? "Alpha" : slug[0].toUpperCase() + slug.slice(1),
    label: "",
    color: "teal",
    shape: "sphere",
    avatarImage: null,
    projectId: `project-${slug}`,
    mainThreadId: `main-${slug}`,
  }),
);
const ALPHA = bots[0];
const BETA = bots[1];

async function setup(
  t: TestContext,
  options: {
    freshContext?: boolean;
    beforeFresh?: () => Promise<void>;
    keeps?: string[];
    bound?: string;
    unlinked?: string;
  } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), "room-routes-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const deleted: string[] = [];
  const stopped: string[] = [];
  const stoppedThreads: string[] = [];
  /** Rooms the routes said are gone (what a custom role's scope forgets). */
  const gone: string[] = [];
  /** The threads written down as T3's to keep, and how many rooms were gone by then. */
  const left: { threadId: string; slug: string; room: number }[] = [];
  let failSend = false;
  const launched: any[] = [];
  const sent: { roomId: string; message: any }[] = [];
  const rpc = {
    async call(tag: string, payload: any): Promise<any> {
      if (tag === "orchestration.launchThread") launched.push(payload);
      return { thread: { runtimeMode: "auto", modelSelection: "model-1" } };
    },
    async dispatch(command: any) {
      if (command.type === "thread.delete" && options.keeps?.includes(command.threadId)) throw new Error("T3 refused");
      if (command.type === "thread.delete") deleted.push(command.threadId);
      if (command.type === "thread.stop") stoppedThreads.push(command.threadId);
      return { ok: true };
    },
  };
  realT3(rpc);
  const busy = new Set<string>();
  const engine = {
    leave: () => {},
    isBusy: (id: string) => busy.has(id),
    send: async (roomId: string, message: any) => {
      if (failSend) throw new Error("the engine refused");
      sent.push({ roomId, message });
      const turn = {
        id: `turn-${sent.length}`,
        at: new Date().toISOString(),
        text: message.text,
        mentions: message.mentions ?? [],
        replyTo: null,
        status: "done" as const,
        runs: [],
      };
      await rooms.appendTurn(roomId, turn);
      return { turn, queued: false };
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
  const flow = createRoomDiscussionFlow({
    rooms,
    discussions,
    engine,
    rpc,
    bots: async () => bots,
    launch: async () => ({ runtimeMode: "auto" }),
  });
  const routes = createRoomRoutes({
    rooms,
    engine,
    rpc,
    bots: async () => bots,
    launch: async () => ({ runtimeMode: "auto" }),
    freshContext: async () => {
      await options.beforeFresh?.();
      return options.freshContext ?? true;
    },
    send,
    readBody: async (req: FakeRequest) => req.body,
    requireJson: () => {},
    checkOrigin: () => true,
    log: () => {},
    discussions,
    discussionFlow: flow,
    removed: (id) => void gone.push(id),
    moveRoutines: async (threads) => {
      if (threads.some(({ threadId }) => threadId === options.bound)) throw new RoomsError("still bound", 409);
      return { left: threads.filter(({ threadId }) => threadId === options.unlinked).map(({ threadId }) => threadId) };
    },
    leftThreads: async (threads) => {
      if (options.keeps?.includes("unwritable")) throw new Error("no space");
      left.push(...threads.map((one) => ({ ...one, room: gone.length })));
    },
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
    await rooms.appendTurn(channel.id, {
      id: "t1",
      at: "2026-01-01T00:00:00.000Z",
      text: "Update the server",
      mentions: [],
      replyTo: null,
      status: "done",
      runs: [],
    });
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
  return {
    rooms,
    routes,
    discussions,
    file,
    deleted,
    stopped,
    stoppedThreads,
    gone,
    left,
    busy,
    call,
    channelWithDiscussion,
    launched,
    sent,
    flow,
    failSend: (value: boolean) => {
      failSend = value;
    },
  };
}

/** What a person's request is answered with: the room as it is (what a person is shown is room-person-view.mts's). */
const ANYONE = {
  person: { room: async (room: Room) => room, summary: (line: unknown) => line },
} as unknown as NonNullable<Parameters<ReturnType<typeof createRoomRoutes>["handle"]>[3]>;

test("(custom roles) a person keeps a room's model or sets it back to each bot's own; only the server's owner picks one", async (t) => {
  const { rooms, routes, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  const model = { instanceId: "the-owners", model: "best", options: [{ id: "effort", value: "high" }] };
  const ask = async (method: string, p: string, body: unknown, as = ANYONE) => {
    const res: FakeResponse = { status: 0, body: null };
    await routes.handle(request(method, body), res, new URL(`http://bot.example${p}`), as);
    return res;
  };
  const made = await ask("POST", "/api/rooms", { name: "x", members: ["alpha", "beta"], settings: { model } });
  assert.deepEqual([made.status, made.body.code], [400, "room-field-not-yours"]);
  assert.equal((await rooms.list()).length, 2);
  for (const { id } of [channel, child]) {
    const save = (settings: object, as = ANYONE) => ask("PATCH", `/api/rooms/${id}`, { name: `n-${id}`, settings }, as);
    for (const other of [model, "somebody-elses", null])
      assert.deepEqual(
        [(await save({ model: other })).status, (await rooms.get(id))!.settings.model],
        [400, "inherit"],
      );
    assert.notEqual((await rooms.get(id))!.name, `n-${id}`, "nothing of a refused save is kept");
    assert.equal((await save({ model }, {})).status, 200, "the server's owner");
    // Sent back as it is, with something else changed.
    assert.equal((await save({ model: structuredClone(model), mode: "roundtable" })).status, 200);
    assert.equal((await save({ model: { ...model, model: "other" } })).status, 400);
    assert.deepEqual((await rooms.get(id))!.settings.model, model);
    assert.equal((await save({ model: "inherit" })).status, 200);
    assert.equal((await rooms.get(id))!.settings.model, "inherit");
  }
});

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
  const { call, rooms, discussions, deleted, stopped, file, gone, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  await discussions.addJoin(channel.id, "alpha", "t1");
  const removed = await call("DELETE", `/api/rooms/${channel.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(gone.toSorted(), [channel.id, child.id].toSorted(), "no role's scope keeps naming either");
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

test("a thread T3 refuses to delete is written down, with its bot, before the room goes; when it can't be, the room stays", async (t) => {
  const { call, rooms, left, deleted, channelWithDiscussion } = await setup(t, { keeps: ["channel-beta"] });
  const { channel } = await channelWithDiscussion();
  assert.equal((await call("DELETE", `/api/rooms/${channel.id}`)).status, 200);
  assert.equal(await rooms.get(channel.id), null);
  assert.ok(deleted.includes("channel-alpha"));
  assert.deepEqual(left, [{ threadId: "channel-beta", slug: "beta", name: `#${channel.name}`, room: 0 }]);

  const full = await setup(t, { keeps: ["channel-beta", "unwritable"] });
  const { channel: kept } = await full.channelWithDiscussion();
  await assert.rejects(async () => {
    const res = await full.call("DELETE", `/api/rooms/${kept.id}`);
    if (res.status !== 200) throw new Error("refused");
  });
  assert.ok(await full.rooms.get(kept.id));
});

test("a routine that can't be moved out of a discussion keeps the room and all its conversations", async (t) => {
  const { call, rooms, deleted, gone, channelWithDiscussion } = await setup(t, { bound: "child-beta" });
  const { channel, child } = await channelWithDiscussion();
  assert.equal((await call("DELETE", `/api/rooms/${channel.id}`)).status, 409);
  assert.deepEqual([deleted, gone], [[], []]);
  assert.ok((await rooms.get(channel.id)) && (await rooms.get(child.id)));
});

test("a room with a conversation on a machine taken out of Kinbot is deleted, and says what stayed there", async (t) => {
  const { call, rooms, channelWithDiscussion } = await setup(t, { unlinked: "channel-beta", keeps: ["channel-beta"] });
  const { channel } = await channelWithDiscussion();
  const answer = await call("DELETE", `/api/rooms/${channel.id}`);
  assert.equal(answer.status, 200);
  assert.equal((answer.body as { threads: { unlinked?: number } }).threads.unlinked, 1);
  assert.equal(await rooms.get(channel.id), null);
});

test("a discussion opened while start over runs does not outlive it", async (t) => {
  let opening!: Promise<unknown>;
  let open!: () => Promise<unknown>;
  const { call, rooms, discussions } = await setup(t, {
    // The Bot's open arrives after the reset cleared the discussions, before it cleared the turns.
    beforeFresh: async () => {
      opening = open().catch((err: Error) => err);
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  });
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  await rooms.appendTurn(channel.id, {
    id: "t1",
    at: "2026-01-01T00:00:00.000Z",
    text: "Update the server",
    mentions: [],
    replyTo: null,
    status: "running",
    runs: [{ slug: "alpha", runId: "run-1" }],
  });
  open = () =>
    discussions.open({
      parentRoomId: channel.id,
      title: "Server update",
      members: [ALPHA, BETA],
      opener: { kind: "bot", slug: "alpha" },
      anchor: { turnId: "t1", slug: "alpha" },
    });
  const reset = await call("POST", `/api/rooms/${channel.id}/reset`, {});
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.match(String(await opening), /gone/, "the open waits for the reset, then finds its message gone");
  assert.deepEqual(names(await rooms.list()), ["infra"]);
  assert.deepEqual(await discussions.discussions(channel.id), []);
});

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
  // Where only a bot that is named answers, the message that opens a topic is for the one that leads it.
  await rooms.update(channel.id, { settings: { defaultResponder: "mentions", lead: "beta" } });
  for (const [text, mentions] of [
    ["Any news?", ["beta"]],
    ["@Alpha any news?", undefined],
  ] as const) {
    await call("POST", `/api/rooms/${channel.id}/discussions`, { title: "News", text });
    assert.deepEqual(sent.at(-1)!.message.mentions, mentions);
  }
  // With no members named, the channel's own members take part; no text, no first message.
  const bare = await call("POST", `/api/rooms/${channel.id}/discussions`, { title: "Second" });
  assert.equal(bare.status, 201, JSON.stringify(bare.body));
  assert.deepEqual(
    bare.body.discussion.members.map((member: any) => member.slug),
    ["alpha", "beta"],
  );
  assert.equal(sent.length, 3);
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

const turnsOf = async (rooms: ReturnType<typeof createRooms>, id: string) =>
  (await rooms.get(id))!.turns.map((turn) => turn.id);

test("a Bot @mentioned from outside joins the room, with a thread, and the message reaches it", async (t) => {
  const { call, rooms, launched, sent, discussions, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  const posted = await call("POST", `/api/rooms/${channel.id}/messages`, {
    text: "@Gamma look at this",
    mentions: ["gamma"],
  });
  assert.equal(posted.status, 202, JSON.stringify(posted.body));
  const room = (await rooms.get(channel.id))!;
  assert.deepEqual(
    room.members.map((member) => [member.slug, member.status]),
    [
      ["alpha", "ready"],
      ["beta", "ready"],
      ["gamma", "ready"],
    ],
  );
  assert.deepEqual(
    launched.map((payload) => [payload.title, payload.projectId]),
    [["#infra", "project-gamma"]],
  );
  assert.deepEqual(
    sent.map((entry) => entry.message.mentions),
    [["gamma"]],
  );
  const joins = await discussions.joinsOf(channel.id);
  assert.deepEqual(
    joins.map((join) => [join.slug, join.turnId, join.undoneAt]),
    [["gamma", posted.body.turn.id, null]],
  );
  const listed = await call("GET", "/api/rooms");
  assert.deepEqual(
    listed.body.rooms[0].joins.map((join: any) => [join.slug, join.canUndo]),
    [["gamma", true]],
  );
});

test("mentioning members, or everyone, adds nobody", async (t) => {
  const { call, rooms, launched, discussions, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  assert.equal(
    (await call("POST", `/api/rooms/${channel.id}/messages`, { text: "hi", mentions: ["beta"] })).status,
    202,
  );
  assert.equal(
    (await call("POST", `/api/rooms/${channel.id}/messages`, { text: "hi", mentions: ["all"] })).status,
    202,
  );
  assert.equal((await rooms.get(channel.id))!.members.length, 2);
  assert.deepEqual([launched.length, (await discussions.joinsOf(channel.id)).length], [0, 0]);
});

test("a mention that cannot join refuses the message and changes nothing", async (t) => {
  const { call, rooms, sent, launched, discussions, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  const post = (mentions: string[]) => call("POST", `/api/rooms/${channel.id}/messages`, { text: "join us", mentions });
  const unknown = await post(["adopted-bot"]);
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /unknown Bot: adopted-bot/);
  const sameName = await post(["alpha2"]);
  assert.equal(sameName.status, 400);
  assert.match(sameName.body.error, /two members are called Alpha/);
  // Eight members is the most a room holds; a ninth is refused, and so is a message that names two when one fits.
  const fill = ["gamma", "delta", "epsilon", "zeta", "eta", "theta"];
  assert.equal((await post(fill)).status, 202);
  assert.equal((await rooms.get(channel.id))!.members.length, 8);
  const full = await post(["iota"]);
  assert.equal(full.status, 400);
  assert.match(full.body.error, /at most 8 members/);
  assert.equal(sent.length, 1, "only the message that fit was sent");
  assert.equal((await rooms.get(channel.id))!.members.length, 8);
  assert.equal(launched.length, 6);
  assert.equal((await discussions.joinsOf(channel.id)).length, 6);
});

test("a message the engine refuses adds nobody", async (t) => {
  const { call, rooms, failSend, discussions, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  failSend(true);
  const refused = await call("POST", `/api/rooms/${channel.id}/messages`, { text: "hello", mentions: ["gamma"] });
  assert.equal(refused.status, 500);
  assert.deepEqual(
    (await rooms.get(channel.id))!.members.map((member) => member.slug),
    ["alpha", "beta"],
  );
  assert.deepEqual(await discussions.joinsOf(channel.id), []);
});

test("undo stops the added Bot's run and makes it a former member whose reply stays as history", async (t) => {
  const { call, rooms, stoppedThreads, discussions, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  await call("POST", `/api/rooms/${channel.id}/messages`, { text: "@Gamma look", mentions: ["gamma"] });
  const [join] = await discussions.joinsOf(channel.id);
  const gammaThread = (await rooms.get(channel.id))!.members.find((member) => member.slug === "gamma")!.threadId!;
  const undone = await call("POST", `/api/rooms/${channel.id}/joins/${join.id}/undo`, {});
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.deepEqual([undone.body.join.slug, undone.body.join.canUndo], ["gamma", false]);
  assert.deepEqual(stoppedThreads, [gammaThread]);
  const room = (await rooms.get(channel.id))!;
  assert.deepEqual(
    room.members.map((member) => member.slug),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    room.formerMembers.map((member) => [member.slug, member.threadId]),
    [["gamma", gammaThread]],
  );
  assert.equal(typeof (await discussions.join(join.id))?.undoneAt, "string");
  // The same request again is the same answer, not a second stop.
  assert.equal((await call("POST", `/api/rooms/${channel.id}/joins/${join.id}/undo`, {})).status, 200);
  assert.equal(stoppedThreads.length, 1);
  assert.deepEqual(
    (await call("GET", "/api/rooms")).body.rooms[0].joins.map((item: any) => item.canUndo),
    [false],
  );
});

test("undo ends with the next message in the channel, and for a join that is not this room's", async (t) => {
  const { call, rooms, stoppedThreads, discussions, channelWithDiscussion } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  await call("POST", `/api/rooms/${channel.id}/messages`, { text: "@Gamma look", mentions: ["gamma"] });
  const [join] = await discussions.joinsOf(channel.id);
  await call("POST", `/api/rooms/${channel.id}/messages`, { text: "and then?" });
  const late = await call("POST", `/api/rooms/${channel.id}/joins/${join.id}/undo`, {});
  assert.equal(late.status, 409);
  assert.match(late.body.error, /can't undo this any more/);
  assert.deepEqual(
    (await rooms.get(channel.id))!.members.map((member) => member.slug),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(stoppedThreads, []);
  assert.equal(
    (await call("POST", `/api/rooms/${child.id}/joins/${join.id}/undo`, {})).status,
    404,
    "another room's join",
  );
  assert.equal((await call("POST", `/api/rooms/${channel.id}/joins/nope/undo`, {})).status, 404);
  assert.equal(await turnsOf(rooms, channel.id).then((ids) => ids.length), 3, "the anchor's message and the two sent");
});

test("a Bot mentioned into a discussion joins the discussion, and a reply to a resolved one reopens it", async (t) => {
  const { call, rooms, discussions, channelWithDiscussion } = await setup(t);
  const { child } = await channelWithDiscussion();
  await discussions.resolve(child.id, { kind: "user" }, "done for now");
  const posted = await call("POST", `/api/rooms/${child.id}/messages`, {
    text: "@Gamma one more thing",
    mentions: ["gamma"],
  });
  assert.equal(posted.status, 202, JSON.stringify(posted.body));
  assert.deepEqual(
    (await rooms.get(child.id))!.members.map((member) => member.slug),
    ["alpha", "beta", "gamma"],
  );
  assert.equal((await discussions.joinsOf(child.id)).length, 1);
  const record = await discussions.discussionOf(child.id);
  assert.ok(record.state.state === "active" && typeof record.state.reopenedAt === "string", "the reply reopened it");
});

test("a discussion's members can be cut down to one; a channel still needs two", async (t) => {
  const { call, channelWithDiscussion, rooms } = await setup(t);
  const { channel, child } = await channelWithDiscussion();
  const cut = await call("PATCH", `/api/rooms/${child.id}`, { members: ["alpha"] });
  assert.equal(cut.status, 200, JSON.stringify(cut.body));
  assert.deepEqual(
    (await rooms.get(child.id))!.members.map((member) => member.slug),
    ["alpha"],
  );
  const refused = await call("PATCH", `/api/rooms/${channel.id}`, { members: ["alpha"] });
  assert.equal(refused.status, 400);
});

test('(#125) a bot brought in by an @mention gets its "good at" line in a room on the router', async (t) => {
  const { call, rooms, channelWithDiscussion } = await setup(t);
  const { channel } = await channelWithDiscussion();
  await rooms.update(channel.id, {
    settings: { defaultResponder: "router" },
    routing: { alpha: "Servers", beta: "Code" },
  });
  const gamma = bots.find((bot) => bot.slug === "gamma")!;
  gamma.label = "Docs and notes";
  try {
    assert.equal(
      (await call("POST", `/api/rooms/${channel.id}/messages`, { text: "join us", mentions: ["gamma"] })).status,
      202,
    );
  } finally {
    gamma.label = "";
  }
  assert.deepEqual((await rooms.get(channel.id))!.routing, { alpha: "Servers", beta: "Code", gamma: "Docs and notes" });
});
