// Discussions are child rooms; their own state is a file next to the rooms store.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createRooms, DEFAULT_SETTINGS, type CreateRoomInput, type Room } from "./rooms.mts";
import {
  MAX_ACTIVE_DISCUSSIONS,
  followNotify,
  canUndo,
  childRoomName,
  createRoomDiscussions,
  discussionFor,
  discussionGroup,
  parseDiscussionsFile,
  shouldNotify,
  type Join,
} from "./room-discussions.mts";

const ALPHA = { slug: "alpha", name: "Alpha" };
const BETA = { slug: "beta", name: "Beta" };

async function setup(t: TestContext, options: { hasPending?: () => Promise<boolean> } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "room-discussions-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  let changes = 0;
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const file = path.join(dir, "room-discussions.json");
  const discussions = createRoomDiscussions({
    rooms,
    root: dir,
    file,
    onChange: () => {
      changes += 1;
    },
    ...options,
  });
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  await rooms.appendTurn(channel.id, turn("t1"));
  return { dir, file, rooms, discussions, channel, changes: () => changes };
}

const turn = (id: string) => ({
  id,
  at: "2026-01-01T00:00:00.000Z",
  text: "x",
  mentions: [],
  replyTo: null,
  status: "done" as const,
  runs: [],
});

const threadIds = (room: Room) =>
  [...room.members, ...room.formerMembers].flatMap((member) => (member.threadId ? [member.threadId] : []));

const open = (d: ReturnType<typeof createRoomDiscussions>, parentRoomId: string, title: string, extra = {}) =>
  d.open({
    parentRoomId,
    title,
    members: [ALPHA, BETA],
    opener: { kind: "bot", slug: "alpha" },
    anchor: { turnId: "t1", slug: "alpha" },
    ...extra,
  });

test("opening makes a child room named from the channel and records the discussion in the file", async (t) => {
  const { discussions, rooms, channel, file, changes } = await setup(t);
  const { room, discussion } = await open(discussions, channel.id, "Server update", { plan: "upgrade, reboot" });
  assert.equal(room.parentId, channel.id);
  assert.equal(room.name, "infra › Server update");
  assert.equal(room.settings.mode, "roundtable");
  assert.equal(room.settings.lead, "alpha");
  assert.match(room.guidance, /Opened by Alpha from #infra\. Plan: upgrade, reboot/);
  assert.equal(discussion.id, room.id);
  assert.equal(discussion.state.state, "active");
  assert.deepEqual(discussion.anchor, { turnId: "t1", slug: "alpha" });
  assert.equal((await rooms.get(channel.id))?.parentId, undefined, "the channel stays top level");
  const onDisk = JSON.parse(await readFile(file, "utf8"));
  assert.equal(onDisk.discussions[room.id].title, "Server update");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(changes() > 0, "the app is told");
});

test("a topic starts with its channel's settings; it is still a roundtable, led by whoever opened it", async (t) => {
  const { discussions, rooms, channel } = await setup(t);
  const custom = {
    allowCrossMentions: false,
    maxWaves: 5,
    maxReplies: 20,
    memberTimeoutMin: 45,
    turnDeadlineMin: 120,
    notifications: false,
  };
  await rooms.update(channel.id, {
    settings: {
      ...custom,
      mode: "roundtable",
      defaultResponder: "router",
      lead: "beta",
      model: { instanceId: "x", model: "y" },
    },
    routing: { alpha: "numbers", beta: "words" },
  });
  const byBot = (await open(discussions, channel.id, "Budget")).room;
  assert.deepEqual(byBot.settings, {
    ...custom,
    mode: "roundtable",
    defaultResponder: "router",
    lead: "alpha",
    model: "inherit",
    mentionPolicy: "anywhere",
  });
  assert.deepEqual(byBot.routing, { alpha: "numbers", beta: "words" });
  // A panel has no rounds nor mentions between bots on its screen: what is saved for them isn't the person's choice.
  await rooms.update(channel.id, { settings: { mode: "panel" } });
  const fromPanel = (await open(discussions, channel.id, "Panel")).room.settings;
  assert.deepEqual(fromPanel, {
    ...byBot.settings,
    allowCrossMentions: DEFAULT_SETTINGS.allowCrossMentions,
    maxWaves: DEFAULT_SETTINGS.maxWaves,
  });
  for (const defaultResponder of ["everyone", "mentions", "lead"] as const) {
    await rooms.update(channel.id, { settings: { defaultResponder } });
    const topic = (await open(discussions, channel.id, defaultResponder)).room;
    assert.equal(topic.settings.defaultResponder, "lead", defaultResponder);
  }
  const byUser = { opener: { kind: "user" } };
  assert.equal((await open(discussions, channel.id, "Mine", byUser)).room.settings.lead, "beta", "the channel's lead");
  const without = { ...byUser, members: [ALPHA] };
  assert.equal((await open(discussions, channel.id, "Without", without)).room.settings.lead, "alpha");
});

test("a discussion room name is trimmed to the store limit and gets a suffix on conflict", async (t) => {
  const { discussions, channel } = await setup(t);
  const first = await open(discussions, channel.id, "Server update");
  const second = await open(discussions, channel.id, "Server update");
  assert.equal(first.room.name, "infra › Server update");
  assert.equal(second.room.name, "infra › Server update (2)");
  assert.equal(second.discussion.title, "Server update", "the title is what the user typed");
  const long = "x".repeat(60);
  const cut = await open(discussions, channel.id, long);
  assert.ok(cut.room.name.length <= 60);
  const again = await open(discussions, channel.id, long);
  assert.ok(again.room.name.length <= 60 && again.room.name !== cut.room.name && again.room.name.endsWith("(2)"));
  assert.equal(childRoomName("a", "b", new Set(["a › b"])), "a › b (2)");
  await assert.rejects(open(discussions, channel.id, "  "), /needs a title/);
  await assert.rejects(open(discussions, channel.id, "y".repeat(61)), /longer than 60/);
});

test("a channel holds at most 10 open discussions; resolving one makes room", async (t) => {
  const { discussions, channel } = await setup(t);
  const opened = await Promise.all(
    Array.from({ length: MAX_ACTIVE_DISCUSSIONS }, (_, index) => open(discussions, channel.id, `Job ${index}`)),
  );
  await assert.rejects(
    open(discussions, channel.id, "One too many"),
    /already has 10 open discussions; resolve one first\./,
  );
  await discussions.resolve(opened[0].room.id, { kind: "user" }, "done");
  const extra = await open(discussions, channel.id, "Now it fits");
  assert.equal(extra.room.name, "infra › Now it fits");
});

test("a discussion cannot open inside a discussion, and the channel must exist", async (t) => {
  const { discussions, channel } = await setup(t);
  const child = await open(discussions, channel.id, "Inner");
  await assert.rejects(open(discussions, child.room.id, "Nested"), /cannot open another discussion/);
  await assert.rejects(open(discussions, "nope", "Lost"), /no such room/);
});

test("resolve, reopen and follow move the state and keep the rest", async (t) => {
  const { discussions, channel, file } = await setup(t);
  const { room } = await open(discussions, channel.id, "Server update");
  const resolved = await discussions.resolve(room.id, { kind: "bot", slug: "alpha" }, "  Upgraded and rebooted.  ");
  assert.equal(resolved.state.state, "resolved");
  assert.ok(resolved.state.state === "resolved" && resolved.state.summary === "Upgraded and rebooted.");
  assert.ok(resolved.state.state === "resolved" && resolved.state.by.kind === "bot" && resolved.state.at.length > 0);
  await assert.rejects(discussions.resolve(room.id, { kind: "user" }, "again"), /already resolved/);
  const reopened = await discussions.reopen(room.id);
  assert.equal(reopened.state.state, "active");
  assert.ok(reopened.state.state === "active" && typeof reopened.state.reopenedAt === "string");
  assert.equal("summary" in reopened.state, false, "an active discussion never keeps a summary");
  await assert.rejects(discussions.reopen(room.id), /not resolved/);
  // A bot that comes back by itself opens it again, and changes nothing where there is nothing to open.
  await discussions.resolve(room.id, { kind: "user" }, "Done");
  for (const id of [room.id, room.id, channel.id, "gone"]) await discussions.reopenFor(id);
  assert.equal((await discussions.discussionOf(room.id)).state.state, "active");
  const muted = await discussions.setFollow(room.id, "muted");
  assert.equal(muted.follow, "muted");
  assert.equal(muted.title, "Server update");
  assert.equal(await discussions.followOf(room.id), "muted");
  await assert.rejects(discussions.setFollow(room.id, "loud"), /follow must be one of/);
  await assert.rejects(discussions.resolve(room.id, { kind: "user" }, "   "), /needs a summary/);
  assert.equal(JSON.parse(await readFile(file, "utf8")).discussions[room.id].follow, "muted");
});

test("resolving is refused while a participant waits for the user", async (t) => {
  let waiting = true;
  const { discussions, channel } = await setup(t, { hasPending: async () => waiting });
  const { room } = await open(discussions, channel.id, "Needs an approval");
  await assert.rejects(discussions.resolve(room.id, { kind: "user" }, "done"), /waiting for you/);
  assert.equal((await discussions.discussionOf(room.id)).state.state, "active");
  waiting = false;
  assert.equal((await discussions.resolve(room.id, { kind: "user" }, "done")).state.state, "resolved");
});

test("a child room with no record reads as active and followed, titled by its room", async (t) => {
  const { discussions, rooms, channel } = await setup(t);
  const orphan = await rooms.create({ name: "infra › Orphan", members: [ALPHA, BETA], parentId: channel.id });
  const read = await discussions.discussionOf(orphan.id);
  assert.deepEqual(
    [read.state.state, read.follow, read.title, read.parentRoomId],
    ["active", "following", "infra › Orphan", channel.id],
  );
  const listed = await discussions.discussions(channel.id);
  assert.deepEqual(
    listed.map((entry) => entry.discussion.title),
    ["infra › Orphan"],
  );
  assert.equal(
    (await discussions.resolve(orphan.id, { kind: "user" }, "closed")).state.state,
    "resolved",
    "a transition starts from the default",
  );
  await assert.rejects(
    discussions.discussionOf(channel.id),
    /no such discussion/,
    "a top-level room is not a discussion",
  );
});

test("a missing or damaged file never throws: it reads as empty, and the damaged copy is kept", async (t) => {
  const { discussions, file, rooms, channel } = await setup(t);
  const orphan = await rooms.create({ name: "infra › X", members: [ALPHA, BETA], parentId: channel.id });
  assert.equal((await discussions.discussionOf(orphan.id)).follow, "following", "no file yet");
  await writeFile(file, "{ not json");
  const reborn = createRoomDiscussions({ rooms, root: path.dirname(file), file });
  assert.equal((await reborn.discussionOf(orphan.id)).state.state, "active");
  await reborn.setFollow(orphan.id, "mentions");
  assert.equal(await readFile(`${file}.damaged`, "utf8"), "{ not json");
  assert.equal(JSON.parse(await readFile(file, "utf8")).discussions[orphan.id].follow, "mentions");
});

test("parsing keeps only legal records: a resolved one without who, when or why is dropped", () => {
  const good = {
    parentRoomId: "p",
    title: "T",
    openedBy: { kind: "user" },
    openedAt: "2026-01-01T00:00:00Z",
    anchor: null,
  };
  const parsed = parseDiscussionsFile({
    version: 1,
    discussions: {
      ok: {
        ...good,
        state: { state: "resolved", by: { kind: "bot", slug: "alpha" }, at: "2026-01-02T00:00:00Z", summary: "done" },
        follow: "muted",
      },
      noSummary: { ...good, state: { state: "resolved", by: { kind: "user" }, at: "2026-01-02T00:00:00Z" } },
      noBy: { ...good, state: { state: "resolved", at: "x", summary: "s" } },
      activeWithSummary: { ...good, state: { state: "active", summary: "leaked" }, follow: "nonsense" },
      noTitle: { ...good, title: "", state: { state: "active" } },
      junk: 7,
    },
    joins: [{ id: "j1", roomId: "r", slug: "gamma", at: "a", turnId: "t", undoneAt: null }, { id: "j2" }, "x"],
  });
  assert.deepEqual(Object.keys(parsed.discussions).toSorted(), ["activeWithSummary", "ok"]);
  assert.equal(parsed.discussions.ok.follow, "muted");
  assert.equal(parsed.discussions.activeWithSummary.follow, "following", "an unknown level falls back to the default");
  assert.equal("summary" in parsed.discussions.activeWithSummary.state, false);
  assert.deepEqual(
    parsed.joins.map((join) => join.id),
    ["j1"],
  );
  for (const bad of [null, "x", [], 3, { discussions: [], joins: "no" }])
    assert.deepEqual(parseDiscussionsFile(bad), { version: 1, discussions: {}, joins: [], cleanup: {} });
});

test("needs-you is derived from pending requests, over a resolved or muted discussion", () => {
  const room = { id: "c", name: "infra › T", createdAt: "2026-01-01T00:00:00Z", parentId: "p" } as Room;
  const active = discussionFor(room, undefined);
  const resolved = {
    ...active,
    state: { state: "resolved" as const, by: { kind: "user" as const }, at: "x", summary: "s" },
  };
  const muted = { ...active, follow: "muted" as const };
  assert.equal(discussionGroup(active, [{}, { pendingRuntimeRequest: null }]), "active");
  assert.equal(discussionGroup(resolved, [{}]), "resolved");
  assert.equal(discussionGroup(active, [{}, { pendingRuntimeRequest: { id: "r" } }]), "needs-you");
  assert.equal(discussionGroup(resolved, [{ pendingRuntimeRequest: { id: "r" } }]), "needs-you");
  assert.equal(discussionGroup(muted, [{ pendingRuntimeRequest: { id: "r" } }]), "needs-you");
});

test("undo lasts until the next channel message after the join's turn", async (t) => {
  const { rooms, channel } = await setup(t);
  await rooms.update(channel.id, { members: [ALPHA, BETA, { slug: "gamma", name: "Gamma" }] });
  await rooms.appendTurn(channel.id, turn("t1"));
  const join: Join = { id: "j", roomId: channel.id, slug: "gamma", at: "a", turnId: "t1", undoneAt: null };
  assert.equal(canUndo(join, (await rooms.get(channel.id))!), true);
  assert.equal(canUndo({ ...join, undoneAt: "done" }, (await rooms.get(channel.id))!), false);
  assert.equal(canUndo({ ...join, slug: "delta" }, (await rooms.get(channel.id))!), false, "the bot already left");
  await rooms.appendTurn(channel.id, turn("t2"));
  assert.equal(canUndo(join, (await rooms.get(channel.id))!), false, "a later channel message closes the window");
});

test("joins are stored with the discussions and forgotten with their room", async (t) => {
  const { discussions, channel, file } = await setup(t);
  const join = await discussions.addJoin(channel.id, "gamma", "t1");
  assert.deepEqual(
    (await discussions.joinsOf(channel.id)).map((entry) => entry.slug),
    ["gamma"],
  );
  await discussions.markUndone(join.id);
  assert.equal(typeof (await discussions.join(join.id))?.undoneAt, "string");
  await discussions.forget(channel.id);
  assert.deepEqual(await discussions.joinsOf(channel.id), []);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).joins, []);
});

test("shouldNotify lets only a waiting request through unless the discussion is followed", () => {
  assert.deepEqual(
    ["waiting", "finished"].map((kind) => shouldNotify("following", kind as "waiting")),
    [true, true],
  );
  assert.deepEqual(
    ["waiting", "finished"].map((kind) => shouldNotify("mentions", kind as "waiting")),
    [true, false],
  );
  assert.deepEqual(
    ["waiting", "finished"].map((kind) => shouldNotify("muted", kind as "waiting")),
    [true, false],
  );
});

test("removing a channel's discussions stops their runs, deletes their threads and drops their records", async (t) => {
  const { discussions, rooms, channel } = await setup(t);
  const one = await open(discussions, channel.id, "One");
  const two = await open(discussions, channel.id, "Two");
  await rooms.setMember(one.room.id, "alpha", { threadId: "thread-1", status: "ready" });
  const stopped: string[] = [];
  const deleted: string[] = [];
  const count = await discussions.removeAll(channel.id, {
    settleMs: 0,
    stop: async (id) => {
      stopped.push(id);
    },
    deleteThreads: async (room) => {
      deleted.push(...threadIds(room));
      return { failed: [] };
    },
  });
  assert.equal(count, 2);
  assert.deepEqual(stopped.toSorted(), [one.room.id, two.room.id].toSorted());
  assert.deepEqual(deleted, ["thread-1"]);
  assert.deepEqual(
    (await rooms.list()).map((room) => room.name),
    ["infra"],
  );
  assert.deepEqual(await discussions.discussions(channel.id), []);
});

test("a discussion's follow level decides which room notifications reach the user", async (t) => {
  const { discussions, rooms, channel } = await setup(t);
  const { room } = await open(discussions, channel.id, "Server update");
  const delivered: string[] = [];
  const notify = followNotify(discussions, (payload: { room: string; kind: "waiting" | "finished" }) => {
    delivered.push(`${payload.room === room.id ? "discussion" : "channel"}:${payload.kind}`);
  });
  const both = async (roomId: string) => {
    await notify({ room: roomId, kind: "waiting" });
    await notify({ room: roomId, kind: "finished" });
  };
  await both(room.id);
  assert.deepEqual(delivered.splice(0), ["discussion:waiting", "discussion:finished"], "followed: everything");
  await discussions.setFollow(room.id, "mentions");
  await both(room.id);
  assert.deepEqual(delivered.splice(0), ["discussion:waiting"], "only mentions: an approval still reaches the user");
  await discussions.setFollow(room.id, "muted");
  await both(room.id);
  assert.deepEqual(delivered.splice(0), ["discussion:waiting"], "muted: an approval still reaches the user");
  await both(channel.id);
  assert.deepEqual(delivered.splice(0), ["channel:waiting", "channel:finished"], "a channel is always followed");
  await both((await rooms.create({ name: "other", members: [ALPHA, BETA] })).id);
  assert.equal(delivered.splice(0).length, 2, "a room that is no discussion is always followed");
});

test("the damaged copy is never written through a link planted at its name", async (t) => {
  const { dir, file, rooms, channel } = await setup(t);
  const orphan = await rooms.create({ name: "infra › X", members: [ALPHA, BETA], parentId: channel.id });
  const outside = await mkdtemp(path.join(tmpdir(), "room-discussions-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const victim = path.join(outside, "victim.txt");
  await writeFile(victim, "untouched");
  await symlink(victim, `${file}.damaged`);
  await writeFile(file, "{ not json");
  const reborn = createRoomDiscussions({ rooms, root: dir, file });
  await reborn.setFollow(orphan.id, "mentions");
  assert.equal(await readFile(victim, "utf8"), "untouched");
  assert.equal(
    JSON.parse(await readFile(file, "utf8")).discussions[orphan.id].follow,
    "mentions",
    "the file is still written",
  );
});

/** T3 answers "nobody is waiting" after a while, so a transition is still on its way when the next starts. */
const slowNoPending = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return false;
};

test("transitions that run at once all land: none overwrites another, and one resolve wins", async (t) => {
  const { discussions, channel } = await setup(t, { hasPending: slowNoPending });
  const { room } = await open(discussions, channel.id, "Race");
  await Promise.all([discussions.resolve(room.id, { kind: "user" }, "done"), discussions.setFollow(room.id, "muted")]);
  const after = await discussions.discussionOf(room.id);
  assert.deepEqual([after.state.state, after.follow], ["resolved", "muted"]);
  await discussions.reopen(room.id);
  const twice = await Promise.allSettled([
    discussions.resolve(room.id, { kind: "user" }, "first"),
    discussions.resolve(room.id, { kind: "user" }, "second"),
  ]);
  assert.deepEqual(
    twice.map((outcome) => outcome.status),
    ["fulfilled", "rejected"],
  );
  const final = await discussions.discussionOf(room.id);
  assert.ok(final.state.state === "resolved" && final.state.summary === "first");
});

/** A rooms store whose next discussion create waits until the test lets it through. */
function heldCreates(rooms: ReturnType<typeof createRooms>) {
  let hold: { entered: () => void; gate: Promise<void> } | null = null;
  return {
    store: {
      ...rooms,
      async create(input: CreateRoomInput) {
        const held = input.parentId ? hold : null;
        hold = null;
        if (held) {
          held.entered();
          await held.gate;
        }
        return rooms.create(input);
      },
    },
    /** Holds the next create; resolves once it is waiting, with the function that lets it go. */
    next(): Promise<() => void> {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      return new Promise((resolve) => {
        hold = { gate, entered: () => resolve(release) };
      });
    },
  };
}

test("a reset or a delete during an open: the new discussion goes too, or the open is refused", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "room-discussions-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const held = heldCreates(rooms);
  const discussions = createRoomDiscussions({ rooms: held.store, root: dir, file: path.join(dir, "d.json") });
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  await rooms.appendTurn(channel.id, turn("t1"));
  const cleanup = { settleMs: 0, stop: async () => {}, deleteThreads: async () => ({ failed: [] }) };

  const waiting = held.next();
  const opening = open(discussions, channel.id, "During a reset");
  const release = await waiting;
  const resetting = discussions.removeAll(channel.id, cleanup);
  release();
  await opening;
  await resetting;
  assert.deepEqual(
    (await rooms.list()).map((room) => room.name),
    ["infra"],
    "the reset removed the discussion that opened under it",
  );

  const waitingAgain = held.next();
  const orphan = open(discussions, channel.id, "During a delete");
  const releaseAgain = await waitingAgain;
  await rooms.remove(channel.id);
  releaseAgain();
  await assert.rejects(orphan, /no such room/);
  assert.deepEqual(await rooms.list(), [], "no discussion points at a missing channel");
});

test("a discussion whose threads could not be deleted is kept, and the next cleanup retries what is left", async (t) => {
  const { discussions, rooms, channel } = await setup(t);
  const { room } = await open(discussions, channel.id, "Stuck");
  await rooms.setMember(room.id, "alpha", { threadId: "thread-a", status: "ready" });
  await rooms.setMember(room.id, "beta", { threadId: "thread-b", status: "ready" });
  const asked: string[][] = [];
  let refused = ["thread-b"];
  const cleanup = {
    settleMs: 0,
    stop: async () => {},
    deleteThreads: async (target: Room) => {
      const ids = threadIds(target);
      asked.push(ids);
      return { failed: ids.filter((id) => refused.includes(id)).map((threadId) => ({ threadId, error: "busy" })) };
    },
  };
  await discussions.removeAll(channel.id, cleanup);
  assert.ok(await rooms.get(room.id), "the room is kept while a thread of it is left");
  assert.equal((await discussions.discussions(channel.id)).length, 1, "and so is its record");

  await discussions.removeAll(channel.id, {
    ...cleanup,
    deleteThreads: async () => {
      throw new Error("T3 is down");
    },
  });
  assert.ok(await rooms.get(room.id), "a cleanup that throws keeps it too");

  // The channel was deleted meanwhile; the cleanup of any other channel picks the leftover up.
  await rooms.remove(channel.id);
  const other = await rooms.create({ name: "other", members: [ALPHA, BETA] });
  refused = [];
  await discussions.removeAll(other.id, cleanup);
  assert.deepEqual(asked.at(-1), ["thread-b"], "only the thread still there is asked for again");
  assert.equal(await rooms.get(room.id), null);
  assert.equal(JSON.stringify(await discussions.joinsOf(room.id)), "[]");
});
