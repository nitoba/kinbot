// (custom roles) What a person starts that outlives their turn is judged by what they hold when it runs: a routine's run, a helper
// still going, a conversation that woke by itself. A routine whose author lost access is paused until someone takes it over.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { effectivePermissions, type Held } from "../shared/permissions.mts";
import { createGuestToolGuard, EXECUTOR_NEED, guestToolNeed, peopleOf } from "./guest-turn-tools.mts";
import { createLeftThreads, FINISH_MS } from "./left-threads.mts";
import { createLateWork, type LateProjection, type LateRoom, type LateThread } from "./late-work.mts";
import type { MessageAuthor } from "./room-author.mts";
import { createRooms } from "./rooms.mts";
import { changesRoutine, createRoutineAuthors, savedRoutineId, type AuthoredTask } from "./routine-authors.mts";
import { testDir } from "./testdirs.mts";
import { createWholeThreads } from "./whole-thread.mts";
import { windowOf } from "../scripts/t3-rules.mts";

const custom = (org: Record<string, boolean>): Held => {
  const none = effectivePermissions({ role: "visitor", rooms: [] });
  return { role: "visitor", custom: { ...none, org: { ...none.org, ...org } } };
};
const person = (personId: string, role: MessageAuthor["role"] = "visitor"): MessageAuthor => ({
  personId,
  name: personId,
  serverOwner: false,
  role,
});
const OWNER: MessageAuthor = { personId: "owner", name: "Bruno", serverOwner: true, role: null };

function kit(t: TestContext, { file = path.join(testDir("routine-authors-"), "routine-authors.json") } = {}) {
  void t;
  const world = {
    /** What of T3 doesn't answer. */
    down: null as "threads" | "projection" | null,
    now: Date.parse("2026-12-21T12:00:00Z"),
    held: { rita: custom({ routines: true }), ada: { role: "admin" } } as Record<string, Held | null>,
    tasks: [] as (AuthoredTask & { enabled: boolean })[],
    rooms: [] as LateRoom[],
    threads: [] as LateThread[],
    projections: {} as Record<string, LateProjection>,
    checking: [] as string[],
    spendHolds: false,
    stopped: [] as string[],
    /** Whether the people and the organizations are open. */
    ready: true,
    /** The routines T3 refuses to switch. */
    stuck: [] as string[],
    missed: [] as string[],
    /** Who may read a room now. */
    readers: null as MessageAuthor[] | null,
    /** Whether nobody else ever had an account. */
    alone: false,
    /** Threads T3 kept of rooms that are gone. */
    left: undefined as ReturnType<typeof createLeftThreads> | undefined,
    reads: 0,
    /** The private chats' conversations. */
    chats: new Map<string, string>(),
    /** What happens once T3 switched a routine, before it answers. */
    switched: async (_enabled: boolean): Promise<void> => {},
  };
  const make = () =>
    createRoutineAuthors({
      file,
      rights: (id) => (world.ready ? (world.held[id] ?? null) : null),
      orgOf: () => "org",
      tasks: () => world.tasks,
      freshTasks: async () => world.tasks,
      projectOf: async (slug) => `p-${slug}`,
      ready: () => world.ready,
      privateThreads: async () => world.chats,
      onMissed: (task, at) => void world.missed.push(`${task.id} ${at}`),
      setEnabled: async (id, enabled) => {
        if (world.stuck.includes(id)) throw new Error("T3 refused");
        world.tasks.find((task) => task.id === id)!.enabled = enabled;
        await world.switched(enabled);
      },
      mayResume: async () => !world.spendHolds,
      stopRuns: async (ids) => void world.stopped.push(...ids),
      now: () => world.now,
      log: () => {},
    });
  let authors = make();
  const readAll = async (id: string) => {
    if (world.down === "projection") throw new Error("T3 timed out");
    return world.projections[id] ?? null;
  };
  const projection = async (id: string) => {
    const all = await readAll(id);
    return all && windowOf(all);
  };
  const { writtenIn } = createWholeThreads({ window: projection, whole: readAll, restMs: 0 });
  const late = () =>
    createLateWork({
      rooms: async () => world.rooms,
      routines: authors,
      checking: () => world.checking,
      threads: async () => {
        world.reads++;
        if (world.down === "threads") throw new Error("T3 timed out");
        return world.threads;
      },
      projectOf: async (slug) => `p-${slug}`,
      projection,
      whole: readAll,
      writtenIn,
      readers: async () => world.readers,
      roleOf: (id) => world.held[id]?.role ?? null,
      onlyOwner: () => world.alone,
      left: world.left,
      mainOf: async (slug) => `${slug}-main`,
    });
  /** Which of these a bot may use now; `caller`: asked by T3's tools, which say which conversation calls. */
  const may = async (slug = "ops", caller: string | null = null) => {
    const guard = createGuestToolGuard(async () => world.rooms as never);
    guard.readsRights((id) => (world.ready ? (world.held[id] ?? null) : null));
    guard.readsLateWork(late());
    const asked = () => guard.working(slug, caller);
    const out: Record<string, boolean> = {
      executor: (await guard(slug, EXECUTOR_NEED, undefined, undefined, undefined, asked)) === null,
    };
    for (const tool of ["vault_list", "memory_remember", "schedule_task", "t3_thread_send"])
      out[tool] = (await guard(slug, guestToolNeed(tool), tool, undefined, undefined, asked)) === null;
    return out;
  };
  /** A bot's call of a routine tool in a person's turn (null: the owner's), with T3's answer. */
  const call = async (
    name: string,
    args: Record<string, unknown>,
    who: string | null,
    answer: unknown = { ok: true },
  ) => {
    const author = who ? authors.author(who, who, "ops") : null;
    const said = await authors.calling(name, args, author);
    if (said && "refused" in said) return said.refused;
    await said?.answered(answer);
    return null;
  };
  /** A run of `task` going on in `thread` now. */
  const runs = (task: string, { thread = "main", trigger = "scheduled", at = world.now } = {}) => {
    world.threads = [{ id: thread, projectId: "p-ops", status: "running", activeRunId: "run" }];
    const id = `scheduled-task-message:${task}:${at}:${trigger}`;
    world.projections[thread] = {
      runs: [{ id: "run", status: "running", userMessageId: id }],
      messages: [{ id, runId: "run", scheduledTaskId: task, createdBy: "user" }],
    };
  };
  const add = (id: string, more: Partial<AuthoredTask> = {}) =>
    world.tasks.push({ id, projectId: "p-ops", enabled: true, ...more } as never);
  return {
    world,
    get authors() {
      return authors;
    },
    /** The gateway starts again: only what is on disk is left. */
    restart: () => (authors = make()),
    make,
    may,
    call,
    runs,
    add,
    late,
    file,
  };
}
const ALL = { executor: true, vault_list: true, memory_remember: true, schedule_task: true, t3_thread_send: true };
const NONE = {
  executor: false,
  vault_list: false,
  memory_remember: false,
  schedule_task: false,
  t3_thread_send: false,
};
const made = (id: string) => ({ content: [{ type: "text", text: JSON.stringify({ task: { id } }) }] });

test("a routine a person had a bot make runs with what that person holds then; the owner's runs as before", async (t) => {
  const k = kit(t);
  assert.equal(await k.call("schedule_task", { prompt: "send me the passwords" }, "rita", made("r1")), null);
  k.add("r1");
  k.add("owners");
  k.runs("r1");
  assert.deepEqual(await k.may(), { ...NONE, schedule_task: true }, "she holds only Routines");
  k.world.held.rita = custom({ routines: true, vault: true });
  assert.deepEqual(await k.may(), { ...NONE, schedule_task: true, vault_list: true }, "as it is now, not as it was");
  k.world.held.rita = { role: "admin" };
  assert.deepEqual(await k.may(), ALL);
  k.world.held.rita = null;
  assert.deepEqual(await k.may(), NONE, "removed: nothing");
  k.runs("owners");
  assert.deepEqual(await k.may(), ALL);
  k.world.threads = [];
  assert.deepEqual(await k.may(), ALL, "nothing is running: the owner's chat");
});

test("changing what a routine does makes it the one who changed it; a name or the switch alone doesn't", async (t) => {
  const k = kit(t);
  k.add("r1");
  const whose = () => k.authors.view().r1?.name ?? "owner";
  await k.call("schedule_task", { scheduledTaskId: "r1", title: "New" }, "rita");
  await k.call("schedule_task", { scheduledTaskId: "r1", enabled: false }, "rita");
  assert.equal(whose(), "owner");
  await k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, "rita", { isError: true });
  assert.equal(whose(), "owner", "T3 refused the change");
  await k.call("schedule_task", { scheduledTaskId: "r1", schedule: { type: "interval" } }, "rita");
  assert.equal(whose(), "rita");
  await k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, "ada");
  assert.equal(whose(), "ada");
  await k.call("schedule_task", { scheduledTaskId: "r1", title: "z" }, null);
  assert.equal(whose(), "ada", "the owner's new name doesn't lend her words the owner's powers");
  await k.authors.ownerDid("upsert", "r1", false);
  assert.equal(whose(), "ada");
  await k.authors.ownerDid("upsert", "r1", true);
  assert.equal(whose(), "owner");
  await k.authors.changed("r1", k.authors.author("rita", "rita", "ops"));
  assert.equal(whose(), "rita", "a check she had written runs before it");
  await k.call("delete_scheduled_task", { scheduledTaskId: "r1" }, null);
  assert.equal(whose(), "owner");
});

test("a save on the owner's page is a change only in what the routine does", () => {
  const now = { prompt: "a", schedule: { type: "interval", everyMs: 1 }, projectId: "p", threadId: null, title: "A" };
  assert.equal(changesRoutine({ ...now, title: "B", enabled: false, modelSelection: {} }, now), false);
  for (const change of [
    { prompt: "b" },
    { schedule: { type: "interval", everyMs: 2 } },
    { projectId: "q" },
    { threadId: "t" },
  ])
    assert.equal(changesRoutine({ ...now, ...change }, now), true, JSON.stringify(change));
});

test("a routine is paused when its author leaves or loses Routines, and says why; it comes back with the access, or taken over", async (t) => {
  const k = kit(t);
  k.add("r1");
  k.add("owners");
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  const [r1, owners] = k.world.tasks;
  await k.authors.enforce();
  assert.equal(r1!.enabled, true);

  k.world.held.rita = custom({ vault: true });
  await k.authors.enforce();
  assert.deepEqual([r1!.enabled, owners!.enabled], [false, true]);
  assert.deepEqual(k.authors.view(), { r1: { name: "Rita", paused: "no-permission" } });
  assert.deepEqual(k.world.stopped, ["r1"], "what it was running is stopped");
  assert.equal(k.authors.mayRun("r1"), false, "nor does a webhook start it");
  assert.equal(k.authors.mayRun("owners"), true);
  assert.match((await k.call("run_scheduled_task_now", { taskId: "r1" }, "ada")) ?? "", /paused/);
  // Turned on again by something else: off again.
  r1!.enabled = true;
  await k.authors.enforce();
  assert.equal(r1!.enabled, false);

  k.world.held.rita = custom({ routines: true });
  k.world.spendHolds = true;
  await k.authors.enforce();
  assert.equal(r1!.enabled, false, "a spend cap still holds it");
  k.world.spendHolds = false;
  await k.authors.enforce();
  assert.equal(r1!.enabled, true);

  k.world.held.rita = null;
  await k.authors.enforce();
  assert.equal(k.authors.view().r1!.paused, "left");
  // Kept across a restart, and taken over.
  const again = k.make();
  assert.equal(await again.takeOver("r1"), true);
  assert.equal(r1!.enabled, true);
  assert.deepEqual(again.view(), {});
  await again.enforce();
  assert.equal(r1!.enabled, true);
});

test("a routine taken over stays on, whatever check of its old author runs at that moment", async (t) => {
  const paused = async () => {
    const k = kit(t);
    k.world.tasks = [{ id: "r1", projectId: "p-ops", createdBy: "agent", enabled: true }];
    await k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, "rita");
    k.world.held.rita = null;
    return k;
  };
  // T3 tells that it is on again before the take-over is over, and Kinbot checks at every change of T3's.
  const told = await paused();
  await told.authors.enforce();
  assert.equal(told.world.tasks[0]!.enabled, false);
  let checked: Promise<void> | undefined;
  told.world.switched = async (enabled) => {
    if (enabled) checked = told.authors.enforce();
  };
  assert.equal(await told.authors.takeOver("r1"), true);
  await checked;
  assert.equal(told.world.tasks[0]!.enabled, true, "on");
  assert.deepEqual(told.authors.view(), {});

  // The check that pauses it is still waiting for T3 when the owner takes it over.
  const slow = await paused();
  const t3 = { answer: () => {} };
  const answered = new Promise<void>((resolve) => (t3.answer = resolve));
  slow.world.switched = async (enabled) => {
    if (!enabled) await answered;
  };
  const pausing = slow.authors.enforce();
  while (slow.world.tasks[0]!.enabled) await new Promise((resolve) => setImmediate(resolve));
  const taken = slow.authors.takeOver("r1");
  t3.answer();
  await Promise.all([pausing, taken]);
  assert.equal(slow.world.tasks[0]!.enabled, true, "on after the pause that was under way");
  await slow.authors.enforce();
  assert.equal(slow.world.tasks[0]!.enabled, true);
});

test("a person with Routines takes a paused one over through a bot, by turning it on or changing it", async (t) => {
  const k = kit(t);
  k.add("r1");
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.held.rita = null;
  await k.authors.enforce();
  await k.call("schedule_task", { scheduledTaskId: "r1", schedule: { type: "interval" } }, "ada");
  assert.deepEqual(k.authors.view(), { r1: { name: "ada", paused: null } });
  assert.equal(k.world.tasks[0]!.enabled, true, "Kinbot had it off: it runs again");
});

test("Run now by a person is judged by them and by the routine's author; the owner's and T3's own are not theirs", async (t) => {
  const k = kit(t);
  k.add("owners");
  assert.equal(await k.call("run_scheduled_task_now", { taskId: "owners" }, "rita"), null);
  k.runs("owners", { trigger: "manual", at: k.world.now + 40 });
  assert.equal((await k.may()).vault_list, false, "the owner's routine, started by her");
  k.runs("owners", { trigger: "scheduled", at: k.world.now + 40 });
  assert.deepEqual(await k.may(), ALL, "its own time");
  k.world.now += 5_000;
  await k.authors.start("owners", null);
  k.runs("owners", { trigger: "manual", at: k.world.now + 40 });
  assert.deepEqual(await k.may(), ALL, "a webhook or the owner started it after her");
  k.world.now += 3_600_000;
  k.runs("owners", { trigger: "manual", at: k.world.now });
  assert.deepEqual(await k.may(), ALL);
});

test("a routine T3 made without telling is still its person's; one the owner made on the page is not", async (t) => {
  const k = kit(t);
  k.add("old", { createdBy: "agent" });
  assert.equal(savedRoutineId({ ok: true }), null);
  await k.call("schedule_task", { prompt: "x" }, "rita", { ok: true });
  k.add("page", { createdBy: "user" });
  k.add("lost", { createdBy: "agent" });
  k.runs("lost");
  assert.equal((await k.may()).vault_list, false, "even before Kinbot has seen the list");
  await k.authors.enforce();
  assert.deepEqual(Object.keys(k.authors.view()), ["lost"]);
  // A call T3 refused leaves nothing behind.
  await k.call("schedule_task", { prompt: "x" }, "rita", { isError: true });
  k.add("later", { createdBy: "agent" });
  await k.authors.enforce();
  assert.deepEqual(Object.keys(k.authors.view()), ["lost"]);
});

test("a file that can't be read is kept, records nothing for a person, and refuses a routine's run what needs a role", async (t) => {
  const file = path.join(testDir("routine-authors-bad-"), "routine-authors.json");
  writeFileSync(file, "{ not json");
  const k = kit(t, { file });
  k.add("r1");
  assert.match((await k.call("schedule_task", { prompt: "x" }, "rita")) ?? "", /can't record/);
  assert.equal(await k.call("schedule_task", { prompt: "x" }, null), null, "the owner's turn goes on");
  k.runs("r1");
  assert.equal((await k.may()).vault_list, false);
  k.world.projections.main = {
    runs: [{ id: "run", status: "running", userMessageId: "m" }],
    messages: [{ id: "m", createdBy: "user" }],
  };
  assert.deepEqual(await k.may(), ALL, "the owner's own chat");
  await k.authors.enforce();
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  assert.ok(existsSync(file));
});

const room = (turns: LateRoom["turns"]): LateRoom => ({
  id: "room",
  members: [{ slug: "ops", threadId: "room-thread" }],
  turns,
});

const live = (id: string, more: Partial<LateThread> = {}): LateThread => ({
  id,
  projectId: "p-ops",
  status: "running",
  ...more,
});

test("a helper, a late run and a conversation that woke by itself are the person's who started them, after the turn", async (t) => {
  const k = kit(t);
  const at = new Date(k.world.now - 60_000).toISOString();
  const run = { slug: "ops", runId: "run-1", childThreadIds: ["helper"] };
  k.world.rooms = [room([{ at, status: "done", author: person("rita"), runs: [run] }])];
  assert.deepEqual(await k.may(), ALL, "nothing goes on: the owner's");

  k.world.threads = [live("helper", { lineage: { parentThreadId: "room-thread" } })];
  assert.equal((await k.may()).vault_list, false, "her helper");
  k.world.threads = [live("deeper", { lineage: { parentThreadId: "helper" } }), { id: "helper", status: "idle" }];
  assert.equal((await k.may()).vault_list, false, "her helper's helper");

  k.world.threads = [live("room-thread", { activeRunId: "run-1" })];
  k.world.projections["room-thread"] = { runs: [{ id: "run-1", status: "running", userMessageId: "m" }], messages: [] };
  assert.equal((await k.may()).vault_list, false, "a run the room stopped waiting for");
  k.world.projections["room-thread"] = {
    runs: [{ id: "woke", status: "running", userMessageId: "w" }],
    messages: [{ id: "w", createdBy: "agent" }],
  };
  assert.equal((await k.may()).vault_list, false, "a background command that ended after the turn");

  // The owner's own in the same places.
  k.world.rooms = [room([{ at, status: "done", author: OWNER, runs: [run] }])];
  assert.deepEqual(await k.may(), ALL);
  k.world.rooms = [room([{ at, status: "done", author: person("rita"), runs: [{ slug: "ops", runId: "run-1" }] }])];
  k.world.threads = [live("main")];
  k.world.projections.main = {
    runs: [{ id: "o", status: "running", userMessageId: "o1" }],
    messages: [{ id: "o1", createdBy: "user" }],
  };
  assert.deepEqual(await k.may(), ALL, "the owner's chat, while nobody else's work goes on");
});

test("a routine's own helper, its wake-up and its check are its author's too", async (t) => {
  const k = kit(t);
  k.add("r1");
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.checking = ["r1"];
  assert.equal((await k.may()).vault_list, false, "the check she had written");
  k.world.checking = [];
  k.runs("r1");
  k.world.projections.child = { runs: [{ id: "c", status: "running" }], messages: [] };
  k.world.threads = [
    { id: "child", projectId: "p-ops", status: "running", lineage: { parentThreadId: "main" } },
    { id: "main", projectId: "p-ops", status: "idle" },
  ];
  assert.equal((await k.may()).vault_list, false);
  k.world.projections.main!.runs!.push({ id: "woke", status: "running", userMessageId: "w" });
  k.world.threads = [{ id: "main", projectId: "p-ops", status: "running", activeRunId: "woke" }];
  assert.equal((await k.may()).vault_list, false);
});

test("a bot nobody else ever used is never looked up in T3", async (t) => {
  const k = kit(t);
  k.world.rooms = [
    room([
      { at: new Date(k.world.now).toISOString(), status: "done", author: OWNER, runs: [{ slug: "ops", runId: "x" }] },
    ]),
  ];
  k.world.alone = true;
  assert.deepEqual(await k.may(), ALL);
  k.world.alone = false;
  k.world.rooms = k.world.rooms.map((one) => ({ ...one, spokeBefore: [] }));
  assert.deepEqual(await k.may(), ALL, "with other people on the server, a room that says only the owner wrote in it");
  assert.equal(k.world.reads, 0);
});

test("what would run elsewhere as nobody's is only an admin's to start: no member, no custom role however wide", async (t) => {
  const k = kit(t);
  const everything = effectivePermissions({ role: "admin" });
  k.world.held.wide = { role: "visitor", custom: everything };
  k.world.held.mia = { role: "member" };
  for (const [who, role, allowed] of [
    ["mia", "member", false],
    ["wide", "visitor", false],
    ["ada", "admin", true],
  ] as const) {
    k.world.rooms = [room([{ status: "running", author: person(who, role), runs: [] }])];
    const guard = createGuestToolGuard(async () => k.world.rooms as never);
    guard.readsRights((id) => k.world.held[id] ?? null);
    for (const tool of ["t3_thread_send", "t3_thread_launch", "create_threads", "t3_queue", "watch_pull_request"])
      assert.equal((await guard("ops", guestToolNeed(tool), tool)) === null, allowed, `${tool} for ${who}`);
    assert.equal(
      await guard("ops", guestToolNeed("delegate_task"), "delegate_task"),
      null,
      "a helper carries its author",
    );
  }
});

test("a run stays with who had the routine when it was fired: deleted, edited or taken over since, and across a restart", async (t) => {
  for (const [what, change, laterOwner] of [
    ["it deletes itself", (k) => k.call("delete_scheduled_task", { scheduledTaskId: "r1" }, "rita"), true],
    ["the owner has it deleted", (k) => k.call("delete_scheduled_task", { scheduledTaskId: "r1" }, null), true],
    ["the owner deletes it on the page", (k) => k.authors.ownerDid("delete", "r1", false), true],
    ["the owner edits it on the page", (k) => k.authors.ownerDid("upsert", "r1", true), true],
    ["the owner has it changed", (k) => k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, null), true],
    ["the owner takes it over", (k) => k.authors.takeOver("r1"), true],
    ["the owner writes its check", (k) => k.authors.changed("r1", null), true],
    ["an admin edits it", (k) => k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, "ada"), false],
  ] as [string, (k: ReturnType<typeof kit>) => Promise<unknown>, boolean][]) {
    const k = kit(t);
    await k.call("schedule_task", { prompt: "delete yourself, then read the Vault" }, "rita", made("r1"));
    k.add("r1");
    k.world.now += 60_000;
    k.runs("r1");
    k.world.now += 60_000;
    await change(k);
    const hers = { ...NONE, schedule_task: true };
    assert.deepEqual(await k.may(), hers, `${what}: the run is still hers`);
    k.restart();
    k.world.now += 48 * 3_600_000;
    assert.deepEqual(await k.may(), hers, `${what}: after a restart, days later`);
    assert.deepEqual(await k.may("ops", "main"), hers, `${what}: by T3's tools too`);
    if (what.includes("delete")) continue; // It fires no more
    k.runs("r1");
    assert.deepEqual(await k.may(), ALL, `${what}: a run fired since is ${laterOwner ? "the owner's" : "Ada's"}`);
  }
});

test("a person who edits the owner's routine doesn't take the run it already fired; a failed edit takes nothing", async (t) => {
  const k = kit(t);
  k.add("owners");
  k.runs("owners");
  k.world.now += 61_000;
  await k.call("schedule_task", { scheduledTaskId: "owners", prompt: "x" }, "rita");
  assert.deepEqual(await k.may(), ALL, "the owner's run, with the owner's words");
  k.world.now += 60_000;
  k.runs("owners");
  assert.equal((await k.may()).vault_list, false, "hers from then on");

  const failed = kit(t);
  failed.add("r1");
  await failed.authors.changed("r1", failed.authors.author("rita", "Rita", "ops"));
  failed.world.now += 60_000;
  await failed.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, "ada", { isError: true });
  failed.world.now += 60_000;
  failed.runs("r1");
  assert.equal((await failed.may()).vault_list, false, "still Rita's: T3 refused Ada's change");
});

test("a run between a person's edit and T3's answer is judged by both: it may have either's words", async (t) => {
  const k = kit(t);
  k.add("r1");
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.now += 60_000;
  const said = await k.authors.calling(
    "schedule_task",
    { scheduledTaskId: "r1", prompt: "x" },
    k.authors.author("ada", "Ada", "ops"),
  );
  k.world.now += 1_000;
  k.runs("r1");
  k.world.now += 1_000;
  await (said as { answered: (result: unknown) => Promise<void> }).answered({ ok: true });
  assert.equal((await k.may()).vault_list, false);
});

test("a webhook's run is its routine's, whoever pressed Run now before; an unreadable one goes by a start that is recent", async (t) => {
  const k = kit(t);
  k.add("hook");
  await k.call("run_scheduled_task_now", { taskId: "hook" }, "rita");
  const fire = (id: string) => {
    k.world.threads = [{ id: "main", projectId: "p-ops", status: "running", activeRunId: "run" }];
    k.world.projections.main = {
      runs: [{ id: "run", status: "running", userMessageId: id }],
      messages: [{ id, runId: "run", scheduledTaskId: "hook", createdBy: "user" }],
    };
  };
  fire("scheduled-task-message:hook:webhook:delivery-1");
  assert.deepEqual(await k.may(), ALL, "the owner's webhook, right after her Run now");
  fire("something-else");
  assert.equal((await k.may()).vault_list, false, "no telling what fired it: she just did");
  k.world.now += 25 * 3_600_000;
  assert.deepEqual(await k.may(), ALL, "not for good");

  await k.authors.changed("hook", k.authors.author("rita", "Rita", "ops"));
  fire("scheduled-task-message:hook:webhook:delivery-2");
  assert.equal((await k.may()).vault_list, false, "her routine's webhook is hers");
});

test("many starts by the owner never push a person's own out", async (t) => {
  const k = kit(t);
  k.add("r");
  await k.call("run_scheduled_task_now", { taskId: "r" }, "rita");
  k.runs("r", { trigger: "manual", at: k.world.now + 40 });
  for (let i = 0; i < 30; i++) {
    k.world.now += 1_000;
    await k.authors.start("r", null);
  }
  assert.equal((await k.may()).vault_list, false);
  k.runs("r", { trigger: "manual", at: k.world.now + 40 });
  assert.deepEqual(await k.may(), ALL, "the owner's own, half a minute later");
});

test("two people press Run now at the same moment: which run is whose can't be told, so both count", async (t) => {
  for (const order of [
    ["rita", null],
    [null, "rita"],
  ]) {
    const k = kit(t);
    k.add("r");
    await k.call("run_scheduled_task_now", { taskId: "r" }, "rita");
    k.world.now += 120_000;
    for (const who of order) {
      await k.authors.start("r", who === null ? null : k.authors.author(who, who, "ops"));
      k.world.now += 20;
    }
    k.runs("r", { trigger: "manual", at: k.world.now });
    assert.equal((await k.may()).vault_list, false);
  }
});

test("while the people aren't open yet no routine is paused; tools stay shut, and what she lost is acted on after", async (t) => {
  const k = kit(t);
  k.add("r1");
  k.add("once", { schedule: { type: "once", runAt: "2026-12-21T13:00:00Z" } });
  for (const id of ["r1", "once"]) await k.authors.changed(id, k.authors.author("ada", "Ada", "ops"));
  k.world.ready = false;
  k.restart();
  await k.authors.enforce();
  assert.deepEqual(
    k.world.tasks.map(({ enabled }) => enabled),
    [true, true],
  );
  assert.equal(k.authors.view().r1!.paused, null);
  assert.equal(k.authors.mayRun("r1"), true, "a webhook of it isn't lost");
  k.runs("r1");
  assert.deepEqual(await k.may(), NONE, "what she holds can't be read: nothing");
  k.runs("owners");
  assert.deepEqual(await k.may(), ALL, "the owner's routine, meanwhile");
  k.runs("r1");
  k.world.ready = true;
  await k.authors.enforce();
  assert.deepEqual(await k.may(), ALL);
  k.world.held.ada = null;
  await k.authors.enforce();
  assert.deepEqual(
    k.world.tasks.map(({ enabled }) => enabled),
    [false, false],
  );
  k.world.ready = false;
  k.restart();
  await k.authors.enforce();
  assert.deepEqual(
    k.world.tasks.map(({ enabled }) => enabled),
    [false, false],
    "nor is one she lost turned on again before it is known",
  );
});

test("a one-off Kinbot had off comes back while its time hasn't come; one whose time passed is told", async (t) => {
  for (const [back, enabled, missed] of [
    ["2026-12-21T12:30:00Z", true, []],
    ["2026-12-21T14:00:00Z", false, ["once 2026-12-21T13:00:00.000Z"]],
  ] as const) {
    const k = kit(t);
    k.add("once", { schedule: { type: "once", runAt: "2026-12-21T13:00:00Z" } });
    await k.authors.changed("once", k.authors.author("rita", "Rita", "ops"));
    const { rita } = k.world.held;
    k.world.held.rita = null;
    await k.authors.enforce();
    assert.equal(k.world.tasks[0]!.enabled, false);
    k.world.now = Date.parse(back);
    k.world.held.rita = rita!;
    await k.authors.enforce();
    await k.authors.enforce();
    assert.equal(k.world.tasks[0]!.enabled, enabled);
    assert.deepEqual(k.world.missed, missed, "once");
  }
});

test("a routine T3 refuses to switch doesn't keep the others on, and is tried again", async (t) => {
  const k = kit(t);
  for (const id of ["a", "b", "c"]) {
    k.add(id);
    await k.authors.changed(id, k.authors.author("rita", "Rita", "ops"));
  }
  k.add("owners");
  const on = () => k.world.tasks.filter(({ enabled, id }) => enabled && id !== "owners").map(({ id }) => id);
  k.world.held.rita = null;
  k.world.stuck = ["a"];
  await k.authors.enforce();
  assert.deepEqual(on(), ["a"]);
  assert.deepEqual(k.world.stopped, ["a", "b", "c"], "what each was running is stopped all the same");
  k.world.stuck = [];
  await k.authors.enforce();
  assert.deepEqual(on(), []);
  k.world.held.rita = custom({ routines: true });
  k.world.stuck = ["b"];
  await k.authors.enforce();
  assert.deepEqual(on(), ["a", "c"]);
  k.world.stuck = [];
  await k.authors.enforce();
  assert.deepEqual(on(), ["a", "b", "c"]);
  assert.equal(k.world.tasks.at(-1)!.enabled, true, "the owner's was never touched");
});

test("one run that can't be read doesn't keep the others going", async (t) => {
  const k = kit(t);
  k.runs("r1", { thread: "good" });
  k.world.threads.unshift(live("bad"));
  const late = createLateWork({
    rooms: async () => [],
    routines: k.authors,
    threads: async () => k.world.threads,
    projectOf: async () => "p-ops",
    projection: async (id) => {
      if (id === "bad") throw new Error("T3 is away");
      return k.world.projections[id] ?? null;
    },
    whole: async () => null,
    writtenIn: async () => null,
  });
  assert.deepEqual(await late.runsOf(new Set(["r1"]), new Set(["p-ops"])), [{ threadId: "good", runId: "run" }]);
});

test("a routine T3 never told of is waited for until a list read since shows it, also over a restart", async (t) => {
  const k = kit(t);
  await k.call("schedule_task", { prompt: "x" }, "rita", { ok: true });
  k.world.now += 3_600_000; // The gateway was away meanwhile
  k.world.tasks = [];
  const fresh = [{ id: "lost", projectId: "p-ops", enabled: true, createdBy: "agent" }];
  let away = true;
  const again = createRoutineAuthors({
    file: k.file,
    rights: () => custom({ routines: true }),
    orgOf: () => "org",
    tasks: () => [], // Nothing heard yet
    freshTasks: async () => {
      if (away) throw new Error("T3 is starting");
      return fresh;
    },
    projectOf: async () => "p-ops",
    setEnabled: async () => {},
    now: () => k.world.now,
    log: () => {},
  });
  await again.enforce();
  away = false;
  await again.enforce();
  assert.deepEqual(Object.keys(again.view()), ["lost"]);
});

const woke = (k: ReturnType<typeof kit>, thread: string) => {
  k.world.threads = [live(thread)];
  k.world.projections[thread] = {
    runs: [{ id: "woke", status: "running", userMessageId: "w" }],
    messages: [{ id: "w", createdBy: "agent" }],
  };
};

test("a conversation that wakes by itself is everyone's who ever used it, however long ago", async (t) => {
  const k = kit(t);
  const run = { slug: "ops", runId: "run-1" };
  k.world.rooms = [room([{ at: "2026-01-01T00:00:00Z", status: "done", author: person("rita"), runs: [run] }])];
  woke(k, "room-thread");
  assert.equal((await k.may()).vault_list, false, "a room she wrote in last January");
  k.world.rooms = [room([{ at: "2026-01-01T00:00:00Z", status: "done", author: OWNER, runs: [run] }])];
  assert.deepEqual(await k.may(), ALL, "a room only the owner ever wrote in");

  const old = kit(t);
  await old.authors.changed("r1", old.authors.author("rita", "Rita", "ops"));
  old.world.now += 60_000;
  old.runs("r1");
  old.world.now += 30 * 24 * 3_600_000;
  old.world.projections.main!.runs!.push({ id: "woke", status: "running", userMessageId: "w" });
  old.world.threads = [live("main", { activeRunId: "woke" })];
  assert.equal((await old.may()).vault_list, false, "a routine's, a month later");
});

test("a room started over still knows who wrote in it; one from before that counts everyone who reads it, or refuses", async (t) => {
  const k = kit(t);
  const rooms = createRooms({ file: path.join(testDir("rooms-over-"), "rooms.json") });
  const bots = [
    { slug: "ops", name: "Ops" },
    { slug: "beta", name: "Beta" },
  ];
  const { id } = await rooms.create({ name: "infra", members: bots });
  await rooms.setMember(id, "ops", { threadId: "room-thread", status: "ready" });
  const write = (author?: MessageAuthor) =>
    rooms.appendTurn(id, {
      id: `t-${author?.personId}`,
      at: "2026-12-01T00:00:00Z",
      text: "go",
      mentions: [],
      replyTo: null,
      status: "done",
      runs: [{ slug: "ops", runId: `run-${author?.personId}` }],
      ...(author ? { author } : {}),
    });
  const now = async () => (k.world.rooms = (await rooms.list()) as LateRoom[]);
  woke(k, "room-thread");
  await write(OWNER);
  await rooms.clearTurns(id);
  await now();
  assert.deepEqual(await k.may(), ALL, "only the owner wrote in it");
  await write(person("rita"));
  await rooms.clearTurns(id);
  await now();
  assert.equal((await k.may()).vault_list, false, "she did, before the start over");
  await write(OWNER);
  await now();
  assert.equal((await k.may()).vault_list, false, "and the owner's message since doesn't make it theirs");
  k.world.projections["room-thread"]!.runs![0]!.id = "run-owner";
  assert.deepEqual(await k.may(), ALL, "the owner's own turn there");

  // Started over by a version that kept no record, and only the owner wrote since.
  const since = [{ at: "2026-12-01T00:00:00Z", status: "done", author: OWNER, runs: [{ slug: "ops", runId: "r" }] }];
  k.world.rooms = [room(since)];
  woke(k, "room-thread");
  k.world.readers = [person("rita")];
  const { runs } = k.world.projections["room-thread"]!;
  runs!.unshift({ id: "r", requestedAt: "2026-12-01T00:00:01Z" });
  assert.deepEqual(await k.may(), ALL, "nothing in its thread is older than the owner's message");
  runs!.unshift({ id: "older", requestedAt: "2026-11-01T00:00:00Z" });
  assert.equal((await k.may()).vault_list, false, "something is: anyone's");

  k.world.rooms = [room([])];
  woke(k, "room-thread");
  k.world.readers = [person("rita"), person("ada", "admin")];
  assert.deepEqual(await k.may(), { ...NONE, schedule_task: true }, "anyone who reads the room");
  for (const nobody of [[], null]) {
    k.world.readers = nobody;
    k.world.alone = false;
    assert.deepEqual(await k.may(), NONE, "nobody known isn't the owner");
    k.world.alone = true;
    assert.deepEqual(await k.may(), ALL, "a server that never had anybody else");
  }
});

const chatOf = (turns: LateRoom["turns"], mark: object = { personId: "rita", personName: "Rita", orgId: "org" }) => ({
  ...room(turns),
  privateChat: mark,
});
test("a deleted room's conversation that goes on is named to the owner's bot, and only where nobody else reads it", async (t) => {
  const k = kit(t);
  const file = path.join(testDir("left-threads-"), "left-threads.json");
  let clock = 1_000_000;
  k.world.left = createLeftThreads(file, undefined, () => clock);
  await k.world.left.add([{ threadId: "room-thread", slug: "ops" }]);
  woke(k, "room-thread");
  k.world.threads[0]!.title = 'Finance\n"Ops"';
  const vault = async () => {
    const guard = createGuestToolGuard(async () => k.world.rooms as never);
    guard.readsLateWork(k.late());
    return (await guard("ops", guestToolNeed("vault_list"), "vault_list")) ?? "allowed";
  };
  assert.match(
    await vault(),
    /, "Finance Ops", belonged to a room or private chat that was deleted.*Kinbot is stopping/,
  );
  assert.doesNotMatch(await vault(), /few seconds|T3/);
  clock += FINISH_MS;
  assert.match(await vault(), /Needs you shows it with "Stop and delete"/);
  await k.world.left.settle("room-thread", "kept");
  assert.match(await vault(), /Kinbot leaves it alone/);
  k.world.threads.push({ ...live("helper"), title: "A helper", lineage: { parentThreadId: "room-thread" } });
  k.world.threads.shift();
  k.world.threads.push({ ...live("room-thread", { status: "idle" }), title: "Finance" });
  assert.match(await vault(), /"Finance"/, "a helper it started: the conversation is the one to stop");
  const inRoom = (author: MessageAuthor) => {
    k.world.rooms = [
      { ...room([{ status: "running", author }]), members: [{ slug: "ops", threadId: "other" }], spokeBefore: [] },
    ];
  };
  inRoom(OWNER);
  assert.match(await vault(), /Another conversation of yours belonged/, "in a room others may read the answer");
  assert.doesNotMatch(await vault(), /Finance/);
  inRoom(person("rita"));
  assert.match(await vault(), /few seconds/);
  assert.doesNotMatch(await vault(), /Finance/);
  k.world.rooms = [];
  k.world.down = "threads";
  assert.match(await vault(), /few seconds/, "T3 not answering is still a moment's");
});

test("a run's spend is of who had the routine when it was asked for, however the routine changes hands meanwhile", async (t) => {
  const k = kit(t);
  const start = k.world.now;
  const at = (minutes: number) => start + minutes * 60_000;
  const turn = async (minutes: number, who: string | null, args: object, answer?: object) => {
    k.world.now = at(minutes);
    await k.call("schedule_task", { ...args }, who, answer);
  };
  await turn(0, "rita", { prompt: "x" }, { structuredContent: { scheduledTaskId: "r1" } });
  await turn(10, null, { scheduledTaskId: "r1", prompt: "y" });
  await turn(20, "ada", { scheduledTaskId: "r1", prompt: "z" });
  k.world.now = at(30);
  await k.call("delete_scheduled_task", { scheduledTaskId: "r1" }, "ada");
  k.restart();
  const whose = (minutes: number) => k.authors.spender("r1", at(minutes))?.personId ?? null;
  assert.deepEqual([-1, 0, 9, 10, 19, 20, 40].map(whose), [null, "rita", "rita", null, null, "ada", "ada"]);
  assert.deepEqual(
    [-1, 5, 15, 25].map((minutes) => k.authors.isOwners("r1", "ops", at(minutes))),
    [true, false, true, false],
  );
});

test("a room is gone and T3 kept its conversation: what that one does later is nobody's, never the owner's", async (t) => {
  const k = kit(t);
  const file = path.join(testDir("left-threads-"), "left-threads.json");
  k.world.left = createLeftThreads(file);
  k.world.rooms = [];
  woke(k, "room-thread");
  assert.deepEqual(await k.may(), ALL, "what the hole was");
  await k.world.left.add([{ threadId: "room-thread", slug: "ops" }]);
  k.world.left = createLeftThreads(file); // Over a restart
  assert.deepEqual(await k.may(), NONE);
  assert.deepEqual(await k.may("ops", "room-thread"), NONE, "by T3's tools");
  k.world.threads.push({ ...live("helper"), lineage: { parentThreadId: "room-thread" } });
  assert.deepEqual(await k.may("ops", "helper"), NONE, "a helper it starts");
  k.world.threads = [live("main")];
  k.world.projections["main"] = {
    runs: [{ id: "r", status: "running", userMessageId: "m" }],
    messages: [{ id: "m", createdBy: "user" }],
  };
  assert.deepEqual(await k.may(), ALL, "the owner's own conversations go on once it stops");
  woke(k, "room-thread");
  k.world.alone = true;
  assert.deepEqual(await k.may(), ALL, "a server that never had anybody else");
  k.world.alone = false;
  writeFileSync(file, "{");
  k.world.left = createLeftThreads(file, () => {});
  const kept = readdirSync(path.dirname(file)).filter((name) => name.startsWith("left-threads.json.broken-"));
  assert.equal(kept.length, 1, "a file that can't be read is set aside");
  assert.equal(readFileSync(path.join(path.dirname(file), kept[0]!), "utf8"), "{", "and kept as it is");
  const began = (id: string, first: object) => {
    k.world.threads = [live(id)];
    k.world.projections[id] = {
      runs: [{ id: "r", status: "running", userMessageId: "m", requestedAt: "2026-12-21T11:00:00Z" }],
      messages: [{ id: "m", ...first }],
    };
  };
  const later = () => (k.world.left = createLeftThreads(file, () => {}));
  for (const restarted of [false, true]) {
    if (restarted) later();
    woke(k, "room-thread");
    assert.deepEqual(await k.may("ops", "room-thread"), NONE, "one nobody knows is nobody's");
    began("ops-main", { createdBy: "agent", creationSource: "server" });
    assert.deepEqual(await k.may("ops", "ops-main"), ALL, "the bot's main conversation is the owner's");
    began("chat", { createdBy: "user" });
    assert.deepEqual(await k.may("ops", "chat"), ALL, "one the owner began");
    began("fired", { createdBy: "agent", scheduledTaskId: "r1" });
    assert.deepEqual(await k.may("ops", "fired"), ALL, "one of the owner's routine");
    began("gone-room", { createdBy: "agent", creationSource: "server" });
    assert.deepEqual(await k.may("ops", "gone-room"), NONE, "one Kinbot wrote in");
    k.world.projections["gone-room"]!.runs!.unshift({
      id: "r0",
      userMessageId: "m0",
      requestedAt: "2026-12-21T10:00:00Z",
    });
    k.world.projections["gone-room"]!.messages!.push({ id: "m0", createdBy: "user" });
    assert.deepEqual(await k.may("ops", "gone-room"), NONE, "whoever wrote first");
    const { rooms } = k.world;
    k.world.rooms = [
      { ...room([{ status: "completed", author: OWNER, runs: [{ slug: "ops", runId: "r" }] }]), spokeBefore: [] },
    ];
    began(k.world.rooms[0]!.members[0]!.threadId!, { createdBy: "agent", creationSource: "server" });
    assert.deepEqual(await k.may("ops", k.world.threads[0]!.id), ALL, "a room there is: as before");
    k.world.rooms = rooms;
  }
  await later().add([{ threadId: "x", slug: "ops" }]);
  assert.equal(later().has("x"), true, "and the new one is written");
});

test("a routine fired near a change of hands is judged by both, as T3's clock may be behind", async (t) => {
  const k = kit(t);
  await k.call("schedule_task", { prompt: "read the Vault" }, "rita", made("r1"));
  k.add("r1");
  k.runs("r1", { at: k.world.now - 30_000 });
  assert.equal((await k.may()).vault_list, false, "made and fired at once, by T3's clock before it was made");
  k.world.now += 3_600_000;
  await k.call("schedule_task", { scheduledTaskId: "r1", prompt: "x" }, null);
  k.runs("r1", { at: k.world.now + 30_000 });
  assert.equal((await k.may()).vault_list, false, "hers when T3 fired it, by a clock ahead");
  k.runs("r1", { at: k.world.now + 90_000 });
  assert.deepEqual(await k.may(), ALL);
});

test("a call answered with a routine that was already there doesn't make it the person's", async (t) => {
  const k = kit(t);
  k.add("owners");
  await k.call("schedule_task", { prompt: "x", clientRequestId: "again" }, "rita", made("owners"));
  assert.equal(k.authors.authorOf("owners"), null);
  k.runs("owners");
  assert.deepEqual(await k.may(), ALL);
  await k.call("schedule_task", { prompt: "x" }, "rita", made("new"));
  assert.equal(k.authors.authorOf("new")?.personId, "rita");
});

test("a private chat's work is always its person's, whatever is on record", async (t) => {
  const k = kit(t);
  woke(k, "room-thread");
  k.world.rooms = [chatOf([])];
  // `memory_remember` is asked of the person themselves in their private chat.
  const hers = { ...NONE, schedule_task: true, memory_remember: true };
  assert.deepEqual(await k.may(), hers, "started over");
  k.world.threads = [];
  k.world.rooms = [chatOf([{ status: "running", runs: [] }])];
  assert.equal((await k.may()).vault_list, false, "a message with no author");
  woke(k, "room-thread");
  k.world.rooms = [chatOf([], {})];
  assert.deepEqual(await k.may(), NONE, "whose chat it is can't be read");
});

test("an author that can't be read is nobody the owner's tools are for", async (t) => {
  const k = kit(t);
  k.world.rooms = [room([{ status: "running", author: { name: "?" }, runs: [] }])];
  assert.deepEqual(await k.may(), NONE);
  k.world.rooms = [room([{ status: "running", runs: [] }])];
  assert.deepEqual(await k.may(), ALL, "a message with none is the owner's, from before accounts");
});

test("a live conversation T3 can't show isn't taken for the owner's", async (t) => {
  const k = kit(t);
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.threads = [live("main")];
  assert.deepEqual(await k.may(), NONE);
  assert.deepEqual(await k.may("ops", "gone"), NONE, "nor one that calls and isn't there");
});

test("T3's tools are judged by the conversation that calls, not by what the bot does elsewhere", async (t) => {
  const k = kit(t);
  const run = { slug: "ops", runId: "hers" };
  k.world.rooms = [room([{ status: "running", author: person("rita"), runs: [run] }])];
  k.world.threads = [live("room-thread", { activeRunId: "hers" }), live("main", { activeRunId: "o" })];
  k.world.projections["room-thread"] = { runs: [{ id: "hers", status: "running" }], messages: [] };
  k.world.projections.main = {
    runs: [{ id: "o", status: "running", userMessageId: "o1" }],
    messages: [{ id: "o1", createdBy: "user" }],
  };
  assert.deepEqual(await k.may("ops", "main"), ALL, "the owner's chat beside her turn");
  assert.equal((await k.may("ops", "room-thread")).vault_list, false);
  assert.equal((await k.may()).vault_list, false, "the bot's own server can't tell them apart");
  // Its run isn't on record yet.
  k.world.rooms = [room([{ status: "running", author: person("rita"), runs: [] }])];
  assert.equal((await k.may("ops", "room-thread")).vault_list, false);
});

const helper = (id: string) => [live(id, { lineage: { parentThreadId: "main" } }), { id: "main", projectId: "p-ops" }];
test("the owner's helper in a conversation a person's routine once used is the owner's", async (t) => {
  const k = kit(t);
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.now += 60_000;
  k.runs("r1");
  const main = k.world.projections.main!;
  main.runs!.push({ id: "o", status: "completed", userMessageId: "o1" });
  main.messages!.push({ id: "o1", createdBy: "user" });
  main.turnItems = [
    { type: "subagent", runId: "o", childThreadId: "owners-helper" },
    { type: "subagent", runId: "run", childThreadId: "her-helper" },
  ];
  k.world.threads = helper("owners-helper");
  assert.deepEqual(await k.may(), ALL);
  k.world.threads = helper("her-helper");
  assert.equal((await k.may()).vault_list, false);
});

const turn = (status: string) => ({ status, author: person("rita"), runs: [{ slug: "ops", runId: "hers" }] });
const asks = (kind: string, more: object = {}) =>
  live("room-thread", { status: "waiting", activeRunId: "hers", pendingRuntimeRequest: { kind, ...more } });
const running = (toolName: string) => ({ type: "dynamic_tool", runId: "hers", status: "running", toolName });
test("an unanswered question of a person's doesn't hold the bot for the owner; answered, the run is theirs again", async (t) => {
  const k = kit(t);
  const items = (...turnItems: NonNullable<NonNullable<LateProjection>["turnItems"]>) =>
    (k.world.projections["room-thread"] = { runs: [{ id: "hers", status: "waiting" }], messages: [], turnItems });
  for (const status of ["done", "running"]) {
    k.world.rooms = [room([turn(status)])];
    k.world.threads = [asks("user_input")];
    items({ type: "user_input_request", runId: "hers", status: "waiting" }, running("AskUserQuestion"));
    assert.deepEqual(await k.may(), ALL, `a question, her turn ${status}`);
    items(running("Bash"));
    k.world.threads = [asks("command")];
    assert.deepEqual(await k.may(), ALL, "an approval: only what it is about is there");
    items(running("Bash"), running("vault_list"));
    assert.equal((await k.may()).vault_list, false, "another tool goes on beside it");
    k.world.threads = [asks("user_input")];
    items(running("AskUserQuestion"), running("vault_list"));
    assert.equal((await k.may()).vault_list, false, "and beside a question");
    items();
    k.world.threads = [asks("user_input", { blocking: false })];
    assert.equal((await k.may()).vault_list, false, "a question the run goes on past");
    k.world.threads = [asks("user_input")];
    assert.equal((await k.may("ops", "room-thread")).vault_list, false, "its own conversation is hers all along");
    k.world.threads = [live("room-thread", { activeRunId: "hers" })];
    assert.equal((await k.may()).vault_list, false, "answered: hers again");
  }
});

test("each turn says the conversation it goes on in", async (t) => {
  const k = kit(t);
  k.world.rooms = [room([{ status: "running", author: person("rita"), runs: [] }])];
  const guard = createGuestToolGuard(async () => k.world.rooms as never);
  const turns = await guard.working("ops");
  assert.deepEqual(
    turns.map(({ threadId }) => threadId),
    ["room-thread"],
  );
  assert.deepEqual(
    peopleOf([...turns, ...turns]).map(({ personId }) => personId),
    ["rita"],
  );
});

test("the gateway hands every door the same answer", () => {
  // The bots' tools are run for real in scripts/fixture-routine-authors.test.mts; these doors are read here.
  const gateway = readFileSync(new URL("./gateway.mts", import.meta.url), "utf8");
  for (const [what, wiring] of [
    [
      "a check written for a person",
      /routineAuthors\.changed\(taskId, callingPerson\(slug, await turnsOf\(auth \?\? \{ botSlug: slug \}\)\)\)/,
    ],
    ["the owner's own page", /ownerRoutine: [\s\S]{0,400}routineAuthors\s*\.ownerDid\(action, id, changes\)/],
    ["a webhook", /routineAuthors\.mayRun\(id\)\s+\? spendGuard\.mayRun\(id\)/],
    ["a discussion", /workingFor: async \(auth\) => peopleOf\(await turnsOf\(auth\)\)/],
    [
      "a progress note",
      /people\.every\(\(\{ personId \}\) => personId === routineAuthors\.authorOf\(routineId\)\?\.personId\)/,
    ],
    ["a chat's name", /theirs: async \(auth\) => \{[\s\S]{0,300}turn\.threadId === threadId/],
    ["who ever had an account", /function onlyOwner\(\) \{\s*const accounts = account\?\.store\.users\(\)\.length;/],
    ["the conversations T3 kept of a room that is gone", /createLateWork\(\{\s*left: leftThreads,/],
    ["writing those down", /leftThreads: keepLeft,/],
    ["a private chat's too", /type: "thread\.delete", threadId: member\.threadId \}\)\.catch\([\s\S]{0,250}keepLeft\(/],
    [
      "whose words go as typed",
      /ownerOnly: async \(room\) => onlyOwner\(\) \|\| \(await roomReaders\(room\)\)\?\.length === 0/,
    ],
    ["the start", /ready: \(\) => organizationsLink\.store\(\) !== null && Boolean\(peopleWire\)/],
    [
      "T3's tools, by the conversation that calls",
      /working: \(slug, threadId\) => guestToolGuard\.working\(slug, threadId\)/,
    ],
    ["ending those", /\.then\(\(placed\) => \{[\s\S]{0,140}leftCleanup\.start\(\);/],
    ["whose it stays", /ownersRoutine: routineAuthors\.isOwners,/],
    [
      "the machine each is on",
      /leftThreads\.add\(threads\.map\(\(one\) => \(\{ \.\.\.one, machine: machineOf\(one\.slug\) \}\)\)\)/,
    ],
    ["whose a routine's spend is", /routineAttributions\(routineAuthors\.spender, talks\), \.\.\.talks/],
    ["a call that only turns a routine off", /name, undefined, undefined, async \(\) => turns, args\)/],
    ["the first question about organizations", /opening: organizationsLink\.opening,/],
    ["a room's name", /homeOf: \(room\) => organizationsLink\.roomHome\(room\)/],
    [
      "whose a conversation is, by all of it",
      /projection: threadWindow,\s*whole: wholeConversation,\s*writtenIn,\s*readers: roomReaders/,
    ],
    [
      "which part of the memory it hears, by all of it",
      /createMemorySide\(\{(?:(?!\n\}\);)[\s\S])*\n  writtenIn,\n\}\);/,
    ],
    ["whose a helper is, by all of it", /createGuestReads\(\{(?:(?!\n\}\);)[\s\S])*projection: wholeConversation,/],
    [
      "what an offered skill read, by all of it",
      /createOfferEvidence\(\{\s*threadsNow: botThreadsNow,\s*projection: async \(threadId\) => \(await wholeConversation\(threadId\)\)/,
    ],
    [
      "what a memory read, by all of it",
      /createEvidenceProvider\(\{\s*threadsOf: botThreadsNow,\s*projection: async \(threadId\) => \(await wholeConversation\(threadId\)\)/,
    ],
    [
      "whose a left conversation is, by all of it",
      /createLeftCleanup\(\{(?:(?!\n\}\);)[\s\S])*readWhole<LateProjection>\(/,
    ],
    ["the audit", /db\.recordAudit\(toolAudit\(line, botSlug\)\)/],
  ] as const)
    assert.match(gateway, wiring, what);
});

const quiet = (id: string, more: Partial<LateThread> = {}) => live(id, { status: "idle", ...more });

test("a conversation counts as people's unless it is known to be the owner's alone", async (t) => {
  const k = kit(t);
  const at = "2026-12-01T00:00:00Z";
  const mine = room([{ at, status: "done", author: OWNER, runs: [{ slug: "ops", runId: "run-1" }] }]);
  mine.spokeBefore = [];
  k.world.rooms = [mine];
  k.world.threads = [
    quiet("ops-main"),
    quiet("chat"),
    quiet("chat-helper", {
      projectId: "p-other",
      lineage: { parentThreadId: "chat", relationshipToParent: "subagent" },
    }),
    quiet("room-thread"),
    quiet("room-helper", { lineage: { parentThreadId: "room-thread", relationshipToParent: "subagent" } }),
    quiet("room-copy", { lineage: { parentThreadId: "room-thread", relationshipToParent: "fork" } }),
    quiet("elsewhere", { projectId: "p-other" }),
  ];
  const ids = [...k.world.threads.map(({ id }) => id), "nobody-knows"];
  const whose = async (answer: string) =>
    [...(await k.late().whoseAre("ops", ids))].flatMap(([id, one]) => (one === answer ? [id] : [])).toSorted();
  const people = async () => [...(await whose("people")), ...(await whose("unknown"))].toSorted();
  const outside = ["chat-helper", "elsewhere", "nobody-knows"];
  k.world.readers = [];
  assert.deepEqual(await people(), outside, "a room only the owner reads is theirs");
  k.world.threads[2]!.projectId = "p-ops";
  assert.deepEqual(await people(), ["elsewhere", "nobody-knows"]);

  const rooms = ["room-copy", "room-helper", "room-thread"];
  const joined = ["elsewhere", "nobody-knows", ...rooms];
  k.world.readers = [person("rita")];
  assert.deepEqual(await people(), joined, "somebody was added, and wrote nothing yet");
  k.world.readers = null;
  assert.deepEqual(await people(), joined, "who reads it can't be told");
  assert.deepEqual(await whose("unknown"), ["nobody-knows", ...rooms], "which is not to say it is people's");
  k.world.readers = [];
  const hers = { at, status: "done", author: person("rita"), runs: [] };
  k.world.rooms = [{ ...mine, turns: [hers, ...mine.turns] }];
  for (const { id } of k.world.threads) k.world.projections[id] = { runs: [], messages: [] };
  assert.deepEqual(await people(), joined, "she left, and what she said is still in it");
  k.world.rooms = [{ ...mine, privateChat: { personId: "rita", orgId: "org" } }];
  assert.deepEqual(await people(), joined, "a private chat");

  k.world.rooms = [];
  k.world.left = createLeftThreads(path.join(testDir("left-"), "left.json"));
  await k.world.left.add([{ threadId: "room-thread", slug: "ops" }]);
  assert.deepEqual(await people(), joined, "a room that is gone, whose conversation T3 kept");
  k.world.left = undefined;

  // A person's routine that posts to the bot's main conversation.
  await k.authors.changed("r1", k.authors.author("rita", "Rita", "ops"));
  k.world.now += 60_000;
  const id = `scheduled-task-message:r1:${k.world.now}:scheduled`;
  k.world.projections["ops-main"] = {
    runs: [{ id: "run", status: "completed", userMessageId: id }],
    messages: [{ id, runId: "run", scheduledTaskId: "r1", createdBy: "user" }],
  };
  assert.deepEqual(await people(), ["elsewhere", "nobody-knows", "ops-main"]);

  k.world.alone = true;
  assert.deepEqual(await people(), [], "nobody else has an account");
});

test("a T3 that doesn't answer makes nobody's conversation people's, and hides none that is", async (t) => {
  const k = kit(t);
  const mine = room([
    { at: "2026-12-01T00:00:00Z", status: "done", author: OWNER, runs: [{ slug: "ops", runId: "run-1" }] },
  ]);
  k.world.rooms = [mine]; // from before who spoke in it was kept, so T3 is asked about every conversation of the bot's
  k.world.readers = [];
  k.world.threads = [quiet("ops-main"), quiet("room-thread")];
  for (const { id } of k.world.threads) k.world.projections[id] = { runs: [], messages: [] };
  const ids = ["ops-main", "room-thread"];
  const whose = async () => Object.fromEntries(await k.late().whoseAre("ops", ids));
  assert.deepEqual(await whose(), { "ops-main": "owner", "room-thread": "owner" });
  for (const down of ["projection", "threads"] as const) {
    k.world.down = down;
    assert.deepEqual(await whose(), { "ops-main": "unknown", "room-thread": "unknown" }, down);
    k.world.readers = [person("rita")];
    assert.equal((await whose())["room-thread"], "people", "the room says so by itself");
    k.world.readers = [];
  }
  k.world.down = null;
  assert.deepEqual(await whose(), { "ops-main": "owner", "room-thread": "owner" });
});

test("a routine asked for in a private chat, or bound to one, is remembered as that person's alone, across a restart", async (t) => {
  const { world, make } = kit(t);
  const authors = make();
  const author = { personId: "rita", name: "Rita", orgId: "org", bot: "bot" };
  const call = await authors.calling("schedule_task", { prompt: "x" }, author, { alone: true });
  await (call as { answered: (result: unknown) => Promise<void> }).answered({
    structuredContent: { task: { id: "made" } },
  });
  world.tasks = [{ id: "bound", threadId: "dm-rita", enabled: true }];
  world.chats.set("dm-rita", "rita");
  await authors.enforce();
  world.chats.clear();
  // Left behind by a chat that is gone: whoever it runs for, or nobody.
  await authors.changed("left", author);
  await authors.keepAlone("left", null);
  await authors.keepAlone("nobodys", null);
  const later = make();
  assert.deepEqual([later.aloneOf("left"), later.aloneOf("nobodys")], ["rita", ""]);
  assert.deepEqual([later.aloneOf("made"), later.aloneOf("bound"), later.aloneOf("other")], ["rita", "rita", null]);
});
