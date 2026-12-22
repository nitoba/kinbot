// (custom roles) What a person starts that outlives their turn is judged by what they hold when it runs: a routine's run, a helper
// still going, a conversation that woke by itself. A routine whose author lost access is paused until someone takes it over.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { effectivePermissions, type Held } from "../shared/permissions.mts";
import { createGuestToolGuard, EXECUTOR_NEED, guestToolNeed } from "./guest-turn-tools.mts";
import { createLateWork, type LateProjection, type LateRoom, type LateThread } from "./late-work.mts";
import type { MessageAuthor } from "./room-author.mts";
import { changesRoutine, createRoutineAuthors, savedRoutineId, type AuthoredTask } from "./routine-authors.mts";
import { testDir } from "./testdirs.mts";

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
    now: Date.parse("2026-12-21T12:00:00Z"),
    held: { rita: custom({ routines: true }), ada: { role: "admin" } } as Record<string, Held | null>,
    tasks: [] as (AuthoredTask & { enabled: boolean })[],
    rooms: [] as LateRoom[],
    threads: [] as LateThread[],
    projections: {} as Record<string, LateProjection>,
    checking: [] as string[],
    spendHolds: false,
    stopped: [] as string[],
    reads: 0,
  };
  const make = () =>
    createRoutineAuthors({
      file,
      rights: (id) => world.held[id] ?? null,
      orgOf: () => "org",
      tasks: () => world.tasks,
      freshTasks: async () => world.tasks,
      projectOf: async (slug) => `p-${slug}`,
      setEnabled: async (id, enabled) => {
        world.tasks.find((task) => task.id === id)!.enabled = enabled;
      },
      mayResume: async () => !world.spendHolds,
      stopRuns: async (ids) => void world.stopped.push(...ids),
      now: () => world.now,
      log: () => {},
    });
  const authors = make();
  const late = createLateWork({
    rooms: async () => world.rooms,
    routines: authors,
    checking: () => world.checking,
    threads: async () => (world.reads++, world.threads),
    projectOf: async (slug) => `p-${slug}`,
    projection: async (id) => world.projections[id] ?? null,
    now: () => world.now,
  });
  const guard = createGuestToolGuard(async () => world.rooms as never);
  guard.readsRights((id) => world.held[id] ?? null);
  guard.readsLateWork(late.working);
  /** Which of these a bot may use now. */
  const may = async (slug = "ops") => {
    const out: Record<string, boolean> = { executor: (await guard(slug, EXECUTOR_NEED)) === null };
    for (const tool of ["vault_list", "memory_remember", "schedule_task", "t3_thread_send"])
      out[tool] = (await guard(slug, guestToolNeed(tool), tool)) === null;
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
  return { world, authors, make, may, call, runs, add, late, file };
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
  assert.deepEqual(await k.may(), ALL);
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

test("the gateway hands every door the same answer", () => {
  // The bots' tools are run for real in scripts/fixture-routine-authors.test.mts; these doors are read here.
  const gateway = readFileSync(new URL("./gateway.mts", import.meta.url), "utf8");
  for (const [what, wiring] of [
    [
      "a check written for a person",
      /wrote: async \(taskId, slug\) => routineAuthors\.changed\(taskId, await callingPerson\(slug\)\)/,
    ],
    ["the owner's own page", /ownerRoutine: [\s\S]{0,400}routineAuthors\s*\.ownerDid\(action, id, changes\)/],
    ["a webhook", /routineAuthors\.mayRun\(id\) \? spendGuard\.mayRun\(id\)/],
    ["a discussion", /workingFor: \(slug\) => guestToolGuard\.people\(slug\)/],
    ["a room's name", /homeOf: \(room\) => organizationsLink\.roomHome\(room\)/],
    ["the audit", /db\.recordAudit\(toolAudit\(line, botSlug\)\)/],
  ] as const)
    assert.match(gateway, wiring, what);
});
