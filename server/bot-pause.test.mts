// A bot's pause against a T3 that is as strict as the real one (checked against the installed 0.1.8): a command id taken is answered
// again without a second message, one refused is refused for ever, a queued run taken out disappears, a one-time routine whose time
// passed can't be switched on.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBotPause } from "./bot-pause.mts";
import type { PauseTask, PauseThread } from "./bot-pause-types.mts";
import { createPageGate } from "./bot-pause-gate.mts";
import { botGone, createPauseOwner } from "./bot-pause-owner.mts";

const START = Date.parse("2026-12-24T17:20:00Z");
const refused = (message: string, name = "OrchestratorDispatchError") =>
  Object.assign(new Error(message), { cause: [{ _tag: "Fail", error: { name, message } }] });
const timeout = () => Object.assign(new Error("T3 did not answer"), { name: "T3TimeoutError" });

type Run = { id: string; status: string; userMessageId: string; requestedAt: string };
function fakeT3(clock: () => number) {
  const threads = new Map<
    string,
    { runs: Run[]; messages: any[]; owner: string; parent?: string; archivedAt?: string }
  >();
  const receipts = new Map<string, "taken" | "refused">();
  const tasks: PauseTask[] = [];
  const world = {
    threads,
    tasks,
    receipts,
    sent: [] as string[],
    /** Fails the next dispatch: before T3 has it, or after it took it (the answer was lost). */
    fail: null as null | "refuse" | "lost" | "away",
    stuckTask: null as string | null,
    away: false,
    enables: [] as string[],
    ran: [] as string[],
  };
  let n = 0;
  const add = (id: string, owner = "atlas", parent?: string) =>
    threads.set(id, { runs: [], messages: [], owner, ...(parent ? { parent } : {}) });
  const start = (id: string, message: any, status = "running") => {
    const run = {
      id: `run-${++n}`,
      status,
      userMessageId: message.id ?? message.messageId,
      requestedAt: new Date(clock()).toISOString(),
    };
    const thread = threads.get(id)!;
    thread.runs.push(run);
    thread.messages.push({
      createdBy: "user",
      creationSource: "web",
      attachments: [],
      ...message,
      id: run.userMessageId,
    });
    return run;
  };
  async function dispatch(_env: string | null, command: any) {
    if (world.away) throw new Error("socket not open");
    const before = receipts.get(command.commandId);
    if (before === "taken") return { sequence: 1 };
    if (before === "refused") throw refused("Previously rejected.", "OrchestratorCommandPreviouslyRejectedError");
    const no = (message: string) => {
      if (command.commandId) receipts.set(command.commandId, "refused");
      throw refused(message);
    };
    if (world.fail === "away") throw new Error("socket not open");
    if (world.fail === "refuse" && command.type === "message.dispatch") no("refused by a test");
    const thread = threads.get(command.threadId);
    if (!thread) return no("no such thread");
    if (thread.archivedAt && command.type === "message.dispatch") return no("the thread is archived");
    if (command.type === "message.dispatch") {
      const busy = thread.runs.some((run) => run.status === "running");
      start(command.threadId, { ...command, id: command.messageId }, busy ? "queued" : "running");
      world.sent.push(command.messageId);
    } else if (command.type === "queued-run.cancel") {
      const run = thread.runs.find((one) => one.id === command.runId);
      if (run?.status !== "queued") no(`Run ${command.runId} is not queued.`);
      thread.runs = thread.runs.filter((one) => one !== run);
    } else if (command.type === "thread.stop")
      for (const run of thread.runs) if (run.status === "running") run.status = "interrupted";
    if (command.commandId) receipts.set(command.commandId, "taken");
    if (world.fail === "lost") throw timeout();
    return { sequence: 1 };
  }
  const shell = (): (PauseThread & { owner: string })[] =>
    [...threads].map(([id, { runs, owner, parent }]) => {
      const active = runs.find((run) => ["preparing", "starting", "running", "waiting"].includes(run.status));
      return {
        id,
        owner,
        title: `Chat ${id}`,
        status: active?.status ?? "completed",
        activeRunId: active?.id ?? null,
        lineage: parent ? { parentThreadId: parent, rootThreadId: parent } : null,
      };
    });
  return { world, add, start, dispatch, shell };
}

let dir: string;
let now: number;
let t3: ReturnType<typeof fakeT3>;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pause-"));
  now = START;
  t3 = fakeT3(() => now);
  t3.add("main");
  t3.add("other", "bia");
});
// What a gateway of the test's still writes ends first.
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 }));

function boot(over: Partial<Parameters<typeof createBotPause>[0]> = {}) {
  const { world } = t3;
  const pause = createBotPause({
    file: path.join(dir, "bot-pauses.json"),
    gone: async () => false,
    ownerOf: async (_env, { threadId, taskId }) => {
      if (world.away) throw new Error("away");
      return taskId ? "atlas" : (t3.world.threads.get(threadId ?? "")?.owner ?? null);
    },
    environmentOf: async () => null,
    threads: async (slug) => {
      if (world.away) throw new Error("away");
      return t3.shell().filter((one) => one.owner === slug);
    },
    tasks: async (slug) => {
      if (world.away) throw new Error("away");
      return slug === "atlas" ? world.tasks.map((task) => ({ ...task })) : [];
    },
    tasksOn: async () => world.tasks.map((task) => ({ ...task })),
    projection: async (_env, id) => {
      if (world.away) throw new Error("away");
      const thread = world.threads.get(id);
      return thread
        ? structuredClone({
            thread: { id, archivedAt: thread.archivedAt },
            runs: thread.runs,
            messages: thread.messages.filter((one) => !one.wakes),
            turnItems: thread.messages.flatMap((one, at) =>
              one.wakes ? [{ type: "notification", runId: thread.runs[at]!.id }] : [],
            ),
          })
        : null;
    },
    dispatch: t3.dispatch,
    setTaskEnabled: async (_env, id, enabled) => {
      if (world.stuckTask === id) throw refused("no");
      const task = world.tasks.find((one) => one.id === id)!;
      if (enabled && task.schedule?.type === "once" && Date.parse(task.schedule.runAt!) <= now)
        throw refused("The run time has passed. Pick a time in the future.");
      if (enabled) world.enables.push(id);
      task.enabled = enabled;
    },
    runTask: async (_slug, id) => void world.ran.push(id),
    mayResume: async () => true,
    withAccess: async (_slug, _thread, send) => send(),
    answerInRoom: async () => {},
    zone: async () => "America/Sao_Paulo",
    words: async (slug) => `${slug} is paused.`,
    now: () => now,
    sleep: async () => void (now += 500),
    ...over,
  });
  return pause;
}
const message = (id: string, text = id, threadId = "main") => ({
  type: "message.dispatch",
  commandId: id,
  messageId: id,
  threadId,
  text,
  attachments: [],
  createdBy: "user",
  deliveryIntent: "steer",
  dispatchMode: { type: "start_immediately" },
});
const told = ({ _tag: kind, cause }: any) => ({ kind, error: cause?.[0].error["_tag"] });
/** The page's way in, as `t3-proxy.mts` uses it: what T3 gets, and what the page is told. */
async function fromPage(pause: ReturnType<typeof boot>, command: object, tag = "orchestration.dispatchCommand") {
  const gate = createPageGate({ quiet: pause.quiet, check: pause.guard, keep: pause.keepFromPage });
  const frame = JSON.stringify({ _tag: "Request", id: "7", tag, payload: command });
  const found = await gate(null, frame);
  if (!found) return { pass: true, answer: null };
  return { pass: found.pass !== null, answer: found.answers[0] ? told(JSON.parse(found.answers[0]).exit) : null };
}
const forever = { until: null, running: "finish" } as const;

test("with no bot paused the page's frames are not even read", async () => {
  const pause = boot();
  await pause.load();
  assert.equal(pause.quiet(), true);
  assert.deepEqual(await fromPage(pause, message("m1")), { pass: true, answer: null });
  await assert.rejects(readFile(path.join(dir, "bot-pauses.json")), "an install that never pauses writes nothing");
});

test("a message to a paused bot is kept and answered as sent; other bots go on", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  const kept = await fromPage(pause, message("m1", "any that take dogs?"));
  assert.equal(kept.pass, false);
  assert.equal(kept.answer?.kind, "Success");
  assert.equal((await fromPage(pause, message("m2", "hi", "other"))).pass, true);
  assert.deepEqual(
    (await pause.view("atlas"))!.kept.map(({ id, kind, state }) => [id, kind, state]),
    [["m1", "own", "waiting"]],
  );
  // The same message again (the page's queue after a lost answer) is the same one.
  await fromPage(pause, message("m1"));
  assert.equal((await pause.view("atlas"))!.kept.length, 1);
  assert.deepEqual(t3.world.sent, []);
});

test("everything else that would start work is refused, and an answer to a card is not", async () => {
  const pause = boot();
  t3.world.tasks.push({ id: "r1", enabled: false });
  await pause.pause("atlas", forever);
  for (const [command, tag] of [
    [message("c", "/compact")],
    [{ type: "queue.resume", threadId: "main" }],
    [{ type: "queued-run.start", threadId: "main", runId: "x" }],
    [{ type: "queued-message.promote-to-steer", threadId: "main" }],
    [{ type: "prepared-run.retry", threadId: "main" }],
    [{ ...message("a"), createdBy: "agent" }],
    [{ id: "r1" }, "scheduledTasks.runNow"],
    [{ id: "r1", enabled: true }, "scheduledTasks.setEnabled"],
  ] as const) {
    const { pass, answer } = await fromPage(pause, command, tag);
    assert.equal(pass, false, JSON.stringify(command));
    assert.equal(answer?.kind, "Failure");
    assert.equal(answer?.error, "bot-paused");
  }
  for (const [command, tag] of [
    [{ type: "runtime-request.respond", threadId: "main" }],
    [{ type: "thread.stop", threadId: "main" }],
    [{ id: "r1", enabled: false }, "scheduledTasks.setEnabled"],
  ] as const)
    assert.equal((await fromPage(pause, command, tag)).pass, true);
});

test("whose work it is can't be told: while a bot is paused it doesn't start", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  t3.world.away = true;
  const { pass, answer } = await fromPage(pause, message("m1", "hi", "other"));
  assert.equal(pass, false);
  assert.equal(answer?.kind, "Failure");
  await assert.rejects(pause.guard(null, "scheduledTasks.runNow", { id: "r1" }));
});

test("the routines go off, are read back, and only those come on again", async () => {
  t3.world.tasks.push(
    {
      id: "daily",
      title: "Daily",
      enabled: true,
      nextRunAt: "2026-12-24T19:00:00Z",
      schedule: { type: "fixed_time", timeOfDay: "16:00" },
    },
    { id: "mine", title: "Off by me", enabled: false, schedule: { type: "fixed_time", timeOfDay: "09:00" } },
  );
  const pause = boot();
  const view = await pause.pause("atlas", { until: "2026-12-27T11:00:00Z", running: "finish" });
  assert.equal(view!.trouble, null);
  assert.deepEqual(
    t3.world.tasks.map((task) => task.enabled),
    [false, false],
  );
  assert.equal(await pause.mayRun("daily"), false);
  now = Date.parse("2026-12-27T11:00:01Z");
  await pause.tick();
  assert.deepEqual(t3.world.enables, ["daily"]);
  const back = (await pause.view("atlas"))!;
  assert.equal(back.phase, "back");
  assert.deepEqual(back.missed, [
    { taskId: "daily", title: "Daily", at: "2026-12-26T19:00:00.000Z", count: 3, state: "missed" },
  ]);
  assert.deepEqual(t3.world.ran, [], "nothing missed runs by itself");
});

test("a routine T3 won't switch off is said, tried again, and one switched on later goes off", async () => {
  t3.world.tasks.push({
    id: "daily",
    title: "Daily",
    enabled: true,
    nextRunAt: "2026-12-24T19:00:00Z",
    schedule: null,
  });
  t3.world.stuckTask = "daily";
  const pause = boot();
  const view = await pause.pause("atlas", forever);
  assert.deepEqual(view!.trouble, {
    routines: [{ id: "daily", title: "Daily", next: "2026-12-24T19:00:00Z" }],
    work: 0,
    unread: false,
  });
  t3.world.stuckTask = null;
  assert.equal((await pause.retry("atlas"))!.trouble, null);
  t3.world.tasks.push({ id: "new", title: "New", enabled: true, schedule: null });
  await pause.settle("atlas");
  assert.equal(t3.world.tasks.at(-1)!.enabled, false);
});

test("a spend limit that holds a routine keeps it off past the pause, until it lets go", async () => {
  t3.world.tasks.push({ id: "daily", title: "Daily", enabled: true, schedule: null });
  let free = false;
  const pause = boot({ mayResume: async () => free });
  await pause.pause("atlas", forever);
  await pause.resume("atlas");
  assert.deepEqual(t3.world.enables, []);
  free = true;
  await pause.tick();
  await pause.settle("atlas");
  assert.deepEqual(t3.world.enables, ["daily"]);
  assert.equal(await pause.view("atlas"), null, "and then there is nothing left of the pause");
});

test("a one-time routine whose time passed is offered, never switched on", async () => {
  t3.world.tasks.push({
    id: "once",
    title: "Once",
    enabled: true,
    nextRunAt: "2026-12-24T18:00:00Z",
    schedule: { type: "once", runAt: "2026-12-24T18:00:00Z" },
  });
  const pause = boot();
  await pause.pause("atlas", forever);
  now += 3_600_000;
  const view = (await pause.resume("atlas"))!;
  assert.deepEqual(t3.world.enables, []);
  assert.equal(view.missed[0]!.taskId, "once");
  await pause.runMissed("atlas", "once");
  assert.deepEqual(t3.world.ran, ["once"]);
  await assert.rejects(pause.runMissed("atlas", "once"), { status: 404 });
  assert.deepEqual(t3.world.ran, ["once"]);
});

test("work under way finishes; what waited in the queue comes out of it and is sent once on the return", async () => {
  const running = t3.start("main", { id: "first" });
  now += 1_000;
  await t3.dispatch(null, message("second"));
  now += 1_000;
  const pause = boot();
  const view = (await pause.pause("atlas", forever))!;
  assert.deepEqual(view.finishing, [{ threadId: "main", title: "Chat main" }]);
  assert.equal(running.status, "running");
  assert.deepEqual(
    t3.world.threads.get("main")!.runs.map((run) => run.userMessageId),
    ["first"],
  );
  assert.deepEqual(
    view.kept.map((one) => [one.id, one.state]),
    [["second", "waiting"]],
  );
  running.status = "completed";
  await pause.settle("atlas");
  assert.deepEqual((await pause.view("atlas"))!.finishing, []);
  t3.world.sent = [];
  await pause.resume("atlas");
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["second"], "T3 took it anew, under a command it hadn't seen");
});

test("stop now stops what runs, and a later 'stop now' does too", async () => {
  const run = t3.start("main", { id: "first" });
  now += 1_000;
  const pause = boot();
  await pause.pause("atlas", forever);
  assert.equal(run.status, "running");
  const view = (await pause.pause("atlas", { until: null, running: "stop" }))!;
  assert.equal(run.status, "interrupted");
  assert.deepEqual(view.kept, [], "the person chose to stop it: it isn't answered again");
  assert.equal(view.since, new Date(START + 1_000).toISOString());
});

test("a run that begins outside Kinbot is stopped, and its message kept", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  now += 5_000;
  const mine = t3.start("main", { id: "typed-in-t3", text: "hello" });
  await pause.settle("atlas");
  assert.equal(mine.status, "interrupted");
  const bot = t3.start("main", { id: "asked", text: "please", createdBy: "agent", senderThreadId: "other" });
  await pause.settle("atlas");
  const routine = t3.start("main", { id: "fired", createdBy: "agent", scheduledTaskId: "daily" });
  await pause.settle("atlas");
  await pause.settle("atlas");
  assert.deepEqual([bot.status, routine.status], ["interrupted", "interrupted"]);
  const view = (await pause.view("atlas"))!;
  assert.deepEqual(
    view.kept.map(({ kind, text }) => [kind, text]),
    [
      ["own", "hello"],
      ["bot", "please"],
    ],
  );
  assert.deepEqual(
    view.missed.map(({ taskId, count }) => [taskId, count]),
    [["daily", 1]],
  );
});

test("a bot that comes back by itself, for a command it had left running, is stopped too, with nothing to keep", async () => {
  const pause = boot();
  await pause.pause("atlas", { until: null, running: "finish" });
  now += 5_000;
  const run = t3.start("main", { id: "woke", wakes: true });
  await pause.settle("atlas");
  const view = (await pause.view("atlas"))!;
  assert.deepEqual([run.status, view.kept, view.trouble], ["interrupted", [], null]);
});

test("a routine's run is known by its message's id when T3 doesn't give the message", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  now += 5_000;
  const run = t3.start("main", { id: `scheduled-task-message:daily:${now}:scheduled`, createdBy: "agent" });
  t3.world.threads.get("main")!.messages = [];
  await pause.settle("atlas");
  assert.equal(run.status, "interrupted");
  const view = (await pause.view("atlas"))!;
  assert.deepEqual([view.kept.length, view.missed.map(({ taskId }) => taskId)], [0, ["daily"]]);
});

test("back again: the owner's messages go one at a time; the rest waits for a yes", async () => {
  t3.add("trip");
  const pause = boot();
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  now += 1_000;
  await fromPage(pause, message("m2", "two", "trip"));
  await pause.keepCommand("atlas", "telegram", null, message("t1"));
  const at = new Date(now).toISOString();
  await pause.keepInRoom(
    "atlas",
    { id: "home", name: "home", turnId: "x" },
    { text: "wifi?", files: 0, who: "Ana", at },
  );
  await pause.resume("atlas");
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1"]);
  // What is written to that conversation while an older message of it still waits goes after it.
  now += 1_000;
  assert.equal((await fromPage(pause, message("m3", "three", "trip"))).pass, false);
  t3.world.threads.get("main")!.runs.at(-1)!.status = "completed";
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1", "m2"]);
  t3.world.threads.get("trip")!.runs.at(-1)!.status = "completed";
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1", "m2", "m3"]);
  t3.world.threads.get("trip")!.runs.at(-1)!.status = "completed";
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1", "m2", "m3"]);
  assert.deepEqual((await pause.view("atlas"))!.kept.map(({ kind }) => kind).toSorted(), ["channel", "room"]);
  await pause.answer("atlas", "t1");
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1", "m2", "m3", "t1"]);
});

test("an answer that was lost: asked again with the same id, never a second message", async () => {
  const first = boot();
  await first.pause("atlas", forever);
  await fromPage(first, message("m1"));
  t3.world.fail = "lost";
  await first.resume("atlas");
  await first.pump("atlas");
  assert.equal(t3.world.threads.get("main")!.runs.length, 1);
  await assert.rejects(first.remove("atlas", "m1"), { code: "sent" });
  // The gateway stops here and starts again.
  t3.world.fail = null;
  now += 60_000;
  const again = boot();
  await again.tick();
  await again.pump("atlas");
  assert.equal(t3.world.threads.get("main")!.runs.length, 1);
  assert.deepEqual((await again.view("atlas"))?.kept ?? [], []);
});

test("a command T3 refused is refused for ever: the next try has another id, and after three a person is told", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  t3.world.fail = "refuse";
  await pause.resume("atlas");
  for (let i = 0; i < 4; i += 1) {
    now += 10 * 60_000;
    await pause.pump("atlas");
  }
  assert.equal((await pause.view("atlas"))!.kept[0]!.state, "failed");
  t3.world.fail = null;
  await pause.answer("atlas", "m1");
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1"]);
});

test("T3 away on the return: nothing is lost nor given up", async () => {
  t3.world.tasks.push({ id: "daily", title: "Daily", enabled: true, schedule: null });
  const pause = boot();
  await pause.pause("atlas", { until: new Date(START + 3_600_000).toISOString(), running: "finish" });
  await fromPage(pause, message("m1"));
  t3.world.away = true;
  now += 2 * 3_600_000;
  for (let i = 0; i < 5; i += 1) {
    await pause.tick();
    await pause.pump("atlas");
    now += 10 * 60_000;
  }
  assert.equal((await pause.view("atlas"))!.late, true);
  t3.world.away = false;
  await pause.tick();
  await pause.pump("atlas");
  await pause.settle("atlas");
  assert.deepEqual(t3.world.sent, ["m1"]);
  assert.deepEqual(t3.world.enables, ["daily"]);
});

test("a stop between writing a queued message down and taking it out of T3's queue", async () => {
  t3.start("main", { id: "first" });
  await t3.dispatch(null, message("second"));
  const broken = boot({
    dispatch: async (env, command: any) => {
      if (command.type === "queued-run.cancel") throw new Error("the gateway died here");
      return t3.dispatch(env, command);
    },
  });
  const view = (await broken.pause("atlas", forever))!;
  assert.equal(view.trouble!.work, 1);
  await assert.rejects(broken.remove("atlas", "second"), { status: 409 });
  const again = boot();
  await again.load();
  await again.settle("atlas");
  assert.equal(t3.world.threads.get("main")!.runs.length, 1);
  assert.equal((await again.view("atlas"))!.kept.length, 1);
  // The other way round: it had begun by the time Kinbot came back. It is work under way, and no longer kept.
  t3.add("two");
  t3.start("two", { id: "a" });
  await t3.dispatch(null, message("b", "b", "two"));
  now += 1;
  const third = boot({
    dispatch: async (env, command: any) => {
      if (command.type === "queued-run.cancel") {
        const run = t3.world.threads.get("two")!.runs.find((one) => one.id === command.runId);
        if (run) run.status = "running";
      }
      return t3.dispatch(env, command);
    },
  });
  await third.settle("atlas");
  assert.deepEqual(
    (await third.view("atlas"))!.kept.map((one) => one.id),
    ["second"],
  );
});

test("removing: a message that waits goes; one that went says so", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  await pause.remove("atlas", "m1");
  await assert.rejects(pause.remove("atlas", "m1"), { status: 409, code: "sent" });
  // The page's own queue sends it again: it was removed, so it stays removed.
  await fromPage(pause, message("m1"));
  assert.deepEqual((await pause.view("atlas"))!.kept, []);
});

test("a private chat's words are never shown, nor whose they are", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  const at = new Date(now).toISOString();
  await pause.keepInRoom(
    "atlas",
    { id: "dm_1234567890", name: "Ana's", turnId: "t", private: true },
    { text: "secret", files: 0, who: "Ana", at },
  );
  const text = JSON.stringify(await pause.views()) + (await readFile(path.join(dir, "bot-pauses.json"), "utf8"));
  assert.doesNotMatch(text, /secret|Ana/);
});

test("the end of a pause that came with the computer off: back late, and it says so", async () => {
  await boot().pause("atlas", { until: new Date(START + 3_600_000).toISOString(), running: "finish" });
  now += 3 * 3_600_000;
  const pause = boot();
  await pause.tick();
  const view = (await pause.view("atlas"))!;
  assert.equal(view.late, true);
  assert.equal(view.endedAt, new Date(now).toISOString());
  await pause.leave("atlas");
  assert.equal(await pause.view("atlas"), null);
});

test("a damaged file: the copy of the last save is used, and a file that can't be read now starts nothing", async () => {
  await boot().pause("atlas", forever);
  await writeFile(path.join(dir, "bot-pauses.json"), "{ half");
  const pause = boot();
  assert.deepEqual(await pause.paused("atlas"), { slug: "atlas", until: null });
  await rm(path.join(dir, "bot-pauses.json"));
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(dir, "bot-pauses.json"));
  const blind = boot();
  await assert.rejects(blind.guard(null, "orchestration.dispatchCommand", message("m1")));
  assert.equal(await blind.mayRun("daily"), false);
});

test("a helper of work left to finish may start; one after the work was stopped may not", async () => {
  t3.start("main", { id: "first" });
  now += 1_000;
  const pause = boot();
  await pause.pause("atlas", forever);
  now += 1_000;
  t3.add("helper", "atlas", "main");
  const helper = t3.start("helper", { id: "h", createdBy: "agent", creationSource: "mcp" });
  await pause.settle("atlas");
  assert.equal(helper.status, "running");
  await pause.pause("atlas", { until: null, running: "stop" });
  assert.equal(helper.status, "interrupted");
});

const runsOf = (id = "main") => t3.world.threads.get(id)!.runs.map((run) => [run.userMessageId, run.status]);
/** The runs of a conversation end, one after another. */
const ends = (id = "main") => {
  for (const run of t3.world.threads.get(id)!.runs)
    if (run.status === "running" || run.status === "queued") run.status = "completed";
};

test("paused again with a message already back in T3's queue: it is kept again, and sent once", async () => {
  const pause = boot();
  const long = t3.start("main", { id: "long" });
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  await pause.resume("atlas");
  await pause.pump("atlas");
  assert.deepEqual(runsOf(), [
    ["long", "running"],
    ["m1", "queued"],
  ]);
  now += 1_000;
  await pause.pause("atlas", forever);
  assert.deepEqual(runsOf(), [["long", "running"]]);
  assert.deepEqual(
    (await pause.view("atlas"))!.kept.map(({ id }) => id),
    ["m1"],
    "not lost: it waits again",
  );
  long.status = "completed";
  await pause.resume("atlas");
  now += 11_000;
  await pause.pump("atlas");
  assert.deepEqual(runsOf().at(-1), ["m1", "running"], "by a command T3 hadn't seen");
});

test("paused with a send whose answer was lost: T3 lets it go, and it comes back by a new command", async () => {
  const pause = boot();
  const long = t3.start("main", { id: "long" });
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  t3.world.fail = "lost";
  await pause.resume("atlas");
  await pause.pump("atlas");
  t3.world.fail = null;
  now += 1_000;
  await pause.pause("atlas", forever);
  assert.deepEqual(runsOf(), [["long", "running"]]);
  long.status = "completed";
  await pause.resume("atlas");
  now += 11_000;
  await pause.pump("atlas");
  assert.deepEqual(runsOf(), [
    ["long", "completed"],
    ["m1", "running"],
  ]);
});

test("back while T3 hadn't said whether it let a message go: it is there once", async () => {
  for (const does of [false, true]) {
    t3 = fakeT3(() => now);
    t3.add("main");
    await rm(path.join(dir, "bot-pauses.json"), { force: true });
    let silent = true;
    const pause = boot({
      dispatch: async (env, command: any) => {
        if (command.type !== "queued-run.cancel" || !silent) return t3.dispatch(env, command);
        if (does) await t3.dispatch(env, command);
        throw timeout();
      },
    });
    t3.start("main", { id: "long" });
    now += 10;
    await t3.dispatch(null, message("m1"));
    now += 10;
    assert.equal((await pause.pause("atlas", forever))!.trouble!.work, 1);
    silent = false;
    await pause.resume("atlas");
    await pause.pump("atlas");
    for (const kept of (await pause.view("atlas"))?.kept ?? []) await pause.answer("atlas", kept.id);
    now += 11_000;
    await pause.pump("atlas");
    assert.equal(runsOf().filter(([id]) => id === "m1").length, 1, `T3 ${does ? "had" : "hadn't"} let it go`);
  }
});

test("a message that was answered as its bot was being stopped isn't answered again", async () => {
  const pause = boot({
    dispatch: async (env, command: any) => {
      if (command.type === "thread.stop") ends(); // it got to its end first
      return t3.dispatch(env, command);
    },
  });
  await pause.pause("atlas", forever);
  now += 1_000;
  t3.start("main", { id: "outside", text: "hello" });
  await pause.settle("atlas");
  await pause.resume("atlas");
  await pause.pump("atlas");
  assert.deepEqual(runsOf(), [["outside", "completed"]]);
  assert.deepEqual((await pause.view("atlas"))?.kept ?? [], []);
});

test("a bot whose files can't be read now keeps its pause; one that is gone gives its routines back", async () => {
  t3.world.tasks.push({ id: "daily", title: "Daily", enabled: true, schedule: null });
  let gone: boolean | null = null;
  const pause = boot({
    gone: async () => {
      if (gone === null) throw new Error("the disk isn't there");
      return gone;
    },
  });
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  await pause.tick();
  gone = false;
  await pause.tick();
  assert.ok(await pause.paused("atlas"));
  assert.equal((await pause.view("atlas"))!.kept.length, 1);
  gone = true;
  await pause.tick();
  await pause.settle("atlas");
  assert.deepEqual(t3.world.enables, ["daily"], "what the pause switched off isn't left off for ever");
  assert.equal(await pause.view("atlas"), null);
});

test("which bots are gone, by their folders", async () => {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(dir, "atlas"));
  await writeFile(path.join(dir, "atlas", "bot.json"), "{ half");
  await mkdir(path.join(dir, ".botapp"));
  await writeFile(path.join(dir, ".botapp", "adopted.json"), JSON.stringify({ bots: [{ slug: "site", path: "/x" }] }));
  assert.equal(await botGone(dir, "atlas"), false, "a file nobody can read is still a bot");
  assert.equal(await botGone(dir, "site"), false);
  assert.equal(await botGone(dir, "nina"), true);
  await assert.rejects(botGone(path.join(dir, "not-mounted"), "atlas"));
});

test("a chat app's message that comes while the kept ones go out goes after them, and nobody is told it is paused", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  await fromPage(pause, message("m2"));
  await pause.resume("atlas");
  await pause.pump("atlas");
  await pause.leave("atlas").catch(() => {});
  now += 1_000;
  await assert.rejects(
    pause.guard(null, "orchestration.dispatchCommand", { ...message("t1"), createdBy: "user" }),
    { code: "bot-paused" },
    "it can't go before them",
  );
  await pause.keepCommand("atlas", "telegram", null, message("t1"));
  assert.equal(await pause.paused("atlas"), null);
  for (let i = 0; i < 4; i += 1) {
    ends();
    now += 11_000;
    await pause.pump("atlas");
  }
  assert.deepEqual(t3.world.sent, ["m1", "m2", "t1"]);
});

test("one that fails after Leave it is seen again", async () => {
  const pause = boot();
  await pause.pause("atlas", { until: new Date(START + 1_000).toISOString(), running: "finish" });
  await fromPage(pause, message("m1"));
  t3.world.fail = "refuse";
  now += 5 * 60_000;
  await pause.tick();
  await pause.pump("atlas");
  await pause.leave("atlas");
  for (let i = 0; i < 4; i += 1) {
    now += 10 * 60_000;
    await pause.pump("atlas");
  }
  assert.equal((await pause.view("atlas"))!.kept[0]!.state, "failed");
});

test("a conversation that is gone or put away doesn't hold the others", async () => {
  t3.add("trip");
  const pause = boot({
    withAccess: async (_slug, thread, send) => {
      if (!t3.world.threads.has(thread)) throw new Error("no such thread");
      return send();
    },
  });
  t3.add("old");
  await pause.pause("atlas", forever);
  await fromPage(pause, message("m1"));
  await fromPage(pause, message("m2", "two", "old"));
  await fromPage(pause, message("m3", "three", "trip"));
  t3.world.threads.delete("main");
  t3.world.threads.get("old")!.archivedAt = "2026-12-24T00:00:00Z";
  await pause.resume("atlas");
  await pause.pump("atlas");
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m3"]);
  assert.deepEqual(
    (await pause.view("atlas"))!.kept.map(({ id, state }) => [id, state]),
    [
      ["m1", "failed"],
      ["m2", "failed"],
    ],
  );
});

test("whose words they are can't be told: they are neither kept nor shown, until it can", async () => {
  let rooms = false;
  const pause = boot({
    roomTurn: async () => {
      if (!rooms) throw new Error("the rooms can't be read");
      return null;
    },
  });
  await pause.pause("atlas", forever);
  now += 1_000;
  const run = t3.start("main", { id: "x", text: "secret words" });
  await pause.settle("atlas");
  assert.equal(run.status, "interrupted");
  const all = async () =>
    JSON.stringify(await pause.views()) + (await readFile(path.join(dir, "bot-pauses.json"), "utf8"));
  assert.doesNotMatch(await all(), /secret/u);
  assert.equal((await pause.view("atlas"))!.kept[0]!.kind, "private");
  await pause.resume("atlas");
  await assert.rejects(pause.answer("atlas", "x:again"), { status: 409 });
  assert.deepEqual(t3.world.sent, []);
  rooms = true;
  await pause.tick();
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["x:again"], "it was the owner's own, and goes");
});

test("a room's turn is found by its message, a helper's is its room's, and one that isn't there is no answer", async () => {
  const room = {
    id: "dm_1",
    name: "Ana's",
    privateChat: {},
    members: [{ slug: "atlas", threadId: "t-room" }],
    formerMembers: [],
    turns: [{ id: "turn", text: "secret", runs: [{ slug: "atlas", messageId: "m" }] }],
  };
  const { roomTurn } = createPauseOwner({
    ...({} as Parameters<typeof createPauseOwner>[0]),
    rooms: async () => [room],
  });
  assert.equal(await roomTurn({ id: "main" }, "m"), null);
  const found = await roomTurn({ id: "t-room" }, "m");
  assert.ok(found && found !== "helper" && found.private && found.turnId === "turn");
  assert.equal(await roomTurn({ id: "h", lineage: { parentThreadId: "t-room" } }, "x"), "helper");
  await assert.rejects(roomTurn({ id: "t-room" }, "another"));
});

test("a room's message taken back from T3 tells its turn that it waits", async () => {
  const held: string[] = [];
  const pause = boot({
    roomTurn: async (thread) =>
      thread.id === "room" ? { id: "home", name: "home", turnId: "turn", text: "wifi?" } : null,
    heldInRoom: async (room, turn, slug) => void held.push([room, turn, slug].join()),
  });
  t3.add("room");
  t3.start("room", { id: "first" });
  now += 10;
  await t3.dispatch(null, { ...message("second", "wifi?", "room"), createdBy: "agent" });
  now += 10;
  await pause.pause("atlas", forever);
  assert.deepEqual(held, ["home,turn,atlas"]);
  assert.equal((await pause.view("atlas"))!.kept[0]!.kind, "room");
});

test("what a routine missed is counted only up to its own end", async () => {
  const daily = { enabled: true, nextRunAt: "2026-12-24T19:00:00Z" };
  const clock = { type: "fixed_time", timeOfDay: "16:00" };
  t3.world.tasks.push(
    { id: "day", title: "By day", ...daily, schedule: clock },
    { id: "times", title: "By times", ...daily, schedule: clock },
    { id: "hours", title: "Hours", ...daily, schedule: { type: "interval", everyMs: 3_600_000 } },
    { id: "over", title: "Over", ...daily, schedule: clock },
    { id: "open", title: "Open", ...daily, schedule: clock },
  );
  const lasts: Record<string, { until: number; left: number }> = {
    day: { until: Date.parse("2026-12-26T02:59:59Z"), left: Infinity },
    times: { until: Infinity, left: 1 },
    hours: { until: Infinity, left: 5 },
    over: { until: START, left: Infinity },
  };
  const pause = boot({ endOf: async (id) => lasts[id] ?? null });
  await pause.pause("atlas", forever);
  now = Date.parse("2026-12-30T11:00:00Z");
  await pause.resume("atlas");
  assert.deepEqual(
    (await pause.view("atlas"))!.missed.map(({ taskId, count, at }) => [taskId, count, at.slice(0, 13)]),
    [
      ["day", 2, "2026-12-25T19"],
      ["times", 1, "2026-12-24T19"],
      ["hours", 5, "2026-12-24T23"],
      ["open", 6, "2026-12-29T19"],
    ],
  );
});

test("written as the bot is back, with something said before still to go out: it is kept, seen, and goes after it", async () => {
  let owed = true;
  const pause = boot({
    owing: (threadId) => owed && (threadId === undefined || threadId === "main"),
    before: async () => {
      if (owed) throw Object.assign(new Error("not yet"), { status: 423 });
    },
  });
  await pause.load();
  assert.equal(pause.quiet(), false, "the page's frames are looked at");
  assert.deepEqual(await fromPage(pause, message("m1")), {
    pass: false,
    answer: { kind: "Success", error: undefined },
  });
  assert.deepEqual(
    (await pause.view("atlas"))?.kept.map(({ id, state }) => [id, state]),
    [["m1", "going"]],
  );
  assert.equal((await fromPage(pause, message("o1", "o1", "other"))).pass, true, "another chat's goes on");
  assert.deepEqual(t3.world.sent, []);
  owed = false;
  now += 6_000;
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1"]);
  t3.world.threads.get("main")!.runs[0]!.status = "completed";
  now += 11_000;
  await pause.tick();
  await pause.pump("atlas");
  assert.equal(await pause.view("atlas"), null, "and nothing is left behind");
});

test("a kept message waits while something said before it in its conversation goes first", async () => {
  let first = true;
  const pause = boot({
    before: async () => {
      if (first) throw Object.assign(new Error("not yet"), { status: 423 });
    },
  });
  await pause.pause("atlas", forever);
  await pause.keepFromPage(null, message("m1", "Hi"));
  await pause.resume("atlas");
  for (let times = 0; times < 5; times++) {
    now += 6_000;
    await pause.pump("atlas");
  }
  assert.deepEqual(t3.world.sent, []);
  assert.equal((await pause.view("atlas"))?.kept[0]?.state, "going", "it isn't given up");
  first = false;
  now += 6_000;
  await pause.pump("atlas");
  assert.deepEqual(t3.world.sent, ["m1"]);
});

test("a routine that ended during the pause isn't switched on, nor asked about for ever", async () => {
  t3.world.tasks.push({ id: "daily", title: "Daily", enabled: true, schedule: null });
  const pause = boot({ mayResume: async () => "never" });
  await pause.pause("atlas", forever);
  await pause.resume("atlas");
  await pause.settle("atlas");
  assert.deepEqual(t3.world.enables, []);
  assert.equal(await pause.view("atlas"), null);
});

/** Between the reading of the conversation and the next message being taken out, the answer ends and T3 begins that message. */
const endsJustThen = () => ({
  dispatch: async (env: string | null, command: any) => {
    const [first, second] = t3.world.threads.get("main")!.runs;
    if (command.type === "queued-run.cancel" && first?.status === "running" && second) {
      first.status = "completed";
      second.status = "running";
    }
    return t3.dispatch(env, command);
  },
});
test("the answer ends just as the pause takes the next message out: that one is stopped, kept and answered later", async () => {
  for (const running of ["stop", "finish"] as const) {
    t3 = fakeT3(() => now);
    t3.add("main");
    await rm(path.join(dir, "bot-pauses.json"), { force: true });
    await rm(path.join(dir, "bot-pauses.json.last"), { force: true });
    const pause = boot(endsJustThen());
    const work = async () => {
      t3.start("main", { id: "first" });
      now += 10;
      await t3.dispatch(null, message("second"));
      now += 10;
    };
    if (running === "stop") await work();
    await pause.pause("atlas", { until: null, running });
    if (running === "finish") {
      now += 10; // both came after the pause, by another door
      await work();
      await pause.settle("atlas");
    }
    const { kept } = (await pause.view("atlas"))!;
    assert.deepEqual(
      kept.map(({ text }) => text),
      ["second"],
      running,
    );
    await pause.resume("atlas");
    await pause.pump("atlas");
    assert.deepEqual(runsOf("main").at(-1), ["second:again", "running"], running);
  }
});

test("back right after pausing: nothing more is taken or stopped, and what was taken goes by itself", async () => {
  t3.start("main", { id: "first" });
  for (const id of ["a", "b", "c"]) await t3.dispatch(null, message(id));
  now += 10;
  let back: Promise<unknown> | null = null;
  const pause = boot({
    dispatch: async (env, command: any) => {
      const found = await t3.dispatch(env, command);
      if (command.type === "queued-run.cancel") back ??= pause.resume("atlas");
      return found;
    },
  });
  await pause.pause("atlas", { until: null, running: "stop" });
  await back;
  await pause.pump("atlas");
  assert.deepEqual(runsOf("main").slice(0, 3), [
    ["first", "running"],
    ["b", "queued"],
    ["c", "queued"],
  ]);
  for (let n = 0; n < 4; n += 1) {
    const { runs } = t3.world.threads.get("main")!;
    runs.find(({ status }) => status === "running")!.status = "completed";
    const next = runs.find(({ status }) => status === "queued");
    if (next) next.status = "running";
    await pause.pump("atlas");
    if (runs.every(({ status }) => status === "completed")) break;
  }
  assert.deepEqual(
    runsOf("main")
      .map(([id]) => id)
      .toSorted(),
    ["a", "b", "c", "first"],
  );
  assert.deepEqual((await pause.view("atlas"))?.kept ?? [], []);
});

test("nothing is stopped for a pause the disk doesn't have yet", async () => {
  t3.start("main", { id: "first" });
  now += 10;
  const pause = boot();
  await pause.load();
  const settled: string[][][] = [];
  const paused = pause.pause("atlas", { until: null, running: "stop" });
  await Promise.resolve();
  await pause.settle("atlas").then(async () => {
    const there = await readFile(path.join(dir, "bot-pauses.json"), "utf8").catch(() => null);
    if (!there) settled.push(runsOf("main") as string[][]);
  });
  await paused;
  assert.ok(settled.every(([run]) => run![1] === "running"));
  assert.deepEqual(runsOf("main"), [["first", "interrupted"]]);
});

test("a message nobody can say was answered is shown again, also after 'Leave it'", async () => {
  t3.start("main", { id: "first" });
  await t3.dispatch(null, message("second"));
  now += 10;
  let lost = true;
  const pause = boot({
    dispatch: async (env, command: any) => {
      const found = await t3.dispatch(env, command);
      if (command.type === "queued-run.cancel" && lost) throw timeout();
      return found;
    },
  });
  await pause.pause("atlas", forever);
  t3.world.away = true;
  await pause.resume("atlas");
  await pause.leave("atlas");
  t3.world.away = lost = false;
  now += 60_000;
  await pause.tick();
  await pause.pump("atlas");
  assert.deepEqual(
    (await pause.view("atlas"))!.kept.map(({ id, state }) => [id, state]),
    [["second", "waiting"]],
  );
});

test("a routine missing from the bot's list for a moment is switched on all the same", async () => {
  t3.world.tasks.push({ id: "daily", enabled: true, schedule: null }, { id: "weekly", enabled: true, schedule: null });
  let odd = false;
  const pause = boot({
    tasks: async () => t3.world.tasks.filter(({ id }) => !odd || id !== "daily").map((task) => ({ ...task })),
  });
  await pause.pause("atlas", forever);
  odd = true; // whose it is can't be told
  await pause.resume("atlas");
  assert.deepEqual(t3.world.enables.toSorted(), ["daily", "weekly"]);
});

test("Kinbot's own notices never take a person's place among what waits", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  const notices = Array.from({ length: 600 }, (_, n) => pause.keepCommand("atlas", null, null, message(`notice-${n}`)));
  const refusals = (await Promise.allSettled(notices)).filter(({ status }) => status === "rejected");
  assert.ok(refusals.length > 0, "they have a limit of their own");
  await pause.keepCommand("atlas", "telegram", null, message("mine"));
  assert.ok((await pause.view("atlas"))!.kept.some(({ id }) => id === "mine"));
});

test("a stop between putting a damaged file aside and writing the new one: the copy is used", async () => {
  await boot().pause("atlas", forever);
  await rm(path.join(dir, "bot-pauses.json"));
  const again = boot();
  assert.ok(await again.paused("atlas"));
  assert.match(await readFile(path.join(dir, "bot-pauses.json"), "utf8"), /"atlas"/u);
});

test("a room's message in the queue of its member's conversation comes out of that conversation", async () => {
  t3.start("main", { id: "first" });
  await t3.dispatch(null, message("asked"));
  now += 10;
  const held: string[] = [];
  const pause = boot({
    roomTurn: async (_thread, id) => (id === "asked" ? { id: "sala", name: "Sala", turnId: "t1", text: "Oi" } : null),
    heldInRoom: async (_room, turn) => void held.push(turn),
  });
  const view = (await pause.pause("atlas", forever))!;
  assert.equal(view.trouble, null);
  assert.deepEqual(runsOf("main"), [["first", "running"]]);
  assert.deepEqual([view.kept.map(({ kind }) => kind), held], [["room"], ["t1"]]);
});

test("the page never heard that its message was kept: sent again it is the same one, waiting, failed or gone out", async () => {
  const first = boot();
  await first.pause("atlas", forever);
  await fromPage(first, message("m1"));
  t3.world.threads.get("main")!.archivedAt = "2026-12-24";
  await first.resume("atlas");
  await first.pump("atlas");
  assert.equal((await first.view("atlas"))!.kept[0]!.state, "failed");
  delete t3.world.threads.get("main")!.archivedAt;
  assert.deepEqual(await fromPage(first, message("m1")), {
    pass: false,
    answer: { kind: "Success", error: undefined },
  });
  await first.answer("atlas", "m1");
  await first.pump("atlas");
  assert.deepEqual(runsOf("main"), [["m1", "running"]]);
  const again = boot();
  await again.load();
  assert.equal((await fromPage(again, message("m1"))).pass, false, "also after it went, under another command id");
  assert.equal((await fromPage(again, message("m2"))).pass, true);
});

test("stop now, and a message is read just as it leaves the queue: nobody answered it, so it is kept", async () => {
  for (const status of ["preparing", "starting"]) {
    t3 = fakeT3(() => now);
    t3.add("main");
    for (const end of ["", ".last"]) await rm(path.join(dir, `bot-pauses.json${end}`), { force: true });
    // As T3 shows it for some 20 ms: under way, with no `startedAt`, and asked for before the pause.
    const run = t3.start("main", { id: "second", text: "second" }, status);
    now += 10;
    const pause = boot({
      dispatch: async (env, command: any) => {
        if (command.type === "thread.stop") run.status = "interrupted";
        return t3.dispatch(env, command);
      },
    });
    const { kept } = (await pause.pause("atlas", { until: null, running: "stop" }))!;
    assert.deepEqual(
      kept.map(({ text }) => text),
      ["second"],
      status,
    );
  }
});

test("what a stop cut or left held is read later, when it can't be read at once or the stop's answer is lost", async () => {
  for (const how of ["cut", "held"] as const) {
    t3 = fakeT3(() => now);
    t3.add("main");
    for (const end of ["", ".last"]) await rm(path.join(dir, `bot-pauses.json${end}`), { force: true });
    const first = t3.start("main", { id: "first" });
    now += 10;
    let blind = false;
    const real = async (_env: string | null, id: string) => {
      if (blind) throw new Error("socket not open");
      const { runs, messages } = t3.world.threads.get(id)!;
      return structuredClone({ thread: { id }, runs, messages });
    };
    const pause = boot({
      projection: real,
      dispatch: async (env, command: any) => {
        if (command.type !== "thread.stop") return t3.dispatch(env, command);
        // Between the last reading and the stop: the first ends and another begins, or another comes in line.
        if (how === "cut") first.status = "completed";
        const second = t3.start("main", { id: "second", text: "second" }, how === "cut" ? "running" : "queued");
        await t3.dispatch(env, command);
        if (how === "held") Object.assign(second, { queueHeld: true });
        blind = true;
        throw timeout();
      },
    });
    const view = (await pause.pause("atlas", { until: null, running: "stop" }))!;
    assert.equal(view.trouble!.work, 1, "it is said that something couldn't be read");
    blind = false;
    await pause.resume("atlas"); // also when the bot is back by then
    await pause.pump("atlas");
    assert.deepEqual(runsOf("main").at(-1), [how === "cut" ? "second:again" : "second", "running"], how);
  }
});

test("a stop takes a moment to show: what it cut in the place of another is seen all the same", async () => {
  const first = t3.start("main", { id: "first" });
  now += 10;
  let reads = 0;
  let second: { status: string } | null = null;
  const pause = boot({
    projection: async (_env, id) => {
      if (second && ++reads === 3) second.status = "interrupted";
      const { runs, messages } = t3.world.threads.get(id)!;
      return structuredClone({ thread: { id }, runs, messages });
    },
    dispatch: async (env, command: any) => {
      if (command.type !== "thread.stop") return t3.dispatch(env, command);
      first.status = "completed";
      second = t3.start("main", { id: "second", text: "second" });
      return { sequence: 1 };
    },
  });
  const { kept, trouble } = (await pause.pause("atlas", { until: null, running: "stop" }))!;
  assert.deepEqual([kept.map(({ text }) => text), trouble], [["second"], null]);
});

test("one bot's notices take no place of another's", async () => {
  const pause = boot();
  await pause.pause("atlas", forever);
  await pause.pause("bia", forever);
  const notices = Array.from({ length: 250 }, (_, n) => pause.keepCommand("atlas", null, null, message(`notice-${n}`)));
  assert.ok((await Promise.allSettled(notices)).some(({ status }) => status === "rejected"));
  await pause.keepCommand("bia", null, null, message("hers", "hers", "other"));
  assert.equal((await pause.view("bia"))!.kept.length, 1);
});
