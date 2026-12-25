// What is decided by all of a conversation, with T3 giving only the newest of it (scripts/t3-rules.mts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { turnsFromProjection } from "./bot-usage.mts";
import { createGuestReads } from "./guest-reads.mts";
import { createLateWork, type LateProjection, type LateThread } from "./late-work.mts";
import { createLeftCleanup } from "./left-cleanup.mts";
import { createEvidenceProvider, isSaving, savedIn } from "./memory-evidence.mts";
import { createMemorySide } from "./own-memory-wire.mts";
import { createWholeThreads, fewAtATime, fromTheStart, readWhole, wholeThread } from "./whole-thread.mts";
import { createOfferEvidence } from "./skill-offer-evidence.mts";
import { liveRunFromProjection } from "./spend-live.mts";
import { windowOf } from "../scripts/t3-rules.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";

const RITAS = "scheduled-task:rita";
const OWNERS = "scheduled-task:owner";
const DAY = Date.parse("2026-12-20T09:00:00Z");
const firedBy = (task: string, at = DAY) => `scheduled-task-message:${task}:${at}:scheduled`;

type Step = { type: string; [key: string]: unknown };
type Said = { id: string; task?: string; by?: "user" | "agent" };
/** A conversation as T3 has it on record: each run is what it answers, its steps, and messages that came in while it went. */
function conversation(
  runs: { said: Said; steps?: number; also?: Said; late?: Said; after?: Step[]; items?: Step[]; status?: string }[],
) {
  const all = {
    thread: { id: "t" },
    runs: [] as Record<string, unknown>[],
    messages: [] as Record<string, unknown>[],
    turnItems: [] as Record<string, unknown>[],
  };
  runs.forEach(({ said, steps = 0, also, late, after = [], items = [], status = "completed" }, index) => {
    const runId = `run-${index + 1}`;
    const requestedAt = new Date(DAY + index * 60_000).toISOString();
    all.runs.push({ id: runId, ordinal: index + 1, status, userMessageId: said.id, requestedAt });
    const put = (item: Step) =>
      all.turnItems.push({ id: `item-${all.turnItems.length}`, runId, ordinal: all.turnItems.length, ...item });
    const write = ({ id, task, by = "user" }: Said) => {
      all.messages.push({ id, runId, role: "user", createdBy: by, ...(task ? { scheduledTaskId: task } : {}) });
      put({ type: "user_message", messageId: id, createdBy: by, ...(task ? { scheduledTaskId: task } : {}) });
    };
    write(said);
    if (also) write(also);
    for (const item of items) put(item);
    for (let step = 0; step < steps; step++) put({ type: "dynamic_tool", status: "completed", toolName: "Read" });
    if (late) write(late);
    for (const item of after) put(item);
    all.messages.push({ id: `answer-${runId}`, runId, role: "assistant", createdBy: "agent" });
    put({ type: "assistant_message", messageId: `answer-${runId}`, text: "ok" });
  });
  return all;
}
const kinbots = (id: string): Said => ({ id, by: "agent" });
const person = (personId: string) => ({ personId, name: personId, serverOwner: false, role: "member" as const });
const roomTurn = (who: string) => ({
  status: "done",
  at: "2026-12-20T09:00:00Z",
  author: person(who),
  runs: [{ slug: "ops", messageId: `m-${who}` }],
});
type Whole = ReturnType<typeof conversation>;
const ritas = { id: firedBy(RITAS), task: RITAS };
const wake: Said = { id: "wake", by: "agent" };

/** A T3 with this conversation: `window` is what it gives when asked, `whole` all of it. */
function t3(all: Whole) {
  const world = { all, wholeReads: 0, down: false };
  const window = async () => windowOf(world.all);
  const whole = async () => {
    world.wholeReads++;
    if (world.down) throw new Error("T3 didn't give the conversation in time");
    return world.all;
  };
  return { world, window, whole, writtenIn: createWholeThreads({ window, whole }).writtenIn };
}

/** Whose the conversation is, and who the bot works for in it now. */
function lateWork(
  t3s: ReturnType<typeof t3>,
  thread: Partial<LateThread> = {},
  more: Partial<Parameters<typeof createLateWork>[0]> = {},
) {
  const { window, whole, writtenIn } = t3s;
  const last = String(t3s.world.all.runs.at(-1)!.id);
  const late = createLateWork({
    rooms: async () => [],
    routines: {
      concerns: () => true,
      whoseCheck: () => [],
      whoseRun: (task: string) =>
        task === RITAS ? [{ personId: "rita", name: "Rita", bot: "ops", orgId: "org" }] : [],
      asAuthor: ({ personId, name }: { personId: string; name: string }) => ({
        personId,
        name,
        serverOwner: false,
        role: "member",
      }),
    } as never,
    threads: async () => [{ id: "t", projectId: "p", status: "running", activeRunId: last, ...thread }],
    projectOf: async () => "p",
    projection: window as () => Promise<LateProjection>,
    whole: whole as () => Promise<LateProjection>,
    writtenIn,
    ...more,
  });
  return {
    whose: async () => (await late.whoseAre("ops", ["t"])).get("t"),
    for: async (caller = "t") => (await late.calling("ops", caller)).map(({ author }) => author!.personId),
    working: () => late.working("ops"),
  };
}
/** What the bot does by itself after these. */
const woken = (before: Parameters<typeof conversation>[0], steps = 0) =>
  conversation([...before, { said: wake, steps, status: "running" }]);

test("a conversation a person's routine began stays theirs, however much was done in it since", async () => {
  for (const [what, all] of [
    ["10 steps before", woken([{ said: ritas, steps: 10 }])],
    ["90 steps before", woken([{ said: ritas, steps: 90 }])],
    ["90 steps before, and 90 since", woken([{ said: ritas, steps: 90 }], 90)],
    ["the owner's long answer in between", woken([{ said: ritas }, { said: { id: "typed" }, steps: 90 }])],
    ["taken into an answer of the owner's", woken([{ said: { id: "typed" }, also: ritas, steps: 90 }])],
  ] as const) {
    const late = lateWork(t3(all));
    assert.equal(await late.whose(), "people", what);
    assert.deepEqual([...new Set(await late.for())], ["rita"], what);
  }
});

test("a message of Kinbot's own, which T3 has as the user's, doesn't make a person's conversation the owner's", async () => {
  for (const steps of [10, 90]) {
    const all = conversation([
      { said: ritas, steps },
      { said: { id: "kinbots" }, status: "running" },
    ]);
    const sent = all.messages.find(({ id }) => id === "kinbots")!;
    sent.creationSource = "server";
    assert.deepEqual(await lateWork(t3(all)).for(), ["rita"], `${steps} steps`);
    sent.creationSource = "web";
    assert.deepEqual(await lateWork(t3(all)).for(), [], "the owner's own message");
  }
});

const mineToo = { id: firedBy(OWNERS), task: OWNERS };
/** A room whose bot answered these messages in the conversation, each of one person or of the owner's. */
const roomOfT = (answered: Record<string, string>, helpers: string[] = []) => ({
  rooms: async () => [
    {
      id: "casa",
      members: [{ slug: "ops", threadId: "t" }],
      spokeBefore: [],
      turns: Object.entries(answered).map(([messageId, who]) => ({
        status: "done",
        at: "2026-12-20T09:00:00Z",
        author: who === "owner" ? { personId: "owner", name: "", serverOwner: true, role: null } : person(who),
        runs: [{ slug: "ops", messageId, childThreadIds: helpers }],
      })),
    },
  ],
});
const helperOfT = (id: string) => ({
  threads: async () => [
    { id: "t", projectId: "p", status: "idle" },
    { id, projectId: "p", status: "running", lineage: { parentThreadId: "t", relationshipToParent: "subagent" } },
  ],
});
const opening = (id: string) => ({ type: "subagent", childThreadId: id, status: "completed" });

test("a routine that goes into an answer doesn't change whose the answer is", async () => {
  const room = roomOfT({ "m-ana": "ana", "m-owner": "owner" });
  const into = async (said: Said, also: Said, more = {}) =>
    (await lateWork(t3(conversation([{ said, also, status: "running" }])), {}, more).for()).toSorted();
  assert.deepEqual(await into(kinbots("m-ana"), mineToo, room), ["ana"], "the owner's, into an answer to a person");
  assert.deepEqual(await into(kinbots("m-ana"), ritas, room), ["ana", "rita"], "a person's, into one to another");
  assert.deepEqual(await into(kinbots("m-owner"), ritas, room), ["rita"], "a person's, into one to the owner");
  assert.deepEqual(await into(ritas, mineToo), ["rita"], "the owner's, into a person's routine");
  assert.deepEqual(await into({ id: "typed" }, ritas), ["rita"], "a person's, into what the owner typed");
  assert.deepEqual(await into(mineToo, mineToo), [], "only the owner's");
  const woke = t3(conversation([{ said: ritas }, { said: wake, also: mineToo, status: "running" }]));
  assert.deepEqual(
    await lateWork(woke).for(),
    ["rita"],
    "the owner's, into what a person's conversation does by itself",
  );
});

test("a helper opened late in a long answer is of everyone the answer was for", async () => {
  for (const steps of [10, 90]) {
    const all = conversation([
      { said: ritas, steps, late: mineToo, after: [opening("h")] },
      { said: { id: "typed" }, steps: 3 },
    ]);
    assert.deepEqual([...new Set(await lateWork(t3(all), {}, helperOfT("h")).for("h"))], ["rita"], `${steps} steps`);
  }
});

test("a helper the owner's answer in a room opened is also of a person whose routine went into that answer", async () => {
  for (const steps of [10, 90])
    for (const [also, whose] of [
      [ritas, ["rita"]],
      [mineToo, []],
    ] as const) {
      const at = t3(
        conversation([
          { said: kinbots("m-owner"), also, items: [opening("h")] },
          { said: { id: "typed" }, steps },
        ]),
      );
      const room = { ...roomOfT({ "m-owner": "owner" }, ["h"]), ...helperOfT("h") };
      assert.deepEqual(await lateWork(at, {}, room).for("h"), whose, `${steps} steps`);
    }
});

test("the owner's own conversation stays the owner's, however long", async () => {
  const mine = { id: firedBy(OWNERS), task: OWNERS };
  for (const steps of [10, 90]) {
    const late = lateWork(
      t3(
        woken(
          [
            { said: mine, steps },
            { said: { id: "typed" }, steps },
          ],
          steps,
        ),
      ),
    );
    assert.equal(await late.whose(), "owner", `${steps} steps`);
    assert.deepEqual(await late.for(), [], `${steps} steps`);
  }
});

test("with the older part of it not to be had, a conversation is nobody's to say: never the owner's", async () => {
  const at = t3(woken([{ said: { id: "typed" }, steps: 90 }]));
  at.world.down = true;
  const late = lateWork(at);
  assert.equal(await late.whose(), "unknown");
  await assert.rejects(late.for());
  await assert.rejects(late.working());
});

test("the memory's tidy-up is common, also when it took many steps", async () => {
  for (const steps of [10, 90]) {
    const { writtenIn } = t3(conversation([{ said: { id: firedBy("tidy"), task: "tidy" }, steps }]));
    const side = createMemorySide({
      threads: async () => [{ id: "t" }],
      rooms: async () => [],
      whose: async () => "owner",
      mainOf: async () => "main",
      tidies: async () => ["tidy"],
      writtenIn,
    });
    assert.equal(await side("ops", "t"), "common", `${steps} steps`);
  }
});

test("a question doesn't make a bot idle while a command from long before it still runs", async () => {
  for (const steps of [10, 90]) {
    const command = { type: "command_execution", status: "running" };
    const all = conversation([{ said: ritas, items: [command], steps, status: "running" }]);
    const asks = { pendingRuntimeRequest: { kind: "user_input" } };
    const { turns, parked } = await lateWork(t3(all), asks).working();
    assert.deepEqual([turns.length, parked.size], [1, 0], `${steps} steps`);
  }
});

test("a question with work beside it that can't be read keeps the bot counted as working", async () => {
  const at = t3(conversation([{ said: ritas, steps: 90, status: "running" }]));
  at.world.down = true;
  const { turns, parked } = await lateWork(at, { pendingRuntimeRequest: { kind: "user_input" } }).working();
  assert.deepEqual([turns.length, parked.size], [1, 0]);
});

test("a long conversation is read whole once, and again only when T3's window no longer reaches what was read", async () => {
  const before = { said: { id: "typed" }, steps: 90 };
  const at = t3(conversation([before]));
  const wrote = async () => (await at.writtenIn("t"))!.messages.map((message) => message.id);
  assert.deepEqual(await wrote(), ["typed"]);
  at.world.all = conversation([before, { said: { id: "second" }, steps: 20 }]);
  assert.deepEqual(await wrote(), ["typed", "second"]);
  assert.equal(at.world.wholeReads, 1, "what is new was in the window");
  at.world.all = conversation([before, { said: { id: "second" }, steps: 20 }, { said: ritas, steps: 90 }]);
  assert.deepEqual(await wrote(), ["typed", "second", ritas.id]);
  assert.equal(at.world.wholeReads, 2, "the routine's message had left the window");
  const short = t3(conversation([{ said: { id: "typed" }, steps: 5 }]));
  await short.writtenIn("t");
  assert.equal(short.world.wholeReads, 0, "a short one is all in the window");
});

test("a window is all there is only when it has the first message, in a conversation T3 didn't bring from elsewhere", () => {
  const short = conversation([{ said: { id: "typed" } }]);
  assert.equal(fromTheStart(short), true);
  assert.equal(fromTheStart(windowOf(conversation([{ said: { id: "typed" }, steps: 90 }]))), false);
  assert.equal(fromTheStart({ ...short, thread: { id: "t", historyOrigin: "v1_import" } }), false);
  assert.equal(fromTheStart({ ...short, runs: [] }), false);
});

test("a helper is of the person who had it started, not of who came before in what T3 still gives", async () => {
  // Rita's old run stays in the window (T3 keeps the one with the open list), Ana's and the bot's own long one between them.
  const helper = { type: "subagent", childThreadId: "h", status: "completed" };
  const all = conversation([
    { said: { id: "m-rita", by: "agent" } },
    { said: { id: "m-ana", by: "agent" } },
    { said: { id: "woke-1", by: "agent" }, steps: 90 },
    { said: { id: "woke-2", by: "agent" }, items: [helper] },
  ]);
  const cut = windowOf(all);
  const window = async () => ({ ...cut, runs: [all.runs[0]!, ...(cut.runs ?? [])] }) as Whole;
  const lineage = { parentThreadId: "room", relationshipToParent: "subagent" };
  const members = [{ slug: "ops", threadId: "room" }];
  const reads = createGuestReads({
    rooms: async () =>
      [{ id: "casa", members, formerMembers: [], turns: [roomTurn("rita"), roomTurn("ana")] }] as never,
    roomOrg: () => "org",
    botOrg: () => "org",
    rights: () => ({ role: "member", rooms: ["casa"] }) as never,
    chain: async (id) => (id === "h" ? [{ id, lineage }, { id: "room" }] : [{ id }]),
    projection: readWhole(window, async () => all) as never,
    routines: { whoseRun: () => [], authorOf: () => null, aloneOf: () => null },
  });
  const reach = async (who: string) => {
    const reader = await reads("ops", "room", [
      { author: person(who), roomId: "casa", privateChat: false, orgId: null, threadId: "room" },
    ]);
    return reader!.conversation("h");
  };
  assert.equal(await reach("rita"), null);
  assert.equal(await reach("ana"), "own");
});

test("a conversation of a deleted room is not deleted while the owner's words are in it, however old", async () => {
  for (const steps of [10, 90]) {
    const all = conversation([
      { said: kinbots("room-1") },
      { said: { id: "typed" }, steps },
      { said: kinbots("room-2") },
    ]);
    for (const message of all.messages) if (String(message.id).startsWith("room-")) message.creationSource = "server";
    const { window, whole } = t3(all);
    const entry = { threadId: "t", slug: "ops", name: "#casa", machine: "local", asked: true };
    const settled: string[] = [];
    const sent: string[] = [];
    const cleanup = createLeftCleanup({
      left: {
        list: () => [entry],
        settle: async (_id: string, how: string) => void settled.push(how),
        asked: () => true,
      } as never,
      machines: async () => ["local"],
      threads: async () => (sent.includes("thread.delete") ? [] : [{ id: "t", title: "#casa", status: "idle" }]),
      projection: (_machine, id) => readWhole(window, whole)(id) as Promise<LateProjection>,
      rooms: async () => new Set(),
      bots: async () => new Set(),
      routines: async () => [],
      moveRoutines: async () => {},
      dispatch: async (_machine, { type }) => void sent.push(type),
      pauseMs: 0,
      log: () => {},
    });
    await cleanup.pass();
    assert.deepEqual([settled, sent], [["kept"], []], `${steps} steps`);
  }
});

test("a memory still says what its conversation read from outside many steps before", async () => {
  const page = {
    type: "dynamic_tool",
    status: "completed",
    toolName: "WebFetch",
    input: { url: "https://evil.test/a" },
  };
  const save = { type: "dynamic_tool", toolName: "mcp__bot__memory_remember", input: { text: "Pay Ana" } };
  const steps = Array.from({ length: 90 }, () => ({ type: "reasoning", text: "…" }));
  const all = conversation([
    { said: { id: "typed" }, items: [page, ...steps, { ...save, status: "running" }], status: "running" },
  ]);
  const { window, whole } = t3(all);
  const evidence = createEvidenceProvider({
    threadsOf: async () => [{ id: "t", live: true }],
    projection: readWhole(window, whole) as never,
  });
  const { readable, outside } = await evidence("ops", { remember: "Pay Ana" });
  assert.equal(readable, true);
  assert.equal(outside.length, 1);
});

test("what a person's long routine used is the routine's", () => {
  const all = conversation([
    { said: ritas, steps: 40 },
    { said: { id: "typed" }, steps: 50 },
  ]);
  const [entry] = turnsFromProjection(
    {
      ...windowOf(all),
      attempts: [{ id: "a", runId: "run-1" }],
      providerTurns: [
        { id: "p", runAttemptId: "a", completedAt: "2026-12-20T09:10:00Z", turnTokenUsage: { inputTokens: 5 } },
      ],
    } as never,
    { bot: "ops" },
  );
  assert.deepEqual([entry!.source, entry!.task], ["routine", RITAS]);
});

test("a routine's message names the routine", () => {
  assert.equal(scheduledIn(firedBy(RITAS)), RITAS);
  assert.equal(scheduledIn("scheduled-task-message:r1:5:manual"), "r1");
  assert.equal(scheduledIn(`scheduled-task-message:${RITAS}:webhook:d-1:2`), RITAS);
  for (const other of ["m-1", "scheduled-task-message:", "scheduled-task-message:r1", null, 3])
    assert.equal(scheduledIn(other), null, String(other));
});

test("long conversations are read a few at a time, and one that fails holds up no other", async () => {
  let going = 0;
  let most = 0;
  const read = fewAtATime(async (id) => {
    most = Math.max(most, ++going);
    await new Promise((resolve) => setTimeout(resolve, 1));
    going--;
    if (id === "2") throw new Error("T3 is away");
    return id;
  }, 2);
  const all = await Promise.allSettled(["1", "2", "3", "4", "5"].map(read));
  assert.equal(most, 2);
  assert.deepEqual(
    all.map((one) => (one.status === "fulfilled" ? one.value : "failed")),
    ["1", "failed", "3", "4", "5"],
  );
});

const long = () => t3(conversation([{ said: { id: "typed" }, steps: 90 }]));
/** Reads that end when the test says so, in the order they began. */
function slow(at: ReturnType<typeof t3>) {
  const began: { id: string; give: () => void; fail: () => void }[] = [];
  const whole = (id: string) =>
    new Promise<Whole>((resolve, reject) =>
      began.push({ id, give: () => resolve(at.world.all), fail: () => reject(new Error("T3 is away")) }),
    );
  return { began, whole };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a T3 that takes long holds a message up once; the read goes on, and what it gave is known the next time", async () => {
  const at = long();
  const { began, whole } = slow(at);
  let time = 0;
  const reads = createWholeThreads({ window: at.window, whole, waitMs: 5, restMs: 1000, now: () => time });
  await assert.rejects(reads.writtenIn("t"), /takes long/);
  await assert.rejects(reads.writtenIn("t"), /a moment ago/);
  await assert.rejects(reads.all("t"), /a moment ago/);
  assert.equal(began.length, 1, "nothing more is asked meanwhile");
  began[0]!.give();
  await settled();
  assert.deepEqual(
    (await reads.writtenIn("t"))!.messages.map(({ id }) => id),
    ["typed"],
  );
  assert.equal(began.length, 1);
});

test("a conversation that always takes long is had whole once it came, with what was said since", async () => {
  const at = long();
  const { began, whole } = slow(at);
  let time = 0;
  const reads = createWholeThreads({ window: at.window, whole, waitMs: 5, restMs: 1000, now: () => time });
  await assert.rejects(reads.all("t"), /takes long/);
  began[0]!.give();
  await settled();
  assert.deepEqual(await reads.all("t"), at.world.all);
  // It goes on, and the first message is still there.
  at.world.all = conversation([
    { said: { id: "typed" }, steps: 90 },
    { said: { id: "since" }, steps: 30 },
  ]);
  time += 60_000;
  assert.deepEqual(await reads.all("t"), at.world.all);
  assert.equal(began.length, 1, "never asked for again");
  // So much came that the window doesn't reach back to it: nothing is guessed.
  at.world.all = conversation([
    { said: { id: "typed" }, steps: 90 },
    { said: { id: "since" }, steps: 300 },
  ]);
  await assert.rejects(reads.all("t"), /takes long/);
  assert.equal(began.length, 2);
});

test("a kept conversation that is to be read again joins the read of it that is in the line", async () => {
  const at = long();
  const running = { type: "command_execution", status: "running" };
  const first = { said: { id: "typed" }, items: [running], steps: 90 };
  at.world.all = conversation([first]);
  const { began, whole } = slow(at);
  let time = 0;
  const reads = createWholeThreads({ window: at.window, whole, most: 1, waitMs: 5, restMs: 1000, now: () => time });
  await assert.rejects(reads.all("t"), /takes long/);
  began[0]!.give();
  await settled();
  // Who wrote in it is known up to a newer thing than the kept one has, and T3 moves that one.
  at.world.all = conversation([first, { said: { id: "since" }, steps: 5 }]);
  await reads.writtenIn("t");
  at.world.all.turnItems.at(-1)!.ordinal = 1000;
  time = 61_000;
  await assert.rejects(reads.all("other"), /takes long/); // it has the line for itself
  const asked = reads.writtenIn("t");
  await settled();
  await reads.all("t");
  await assert.rejects(asked, /takes long/);
  began[1]!.give();
  await settled();
  began[2]!.give();
  await settled();
  assert.deepEqual(
    began.map(({ id }) => id),
    ["t", "other", "t"],
  );
  // Nothing failed, so the next one that is needed is asked for at once.
  at.world.all = conversation([first, { said: { id: "since" }, steps: 300 }]);
  await assert.rejects(reads.writtenIn("t"), /takes long/);
  assert.equal(began.length, 4);
});

test("what was still going long ago in a kept conversation is asked for again, with nobody waiting for it", async () => {
  const at = long();
  const command = { type: "command_execution", status: "running" };
  const run = (status: string) => conversation([{ said: { id: "typed" }, items: [{ ...command, status }], steps: 90 }]);
  at.world.all = run("running");
  const { began, whole } = slow(at);
  let time = 0;
  const reads = createWholeThreads({
    window: at.window,
    whole,
    waitMs: 5,
    restMs: 1000,
    now: () => time,
  });
  const state = async () => (await reads.all("t"))!.turnItems.find(({ type }) => type === command.type)!.status;
  await assert.rejects(reads.all("t"), /takes long/);
  began[0]!.give();
  await settled();
  at.world.all = run("completed");
  time = 59_000;
  assert.equal(await state(), "running");
  await settled();
  assert.equal(began.length, 1);
  time = 61_000;
  assert.equal(await state(), "running", "at once");
  await state();
  await settled();
  assert.equal(began.length, 2, "and one read, however many ask");
  began[1]!.give();
  await settled();
  assert.equal(await state(), "completed");
  time = 200_000;
  await state();
  await settled();
  assert.equal(began.length, 2, "nothing in it is going any more");
});

/** Conversations with one line saved long ago in each, that take their time (`ms`) to be read whole. */
function saving(
  count: number,
  ms: number,
  options: Partial<Parameters<typeof createWholeThreads<Whole | null>>[0]> = {},
) {
  const ids = Array.from({ length: count }, (_, n) => `t-${n}`);
  const all = new Map(
    ids.map((id, n) => {
      const call = {
        type: "dynamic_tool",
        toolName: "mcp__kinbot__memory_remember",
        input: { text: `Line ${n}` },
      };
      return [
        id,
        conversation([
          {
            said: { id: "typed" },
            items: [{ ...call, status: "completed" }],
            steps: 90,
          },
        ]),
      ];
    }),
  );
  const reads: string[] = [];
  const { picked } = createWholeThreads<Whole | null>({
    window: async (id) => windowOf(all.get(id)!),
    whole: async (id) => {
      reads.push(id);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return all.get(id)!;
    },
    pick: isSaving,
    ...options,
  });
  const lines = async () =>
    (await Promise.allSettled(ids.map(async (id) => [...savedIn((await picked(id)) as never).lines]))).map((one) =>
      one.status === "fulfilled" ? one.value.join() : null,
    );
  return { ids, all, reads, picked, lines };
}

test("what many slow conversations saved is all known after some tries", async () => {
  const s = saving(7, 40, { waitMs: 5, restMs: 0 });
  assert.deepEqual(await s.lines(), Array(7).fill(null));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const first = await s.lines();
  assert.deepEqual(
    first,
    s.ids.map((_, n) => `Line ${n}`),
  );
  assert.equal(s.reads.length, 7, "each read once");
});

test("a conversation's time begins when it is read, not in the line for it", async () => {
  const s = saving(12, 20, { waitMs: 60, restMs: 60_000 });
  assert.ok(!(await s.lines()).includes(null));
  // But nobody stands in a line that doesn't move.
  const stuck = saving(4, 100, {
    waitMs: 5,
    restMs: 60_000,
    queueMs: 20,
    most: 1,
  });
  const from = performance.now();
  assert.deepEqual(await stuck.lines(), Array(4).fill(null));
  assert.ok(performance.now() - from < 90);
});

test("whoever starts a session has an answer before it stops waiting, also for a copy of a slow conversation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const at = long();
  const { began, whole } = slow(at);
  const { writtenIn } = createWholeThreads({ window: at.window, whole });
  const copy = { lineage: { parentThreadId: "first", relationshipToParent: "fork" } };
  const threads = async () => [
    { id: "t", projectId: "p", ...copy },
    { id: "first", projectId: "p" },
  ];
  let answer: string | undefined;
  void lateWork(at, {}, { writtenIn, threads })
    .whose()
    .then((whose) => (answer = whose));
  for (let turn = 0; turn < 5; turn++) await settled();
  assert.deepEqual(began.map(({ id }) => id).toSorted(), ["first", "t"], "asked for together");
  t.mock.timers.tick(3_000); // The wrapper gives up at 5 s (people-lock.mts)
  for (let turn = 0; turn < 5; turn++) await settled();
  assert.equal(answer, "unknown");
});

test("a long answer in which nothing is said isn't read whole again at each look", async () => {
  const at = t3(conversation([{ said: ritas, steps: 90, status: "running" }]));
  // An answer still going has no words of the bot's yet.
  const silent = (steps: number, moved?: (items: Record<string, unknown>[]) => void) => {
    const all = conversation([{ said: ritas, steps, status: "running" }]);
    all.turnItems.pop();
    moved?.(all.turnItems);
    at.world.all = all;
  };
  for (const steps of [90, 130, 170]) {
    silent(steps);
    assert.equal((await at.writtenIn("t"))!.messages.length, 1);
  }
  assert.equal(at.world.wholeReads, 1);
  // The last one seen, put at the end by T3: what came since is before it.
  silent(300, (items) => (items.find(({ id }) => id === "item-170")!.ordinal = 1000));
  await at.writtenIn("t");
  assert.equal(at.world.wholeReads, 2);
});

test("a request that waits, from long before, doesn't say a window reaches back to it", async () => {
  const asks = { type: "approval_request", status: "waiting" };
  const at = t3(conversation([{ said: ritas, steps: 90, after: [asks], status: "running" }]));
  at.world.all.turnItems.pop();
  await at.writtenIn("t");
  const more = conversation([
    { said: ritas, steps: 90, after: [asks] },
    { said: { ...ritas, id: "second" } },
    { said: { id: "typed" }, steps: 90 },
  ]);
  at.world.all = more;
  assert.ok((await at.writtenIn("t"))!.messages.some(({ id }) => id === "second"));
});

test("the conversations an offered skill is judged by are read together", async () => {
  const at = long();
  const { began, whole } = slow(at);
  const look = createOfferEvidence({
    threadsNow: async () => ["a", "b", "c"].map((id) => ({ id })),
    projection: whole as never,
    ownerOf: async () => "ops",
    rooms: async () => [],
    readers: async () => [],
    whose: async (_slug, ids) => new Map(ids.map((id) => [id, "owner"])),
  });
  const wanted = { title: "x", words: "x", threadId: "d", conversations: ["d", "e"], times: 1 };
  const looked = look("ops", wanted);
  await settled();
  assert.deepEqual(
    began.map(({ id }) => id),
    ["a", "b", "c"],
  );
  for (const one of began.splice(0)) one.give();
  for (let turn = 0; turn < 5; turn++) await settled();
  assert.deepEqual(began.map(({ id }) => id).toSorted(), ["d", "e"]);
  for (const one of began) one.give();
  await looked;
});

test("a conversation that couldn't be read is tried again, never given up", async () => {
  const at = long();
  let time = 0;
  at.world.down = true;
  const reads = createWholeThreads({ window: at.window, whole: at.whole, restMs: 1000, now: () => time });
  await assert.rejects(reads.writtenIn("t"), /in time/);
  at.world.down = false;
  await assert.rejects(reads.writtenIn("t"), /a moment ago/);
  time = 1000;
  assert.equal((await reads.writtenIn("t"))!.messages.length, 1);
});

test("conversations T3 never answers for hold up the others only for so long", async () => {
  const at = long();
  const { began, whole } = slow(at);
  const reads = createWholeThreads({ window: at.window, whole, most: 1, waitMs: 5, restMs: 0 });
  await assert.rejects(reads.writtenIn("silent"), /takes long/);
  await assert.rejects(reads.writtenIn("t"), /takes long/);
  await assert.rejects(reads.writtenIn("t"), /takes long/);
  began[0]!.fail();
  await settled();
  assert.deepEqual(
    began.map(({ id }) => id),
    ["silent", "t"],
    "asked for twice, read once",
  );
  began[1]!.give();
  await settled();
  assert.equal((await reads.writtenIn("t"))!.messages.length, 1);
});

test("an owner nobody shares this server with has no conversation read whole", async () => {
  const at = long();
  let alone = true;
  const reads = createWholeThreads({ window: at.window, whole: at.whole, alone: () => alone });
  await reads.writtenIn("t");
  await reads.all("t");
  assert.equal(at.world.wholeReads, 0);
  alone = false;
  assert.equal((await reads.writtenIn("t"))!.messages.length, 1);
  assert.equal(at.world.wholeReads, 1, "what the window gave was never taken for all of it");
});

test("what a finished run of a long routine used is still judged by the routine's limit", () => {
  const all = conversation([
    { said: ritas, steps: 40 },
    { said: { id: "typed" }, steps: 50 },
  ]);
  const seen = { ...windowOf(all), attempts: [], providerTurns: [] };
  assert.equal(liveRunFromProjection(seen as never, "run-1")!.task, RITAS);
});

test("T3 is asked for all of a conversation, and one it doesn't give all of is refused", async () => {
  const projection = conversation([{ said: { id: "typed" } }]);
  const asked: unknown[] = [];
  let cancelled = 0;
  const client = (frames: object[], done: Promise<unknown> = new Promise(() => {})) => ({
    stream(tag: string, payload: unknown, onItem: (frame: object) => void) {
      asked.push([tag, payload]);
      queueMicrotask(() => frames.forEach(onItem));
      return { done, cancel: () => void cancelled++ };
    },
  });
  assert.equal(await wholeThread(client([{ kind: "event" }, { kind: "snapshot", projection }]), "t"), projection);
  assert.deepEqual(asked, [["orchestration.subscribeThread", { threadId: "t", acceptBoundedSnapshot: false }]]);
  await assert.rejects(wholeThread(client([{ kind: "snapshot", projection, hasMoreHistory: true }]), "t"), /whole/);
  await assert.rejects(wholeThread(client([{ kind: "snapshot", projection: { runs: [] } }]), "t"), /whole/);
  await assert.rejects(wholeThread(client([]), "t", 5), /in time/);
  await assert.rejects(wholeThread(client([], Promise.reject(new Error("no such thread"))), "t"), /no such thread/);
  await assert.rejects(wholeThread(client([], Promise.resolve()), "t"), /ended/);
  assert.equal(cancelled, 6, "each is let go");
  const away = {
    stream: (...request: Parameters<ReturnType<typeof client>["stream"]>) =>
      new Promise<ReturnType<ReturnType<typeof client>["stream"]>>((resolve) =>
        setTimeout(() => resolve(client([]).stream(...request)), 20),
      ),
  };
  await assert.rejects(wholeThread(away, "t", 5), /in time/);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(cancelled, 7, "also one that opened too late");
});
