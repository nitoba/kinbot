// (custom roles) Which conversations a bot reads for a person: T3's tools as the gateway passes them, with the real guard, ownership and
// rules, and a T3 made up here. The same on the real gateway: scripts/fixture-guest-reads.test.mts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createGuestReads, guestReadRefusal, type ReadProjection } from "./guest-reads.mts";
import { createGuestToolGuard, guestTurns, type GuestTurn } from "./guest-turn-tools.mts";
import type { Held } from "../shared/permissions.mts";
import type { RoutineAuthor } from "./routine-authors.mts";
import { createT3Ownership } from "./t3-tools-owner.mts";
import { checkT3Call, forPerson, t3ResultFilter } from "./t3-tools-rules.mts";

const ORG = "org-1";
const person = (personId: string) => ({ personId, name: personId, serverOwner: false, role: "member" as const });
const OWNER = { personId: "bruno", name: "Bruno", serverOwner: true, role: null };
const member = (threadId: string) => ({ slug: "ops", threadId });
type Turn = { status: string; at?: string; author?: unknown; runs?: object[] };
/** When the rooms' messages were written, and what a thread's own say of that. */
const AT = "2026-12-01T00:00:00Z";
const LATER = { updatedAt: "2026-12-02T00:00:00Z" };
const room = (id: string, threadId: string, turns: Turn[] = [], more: object = {}) => ({
  id,
  members: [member(threadId)],
  formerMembers: [],
  turns: turns.map((turn) => ({ runs: [], at: AT, ...turn })),
  ...more,
});
const chat = (personId: string, threadId: string, turns: Turn[] = [], more: object = {}) =>
  room(`dm_${personId}`, threadId, turns, {
    privateChat: { orgId: ORG, personId, personName: personId, slug: "ops", ...more },
  });
const helper = (parentThreadId: string, more: object = {}) => ({
  parentThreadId,
  relationshipToParent: "subagent",
  ...more,
});

/** Bot ops, with Mia (casa's member) being answered in casa. */
function kit() {
  const world = {
    held: {
      mia: { role: "member", rooms: ["casa"] },
      vic: { role: "visitor", rooms: ["casa"] },
      ada: { role: "admin", rooms: [] },
      olga: { role: "owner", rooms: [] },
    } as unknown as Record<string, Held | null>,
    late: [] as GuestTurn[],
    rooms: [] as ReturnType<typeof room>[],
    roomOrgs: { far: "org-2" } as Record<string, string>,
    projections: {} as Record<string, ReadProjection>,
    alone: {} as Record<string, string>,
    routineAuthors: {} as Record<string, string>,
    threads: [
      { id: "main" },
      { id: "main-helper", lineage: helper("main") },
      { id: "t-casa" },
      { id: "t-obra" },
      { id: "t-casa-talk" },
      { id: "t-far" },
      { id: "t-mia" },
      { id: "t-ana" },
      { id: "h-mia", lineage: helper("t-casa") },
      { id: "h-mia-deep", lineage: helper("h-mia") },
      { id: "h-owner", lineage: helper("t-casa") },
      { id: "h-new", lineage: helper("t-casa") },
      { id: "side", lineage: helper("t-casa", { sideChat: true }) },
      { id: "copy", lineage: { parentThreadId: "t-casa", relationshipToParent: "fork" } },
      { id: "kinbot-routine:r1" },
      { id: "h-routine", lineage: helper("kinbot-routine:r1") },
      { id: "beta-main", projectId: "p-beta" },
    ].map((thread) => ({ projectId: "p-ops", modelSelection: { instanceId: "claude" }, ...thread })),
  };
  const asked = (who: string) => {
    world.rooms = [
      room("casa", "t-casa", [
        { status: "done", author: person("mia"), runs: [{ slug: "ops", runId: "r-1", childThreadIds: ["h-mia"] }] },
        { status: "done", author: OWNER, runs: [{ slug: "ops", runId: "r-2", childThreadIds: ["h-owner"] }] },
        { status: "running", author: person(who), runs: [{ slug: "ops", runId: "r-3", messageId: "m-3" }] },
      ]),
      room("talk", "t-casa-talk", [], { parentId: "casa" }),
      room("obra", "t-obra"),
      room("far", "t-far"),
      chat("mia", "t-mia", [{ status: "done", author: person("mia") }]),
      chat("ana", "t-ana", [{ status: "done", author: person("ana") }]),
    ];
  };
  asked("mia");
  const guard = createGuestToolGuard(async () => world.rooms as never);
  guard.readsRights((id) => world.held[id] ?? null);
  guard.readsLateWork({
    working: async () => ({ turns: world.late, parked: new Set() }),
    calling: async () => [...guestTurns(world.rooms as never, "ops"), ...world.late],
  });
  const bots = ["ops", "beta"].map((slug) => ({ slug, workspaceRoot: `/bots/${slug}`, mainThreadId: `${slug}-main` }));
  const ownership = createT3Ownership({
    bots: async () => bots,
    shell: async () => ({
      threads: world.threads,
      projects: bots.map(({ slug, workspaceRoot }) => ({ id: `p-${slug}`, workspaceRoot })),
    }),
    routines: async () => Object.keys(BOUND).map((id) => ({ id, projectId: "p-ops" })),
    instances: () => ["claude"],
  });
  const readerFor = createGuestReads({
    rooms: async () => world.rooms as never,
    roomOrg: (id) => world.roomOrgs[id] ?? ORG,
    botOrg: () => ORG,
    rights: (id) => world.held[id] ?? null,
    chain: ownership.chain,
    projection: async (id) => world.projections[id] ?? null,
    routines: {
      whoseRun: (id: string) => (world.routineAuthors[id] ? [author(world.routineAuthors[id])] : []),
      authorOf: (id: string) => (world.routineAuthors[id] ? author(world.routineAuthors[id]) : null) as RoutineAuthor,
      aloneOf: (id: string) => world.alone[id] ?? null,
    },
  });
  const reads = async (slug: string, caller: string | null) =>
    readerFor(slug, caller, await guard.working(slug, caller));
  const contextFor = async (name: string, caller: string) => {
    const base = await ownership.context(bots[0]!, () => ({ refused: "" }));
    const reader = await reads("ops", caller);
    return reader ? forPerson(name, base, reader, async (id) => BOUND[id]) : base;
  };
  /** Whether T3 would get the call. */
  const may = async (name: string, args: Record<string, unknown>, caller = "t-casa") =>
    (await checkT3Call(name, args, await contextFor(name, caller))) === null;
  /** Of every thread there is, those it reads. */
  const readable = async (caller = "t-casa") => {
    const found: string[] = [];
    for (const { id } of world.threads) if (await may("t3_thread_read", { threadId: id }, caller)) found.push(id);
    return found;
  };
  const answer = async (name: string, args: Record<string, unknown>, data: unknown) => {
    const context = await contextFor(name, "t-casa");
    assert.equal(await checkT3Call(name, args, context), null);
    const filter = await t3ResultFilter(name, args, context);
    return { args, result: ((await filter?.({ structuredContent: data })) ?? null) as any };
  };
  return { world, asked, may, readable, answer, reads };
}
const author = (personId: string) => ({ personId, name: personId, orgId: ORG, bot: "ops" });
/** The conversation each routine posts to. */
const BOUND: Record<string, string | null> = {
  "r-main": "main",
  "r-casa": "t-casa",
  "r-page": null,
  r1: "kinbot-routine:r1",
};

test("each role reads the conversation it is in, its rooms and its own private chat, and nobody else's", async () => {
  const k = kit();
  const mias = ["t-casa", "t-casa-talk", "t-mia", "h-mia", "h-mia-deep"];
  assert.deepEqual(
    await k.readable(),
    mias,
    "a member: her room, its discussion, her chat, the helper she had started",
  );
  k.asked("vic");
  assert.deepEqual(await k.readable(), ["t-casa", "t-casa-talk"], "a visitor");
  for (const who of ["ada", "olga"]) {
    k.asked(who);
    assert.deepEqual(await k.readable(), ["t-casa", "t-obra", "t-casa-talk"], `${who}: every room of the organization`);
  }
  k.world.rooms[0]!.turns.at(-1)!.author = OWNER;
  assert.equal((await k.readable()).length, k.world.threads.length - 1, "the owner's turn: all but another bot's");
});

test("what a person reads is what they may now, and what everyone being answered may", async () => {
  const k = kit();
  k.world.held.mia = { role: "member", rooms: [] } as never;
  assert.deepEqual(
    await k.readable(),
    ["t-casa", "t-mia", "h-mia", "h-mia-deep"],
    "taken out of the room: what the session holds and her own",
  );
  k.world.held.mia = null;
  assert.deepEqual(await k.readable(), ["t-casa"], "removed");
  k.asked("ada");
  k.world.held.mia = { role: "member", rooms: ["casa"] } as never;
  k.world.rooms[4]!.turns = [{ status: "running", author: person("mia"), runs: [], at: AT }];
  assert.deepEqual(await k.readable(), ["t-casa", "t-casa-talk"], "with Mia answered elsewhere at once, what both may");
  // A routine's run, or a helper that outlived the turn: the same person, with no turn running.
  k.world.rooms.forEach((one) => one.turns.forEach((turn) => (turn.status = "done")));
  k.world.late = [{ author: person("mia"), roomId: "casa", privateChat: false, orgId: null, threadId: null }];
  assert.ok(!(await k.may("t3_thread_read", { threadId: "main" }, "kinbot-routine:r1")));
  assert.ok(await k.may("t3_thread_read", { threadId: "kinbot-routine:r1" }, "kinbot-routine:r1"));
  // A chat marked for another organization, or another bot, is not this one.
  Object.assign(k.world.rooms[4]!, { privateChat: { orgId: "org-2", personId: "mia", slug: "ops" } });
  assert.ok(!(await k.may("t3_thread_read", { threadId: "t-mia" })));
});

/** Casa's thread as T3 has it, with a new helper started in `runId`. */
const seen = (runId: string) => ({
  runs: [
    { id: "r-2", ordinal: 2, userMessageId: "m-2" },
    { id: "r-3", ordinal: 3, userMessageId: "m-3" },
    { id: "r-4", ordinal: 4, userMessageId: "m-4" },
  ],
  messages: [{ id: "m-4", runId: "r-4", createdBy: "agent" }],
  turnItems: [{ type: "subagent", runId, childThreadId: "h-new" }],
});

test("a helper is read by who had it started: T3's own record says so before the room's does", async () => {
  const k = kit();
  assert.ok(!(await k.may("t3_thread_read", { threadId: "h-new" })), "nothing says whose it is");
  for (const [run, allowed] of [
    ["r-2", false],
    ["r-3", true],
    ["r-4", true],
  ] as const) {
    k.world.projections["t-casa"] = seen(run);
    assert.equal(await k.may("t3_thread_read", { threadId: "h-new" }), allowed, `started in ${run}`);
  }
  for (const threadId of ["side", "copy"]) {
    k.world.projections["t-casa"]!.turnItems = [{ type: "subagent", runId: "r-3", childThreadId: threadId }];
    assert.ok(!(await k.may("t3_thread_read", { threadId })), `${threadId}: opened from the room by the owner`);
  }
  k.world.projections["t-casa"] = seen("r-4");
  k.world.projections["t-casa"]!.messages = [{ id: "m-4", runId: "r-4", createdBy: "user" }];
  assert.ok(!(await k.may("t3_thread_read", { threadId: "h-new" })), "what the owner typed there in T3 is the owner's");

  k.world.projections["kinbot-routine:r1"] = {
    runs: [{ id: "a", ordinal: 1, userMessageId: "s" }],
    messages: [{ id: "s", runId: "a", scheduledTaskId: "r1" }],
    turnItems: [{ type: "subagent", runId: "a", childThreadId: "h-routine" }],
  };
  assert.ok(!(await k.may("t3_thread_read", { threadId: "h-routine" }, "kinbot-routine:r1")), "the owner's routine");
  k.world.routineAuthors.r1 = "mia";
  assert.ok(await k.may("t3_thread_read", { threadId: "h-routine" }, "kinbot-routine:r1"));
  assert.ok(!(await k.may("t3_thread_read", { threadId: "h-routine" })), "not from another conversation");
});

test("every tool that names a conversation is held to them, and one that changes something to the call's own", async () => {
  const k = kit();
  for (const name of [
    "t3_thread_read",
    "t3_thread_wait",
    "t3_thread_send",
    "t3_worktree_list",
    "list_thread_pull_requests",
    "list_thread_issues",
  ]) {
    assert.ok(!(await k.may(name, { threadId: "main" })), name);
    assert.ok(await k.may(name, { threadId: "t-mia" }), name);
  }
  assert.ok(
    !(await k.may("t3_thread_send", { threadId: "beta-main", message: "hi" })),
    "the owner's chat with another bot",
  );
  for (const name of [
    "t3_thread_update",
    "t3_thread_organize",
    "t3_thread_group",
    "t3_thread_interrupt",
    "t3_workflow_stop",
    "t3_pending_request",
    "t3_queue",
  ])
    for (const [threadId, allowed] of [
      ["main", false],
      ["t-casa-talk", false],
      ["t-casa", true],
      ["h-mia", true],
    ] as const)
      assert.equal(await k.may(name, { threadId }), allowed, `${name} on ${threadId}`);
});

test("a list or a search shows nothing of what is hidden: no title, id, snippet or count", async () => {
  const k = kit();
  const ids = ["main", "t-casa", "t-obra", "t-mia", "t-ana", "main-helper"];
  for (const [name, key] of [
    ["t3_thread_list", "threads"],
    ["t3_thread_search", "matches"],
  ] as const) {
    const { args, result } = await k.answer(
      name,
      { query: "x", cursor: 10, limit: 1 },
      {
        [key]: ids.map((threadId) => ({
          threadId,
          projectId: "p-ops",
          title: `SECRET ${threadId}`,
          messageCreatedAt: LATER.updatedAt,
        })),
        nextCursor: 10,
        ...(key === "threads" ? { total: 6 } : {}),
      },
    );
    assert.equal(args.cursor, undefined, "a page can't say how many came before it");
    assert.ok((args.limit as number) >= 50);
    const said = result.structuredContent;
    assert.deepEqual(
      said[key].map((one: { threadId: string }) => one.threadId),
      ["t-casa", "t-mia"],
    );
    assert.equal(said.nextCursor, undefined);
    assert.equal(said.total, key === "threads" ? 2 : undefined);
    assert.doesNotMatch(result.content[0].text, /SECRET (main|t-obra|t-ana)/);
  }
});

test("another conversation is read as its room shows it: its messages, not what the bot's tools were answered", async () => {
  const k = kit();
  const data = {
    thread: { threadId: "t-mia", title: "chat", pendingQuestionRequestIds: ["q"], worktreePath: "/x" },
    recentRuns: [{ runId: "r" }],
    items: [
      { type: "user_message", text: "hi", ...LATER },
      { type: "dynamic_tool", output: "TOOL OUTPUT", ...LATER },
      { type: "reasoning", text: "THOUGHT", ...LATER },
      { type: "assistant_message", text: "hello", ...LATER },
    ],
    nextPosition: 4,
  };
  const { args, result } = await k.answer("t3_thread_read", { threadId: "t-mia", itemId: "any" }, data);
  assert.equal(args.view, "messages");
  assert.deepEqual(result.structuredContent, {
    thread: { threadId: "t-mia", title: "chat" },
    items: [data.items[0], data.items[3]],
    nextPosition: 4,
  });
  assert.equal((await k.answer("t3_thread_read", { threadId: "t-mia" }, "changed")).result.isError, true);
  assert.ok(!(await k.may("t3_thread_read", { threadId: "t-mia", view: "activity" })));
  assert.ok(await k.may("t3_thread_read", { threadId: "t-casa", view: "activity" }), "its own, as before");
});

test("what a room said before it was started over isn't read from its thread, not even from there", async () => {
  const k = kit();
  const before = { updatedAt: "2026-11-01T00:00:00Z", requestedAt: "2026-11-01T00:00:00Z" };
  const after = { ...LATER, requestedAt: LATER.updatedAt };
  const data = {
    thread: { threadId: "x" },
    recentRuns: [
      { runId: "old", ...before },
      { runId: "new", ...after },
    ],
    items: [
      { type: "assistant_message", text: "OLD WORDS", ...before },
      { type: "assistant_message", text: "undated" },
      { type: "assistant_message", text: "new words", ...after },
    ],
  };
  for (const threadId of ["t-casa", "t-mia"]) {
    const { result } = await k.answer("t3_thread_read", { threadId }, data);
    assert.deepEqual(result.structuredContent.items, [data.items[2]], threadId);
    assert.doesNotMatch(JSON.stringify(result), /OLD WORDS|undated|"old"/, threadId);
  }
  const found = await k.answer(
    "t3_thread_search",
    { query: "words" },
    {
      matches: [before, after].map(({ updatedAt }) => ({
        threadId: "t-casa",
        projectId: "p-ops",
        snippet: updatedAt,
        messageCreatedAt: updatedAt,
      })),
    },
  );
  assert.deepEqual(
    found.result.structuredContent.matches.map((one: { snippet: string }) => one.snippet),
    [LATER.updatedAt],
  );
  // No message left: nothing of it, its last answer included.
  k.world.rooms.find(({ id }) => id === "dm_mia")!.turns = [];
  const { result } = await k.answer("t3_thread_read", { threadId: "t-mia" }, data);
  assert.deepEqual(result.structuredContent.items, []);
  assert.ok(!(await k.may("t3_thread_wait", { threadId: "t-mia" })));
  // The server owner's turn reads it all, as before.
  k.world.rooms[0]!.turns.at(-1)!.author = OWNER;
  assert.equal((await k.answer("t3_thread_read", { threadId: "t-casa" }, data)).result, null);
});

test("a routine is seen with the conversation it posts to, by T3's tools and the bot's own", async () => {
  const k = kit();
  const listed = async () => {
    const tasks = Object.entries(BOUND).map(([scheduledTaskId, boundThreadId]) => ({
      scheduledTaskId,
      boundThreadId,
      projectId: "p-ops",
      prompt: `SECRET ${scheduledTaskId}`,
    }));
    const odd = { scheduledTaskId: "odd", projectId: "p-ops" };
    const { result } = await k.answer("list_scheduled_tasks", {}, { tasks: [...tasks, odd] });
    return result.structuredContent.tasks.map((one: { scheduledTaskId: string }) => one.scheduledTaskId);
  };
  assert.deepEqual(await listed(), ["r-casa", "r-page"]);
  k.world.routineAuthors = { r1: "mia", "r-main": "mia" };
  assert.deepEqual(
    await listed(),
    ["r-casa", "r-page", "r1"],
    "her own in a conversation of its own, never the owner's chat",
  );
  // Born in a private chat: only its person's turn sees it, wherever it answers.
  k.world.alone = { "r-casa": "somebody", "r-page": "mia" };
  assert.deepEqual(await listed(), ["r-page", "r1"]);
  k.world.alone = {};
  const refused = (args: Record<string, unknown>) =>
    guestReadRefusal(args, {
      reader: () => k.reads("ops", null),
      boundTo: async (id) => BOUND[id],
      main: async () => "main",
    });
  for (const [id, allowed] of [
    ["r-main", false],
    ["gone", false],
    ["r-casa", true],
  ] as const) {
    assert.equal(await k.may("schedule_task", { scheduledTaskId: id, prompt: "x" }), allowed, id);
    assert.equal(await k.may("run_scheduled_task_now", { taskId: id }), allowed, id);
    assert.equal((await refused({ routineId: id })) === null, allowed, id);
  }
  assert.ok(await refused({ attachment: "a.pdf" }), "the main conversation's, when none is named");
  assert.ok(await refused({ attachment: "a.pdf", threadId: "t-ana" }));
  assert.equal(await refused({ attachment: "a.pdf", threadId: "t-mia" }), null);
  assert.equal(await refused({ title: "x" }), null);
  k.world.rooms[0]!.turns.at(-1)!.author = OWNER;
  assert.equal(await refused({ routineId: "r-main", attachment: "a.pdf" }), null, "the owner's turn");
});

test("when who is being answered can't be told, nothing is read", async () => {
  const k = kit();
  Object.defineProperty(k.world, "late", {
    get() {
      throw new Error("T3");
    },
  });
  await assert.rejects(k.readable());
  assert.match(
    (await guestReadRefusal(
      { routineId: "r-page" },
      { reader: () => k.reads("ops", null), boundTo: async () => null, main: async () => "" },
    )) ?? "",
    /couldn't check/,
  );
});
