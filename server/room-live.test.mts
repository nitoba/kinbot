// (organizations stage 2.6, server half) A person's live channel: what it says as a room changes, only for rooms the person may open,
// coalesced, and ending with their access. Driven by hand (`tick`) with a scripted gate scope, replies and requests.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";
import type { RoomLiveEvent, RoomRequestView, TurnReplyView } from "../shared/room-people.mts";
import { createRoomLive, type LiveAccess } from "./room-live.mts";
import { DEFAULT_SETTINGS, type Room, type RoomTurn } from "./rooms.mts";

const turn = (id: string, status: RoomTurn["status"] = "running"): RoomTurn => ({
  id,
  at: "2026-12-01T10:00:00.000Z",
  text: `hello ${id}`,
  mentions: [],
  replyTo: null,
  status,
  runs: [{ slug: "alpha", runId: "run-1" }],
});
const roomOf = (id: string, turns: RoomTurn[] = []): Room => ({
  id,
  name: id,
  description: "",
  guidance: "GUIDANCE-SECRET",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings: { ...DEFAULT_SETTINGS, lead: "alpha" },
  members: [],
  formerMembers: [],
  turns,
});
const reply = (over: Partial<TurnReplyView> = {}): TurnReplyView => ({
  slug: "alpha",
  name: "Alpha",
  status: "working",
  text: "",
  startedAt: null,
  at: null,
  progress: null,
  files: [],
  ...over,
});

/** A response that records what is written and says when it ends. */
function channel() {
  const res = Object.assign(new EventEmitter(), {
    chunks: [] as string[],
    ended: false,
    writableNeedDrain: false,
    status: [] as number[],
    writeHead(code: number) {
      this.status.push(code);
    },
    write(chunk: string) {
      this.chunks.push(chunk);
      return true;
    },
    end() {
      this.ended = true;
    },
  });
  const req = new EventEmitter();
  const events = (): RoomLiveEvent[] =>
    res.chunks.flatMap((chunk) => {
      const data = /^data: (.*)$/m.exec(chunk);
      return data ? [JSON.parse(data[1]!) as RoomLiveEvent] : [];
    });
  return { res: res as unknown as ServerResponse, req: req as unknown as IncomingMessage, raw: res, events };
}

function world() {
  const state = {
    rooms: [roomOf("casa"), roomOf("obra"), roomOf("loja")],
    allowed: new Set(["casa", "obra"]),
    replies: new Map<string, Map<string, TurnReplyView[]>>(),
    busy: new Set<string>(),
    reads: [] as string[],
    requests: new Map<string, RoomRequestView[]>(),
    access: true,
  };
  const hub = createRoomLive({
    rooms: async () => state.rooms,
    replies: {
      async forRoom(room) {
        state.reads.push(room.id);
        return state.replies.get(room.id) ?? new Map();
      },
    },
    isBusy: (id) => state.busy.has(id),
    requests: async (_viewer, id) => state.requests.get(id) ?? [],
    tickMs: 3_600_000,
    maxEvents: 6,
  });
  const access = async (): Promise<LiveAccess | null> =>
    state.access
      ? {
          scope: { mayOpenRoom: async (room: { id: string }) => state.allowed.has(room.id) } as never,
          viewer: { personId: "ana", name: "Ana", serverOwner: false },
        }
      : null;
  return { state, hub, access };
}

test("a member hears the rooms they may open, and a message and its answers as they happen: nothing of another room", async () => {
  const { state, hub, access } = world();
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  assert.deepEqual(page.events(), [{ type: "hello", rooms: ["casa", "obra"] }]);

  // A message arrives in casa and in loja (which they were never given), and a bot starts on casa's.
  state.rooms = [roomOf("casa", [turn("t1")]), roomOf("obra"), roomOf("loja", [turn("t9")])];
  state.busy.add("casa");
  state.replies.set("casa", new Map([["t1", [reply()]]]));
  await hub.tick();
  assert.deepEqual(
    page
      .events()
      .slice(1)
      .map((event) => event.type),
    ["turn", "reply"],
  );
  const [message, started] = page.events().slice(1) as [
    Extract<RoomLiveEvent, { type: "turn" }>,
    Extract<RoomLiveEvent, { type: "reply" }>,
  ];
  assert.deepEqual(
    [message.roomId, message.turn.id, message.turn.text, message.turn.replies],
    ["casa", "t1", "hello t1", []],
  );
  assert.deepEqual([started.turnId, started.index, started.reply.status, started.reply.text], ["t1", 0, "working", ""]);

  // Its progress, then its words: the tail only while they only grow, the whole once they are rewritten.
  const step = async (patch: Partial<TurnReplyView>) => {
    state.replies.set("casa", new Map([["t1", [reply(patch)]]]));
    const before = page.events().length;
    await hub.tick();
    return page.events().slice(before) as Extract<RoomLiveEvent, { type: "reply" }>[];
  };
  const [progress] = await step({
    progress: { steps: [{ kind: "read", count: 3 }], tools: [], now: "read", waitingOn: null },
  });
  assert.deepEqual(progress!.reply.progress?.steps, [{ kind: "read", count: 3 }]);
  const [first] = await step({ text: "So far", partial: true, progress: progress!.reply.progress });
  assert.deepEqual([first!.reply.text, first!.reply.textFrom], ["So far", undefined]);
  const [grown] = await step({ text: "So far: two", partial: true, progress: progress!.reply.progress });
  assert.deepEqual([grown!.reply.text, grown!.reply.textFrom, grown!.reply.textAppend], [undefined, 6, ": two"]);
  const [done] = await step({ status: "done", text: "Final: two", progress: null });
  assert.deepEqual([done!.reply.status, done!.reply.text, done!.reply.textAppend], ["done", "Final: two", undefined]);
  assert.deepEqual(
    await step({ status: "done", text: "Final: two", progress: null }),
    [],
    "nothing changed: nothing said",
  );

  // Never a word of the rooms they may not open.
  assert.ok(!JSON.stringify(page.events()).includes("loja"));
  assert.ok(!JSON.stringify(page.events()).includes("t9"));
  assert.ok(!state.reads.includes("loja"), "a room they may not open is not even read for them");
  assert.ok(!page.raw.chunks.join("").includes("GUIDANCE-SECRET"));
});

test("a room nobody is working in is not read, and a finished turn found on the way in is not told again", async () => {
  const { state, hub, access } = world();
  state.rooms = [roomOf("casa", [turn("old", "done")]), roomOf("obra"), roomOf("loja")];
  state.replies.set("casa", new Map([["old", [reply({ status: "done", text: "old news" })]]]));
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  await hub.tick();
  await hub.tick();
  assert.deepEqual(state.reads, [], "quiet rooms cost nothing");
  // Something starts: the old turn is the baseline, only what is new is said.
  state.rooms = [roomOf("casa", [turn("old", "done"), turn("new")]), roomOf("obra"), roomOf("loja")];
  state.replies.set(
    "casa",
    new Map([
      ["old", [reply({ status: "done", text: "old news" })]],
      ["new", [reply()]],
    ]),
  );
  await hub.tick();
  assert.deepEqual(
    page
      .events()
      .slice(1)
      .map((event) => (event.type === "reply" ? `reply:${event.turnId}` : event.type)),
    ["turn", "reply:new"],
  );
});

test("a room given or taken away is said, and a room taken away is never read for them again", async () => {
  const { state, hub, access } = world();
  state.rooms = [roomOf("casa", [turn("t1")]), roomOf("obra"), roomOf("loja", [turn("t9")])];
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  state.allowed.delete("casa");
  state.allowed.add("loja");
  state.busy.add("casa").add("loja");
  state.replies.set("casa", new Map([["t1", [reply({ text: "PRIVATE-NOW" })]]]));
  await hub.tick();
  const told = page.events().slice(1);
  assert.deepEqual(told, [
    { type: "room", roomId: "casa", access: "lost" },
    { type: "room", roomId: "loja", access: "granted" },
  ]);
  assert.ok(!state.reads.includes("casa"));
  assert.ok(!JSON.stringify(page.events()).includes("PRIVATE-NOW"));
});

test("when the person's access ends the channel says so and closes; with the connection closed it stops looking", async () => {
  const { state, hub, access } = world();
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  assert.equal(hub.count(), 1);
  state.access = false; // removed, or the session ended
  state.rooms = [roomOf("casa", [turn("t1")]), roomOf("obra"), roomOf("loja")];
  state.busy.add("casa");
  await hub.tick();
  assert.deepEqual(page.events().at(-1), { type: "end", reason: "access" });
  assert.equal(page.raw.ended, true);
  assert.equal(hub.count(), 0);
  assert.ok(!state.reads.includes("casa"), "after the end nothing is read for them");
  const gone = channel();
  state.access = true;
  await hub.open(gone.req, gone.res, (await access())!, access);
  (gone.req as unknown as EventEmitter).emit("close");
  assert.equal(hub.count(), 0);
});

const request = (over: Partial<RoomRequestView> = {}): RoomRequestView => ({
  state: "waiting",
  kind: "question",
  roomId: "casa",
  threadId: "thread-1",
  requestId: "r1",
  slug: "alpha",
  botName: "Alpha",
  what: "user_input",
  at: null,
  askedBy: null,
  forYou: true,
  mayAnswer: true,
  answered: null,
  questions: [
    {
      id: "when",
      question: "When?",
      options: [{ label: "Now", value: "now" }],
      multiSelect: false,
      allowCustomAnswer: true,
    },
  ],
  ...over,
});

test("a request that appears, is answered or can't be answered is told whole, as this person sees it", async () => {
  const { state, hub, access } = world();
  state.rooms = [roomOf("casa", [turn("t1")]), roomOf("obra"), roomOf("loja")];
  state.busy.add("casa");
  state.replies.set("casa", new Map([["t1", [reply()]]]));
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  await hub.tick(); // nothing waits: nothing is said
  assert.deepEqual(
    page.events().filter((event) => event.type === "requests"),
    [],
  );
  const before = page.events().length;
  state.requests.set("casa", [request()]);
  await hub.tick();
  const [appeared] = page.events().slice(before) as Extract<RoomLiveEvent, { type: "requests" }>[];
  assert.deepEqual([appeared!.type, appeared!.roomId, appeared!.requests.length], ["requests", "casa", 1]);
  assert.equal(appeared!.requests[0]!.questions?.[0]?.question, "When?", "the question and its ids come with it");
  await hub.tick();
  assert.equal(page.events().length, before + 1, "the same list is not said twice");
  state.requests.set("casa", [
    request({
      state: "answered",
      mayAnswer: false,
      questions: undefined,
      answered: { by: { personId: "bia", name: "Bia", serverOwner: false }, at: "2026-12-01T10:05:00.000Z" },
    }),
  ]);
  await hub.tick();
  const [answered] = page.events().slice(before + 1) as Extract<RoomLiveEvent, { type: "requests" }>[];
  assert.deepEqual([answered!.requests[0]!.state, answered!.requests[0]!.answered?.by.name], ["answered", "Bia"]);
  state.requests.set("casa", []);
  await hub.tick();
  assert.deepEqual(
    (page.events().at(-1) as Extract<RoomLiveEvent, { type: "requests" }>).requests,
    [],
    "taken away: an empty list replaces it",
  );
});

test("a poke for a room reads it at once even when nobody is working in it, and a changed room is told to be read again", async () => {
  const { state, hub, access } = world();
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  state.requests.set("obra", [request({ roomId: "obra" })]);
  hub.poke("obra");
  await hub.tick();
  assert.ok(
    page.events().some((event) => event.type === "requests" && event.roomId === "obra"),
    "an answer is told now, not in ten seconds",
  );
  state.rooms = [{ ...roomOf("casa"), name: "casa nova" }, roomOf("obra"), roomOf("loja")];
  await hub.tick();
  assert.deepEqual(page.events().at(-1), { type: "room", roomId: "casa", access: "changed" });
  await hub.tick();
  assert.equal(page.events().filter((event) => event.type === "room").length, 1);
});

test("a burst is told as a read-again, not as a flood", async () => {
  const { state, hub, access } = world();
  const many = Array.from({ length: 12 }, (_, at) => turn(`t${at}`, "done"));
  const page = channel();
  await hub.open(page.req, page.res, (await access())!, access);
  state.rooms = [roomOf("casa", many), roomOf("obra"), roomOf("loja")];
  await hub.tick();
  assert.deepEqual(page.events().slice(1), [{ type: "resync", roomId: "casa" }]);
  await hub.tick();
  assert.equal(page.events().length, 2, "and it starts over from what is now: no repeat");
});

const ownerCheck = async (): Promise<LiveAccess> => ({
  scope: null,
  viewer: { personId: "owner", name: "Owner", serverOwner: true },
});

test("many channels on many rooms: a few a person, the gate asked once a session, rooms once a person, the work of a look bounded", async () => {
  const rooms = Array.from({ length: 200 }, (_, at) => roomOf(`r${at}`, [turn(`t${at}`, "done")]));
  let roomParents = 0;
  let checks = 0;
  let mayOpen = 0;
  let requestReads = 0;
  // The real gate's scope: a channel listed without a parent must not send it looking for one.
  const { createGate } = await import("./gate.mts");
  const fake = await import("./fake-gate.mts");
  const gate = createGate({
    resolve: async (req) => ({
      kind: "person",
      personId: String((req as unknown as { person: string }).person),
      memberships: [
        fake.membership(
          "org_a",
          "member",
          rooms.slice(0, 50).map((room) => room.id),
        ),
      ],
    }),
    world: {
      ...fake.world,
      orgExists: () => true,
      roomOrg: () => "org_a",
      roomParent: async () => {
        roomParents += 1;
        return null;
      },
    },
    log: () => {},
  });
  const hub = createRoomLive({
    rooms: async () => rooms,
    replies: { forRoom: async () => new Map() },
    isBusy: () => false,
    requests: async () => {
      requestReads += 1;
      return [];
    },
    tickMs: 3_600_000,
    maxPerPerson: 4,
    maxStreams: 30,
    maxStreamsPerTick: 25,
  });
  const accessFor = (person: string) => async (): Promise<LiveAccess | null> => {
    checks += 1;
    const verdict = await gate.check(
      { person, method: "GET", url: "/api/room-live", headers: {} } as never,
      new URL("http://x/api/room-live"),
    );
    if (!verdict.allow) return null;
    const scope = verdict.scope!;
    return {
      scope: { ...scope, mayOpenRoom: (room) => ((mayOpen += 1), scope.mayOpenRoom(room)) },
      viewer: { personId: person, name: person, serverOwner: false },
    };
  };
  const opened: { person: string; page: ReturnType<typeof channel>; ok: boolean }[] = [];
  // Eight people, each with five tabs on one device (one session): the fifth is refused.
  for (let who = 0; who < 8; who += 1)
    for (let tab = 0; tab < 5; tab += 1) {
      const person = `p${who}`;
      const page = channel();
      const check = accessFor(person);
      const ok = await hub.open(page.req, page.res, (await check())!, check, { session: `${person}:device` });
      opened.push({ person, page, ok });
      if (!ok) assert.deepEqual(page.raw.status, [429]);
    }
  const accepted = opened.filter((one) => one.ok);
  assert.equal(accepted.length, 30, "four a person, thirty in all");
  assert.ok(opened.filter((one) => one.person === "p0" && one.ok).length === 4);
  assert.equal(opened.filter((one) => one.person === "p7" && one.ok).length, 2, "past the total: refused");
  // The server owner is never refused for the people's channels.
  const owner = channel();
  assert.equal(await hub.open(owner.req, owner.res, await ownerCheck(), ownerCheck), true);
  assert.equal(roomParents, 0, "a channel is not looked up for a parent");

  checks = 0;
  mayOpen = 0;
  requestReads = 0;
  await hub.tick();
  // 31 channels, at most 25 a look: 9 sessions at most (8 people and the owner), 8 people's lists of 200 rooms.
  assert.ok(checks <= 9, `the gate is asked once a session in a look, not once a channel (${checks})`);
  assert.ok(mayOpen <= 8 * 200, `which rooms a person may open is asked once a person (${mayOpen})`);
  assert.ok(requestReads <= 8 * 50 + 200, `what the bots wait on is read once a person and room (${requestReads})`);
  assert.equal(roomParents, 0);
  // The rest are taken at the next look, in turn: every channel is looked at within two.
  checks = 0;
  await hub.tick();
  assert.ok(checks >= 1 && checks <= 9);
  hub.closeAll();
});
