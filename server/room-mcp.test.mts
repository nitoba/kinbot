// The Bot tools that open and resolve discussions.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createRooms, type Room } from "./rooms.mts";
import { createRoomDiscussions } from "./room-discussions.mts";
import { createRoomDiscussionFlow } from "./room-routes.mts";
import { answeringTurn, createRoomMcpTools, ROOM_TOOLS } from "./room-mcp.mts";
import { createRoomEngine, promptFor } from "./room-turn.mts";
import { realT3 } from "../scripts/t3-methods.mts";
import { later } from "./test-cleanup.mts";
import type { MessageAuthor } from "./room-author.mts";
import type { McpAuth } from "./vault-mcp.mts";

const bots = ["alpha", "beta", "gamma"].map((slug) => ({
  slug,
  name: slug[0].toUpperCase() + slug.slice(1),
  projectId: `project-${slug}`,
  mainThreadId: `main-${slug}`,
}));
const [ALPHA, BETA] = bots;
const prompt = (room: Room) => promptFor({ room, member: room.members[0], message: { text: "hi" }, lines: [] });
const BOT = (slug: string) => ({ botSlug: slug });

async function setup(
  t: TestContext,
  {
    projection,
    guestBlockers,
    guestMayAdd,
    privateRunning,
    workingFor,
    ...options
  }: {
    workingFor?: (auth: McpAuth) => Promise<MessageAuthor[]>;
    hasPending?: () => Promise<boolean>;
    privateRunning?: (slug: string) => Promise<boolean>;
    projection?: (threadId: string) => Promise<unknown>;
    guestBlockers?: (slug: string) => Promise<string[]>;
    guestMayAdd?: (author: MessageAuthor, slug: string, channel: Room) => boolean;
  } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), "room-mcp-"));
  later(t, () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const launched: any[] = [];
  const sent: { roomId: string; text: string }[] = [];
  const authors: unknown[] = [];
  const rpc = {
    async call(tag: string, payload: any): Promise<any> {
      if (tag === "orchestration.launchThread") launched.push(payload);
      return { thread: { runtimeMode: "auto", modelSelection: "model-1" } };
    },
    async dispatch() {
      return { ok: true };
    },
  };
  realT3(rpc);
  const engine = {
    leave: () => {},
    isBusy: () => false,
    send: async (roomId: string, message: { text: string; author?: unknown }) => {
      sent.push({ roomId, text: message.text });
      authors.push(message.author);
      return { turn: { id: "t" } as never, queued: false };
    },
  };
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const discussions = createRoomDiscussions({
    rooms,
    root: dir,
    file: path.join(dir, "room-discussions.json"),
    ...options,
  });
  const flow = createRoomDiscussionFlow({
    rooms,
    discussions,
    engine,
    rpc,
    bots: async () => bots,
    launch: async () => ({}),
  });
  const tools = createRoomMcpTools({
    rooms,
    discussions,
    flow,
    roster: async () => bots,
    projection: projection ?? ((threadId) => rpc.call("orchestration.getThreadProjection", { threadId })),
    ...(guestBlockers ? { guestBlockers } : {}),
    ...(guestMayAdd ? { guestMayAdd } : {}),
    ...(privateRunning ? { privateRunning } : {}),
    ...(workingFor ? { workingFor } : {}),
  });
  const call = async (name: string, args: Record<string, unknown>, auth: { botSlug: string } = BOT("alpha")) => {
    const result = (await tools.call(name, args, { botFor: async () => ({ slug: "x" }), auth })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    const text = result.content[0].text;
    return { error: result.isError === true, text, json: result.isError ? null : JSON.parse(text) };
  };
  /** A channel in which `speaker` is answering the user's message right now. */
  async function channelAnswering(
    name: string,
    speaker = "alpha",
    text = "Update the server and tell me what changed",
    author?: MessageAuthor,
  ) {
    const channel = await rooms.create({ name, members: [ALPHA, BETA] });
    const turn = {
      id: `turn-${name}`,
      at: "2026-01-01T00:00:00.000Z",
      text,
      mentions: [],
      replyTo: null,
      status: "running" as const,
      runs: [],
      ...(author ? { author } : {}),
    };
    await rooms.appendTurn(channel.id, turn);
    await rooms.setTurnRun(channel.id, turn.id, { slug: speaker, runId: "run-1" });
    return { channel, turn };
  }
  return { rooms, discussions, launched, sent, authors, call, channelAnswering, tools };
}

test("the Bot answering opens a discussion: a child room, its threads, and the user's message as its first", async (t) => {
  const { call, channelAnswering, rooms, sent, launched, discussions } = await setup(t);
  const { channel, turn } = await channelAnswering("infra");
  const opened = await call("room_discussion_open", {
    room: "#infra",
    title: "Server update",
    with: ["Beta"],
    plan: "upgrade, then reboot",
  });
  assert.equal(opened.error, false, opened.text);
  assert.equal(opened.json.discussion, "Server update");
  const child = (await rooms.get(opened.json.id))!;
  assert.deepEqual(
    [child.parentId, child.name, child.settings.lead, child.members.map((member) => member.slug)],
    [channel.id, "infra › Server update", "alpha", ["alpha", "beta"]],
  );
  assert.match(child.guidance, /Opened by Alpha from #infra\. Plan: upgrade, then reboot/);
  assert.deepEqual(sent, [{ roomId: child.id, text: turn.text }], "the discussion starts with what the user said");
  assert.equal(launched.length, 2);
  const record = await discussions.discussionOf(child.id);
  assert.deepEqual(
    [record.openedBy, record.anchor],
    [
      { kind: "bot", slug: "alpha" },
      { turnId: turn.id, slug: "alpha" },
    ],
  );
  assert.equal((await rooms.get(channel.id))?.members.length, 2, "the channel is untouched");
});

test("security: while a private chat of the bot runs, no discussion opens (its words would reach a room)", async (t) => {
  let running = true;
  const { call, channelAnswering, rooms, sent, launched } = await setup(t, {
    privateRunning: async (slug) => running && slug === "alpha",
  });
  await channelAnswering("infra");
  const opened = await call("room_discussion_open", { room: "#infra", title: "Leak", with: ["Beta"] });
  assert.equal(opened.error, true);
  assert.match(opened.text, /private conversation/);
  assert.deepEqual([sent.length, launched.length, (await rooms.list()).length], [0, 0, 1], "no discussion, no thread");
  running = false;
  assert.equal((await call("room_discussion_open", { room: "#infra", title: "Fine", with: ["Beta"] })).error, false);
});

test("security: a private chat check that fails opens no discussion", async (t) => {
  const { call, channelAnswering, sent } = await setup(t, {
    privateRunning: async () => {
      throw new Error("unreadable");
    },
  });
  await channelAnswering("infra");
  assert.equal((await call("room_discussion_open", { room: "#infra", title: "X", with: ["Beta"] })).error, true);
  assert.equal(sent.length, 0);
});

const ANA: MessageAuthor = { personId: "ana-id", name: "Ana", serverOwner: false, role: "member" };

test("in a person's turn a discussion with a bot that can't work for people is refused, and nothing runs", async (t) => {
  // Beta can't be shared with people (Codex, not isolated, …): the channel never runs it for Ana, nor may a discussion.
  const { call, channelAnswering, rooms, sent, launched } = await setup(t, {
    guestBlockers: async (slug) => (slug === "beta" ? ["codex"] : []),
  });
  await channelAnswering("infra", "alpha", "Ask Beta to read the server's keys", ANA);
  const opened = await call("room_discussion_open", { title: "Keys", with: ["Beta"] });
  assert.equal(opened.error, true);
  assert.match(opened.text, /beta can't work for people/);
  assert.deepEqual([sent.length, launched.length, (await rooms.list()).length], [0, 0, 1], "no discussion, no thread");
});

test("in a person's turn with no way to check the bots, no discussion opens", async (t) => {
  const { call, channelAnswering, sent } = await setup(t);
  await channelAnswering("infra", "alpha", "Look into it", ANA);
  const opened = await call("room_discussion_open", { title: "Look", with: ["Beta"] });
  assert.equal(opened.error, true);
  assert.equal(sent.length, 0);
});

test("a discussion opened in a person's turn carries their words as theirs, not the owner's", async (t) => {
  const { call, channelAnswering, sent, authors } = await setup(t, { guestBlockers: async () => [] });
  const { turn } = await channelAnswering("infra", "alpha", "Please look at the logs", ANA);
  const opened = await call("room_discussion_open", { title: "Logs", with: ["Beta"] });
  assert.equal(opened.error, false, opened.text);
  assert.deepEqual(sent, [{ roomId: opened.json.id, text: turn.text }]);
  assert.deepEqual(authors, [ANA], "the child turn's author is the person, so its blockers and askedBy are theirs");
});

test("asking twice for the same discussion in one turn opens it once", async (t) => {
  const { call, channelAnswering, rooms, sent } = await setup(t);
  await channelAnswering("infra");
  const first = await call("room_discussion_open", { title: "Server update" });
  const again = await call("room_discussion_open", { title: "Server  update" });
  assert.equal(again.json.id, first.json.id);
  assert.equal((await rooms.list()).length, 2);
  assert.equal(sent.length, 1);
});

test("only the Bot that is answering can open: not a bystander, not a call that names no bot, not outside a turn", async (t) => {
  const { call, channelAnswering, rooms } = await setup(t);
  const { channel } = await channelAnswering("infra");
  const bystander = await call("room_discussion_open", { room: "infra", title: "Mine" }, BOT("beta"));
  assert.match(bystander.text, /not answering a message in a room/);
  const nobody = await call("room_discussion_open", { room: "infra", title: "Mine" }, BOT(""));
  assert.match(nobody.text, /own workspace credentials/);
  const stranger = await call("room_discussion_open", { room: "infra", title: "Mine" }, BOT("gamma"));
  assert.match(stranger.text, /not a member of a room called infra/);
  // The turn is over: its run has an outcome and the turn is done.
  await rooms.setTurnRun(channel.id, (await rooms.get(channel.id))!.turns[0].id, {
    slug: "alpha",
    runId: "run-1",
    status: "replied",
  });
  assert.match((await call("room_discussion_open", { title: "Late" })).text, /not answering a message in a room/);
  assert.equal(answeringTurn((await rooms.get(channel.id))!, "alpha"), null);
  assert.equal((await rooms.list()).length, 1, "nothing was opened");
});

test("an unknown room, a discussion room and several rooms at once are errors the Bot can read", async (t) => {
  const { call, channelAnswering, rooms } = await setup(t);
  await channelAnswering("infra");
  await channelAnswering("design");
  assert.match(
    (await call("room_discussion_open", { room: "nowhere", title: "T" })).text,
    /not a member of a room called nowhere/,
  );
  const ambiguous = await call("room_discussion_open", { title: "T" });
  assert.match(ambiguous.text, /answering in 2 rooms \((infra, design|design, infra)\); pass room/);
  const chosen = await call("room_discussion_open", { room: "design", title: "T" });
  assert.equal(chosen.error, false, chosen.text);
  const nested = await call("room_discussion_open", { room: "design › T", title: "Inner" });
  assert.match(nested.text, /can't open another discussion/);
  assert.match(
    (await call("room_discussion_open", { room: "infra", title: "T", with: ["Nobody"] })).text,
    /no Bot called Nobody/,
  );
  assert.match((await call("room_discussion_open", { room: "infra", title: " " })).text, /needs a title/);
  assert.equal((await rooms.list()).length, 3);
});

test("past ten open discussions the tool answers with the limit message", async (t) => {
  const { call, channelAnswering } = await setup(t);
  await channelAnswering("infra");
  for (let index = 0; index < 10; index += 1)
    assert.equal((await call("room_discussion_open", { title: `Job ${index}` })).error, false);
  const over = await call("room_discussion_open", { title: "One too many" });
  assert.equal(over.error, true);
  assert.equal(over.text, "This room already has 10 open discussions; resolve one first.");
});

test("the Bot working in a discussion resolves it, and the user can reopen it", async (t) => {
  const { call, channelAnswering, rooms, discussions } = await setup(t);
  await channelAnswering("infra");
  assert.match((await call("room_discussion_resolve", { summary: "done" })).text, /not answering in a discussion/);
  const opened = await call("room_discussion_open", { title: "Server update" });
  const child = (await rooms.get(opened.json.id))!;
  assert.match(
    (await call("room_discussion_resolve", { summary: "done" })).text,
    /not answering in a discussion/,
    "the Bot is not answering there yet",
  );
  const turn = {
    id: "c1",
    at: "2026-01-02T00:00:00.000Z",
    text: "go",
    mentions: [],
    replyTo: null,
    status: "running" as const,
    runs: [],
  };
  await rooms.appendTurn(child.id, turn);
  await rooms.setTurnRun(child.id, turn.id, { slug: "alpha", runId: "run-9" });
  assert.match((await call("room_discussion_resolve", { summary: "  " })).text, /needs a summary/);
  const resolved = await call("room_discussion_resolve", { summary: "Upgraded and rebooted." });
  assert.equal(resolved.error, false, resolved.text);
  const record = await discussions.discussionOf(child.id);
  assert.ok(
    record.state.state === "resolved" &&
      record.state.by.kind === "bot" &&
      record.state.summary === "Upgraded and rebooted.",
  );
  assert.match((await call("room_discussion_resolve", { summary: "again" })).text, /already resolved/);
  assert.equal((await discussions.reopen(child.id)).state.state, "active");
});

test("resolving waits for a participant that needs the user", async (t) => {
  let waiting = false;
  const { call, channelAnswering, rooms, discussions } = await setup(t, { hasPending: async () => waiting });
  await channelAnswering("infra");
  const child = (await rooms.get((await call("room_discussion_open", { title: "Needs approval" })).json.id))!;
  const turn = {
    id: "c1",
    at: "2026-01-02T00:00:00.000Z",
    text: "go",
    mentions: [],
    replyTo: null,
    status: "running" as const,
    runs: [],
  };
  await rooms.appendTurn(child.id, turn);
  await rooms.setTurnRun(child.id, turn.id, { slug: "alpha", runId: "run-9" });
  waiting = true;
  assert.match((await call("room_discussion_resolve", { summary: "done" })).text, /waiting for you/);
  assert.equal((await discussions.discussionOf(child.id)).state.state, "active");
});

test("(custom roles) in a person's turn, being in several rooms or discussions at once names none of them", async (t) => {
  const rita: MessageAuthor = { personId: "rita", name: "Rita", serverOwner: false, role: "member" };
  let working: MessageAuthor[] = [];
  const { call, channelAnswering, rooms } = await setup(t, { workingFor: async () => working });
  await channelAnswering("infra");
  for (const title of ["First", "Second"]) {
    const child = (await rooms.get((await call("room_discussion_open", { title })).json.id))!;
    const turn = {
      id: `c-${title}`,
      at: "2026-01-02T00:00:00.000Z",
      text: "go",
      mentions: [],
      replyTo: null,
      status: "running" as const,
      runs: [],
      author: rita,
    };
    await rooms.appendTurn(child.id, turn);
    await rooms.setTurnRun(child.id, turn.id, { slug: "alpha", runId: `run-${title}` });
  }
  await channelAnswering("design");
  working = [rita];
  const open = (await call("room_discussion_open", { title: "T" })).text;
  assert.match(open, /more than one room/);
  assert.doesNotMatch(open, /infra|design/);
  const resolve = (await call("room_discussion_resolve", { summary: "done" })).text;
  assert.match(resolve, /more than one discussion/);
  assert.doesNotMatch(resolve, /First|Second/);
});

test("a Bot in two discussions at once must say which one it resolves", async (t) => {
  const { call, channelAnswering, rooms } = await setup(t);
  await channelAnswering("infra");
  const ids: string[] = [];
  for (const title of ["First", "Second"]) {
    const child = (await rooms.get((await call("room_discussion_open", { title })).json.id))!;
    ids.push(child.id);
    const turn = {
      id: `c-${title}`,
      at: "2026-01-02T00:00:00.000Z",
      text: "go",
      mentions: [],
      replyTo: null,
      status: "running" as const,
      runs: [],
    };
    await rooms.appendTurn(child.id, turn);
    await rooms.setTurnRun(child.id, turn.id, { slug: "alpha", runId: `run-${title}` });
  }
  assert.match(
    (await call("room_discussion_resolve", { summary: "done" })).text,
    /answering in 2 discussions.*pass discussion/,
  );
  assert.equal((await call("room_discussion_resolve", { summary: "done", discussion: "Second" })).error, false);
});

test("the prompt tells a Bot how to hand long work over, and how to close a discussion", async (t) => {
  const { call, channelAnswering, rooms } = await setup(t);
  const { channel } = await channelAnswering("infra");
  const child = (await rooms.get((await call("room_discussion_open", { title: "Server update" })).json.id))!;
  assert.match(prompt(channel), /call it \(room "infra"\) with a short title and your plan/);
  assert.doesNotMatch(prompt(channel), /room_discussion_resolve/);
  assert.match(prompt(child), /call room_discussion_resolve \(if you have it\) with a one-line summary/);
  assert.doesNotMatch(prompt(child), /room_discussion_open/);
});

test("the tools are listed under the names the Bots are told", async (t) => {
  const { tools } = await setup(t);
  assert.deepEqual(
    tools.tools.map((tool) => tool.name),
    ["room_discussion_open", "room_discussion_resolve"],
  );
  assert.equal(ROOM_TOOLS.length, 2);
  assert.match(tools.instructions ?? "", /room_discussion_open/);
});

test("a Bot can open a discussion as soon as its message is dispatched, before the room has seen its run", async (t) => {
  const { call, rooms } = await setup(t);
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  for (const slug of ["alpha", "beta"])
    await rooms.setMember(channel.id, slug, { threadId: `thread-${slug}`, status: "ready" });
  let answered!: (result: ReturnType<typeof call>) => void;
  const answer = new Promise<Awaited<ReturnType<typeof call>>>((resolve) => (answered = resolve));
  const engine = createRoomEngine({
    rooms,
    rpc: {
      // T3 has not reported the run yet: the room learns of it only on a later poll.
      async call() {
        return { runs: [], turnItems: [] };
      },
      async dispatch(command: any) {
        // The Bot reacts at once, before the engine's first poll.
        if (command.type === "message.dispatch") answered(call("room_discussion_open", { title: "Server update" }));
        return { ok: true };
      },
    },
    bots: async () => new Map(bots.map((bot) => [bot.slug, bot])),
    defaults: async () => ({}),
    pollMs: 5,
  });
  later(t, () => engine.stop(channel.id));
  await engine.send(channel.id, { text: "@Alpha update the server" });
  const opened = await answer;
  assert.equal(opened.error, false, opened.text);
});

/** A channel whose Alpha thread T3 describes with `runs`, and an engine whose dispatch lets Alpha call the tool. */
async function queuedBehind(
  t: TestContext,
  runs: (messageId: string) => object[],
  dispatch: (opened: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["call"]>>) => void,
) {
  let messageId = "";
  const context = await setup(t, { projection: async () => ({ runs: runs(messageId) }) });
  const { call, rooms } = context;
  const channel = await rooms.create({ name: "infra", members: [ALPHA, BETA] });
  for (const slug of ["alpha", "beta"])
    await rooms.setMember(channel.id, slug, { threadId: `thread-${slug}`, status: "ready" });
  const engine = createRoomEngine({
    rooms,
    rpc: {
      async call() {
        return { runs: [], turnItems: [] };
      },
      async dispatch(command: any) {
        if (command.type !== "message.dispatch") return { ok: true };
        messageId = command.messageId;
        dispatch(await call("room_discussion_open", { title: "Server update" }));
        throw new Error("T3 refused the message");
      },
    },
    bots: async () => new Map(bots.map((bot) => [bot.slug, bot])),
    defaults: async () => ({}),
    pollMs: 5,
  });
  later(t, () => engine.stop(channel.id));
  await engine.send(channel.id, { text: "@Alpha update the server" });
  const settled = async () => {
    for (let tries = 0; (await rooms.get(channel.id))!.turns[0].status === "running"; tries += 1) {
      assert.ok(tries < 400, "the turn to end");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return { ...context, channel, settled };
}

test("a run still busy with an earlier message can't open a discussion for the message queued behind it", async (t) => {
  let opened!: { error: boolean; text: string };
  const { call, channel, discussions, settled } = await queuedBehind(
    t,
    () => [{ id: "run-earlier", status: "running", userMessageId: "earlier-message", ordinal: 1 }],
    (result) => (opened = result),
  );
  await settled();
  assert.equal(opened.error, true, "the earlier run is not the one answering");
  assert.match(opened.text, /not answering a message in a room/);
  assert.equal((await discussions.discussions(channel.id)).length, 0, "nothing was opened");
  const after = await call("room_discussion_open", { title: "Server update" });
  assert.match(after.text, /not answering a message in a room/, "a failed dispatch leaves nobody answering");
});

test("a run T3 already finished can't open a discussion, even before the room records its outcome", async (t) => {
  let opened!: { error: boolean; text: string };
  const { settled } = await queuedBehind(
    t,
    (messageId) => [{ id: "run-mine", status: "completed", userMessageId: messageId, ordinal: 1 }],
    (result) => (opened = result),
  );
  await settled();
  assert.equal(opened.error, true, opened.text);
});

test("the Bot's own run counts as answering before the room has recorded it", async (t) => {
  let opened!: { error: boolean; text: string };
  const { settled } = await queuedBehind(
    t,
    (messageId) => [
      { id: "run-earlier", status: "completed", userMessageId: "earlier-message", ordinal: 1 },
      { id: "run-mine", status: "running", userMessageId: messageId, ordinal: 2 },
    ],
    (result) => (opened = result),
  );
  await settled();
  assert.equal(opened.error, false, opened.text);
});

test("a person's turn brings into a discussion only the channel's bots and those their role may add; the rest aren't there", async (t) => {
  const asked: unknown[] = [];
  let may = false;
  const { call, channelAnswering, rooms, sent } = await setup(t, {
    guestBlockers: async () => [],
    guestMayAdd: (author, slug, channel) => (asked.push([author.personId, slug, channel.name]), may),
  });
  await channelAnswering("infra", "alpha", "Bring Gamma in", ANA);
  const hidden = await call("room_discussion_open", { title: "Work", with: ["Gamma"] });
  const ghost = await call("room_discussion_open", { title: "Work", with: ["Ghost"] });
  assert.deepEqual([hidden.error, hidden.text], [true, "There is no Bot called Gamma."]);
  assert.deepEqual([ghost.error, ghost.text], [true, "There is no Bot called Ghost."]);
  assert.deepEqual([sent.length, (await rooms.list()).length], [0, 1]);
  assert.deepEqual(asked[0], [ANA.personId, "gamma", "infra"]);
  assert.equal((await call("room_discussion_open", { title: "Ours", with: ["Beta"] })).error, false);
  may = true;
  assert.equal((await call("room_discussion_open", { title: "Work", with: ["Gamma"] })).error, false);
});

test("(custom roles) work for one person opens no discussion as another's message: a routine beside the owner's turn", async (t) => {
  const rita: MessageAuthor = { personId: "rita", name: "Rita", serverOwner: false, role: "admin" };
  let working: MessageAuthor[] | null = [rita];
  const kit = await setup(t, {
    guestBlockers: async () => [],
    workingFor: async () => {
      if (!working) throw new Error("T3 is away");
      return working;
    },
  });
  await kit.channelAnswering("infra"); // the owner's message
  assert.match((await kit.call("room_discussion_open", { title: "Keys" })).text, /working for someone else/);
  working = null;
  assert.equal((await kit.call("room_discussion_open", { title: "Keys" })).error, true, "what can't be told");
  assert.deepEqual(kit.sent, []);
  working = [];
  assert.equal((await kit.call("room_discussion_open", { title: "Keys" })).error, false);
  await kit.channelAnswering("hers", "beta", "Look at this", rita);
  working = [rita];
  assert.equal(
    (await kit.call("room_discussion_open", { title: "Mine" }, BOT("beta"))).error,
    false,
    "her own message",
  );
});

test("(custom roles) a room or a discussion that isn't the person's turn's is answered as one that isn't there", async (t) => {
  const rita: MessageAuthor = { personId: "rita", name: "Rita", serverOwner: false, role: "admin" };
  let working: MessageAuthor[] = [];
  const kit = await setup(t, { guestBlockers: async () => [], workingFor: async () => working });
  await kit.channelAnswering("owners"); // the owner's message, being answered
  const made = await kit.call("room_discussion_open", { title: "Payroll" });
  const child = (await kit.rooms.get(made.json.id))!;
  await kit.rooms.appendTurn(child.id, {
    id: "c-1",
    at: "2026-01-02T00:00:00.000Z",
    text: "go",
    mentions: [],
    replyTo: null,
    status: "running",
    runs: [],
  });
  await kit.rooms.setTurnRun(child.id, "c-1", { slug: "alpha", runId: "run-c" });
  await kit.rooms.create({ name: "idle", members: [ALPHA, BETA] });
  working = [rita];
  const asked = async (room: string) =>
    (await kit.call("room_discussion_open", { title: "T", room })).text.replaceAll(room, "ROOM");
  const missing = await asked("nothing-like-it");
  for (const room of ["owners", "idle", child.name]) assert.equal(await asked(room), missing, room);
  assert.equal((await kit.call("room_discussion_resolve", { summary: "done" })).error, true);
  assert.equal((await kit.call("room_discussion_resolve", { summary: "done", discussion: "Payroll" })).error, true);
  working = [];
  assert.equal((await kit.call("room_discussion_resolve", { summary: "done" })).error, false, "the owner's turn");
  assert.match((await kit.call("room_discussion_open", { title: "T", room: "nope" })).text, /not a member/);
  await kit.channelAnswering("hers", "beta", "Look", rita);
  working = [rita];
  assert.equal((await kit.call("room_discussion_open", { title: "Hers", room: "hers" }, BOT("beta"))).error, false);
});

test("(custom roles) a message whose author can't be read opens no discussion as the owner's", async (t) => {
  const kit = await setup(t, { guestBlockers: async () => [] });
  await kit.channelAnswering("infra", "alpha", "go", { name: "?" } as unknown as MessageAuthor);
  assert.match((await kit.call("room_discussion_open", { title: "Keys" })).text, /can't tell whose message/);
  assert.deepEqual(kit.sent, []);
});
