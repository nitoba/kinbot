// What T3 and Claude do here was measured on the installed ones (T3 0.1.17, Claude Code 2.1.346) before it was written down: a command
// left in the background is on the conversation's list; its end begins a run whose only opening is a notification; one that ends while the
// bot answers is told to nobody but the bot; `thread.stop` ends every command of the conversation and wakes nobody.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { workOf } from "../shared/long-work.mts";
import { unquiet } from "../shared/prompt-words.mts";
import { realT3 } from "../scripts/t3-methods.mts";
import type { MessageAuthor } from "./room-author.mts";
import { createRoomEngine, type EngineDeps } from "./room-turn.mts";
import { createRoomWork, createRoomWorkRoutes, lastLines, outputFile } from "./room-work.mts";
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
  const begin = (id: string, messageId: string) => {
    const { runs } = of(id);
    const run = { id: `run-${++made}`, ordinal: runs.length + 1, status: "running", userMessageId: messageId };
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
    ends(id: string, taskId: string, outcome = "completed") {
      const thread = of(id);
      const task = thread.tasks.find((one) => one.taskId === taskId);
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

async function setup(_t: TestContext, over: Partial<EngineDeps> = {}, settings: object = {}) {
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
        return turns.length === count && turns.every((turn) => !["queued", "running"].includes(turn.status));
      }),
    asked: (slug: string, count: number) =>
      until(`${slug} is asked ${count} times`, () => t3.asked(`t-${slug}`).length === count),
    /** Alpha is asked, and answers with a command left running. */
    async leaves(taskId = "b1", what = "Render the whole video", more: { author?: MessageAuthor } = {}) {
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
  await until("it is taken up", async () => (await s.turns())[1]!.status === "done");
  const [, back] = await s.turns();
  assert.deepEqual([back!.status, back!.cut, back!.runs[0]!.status], ["done", undefined, "replied"]);
  assert.equal(s.t3.asked("t-alpha").length, 1);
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
  assert.equal(outputFile(said("b1", "/tmp/a b/tasks/b1.output"), "b1"), "/tmp/a b/tasks/b1.output");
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
  await until("the first is over", async () => (await s.turns())[0]!.status === "done");
  await s.engine.resume(s.id, second!.id);
  await s.asked("beta", 1);
  assert.doesNotMatch(s.t3.asked("t-beta")[0].text, /goes on from here/u);
  s.t3.say("t-beta", "Yes.");
  await s.over(2);
});
