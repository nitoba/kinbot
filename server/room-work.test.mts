// What T3 and Claude do here was measured on the installed ones (T3 0.1.17, Claude Code 2.1.346) before it was written down: a command
// left in the background is on the conversation's list; its end begins a run whose only opening is a notification; one that ends while the
// bot answers is told to nobody but the bot; `thread.stop` ends every command of the conversation and wakes nobody.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { MAX_RETURNS, workOf } from "../shared/long-work.mts";
import { createMasker } from "./secret-mask.mts";
import { unquiet } from "../shared/prompt-words.mts";
import { realT3 } from "../scripts/t3-methods.mts";
import type { MessageAuthor } from "./room-author.mts";
import { createRoomEngine, type EngineDeps } from "./room-turn.mts";
import { createRoomWork, createRoomWorkRoutes, endGroup, lastLines, outputFile } from "./room-work.mts";
import { createRooms, type RoomTurn } from "./rooms.mts";
import { testDir } from "./testdirs.mts";

const NAMES = ["alpha", "beta", "gama"];
const bots = new Map(
  NAMES.map((slug) => [
    slug,
    { slug, name: slug[0]!.toUpperCase() + slug.slice(1), projectId: slug, mainThreadId: null },
  ]),
);
const ANA: MessageAuthor = { personId: "p-ana", name: "Ana", serverOwner: false, role: "member" };
const until = async (what: string, look: () => unknown, ms = 3_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 3)))
    if (await look()) return;
  throw new Error(`never happened: ${what}`);
};

type Any = any;
const now = () => new Date().toISOString();
const said = (id: string, file: string) =>
  `Command running in background with ID: ${id}. Output is being written to: ${file}. You will be notified when it completes.`;
function fakeT3() {
  const threads = new Map<string, { runs: Any[]; items: Any[]; tasks: Any[] }>();
  const sent: Any[] = [];
  const of = (id: string) => {
    if (!threads.has(id)) threads.set(id, { runs: [], items: [], tasks: [] });
    return threads.get(id)!;
  };
  let made = 0;
  const reads: string[] = [];
  const begin = (id: string, messageId: string, more: object = {}) => {
    const { runs } = of(id);
    const run = { id: `run-${++made}`, ordinal: runs.length + 1, status: "running", userMessageId: messageId, ...more };
    runs.push({ ...run, requestedAt: now(), startedAt: now() });
    return run.id;
  };
  const say = (id: string, text: string) => {
    const { runs, items } = of(id);
    const run = runs.findLast((one) => one.status === "running");
    Object.assign(run, { status: "completed", completedAt: now() });
    items.push({
      id: `item-${++made}`,
      runId: run.id,
      type: "assistant_message",
      status: "completed",
      text,
      completedAt: now(),
    });
  };
  return {
    of,
    sent,
    asked: (id: string) => sent.filter((one) => one.type === "message.dispatch" && one.threadId === id),
    stops: () => sent.filter((one) => one.type === "thread.stop").map((one) => one.threadId),
    say,
    reads,
    /** T3 is started again: it cuts what was going, and goes on by itself a moment after it is back. */
    cuts(id: string) {
      Object.assign(of(id).runs.at(-1), { status: "cancelled", completedAt: now() });
    },
    goesOn(id: string) {
      const source = of(id).runs.at(-1).id;
      begin(id, `message:restart-continuation:${source}`, { restartContinuationOfRunId: source });
    },
    /** The bot leaves a command running in the answer it is giving. */
    leaves(id: string, taskId: string, description: string, output?: string) {
      const { runs, items, tasks } = of(id);
      const runId = runs.findLast((one) => one.status === "running").id;
      const itemId = `call-${taskId}`;
      items.push({
        id: itemId,
        runId,
        type: "command_execution",
        status: "completed",
        startedAt: now(),
        output: said(taskId, output ?? `/tmp/x/tasks/${taskId}.output`),
      });
      tasks.push({ taskId, kind: "command", description, itemId, runId });
    },
    /** It ends, and Claude calls the bot again. */
    ends(id: string, taskId: string, outcome = "completed", description?: string) {
      const thread = of(id);
      const task = description ? { description } : thread.tasks.find((one) => one.taskId === taskId);
      thread.tasks = thread.tasks.filter((one) => one !== task);
      const runId = begin(id, `wake-${taskId}`);
      const words = { completed: "finished", failed: "failed", cancelled: "was stopped" }[outcome];
      const notice = { type: "notification", status: "completed", source: { kind: "background_command" }, outcome };
      thread.items.push({
        ...notice,
        id: `notice-${++made}`,
        runId,
        startedAt: now(),
        summary: `Command "${task.description}" ${words}`,
      });
    },
    rpc: realT3({
      async dispatch(command: Any) {
        sent.push(command);
        if (command.type === "message.dispatch") begin(command.threadId, command.messageId);
        if (command.type === "thread.stop") {
          const thread = of(command.threadId);
          thread.tasks = [];
          const run = thread.runs.findLast((one) => one.status === "running");
          if (run) run.status = "interrupted";
          const stop = { type: "run_interrupt_request", runId: thread.runs.at(-1)?.id, startedAt: now() };
          thread.items.push({ id: `stop-${++made}`, ...stop });
        }
        return {};
      },
      async call(tag: string, { threadId, itemId }: Any) {
        const { runs, items, tasks } = of(threadId);
        if (tag === "orchestration.getTurnItem") return { item: items.find((one) => one.id === itemId) };
        assert.equal(tag, "orchestration.getThreadProjection");
        reads.push(threadId);
        return structuredClone({
          thread: {},
          runs,
          turnItems: items,
          providerThreads: [{ pendingBackgroundTasks: tasks }],
        });
      },
    }),
  };
}

async function setup(t: TestContext, over: Partial<EngineDeps> = {}, settings: object = {}) {
  const dir = testDir("room-work-");
  const t3 = fakeT3();
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const made = await rooms.create({
    name: "videos",
    members: NAMES.map((slug) => ({ slug, name: slug })),
    settings: { mode: "roundtable", ...settings },
  });
  for (const slug of NAMES)
    await rooms.setMember(made.id, slug, {
      threadId: `t-${slug}`,
      status: "ready",
      model: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
    });
  const pushes: Any[] = [];
  const ended: string[] = [];
  let clock = 0;
  /** A gateway on the same files and the same T3; the one before it is gone. */
  let alive = {};
  t.after(() => void (alive = {})); // or an answer a test left waiting is asked for until its limit, and the file never ends
  const gateway = () => {
    const mine = (alive = {});
    const rpc = {
      call: async (tag: string, payload: object) =>
        mine === alive ? t3.rpc.call(tag, payload) : new Promise<never>(() => {}),
      dispatch: async (command: object) => (mine === alive ? t3.rpc.dispatch(command) : new Promise<never>(() => {})),
    };
    const store = createRooms({ file: path.join(dir, "rooms.json") });
    const engine = createRoomEngine({
      rooms: store,
      rpc,
      bots: async () => bots,
      defaults: async () => ({}),
      notify: (push) => void pushes.push(push),
      pollMs: 2,
      guestBlockers: async () => [],
      spoke: (threadId) => void work.look(threadId),
      stopWork: (room) => work.stopAll(room),
      ...over,
    });
    const work: ReturnType<typeof createRoomWork> = createRoomWork({
      rooms: store,
      rpc,
      engine,
      here: async () => true,
      mask: (text) => text.replaceAll("s3cret", "•••"),
      end: async (file) => (ended.push(path.basename(file)), !file.includes("hidden")),
      later: (look) => void setTimeout(look, 5),
      now: () => Date.now() + clock,
    });
    return { rooms: store, engine, work };
  };
  const s = {
    t3,
    dir,
    id: made.id,
    pushes,
    ended,
    ...gateway(),
    restart: async () => {
      Object.assign(s, gateway());
      await s.engine.recover();
      s.work.noticeShell({ snapshot: { threads: [] } });
    },
    later: (ms: number) => (clock += ms),
    turns: async (): Promise<RoomTurn[]> => (await s.rooms.get(made.id))!.turns,
    works: async () => workOf(await s.turns()),
    over: (count: number) =>
      until(`${count} turns are over`, async () => {
        const turns = await s.turns();
        const settled = turns.length === count && turns.every((turn) => !["queued", "running"].includes(turn.status));
        return settled && !s.engine.isBusy(made.id);
      }),
    asked: (slug: string, count: number) =>
      until(`${slug} is asked ${count} times`, () => t3.asked(`t-${slug}`).length === count),
    /** Alpha is asked, and answers with a command left running. */
    async leaves(
      taskId = "b1",
      what = "Render the whole video",
      more: { author?: MessageAuthor; fromKey?: string } = {},
    ) {
      const before = t3.asked("t-alpha").length;
      await s.engine.send(made.id, { text: "@Alpha go", ...more });
      await s.asked("alpha", before + 1);
      t3.leaves("t-alpha", taskId, what);
      t3.say("t-alpha", "It is running.");
      await until("it is written down", async () => (await s.works()).some((one) => one.id === taskId));
    },
  };
  return s;
}

test("a bot leaves a command running, the room goes on, and its end brings the bot back in the same topic, with a teammate", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  const [left] = await s.works();
  assert.deepEqual([left!.slug, left!.what, left!.end], ["alpha", "Render the whole video", undefined]);
  assert.match(s.t3.asked("t-alpha")[0].text, /run_in_background.*timeout of up to 7200000/u);

  // Meanwhile the topic isn't stuck, and nor is the bot.
  await s.engine.send(s.id, { text: "@Beta are you there?" });
  await s.asked("beta", 1);
  s.t3.say("t-beta", "Yes.");
  await s.engine.send(s.id, { text: "@Alpha how is it going?" });
  await s.asked("alpha", 2);
  s.t3.say("t-alpha", "Half way.");
  await s.over(3);
  assert.equal((await s.works())[0]!.end, undefined);

  s.pushes.length = 0;
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  s.t3.say("t-alpha", "It is ready. @Beta check it");
  await s.asked("beta", 2);
  const asked = unquiet(s.t3.asked("t-beta")[1].text);
  assert.match(asked, /Alpha: It is ready\. @Beta check it[\s\S]*Nobody wrote a new message: Alpha came back/u);
  assert.doesNotMatch(asked, /stopped half way/u);
  s.t3.say("t-beta", "Looks good.");
  await s.over(4);
  const back = (await s.turns())[3]!;
  assert.deepEqual(
    [back.text, back.woke!.work, back.runs.map(({ slug, status }) => [slug, status])],
    [
      "",
      "b1",
      [
        ["alpha", "replied"],
        ["beta", "replied"],
      ],
    ],
  );
  assert.equal(s.t3.asked("t-alpha").length, 2, "nobody asked it again");
  await until("the person is told", () => s.pushes.length > 0);
  assert.deepEqual(
    s.pushes.map(({ kind, speaker }) => [kind, speaker]),
    [["finished", "beta"]],
  );
  assert.equal((await s.works())[0]!.end, "done");
});

test("coming back while the room answers another message: it is seen at once, and its teammate waits for the room", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  await s.engine.send(s.id, { text: "@Gama take your time" });
  await s.asked("gama", 1);
  s.t3.ends("t-alpha", "b1", "failed");
  await s.work.look("t-alpha");
  s.t3.say("t-alpha", "It failed. @Beta look");
  await until("its answer is in", async () => (await s.turns())[2]?.runs[0]?.status === "replied");
  assert.equal(s.t3.asked("t-beta").length, 0);
  s.t3.say("t-gama", "Done.");
  await s.asked("beta", 1);
  s.t3.say("t-beta", "Looking.");
  await s.over(3);
  assert.equal((await s.works())[0]!.end, "failed");
});

test("Stop ends a bot that came back, and one that waits for the room too", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  await s.engine.send(s.id, { text: "@Gama take your time" });
  await s.asked("gama", 1);
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  s.t3.say("t-alpha", "@Beta look");
  await until("its answer is in", async () => (await s.turns())[2]?.runs[0]?.status === "replied");
  assert.equal(await s.engine.stop(s.id), true);
  await s.over(3);
  assert.deepEqual(
    [(await s.turns())[2]!.status, s.t3.asked("t-beta").length, s.engine.isBusy(s.id)],
    ["stopped", 0, false],
  );
  await s.engine.send(s.id, { text: "@Beta hi" });
  await s.asked("beta", 1);
});

test("how it ended is only said when it is known", async (t) => {
  const s = await setup(t);
  await s.leaves("b1", "One");
  await s.over(1);
  // It ends while the bot answers: T3 only takes it off the list.
  await s.engine.send(s.id, { text: "@Alpha something else" });
  await s.asked("alpha", 2);
  s.t3.of("t-alpha").tasks.length = 0;
  s.t3.say("t-alpha", "Both done.");
  await s.over(2);
  await s.work.look("t-alpha");
  assert.equal((await s.works())[0]!.end, undefined, "the answer it begins may still be on its way");
  s.later(16_000);
  await until("it is over", async () => (await s.works())[0]!.end === "ended");
  assert.equal((await s.turns()).length, 2);

  // T3 was switched off: nothing begins.
  await s.leaves("b2", "Two");
  await s.over(3);
  s.t3.of("t-alpha").tasks.length = 0;
  await s.work.look("t-alpha");
  s.later(16_000);
  await until("it is lost", async () => (await s.works())[1]!.end === "lost");

  await s.leaves("b3", "Three");
  await s.over(4);
  s.t3.ends("t-alpha", "b3", "cancelled");
  await s.work.look("t-alpha");
  assert.equal((await s.works())[2]!.end, "stopped");
});

test("a gateway that was off takes up what ended meanwhile, and a bot that had just come back", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  await s.restart();
  s.t3.ends("t-alpha", "b1");
  s.work.noticeShell({ thread: { id: "t-alpha", pendingBackgroundTasks: [] } });
  await until("it is back", async () => (await s.turns()).length === 2);
  // And stops again before the answer is out: T3 goes on with it.
  await s.restart();
  s.t3.say("t-alpha", "Ready.");
  await until("it is taken up", async () => (await s.turns())[1]?.status === "done");
  const [, back] = await s.turns();
  assert.deepEqual([back!.status, back!.cut, back!.runs[0]!.status], ["done", undefined, "replied"]);
  assert.equal(s.t3.asked("t-alpha").length, 1);
});

test("a gateway that stops between the return and the end of its command says both when it is back", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  const { setWork } = s.rooms;
  s.rooms.setWork = () => new Promise<never>(() => {}); // stopped here
  s.t3.ends("t-alpha", "b1");
  void s.work.look("t-alpha");
  await until("it is back", async () => (await s.turns()).length === 2);
  s.rooms.setWork = setWork;
  await s.restart();
  s.t3.say("t-alpha", "Ready.");
  await until("it is taken up", async () => (await s.turns())[1]?.status === "done");
  await until("the end is said", async () => (await s.works())[0]!.end === "done");
  assert.equal((await s.turns()).length, 2);
});

test("Kinbot wasn't there when it began nor when it ended: an old one isn't taken up", async (t) => {
  const s = await setup(t);
  await s.engine.send(s.id, { text: "@Alpha hi" });
  await s.asked("alpha", 1);
  s.t3.say("t-alpha", "Hi.");
  await s.over(1);
  s.t3.of("t-alpha").tasks.push({ taskId: "old", description: "Old" });
  s.t3.ends("t-alpha", "old");
  s.t3.say("t-alpha", "Old news.");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await s.restart();
  await s.work.look("t-alpha");
  assert.equal((await s.turns()).length, 1);
});

test("a paused bot, or one whose person is past a limit, doesn't come back: its run is stopped, and stays that person's", async (t) => {
  let limit = false;
  let paused = false;
  const s = await setup(t, {
    paused: async () => paused,
    spend: {
      check: async () => (limit ? { ok: false, reason: "person-day", resetsAt: "" } : { ok: true }),
      orgOf: () => "org",
    },
  } as Partial<EngineDeps>);
  await s.leaves("b1", "One", { author: ANA });
  await s.over(1);
  limit = true;
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  await s.over(2);
  const [, held] = await s.turns();
  assert.deepEqual(held!.skipped, [{ slug: "alpha", reasons: ["person-day"] }]);
  assert.equal(held!.author!.personId, "p-ana");
  assert.ok(held!.runs[0]!.runId, "what it spent till it was stopped is hers");
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);

  limit = false;
  await s.leaves("b2", "Two");
  await s.over(3);
  paused = true;
  s.t3.ends("t-alpha", "b2");
  await s.work.look("t-alpha");
  await s.over(4);
  assert.deepEqual((await s.turns())[3]!.skipped, [{ slug: "alpha", reasons: ["paused"] }]);
  assert.equal(s.t3.stops().length, 2);
  // Back again, it is told, and answers in the same place.
  paused = false;
  await s.engine.answerLate(s.id, (await s.turns())[3]!.id, "alpha");
  await until("it is told", () => /had left running here ended meanwhile/u.test(s.t3.asked("t-alpha").at(-1).text));
  s.t3.say("t-alpha", "Seen.");
  await s.over(4);
});

test("Stop on one command: the conversation when it is all there is, else only its own processes", async (t) => {
  const s = await setup(t);
  await s.leaves("b1", "One");
  await s.over(1);
  await s.work.stop(s.id, "b1");
  await until("it is stopped", async () => (await s.works())[0]!.end === "stopped");
  assert.deepEqual([s.t3.stops(), s.ended], [["t-alpha"], []]);
  assert.equal((await s.turns()).length, 1, "the bot isn't called back");

  await s.leaves("b2", "Two");
  await s.leaves("b3", "Three");
  await s.over(3);
  await s.work.stop(s.id, "b2");
  assert.deepEqual([s.t3.stops().length, s.ended], [1, ["b2.output"]]);
  // Killed, Claude tells the bot that it failed; the card says who ended it.
  s.t3.ends("t-alpha", "b2", "failed");
  await s.work.look("t-alpha");
  assert.deepEqual(
    (await s.works()).map(({ id, end }) => [id, end]),
    [
      ["b1", "stopped"],
      ["b2", "stopped"],
      ["b3", undefined],
    ],
  );
  s.t3.say("t-alpha", "Two was stopped.");
  await s.over(4);

  await s.engine.send(s.id, { text: "@Alpha more" });
  await s.asked("alpha", 4);
  s.t3.leaves("t-alpha", "b4", "Four", "/hidden/tasks/b4.output");
  s.t3.say("t-alpha", "Four runs.");
  await until("it is written down", async () => (await s.works()).length === 4);
  await assert.rejects(s.work.stop(s.id, "b4"), { status: 409 });
  assert.equal((await s.works())[3]!.stopping, undefined);
  await assert.rejects(s.work.stop(s.id, "none"), { status: 404 });
});

test("the last lines: Claude's own file for that command and no other, as a terminal shows them, with secrets hidden", async (t) => {
  const file = path.resolve("/tmp/a b/tasks/b1.output"); // on Windows, with its drive
  assert.equal(outputFile(said("b1", file), "b1"), file);
  for (const [text, id] of [
    [said("b1", "/tmp/tasks/b1.output"), "b2"],
    [said("b1", "/home/x/.ssh/id_rsa"), "b1"],
    [`echo\n${said("b1", "/tmp/tasks/b1.output")}`, "b1"],
    [undefined, "b1"],
  ] as const)
    assert.equal(outputFile(text, id), null);
  assert.deepEqual(lastLines("\u001b[32mok\u001b[0m\nframe 1\rframe 2\rframe 3\n\n", true), {
    text: "ok\nframe 3",
    cut: false,
  });
  assert.deepEqual(lastLines("alf a line\nwhole", false), { text: "whole", cut: true });

  const s = await setup(t);
  const tasks = path.join(s.dir, "tasks");
  mkdirSync(tasks);
  await s.engine.send(s.id, { text: "@Alpha go" });
  await s.asked("alpha", 1);
  s.t3.leaves("t-alpha", "b1", "Uses s3cret", path.join(tasks, "b1.output"));
  s.t3.leaves("t-alpha", "b2", "Link", path.join(tasks, "b2.output"));
  s.t3.say("t-alpha", "Running.");
  await until("both are written down", async () => (await s.works()).length === 2);
  assert.equal((await s.works())[0]!.what, "Uses •••");
  assert.deepEqual(await s.work.output(s.id, "b1"), { text: null, cut: false }, "not there");
  writeFileSync(path.join(tasks, "b1.output"), "token s3cret\n");
  assert.deepEqual(await s.work.output(s.id, "b1"), { text: "token •••", cut: false });
  symlinkSync(path.join(tasks, "b1.output"), path.join(tasks, "b2.output"));
  assert.deepEqual(await s.work.output(s.id, "b2"), { text: null, cut: false });
});

test("the routes: reading, stopping and going on, never from another page", async () => {
  const calls: unknown[] = [];
  let status = 0;
  const routes = createRoomWorkRoutes({
    work: {
      output: async (...of) => (calls.push(["output", ...of]), { text: "x", cut: false }),
      stop: async (...of) => void calls.push(["stop", ...of]),
    },
    engine: { resume: async (...of) => void calls.push(["resume", ...of]) },
    send: (_res, code) => void (status = code),
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin === "ours",
  });
  const ask = async (method: string, at: string, origin = "ours") => {
    const known = await routes.handle({ method, headers: { origin } } as never, {} as never, new URL(at, "http://x"));
    return known ? status : null;
  };
  assert.equal(await ask("GET", "/api/rooms/r1/work/b1"), 200);
  assert.equal(await ask("POST", "/api/rooms/r1/work/b1/stop"), 200);
  assert.equal(await ask("POST", "/api/rooms/r1/turns/t1/resume"), 200);
  assert.deepEqual(calls, [
    ["output", "r1", "b1"],
    ["stop", "r1", "b1"],
    ["resume", "r1", "t1"],
  ]);
  assert.equal(await ask("POST", "/api/rooms/r1/work/b1/stop", "theirs"), 403);
  assert.equal(await ask("GET", "/api/rooms/r1/work/b1/stop"), 405);
  assert.equal(await ask("POST", "/api/rooms/r1/stop"), null);
});

test("a limit of the room ends a turn with somebody to speak: it says so, and goes on with them", async (t) => {
  const s = await setup(t, {}, { maxWaves: 1 });
  await s.engine.send(s.id, { text: "@Alpha start" });
  await s.asked("alpha", 1);
  s.t3.say("t-alpha", "@Beta your turn");
  await s.over(1);
  let [turn] = await s.turns();
  assert.deepEqual([turn!.cut!.why, turn!.cut!.limit, turn!.next], ["rounds", 1, ["beta"]]);
  await s.engine.resume(s.id, turn!.id);
  await assert.rejects(s.engine.resume(s.id, turn!.id), { status: 409 });
  await s.asked("beta", 1);
  const asked = unquiet(s.t3.asked("t-beta")[0].text);
  assert.match(asked, /Alpha: @Beta your turn[\s\S]*@Alpha start[\s\S]*goes on from here/u);
  s.t3.say("t-beta", "Done.");
  await s.over(1);
  [turn] = await s.turns();
  assert.deepEqual([turn!.status, turn!.cut, turn!.next], ["done", undefined, undefined]);
  assert.deepEqual(
    turn!.runs.map(({ slug, status }) => [slug, status]),
    [
      ["alpha", "replied"],
      ["beta", "replied"],
    ],
  );
  assert.equal(s.t3.asked("t-alpha").length, 1);

  // The number of replies is a limit too, and a turn with nobody left isn't cut.
  await s.rooms.update(s.id, { settings: { maxReplies: 1, maxWaves: 3 } });
  await s.engine.send(s.id, { text: "@Alpha again" });
  await s.asked("alpha", 2);
  s.t3.say("t-alpha", "@Gama now you");
  await s.over(2);
  assert.deepEqual([(await s.turns())[1]!.cut!.why, (await s.turns())[1]!.next], ["replies", ["gama"]]);
});

test("a bot that took longer than its time: going on uses the answer it gave late", async (t) => {
  let ahead = 0;
  const s = await setup(t, { nowMs: () => Date.now() + ahead }, { memberTimeoutMin: 1 });
  await s.engine.send(s.id, { text: "@Alpha start" });
  await s.asked("alpha", 1);
  await until("its run is known", async () => (await s.turns())[0]!.runs[0]?.runId);
  ahead = 61_000;
  await s.over(1);
  const [turn] = await s.turns();
  assert.deepEqual([turn!.cut!.why, turn!.next], ["member", ["alpha"]]);
  s.t3.say("t-alpha", "Late. @Beta go");
  await s.engine.resume(s.id, turn!.id);
  await s.asked("beta", 1);
  s.t3.say("t-beta", "Ok.");
  await s.over(1);
  assert.equal(s.t3.asked("t-alpha").length, 1, "it isn't asked twice");
});

test("a restart half way: whoever had answered isn't asked again, whoever was answering is heard, and the others speak", async (t) => {
  const s = await setup(t);
  await s.engine.send(s.id, { text: "@Alpha @Beta @Gama all of you" });
  await s.asked("alpha", 1);
  s.t3.say("t-alpha", "One.");
  await s.asked("beta", 1);
  await until("its run is known", async () => (await s.turns())[0]!.runs[1]?.runId);
  await s.restart();
  let [turn] = await s.turns();
  assert.deepEqual([turn!.status, turn!.cut!.why, turn!.next], ["interrupted", "restart", ["beta", "gama"]]);
  s.t3.say("t-beta", "Two, said while Kinbot was off.");
  await s.engine.resume(s.id, turn!.id);
  await s.asked("gama", 1);
  assert.match(unquiet(s.t3.asked("t-gama")[0].text), /Beta: Two, said while Kinbot was off/u);
  s.t3.say("t-gama", "Three.");
  await s.over(1);
  [turn] = await s.turns();
  assert.deepEqual(
    turn!.runs.map(({ slug, status }) => [slug, status]),
    [
      ["alpha", "replied"],
      ["beta", "replied"],
      ["gama", "replied"],
    ],
  );
  assert.deepEqual([s.t3.asked("t-alpha").length, s.t3.asked("t-beta").length], [1, 1]);
});

test("a restart with a message in line, and with one T3 had cut: the first is answered as it was written, the second goes on", async (t) => {
  const s = await setup(t);
  await s.engine.send(s.id, { text: "@Alpha first" });
  await s.asked("alpha", 1);
  await until("its run is known", async () => (await s.turns())[0]!.runs[0]?.runId);
  await s.engine.send(s.id, { text: "@Beta second" });
  await s.restart();
  s.t3.of("t-alpha").runs.at(-1).status = "cancelled";
  const [first, second] = await s.turns();
  await s.engine.resume(s.id, first!.id);
  await s.asked("alpha", 2);
  assert.match(unquiet(s.t3.asked("t-alpha")[1].text), /@Alpha first[\s\S]*goes on from here/u);
  await assert.rejects(s.engine.resume(s.id, second!.id), { status: 423 });
  s.t3.say("t-alpha", "Now.");
  await until("the first is over", async () => (await s.turns())[0]!.status === "done" && !s.engine.isBusy(s.id));
  await s.engine.resume(s.id, second!.id);
  await s.asked("beta", 1);
  assert.doesNotMatch(s.t3.asked("t-beta")[0].text, /goes on from here/u);
  s.t3.say("t-beta", "Yes.");
  await s.over(2);
});

test("T3 was started again in the middle of an answer: what it goes on with by itself is waited for, and nobody is asked again", async (t) => {
  const s = await setup(t);
  await s.engine.send(s.id, { text: "@Alpha send the e-mail" });
  await s.asked("alpha", 1);
  await until("its run is known", async () => (await s.turns())[0]!.runs[0]?.runId);
  s.t3.cuts("t-alpha");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await s.turns())[0]!.status, "running", "T3 may still go on with it");
  s.t3.goesOn("t-alpha");
  s.t3.say("t-alpha", "Sent. @Beta check");
  await s.asked("beta", 1);
  s.t3.say("t-beta", "Ok.");
  await s.over(1);
  assert.equal(s.t3.asked("t-alpha").length, 1);
  const [run] = (await s.turns())[0]!.runs;
  const [cut, wentOn] = s.t3.of("t-alpha").runs;
  assert.deepEqual([run!.runId, run!.chainRunIds, run!.status], [wentOn.id, [cut.id], "replied"], "both are its spend");

  // Kinbot was started again too, and somebody presses "Go on from here" before T3 went on, then after.
  for (const [at, late] of [
    [1, true],
    [2, false],
  ] as const) {
    await s.engine.send(s.id, { text: "@Alpha and the payment" });
    await s.asked("alpha", at + 1);
    await until("its run is known", async () => (await s.turns())[at]!.runs[0]?.runId);
    await s.restart();
    s.t3.cuts("t-alpha");
    if (!late) s.t3.goesOn("t-alpha");
    await s.engine.resume(s.id, (await s.turns())[at]!.id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (late) s.t3.goesOn("t-alpha");
    s.t3.say("t-alpha", "Paid.");
    await s.over(at + 1);
    assert.equal(s.t3.asked("t-alpha").length, at + 1, "it isn't paid twice");
    assert.deepEqual(
      (await s.turns())[at]!.runs.map(({ status }) => status),
      ["replied"],
    );
  }
});

/** A room with a project folder, whose bots' conversations have it loaded. */
async function inFolder(t: TestContext, more: Partial<EngineDeps> = {}) {
  const room = { folder: "/work/site" as string | null, copy: true };
  const s = await setup(t, {
    folders: {
      usable: async () => room.folder,
      turn: async () => ({
        folder: room.folder,
        startsOver: false,
        ...(room.copy ? { instead: { instanceId: "claudeAgent", model: "claude-opus-5-6" } } : {}),
      }),
    },
    ...more,
  });
  await s.rooms.setMember(s.id, "alpha", { folder: { threadId: "t-alpha", path: "/work/site" } });
  return Object.assign(s, { room });
}

test("a bot whose conversation holds a folder that isn't the room's any more doesn't come back, and the topic says why", async (t) => {
  const s = await inFolder(t);
  await s.leaves("b1", "One");
  await s.leaves("b2", "Two");
  await s.over(2);
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  s.t3.say("t-alpha", "Here it is the room's.");
  await s.over(3);
  assert.equal((await s.turns())[2]!.runs[0]!.status, "replied");

  s.room.folder = null; // taken away, or the switch went off, or isolation on
  s.t3.ends("t-alpha", "b2");
  await s.work.look("t-alpha");
  await s.over(4);
  const back = (await s.turns())[3]!;
  assert.deepEqual(
    [back.skipped, back.runs.map(({ status }) => status)],
    [[{ slug: "alpha", reasons: ["room-folder"] }], ["stopped"]],
  );
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);
});

test("a bot whose level is stricter now doesn't come back in a conversation that still has more", async (t) => {
  let looser = false;
  const s = await setup(t, { looser: async () => looser });
  await s.leaves();
  await s.over(1);
  looser = true;
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  await s.over(2);
  assert.deepEqual((await s.turns())[1]!.skipped, [{ slug: "alpha", reasons: ["stricter-level"] }]);
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);
});

test("bots come back by themselves only so many times since a person wrote; then somebody has to say to go on", async (t) => {
  const s = await setup(t);
  let turns = 0;
  const comesBack = async (say: string) => {
    s.t3.leaves("t-alpha", `b${turns}`, `Work ${turns}`);
    s.t3.say("t-alpha", say);
    await until("it is written down", async () => (await s.works()).length === turns + 1);
    await s.over(turns + 1);
    s.t3.ends("t-alpha", `b${turns}`);
    turns += 1;
    await s.work.look("t-alpha");
    await until("it is back", async () => (await s.turns()).length === turns + 1);
  };
  await s.engine.send(s.id, { text: "@Alpha go" });
  await s.asked("alpha", 1);
  for (let count = 0; count < MAX_RETURNS; count += 1) {
    await comesBack("Again.");
    assert.equal((await s.turns()).at(-1)!.status, "running");
  }
  await comesBack("Once more.");
  const cut = (await s.turns()).at(-1)!;
  assert.deepEqual([cut.status, cut.cut!.why, cut.cut!.limit, cut.next], ["done", "returns", MAX_RETURNS, ["alpha"]]);
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);

  await s.engine.resume(s.id, cut.id);
  await s.asked("alpha", 2);
  await comesBack("Going on.");
  assert.equal((await s.turns()).at(-1)!.status, "running", "it is counted from there");
  s.t3.say("t-alpha", "Done.");
  await s.over(turns + 1);
});

test("many commands one answer left running all bring the bot back, and none is ended for the others", async (t) => {
  const s = await setup(t);
  await s.engine.send(s.id, { text: "@Alpha go" });
  await s.asked("alpha", 1);
  const many = MAX_RETURNS + 4;
  for (let n = 0; n < many; n += 1) s.t3.leaves("t-alpha", `b${n}`, `Scene ${n}`);
  s.t3.say("t-alpha", "All are running.");
  await until("they are written down", async () => (await s.works()).length === many);
  await s.over(1);
  for (let n = 0; n < many; n += 1) {
    s.t3.ends("t-alpha", `b${n}`);
    await s.work.look("t-alpha");
    await until("it is back", async () => (await s.turns()).length === n + 2);
    s.t3.say("t-alpha", `Scene ${n} is done.`);
    await s.over(n + 2);
  }
  assert.deepEqual(s.t3.stops(), []);
  assert.ok((await s.turns()).every((turn) => !turn.cut));
});

test("a routine that leaves a command each time is never taken for a bot that comes back for ever", async (t) => {
  const s = await setup(t);
  const threadId = "t-alpha";
  for (let day = 0; day < MAX_RETURNS + 2; day += 1) {
    const turnId = `day-${day}`;
    const routine = { routine: { taskId: "daily" }, fromKey: "Daily", mentions: ["alpha"], replyTo: null, runs: [] };
    await s.rooms.appendTurn(s.id, { id: turnId, at: now(), text: "", status: "done", ...routine });
    const messageId = `wake-${day}`;
    await s.t3.rpc.dispatch({ type: "message.dispatch", threadId, messageId });
    const runId = s.t3.of(threadId).runs.at(-1).id;
    await s.engine.wake(s.id, { turnId, slug: "alpha", threadId, runId, messageId, work: "b", at: now() });
    s.t3.say(threadId, "Done.");
    await s.over((day + 1) * 2);
  }
  assert.ok((await s.turns()).every((turn) => !turn.cut));
  assert.deepEqual(s.t3.stops(), []);
});

test("a folder that changes ends an answer the room no longer waits for", async (t) => {
  const s = await setup(t);
  await s.t3.rpc.dispatch({ type: "message.dispatch", threadId: "t-alpha", messageId: "from before" });
  await s.work.leaveFolder((await s.rooms.get(s.id))!);
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);
  await s.work.leaveFolder((await s.rooms.get(s.id))!);
  assert.deepEqual(s.t3.stops(), ["t-alpha"], "a conversation at rest is left alone");
});

test("Stop with only a command running ends it, and the bot isn't called back", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  assert.equal(await s.engine.stop(s.id), true);
  assert.deepEqual(s.t3.stops(), ["t-alpha"]);
  await until("the card says so", async () => (await s.works())[0]!.end === "stopped");
  assert.equal(await s.engine.stop(s.id), false);
  assert.equal((await s.turns()).length, 1);
});

test("a message from an access key reaches a room that has a folder now by no way", async (t) => {
  let paused = false;
  const s = await inFolder(t, { paused: async () => paused });
  s.room.folder = null;
  const key = { fromKey: "Bridge" };
  await s.rooms.setMember(s.id, "alpha", { folder: null });
  await s.leaves("b1", "One", key);
  await s.over(1);
  paused = true;
  await s.engine.send(s.id, { text: "@Beta later", ...key });
  await s.over(2);
  paused = false;
  await s.engine.send(s.id, { text: "@Beta now", ...key });
  await s.asked("beta", 1);
  await until("its run is known", async () => (await s.turns())[2]!.runs[0]?.runId);
  await s.restart();
  s.room.folder = "/work/site";

  const [, kept, cut] = await s.turns();
  await assert.rejects(s.engine.resume(s.id, cut!.id), { status: 409 });
  await assert.rejects(s.engine.answerLate(s.id, kept!.id, "beta"), { status: 409 });
  s.t3.ends("t-alpha", "b1");
  await s.work.look("t-alpha");
  await until("it is back", async () => (await s.turns()).length === 4);
  const back = (await s.turns())[3]!;
  assert.deepEqual([back.status, back.skipped], ["failed", [{ slug: "alpha", reasons: ["key-in-folder"] }]]);
  assert.deepEqual([s.t3.stops(), s.t3.asked("t-beta").length], [["t-alpha"], 1]);
});

test("the end of a command nobody had seen isn't taken for the end of the one that goes on", async (t) => {
  const s = await setup(t);
  await s.leaves("render", "Render the whole video");
  await s.over(1);
  s.t3.ends("t-alpha", "small", "completed", "List the files");
  await s.work.look("t-alpha");
  s.t3.say("t-alpha", "Listed.");
  await s.over(2);
  assert.equal((await s.works())[0]!.end, undefined);
  s.t3.ends("t-alpha", "render");
  await s.work.look("t-alpha");
  assert.equal((await s.works())[0]!.end, "done");
  s.t3.say("t-alpha", "Rendered.");
  await s.over(3);
});

test("six hours are promised only on the account's copy with the folder", async (t) => {
  const s = await inFolder(t);
  const told = async (count: number) => {
    await s.engine.send(s.id, { text: "@Alpha go" });
    await s.asked("alpha", count);
    s.t3.say("t-alpha", "Ok.");
    await s.over(count);
    return /timeout of up to (\d+)/u.exec(s.t3.asked("t-alpha").at(-1).text)![1];
  };
  assert.equal(await told(1), "21600000");
  s.room.copy = false;
  assert.equal(await told(2), "7200000");
});

test("a private key is hidden also when its first line isn't among those shown", () => {
  const { mask } = createMasker();
  const body = Array.from({ length: 60 }, (_, at) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${at}`);
  const key = ["-----BEGIN PRIVATE KEY-----", ...body, "-----END PRIVATE KEY-----"];
  for (const [lines, whole] of [
    [["start", ...key, "after"], true],
    [["half", ...body, key.at(-1)!, "after"], false],
  ] as const) {
    const { text } = lastLines(lines.join("\n"), whole, mask);
    assert.doesNotMatch(text!, /MIIE/u);
    assert.match(text!, /after$/u);
  }
});

test("after a restart every bot that had come back is taken up, beside the room's turn", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  await s.engine.send(s.id, { text: "@Beta go" });
  await s.asked("beta", 1);
  s.t3.leaves("t-beta", "b2", "Two");
  s.t3.say("t-beta", "It is running.");
  await until("it is written down", async () => (await s.works()).length === 2);
  await s.over(2);
  s.t3.ends("t-alpha", "b1");
  s.t3.ends("t-beta", "b2");
  await Promise.all([s.work.look("t-alpha"), s.work.look("t-beta")]);
  await until("both are back", async () => (await s.turns()).length === 4);
  await s.restart();
  await until("both are taken up", async () => (await s.turns()).slice(2).every((turn) => turn.status === "running"));
  s.t3.say("t-beta", "Two is ready.");
  s.t3.say("t-alpha", "One is ready.");
  await s.over(4);
  assert.deepEqual(
    (await s.turns()).slice(2).map((turn) => turn.runs[0]!.status),
    ["replied", "replied"],
  );
});

test("however much T3 says of a conversation, it is read once and once more", async (t) => {
  const s = await setup(t);
  await s.leaves();
  await s.over(1);
  await s.work.look("t-alpha");
  const before = s.t3.reads.length;
  for (let word = 0; word < 50; word += 1)
    s.work.noticeShell({ thread: { id: "t-alpha", pendingBackgroundTasks: [{}] } });
  await s.work.look("t-alpha");
  assert.equal(s.t3.reads.length - before, 2);
});

test(
  "a command that ended on its own just before it was killed breaks nothing",
  { skip: process.platform !== "linux" },
  async () => {
    const file = path.join(testDir("room-work-kill-"), "b1.output");
    const out = openSync(file, "w");
    const child = spawn("sleep", ["30"], { detached: true, stdio: ["ignore", out, "ignore"] });
    closeSync(out);
    const lost: unknown[] = [];
    const hear = (error: unknown) => void lost.push(error);
    process.on("unhandledRejection", hear);
    try {
      const signals: string[] = [];
      const kill = (_pid: number, signal: string) => {
        signals.push(signal);
        if (signal === "SIGKILL") throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
      };
      assert.equal(await endGroup(file, kill, 5), true);
      await until("it is killed", () => signals.length === 2);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(lost, []);
    } finally {
      process.off("unhandledRejection", hear);
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  },
);

test("a gateway that stops right after an answer is saved asks nobody twice", async (t) => {
  const s = await setup(t);
  // What a stop leaves on disk is each write in its turn.
  const saved: { answered: string[]; next?: string[] }[] = [];
  const store = s.rooms.setTurnRun;
  s.rooms.setTurnRun = async (...of) => {
    await store(...of);
    const [turn] = await s.turns();
    saved.push({ answered: turn!.runs.filter((run) => run.status).map((run) => run.slug), next: turn!.next });
  };
  await s.engine.send(s.id, { text: "@Alpha @Beta go" });
  await s.asked("alpha", 1);
  s.t3.say("t-alpha", "One.");
  await s.asked("beta", 1);
  s.t3.say("t-beta", "Two.");
  await s.over(1);
  for (const { answered, next } of saved)
    assert.ok(!answered.some((slug) => next?.includes(slug)), JSON.stringify(saved));

  // Everybody had answered: nothing is left to go on with.
  await s.rooms.patchTurn(s.id, (await s.turns())[0]!.id, { status: "running", next: [] });
  await s.restart();
  assert.deepEqual([(await s.turns())[0]!.status, (await s.turns())[0]!.cut], ["done", undefined]);
});
