// (#160) Which bot sessions run with another isolation setup than the one now, and restarting them: the kernel's word for what a session
// started with (a made-up /proc, and real bubblewrap), what each is called, and T3's commands for ending one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { RestartOutcome } from "../shared/bot-sessions.mts";
import {
  createBotSessionRoutes,
  createBotSessions,
  listSessions,
  reasonOf,
  type SessionThread,
  type Setup,
} from "./bot-sessions.mts";
import {
  bwrapStatus,
  installWrapper,
  isolationPlan,
  renderWrapper,
  SETUP_MARK,
  setupOf,
  writeBotWorktrees,
  writeContainerBots,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { testDir } from "./testdirs.mts";
import { t3Sessions, type T3Session } from "./unsandboxed-sessions.mts";
import { needsSandboxHost } from "./test-platform.mts";

const UID = 1000;
const BWRAP = "/usr/bin/bwrap";
const NOW: Setup = { on: true, setups: ["aaaa"], instances: ["claudeAgent"], containers: new Set(["beta"]) };
const bots = [
  { slug: "alpha", name: "Alpha", projectId: "p-alpha", mainThreadId: "t-alpha", workspaceRoot: "/bots/alpha" },
  { slug: "beta", name: "Beta", projectId: "p-beta", mainThreadId: "t-beta", workspaceRoot: "/bots/beta" },
  {
    slug: "site",
    name: "Site",
    projectId: "p-site",
    mainThreadId: "t-site",
    workspaceRoot: "/code/site",
    adopted: true,
  },
];
const thread = (id: string, projectId: string, extra: Partial<SessionThread> = {}): SessionThread => ({
  id,
  projectId,
  title: id,
  status: "idle",
  modelSelection: { instanceId: "claudeAgent" },
  ...extra,
});
const session = (threadId: string | null, setup: string | null, extra: Partial<T3Session> = {}): T3Session => ({
  pid: 1,
  program: "claude",
  cwd: "/elsewhere",
  threadId,
  setup,
  ...extra,
});

// ---- the process table ------------------------------------------------------------------------------------------

function table() {
  const root = testDir("proc-");
  type Made = { name: string; ppid?: number; ns?: string; cmd?: string[]; exe?: string; env?: string; cwd?: string };
  const add = (pid: number, { name, ppid = 1, ns = String(pid), cmd = [name], exe, env = "", cwd }: Made) => {
    const dir = path.join(root, String(pid));
    mkdirSync(dir);
    const status = `Name:\t${name}\nPPid:\t${ppid}\nUid:\t${UID}\t${UID}\t${UID}\t${UID}\nNSpid:\t${ns}\n`;
    writeFileSync(path.join(dir, "status"), status);
    writeFileSync(path.join(dir, "cmdline"), cmd.join("\0") + "\0");
    writeFileSync(path.join(dir, "environ"), `HOME=/home/me\0${env}\0`);
    if (exe) symlinkSync(exe, path.join(dir, "exe"));
    if (cwd) symlinkSync(cwd, path.join(dir, "cwd"));
  };
  return { root, add, read: () => t3Sessions({ procRoot: root, uid: UID, bwrap: [BWRAP], mark: SETUP_MARK }) };
}
const wrapped = (setup?: string) => [
  "bwrap",
  "--setenv",
  "KINBOT_ISOLATED",
  "1",
  ...(setup === undefined ? [] : ["--setenv", SETUP_MARK, setup]),
  "--",
  "claude",
];
const claude = (id: string) => ({ name: "claude", exe: "/opt/claude", env: `T3CODE_THREAD_ID=${id}` });

test(
  "a session is read with its thread and the setup on the wrapper's bubblewrap, or none outside it",
  needsSandboxHost,
  async () => {
    const { root, add, read } = table();
    add(100, { name: "t3code" });
    const env = "T3CODE_THREAD_ID=t-alpha";
    add(200, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: wrapped("aaaa/bot/hidden"), env, cwd: "/bots/alpha" });
    add(201, { name: "bwrap", ppid: 200, exe: BWRAP, ns: "201\t1", cmd: wrapped("aaaa/bot/hidden") });
    add(202, { ...claude("t-alpha"), ppid: 201, ns: "202\t2", cwd: "/bots/alpha" });
    add(300, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: wrapped(), env: "T3CODE_THREAD_ID=t-old" }); // an older Kinbot's
    add(301, { ...claude("t-old"), ppid: 300, ns: "301\t2" });
    add(400, { ...claude("t-open"), ppid: 100 });
    add(500, { name: "node", cmd: ["node", "/opt/node_modules/t3/dist/bin.mjs"], exe: "/usr/bin/node" });
    add(501, { ...claude("t-headless"), ppid: 500 });
    assert.deepEqual((await read()).map(({ pid, threadId, setup, cwd }) => [pid, threadId, setup, cwd]).toSorted(), [
      [202, "t-alpha", "aaaa/bot/hidden", "/bots/alpha"],
      [301, "t-old", "", ""],
      [400, "t-open", null, ""],
      [501, "t-headless", null, ""],
    ]);
    await assert.rejects(
      t3Sessions({ procRoot: path.join(root, "gone"), mark: SETUP_MARK }),
      "a table that can't be read is not an empty one",
    );
  },
);

test("a bubblewrap that isn't Kinbot's own, or that runs inside the sandbox, is no proof of anything", async () => {
  const { add, read } = table();
  add(100, { name: "t3code" });
  add(200, { name: "bwrap", ppid: 100, exe: "/app/bin/bwrap", cmd: wrapped("aaaa/bot/hidden") }); // another program
  add(201, { ...claude("another"), ppid: 200 });
  add(300, { name: "bwrap", ppid: 100, exe: BWRAP, ns: "300\t7", cmd: wrapped("aaaa/bot/hidden") }); // a bot's, inside
  add(301, { ...claude("inside"), ppid: 300 });
  add(400, {
    name: "bwrap",
    ppid: 100,
    exe: BWRAP,
    cmd: ["bwrap", "--dev-bind", "/", "/", "--", "claude", ...wrapped("aaaa/bot/hidden")],
  });
  add(401, { ...claude("after-the-dashes"), ppid: 400 });
  assert.deepEqual(new Set((await read()).map(({ setup }) => setup)), new Set([null]));
});

test(
  "a program a bot started in the sandbox with another bot's thread is still a session of its own",
  needsSandboxHost,
  async () => {
    const { add, read } = table();
    add(100, { name: "t3code" });
    const outer = wrapped("aaaa/bot/hidden");
    add(200, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: outer, env: "T3CODE_THREAD_ID=t-alpha", cwd: "/bots/alpha" });
    add(201, { name: "bwrap", ppid: 200, exe: BWRAP, ns: "201\t1", cmd: outer });
    add(202, { ...claude("t-beta"), ppid: 201, ns: "202\t9", cwd: "/bots/beta" });
    add(210, { name: "t3code", ppid: 201, ns: "210\t10" }); // one that calls itself T3 too, deep under it
    for (let pid = 211; pid < 240; pid++) add(pid, { name: "sleep", ppid: pid - 1, ns: `${pid}\t${pid - 200}` });
    add(240, { ...claude("t-beta"), ppid: 210, ns: "240\t40" });
    add(241, { name: "t3code", ppid: 239, ns: "241\t41" });
    add(242, { ...claude("t-beta"), ppid: 241, ns: "242\t42" });
    add(250, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: outer }); // T3 gave it no thread: what is inside doesn't choose one
    add(251, { ...claude("t-beta"), ppid: 250, ns: "251\t2", cwd: "/bots/beta" });
    assert.deepEqual((await read()).map(({ pid, threadId, setup, cwd }) => [pid, threadId, setup, cwd]).toSorted(), [
      [202, "t-alpha", "aaaa/bot/hidden", "/bots/alpha"],
      [240, "t-alpha", "aaaa/bot/hidden", "/bots/alpha"],
      [242, "t-alpha", "aaaa/bot/hidden", "/bots/alpha"],
      [251, null, "aaaa/bot/hidden", ""],
    ]);
  },
);

test("a table that shows no T3 is one that couldn't be read, not one with nothing running", async () => {
  const { add, read } = table();
  add(160, { name: "bash" });
  add(161, { ...claude("t-alpha"), ppid: 160 });
  await assert.rejects(read(), /no T3 Code process/);
  const { control } = fakeT3({ sessions: read });
  assert.deepEqual(await control.list(), { checked: false, sessions: [] });
  add(100, { name: "t3code" });
  assert.deepEqual(await read(), []);
});

test("what the owner started, in a terminal or in T3's own, and what a bot's command started are not T3's sessions", async () => {
  const { add, read } = table();
  add(100, { name: "t3code" });
  add(150, { name: "fish", ppid: 100 });
  add(151, { ...claude("t-alpha"), ppid: 150, cwd: "/bots/alpha" });
  add(160, { name: "bash" });
  add(161, { ...claude("t-alpha"), ppid: 160, cwd: "/bots/alpha" });
  add(200, { ...claude("t-alpha"), ppid: 100 });
  add(201, { ...claude("t-alpha"), ppid: 200 });
  assert.deepEqual(
    (await read()).map(({ pid }) => pid),
    [200],
  );
});

// ---- what each is called ----------------------------------------------------------------------------------------

test("each way a session's setup differs from the one now has its name, and one that doesn't has none", () => {
  const [alpha, beta, site] = bots as [(typeof bots)[0], (typeof bots)[0], (typeof bots)[0]];
  const cases: [T3Session, (typeof bots)[0], string, Setup, string | null][] = [
    [session("t", "aaaa/bot/hidden"), alpha, "claudeAgent", NOW, null],
    [session("t", "aaaa/bot/"), beta, "claudeAgent", NOW, null],
    [session("t", "aaaa/project/hidden"), site, "claudeAgent", NOW, null],
    [session("t", null), alpha, "claudeAgent", NOW, "open"],
    [session("t", null, { program: "codex" }), alpha, "codex", NOW, "never"],
    [session("t", null), alpha, "claude-work", NOW, "never"],
    [session("t", ""), alpha, "claudeAgent", NOW, "older"],
    [session("t", "bbbb/bot/hidden"), alpha, "claudeAgent", NOW, "older"],
    [session("t", "aaaa//"), alpha, "claudeAgent", NOW, "unrecognized"],
    [session("t", "aaaa/bot/hidden"), site, "claudeAgent", NOW, "unrecognized"],
    [session("t", "aaaa/bot/"), alpha, "claudeAgent", NOW, "containers"],
    [session("t", "aaaa/bot/hidden"), beta, "claudeAgent", NOW, "no-containers"],
    [session("t", "aaaa/bot/hidden"), alpha, "claudeAgent", { ...NOW, setups: [] }, "older"],
    [session("t", "aaaa/bot/hidden"), alpha, "claudeAgent", { ...NOW, on: false }, "still-isolated"],
    [session("t", null), alpha, "claudeAgent", { ...NOW, on: false }, null],
  ];
  for (const [one, bot, instance, now, expected] of cases)
    assert.equal(reasonOf(one, bot, instance, now), expected, JSON.stringify([one, bot.slug, instance]));
});

test("a conversation with people whose session can still write the bot's instructions is named, and one held for nothing", () => {
  const alpha = bots[0]!;
  const held = session("t", "aaaa/bot/hidden/held.7-9.000000001");
  const reason = (one: T3Session, people: boolean | null, files: string | null = "7-9.000000001") =>
    reasonOf(one, alpha, "claudeAgent", NOW, { people, files });
  assert.equal(reason(held, true), null);
  assert.equal(reason(session("t", "aaaa/bot/hidden"), true), "writable");
  assert.equal(reason(held, true, "8-9.000000001"), "writable", "its AGENTS.md was replaced, so the mount is gone");
  assert.equal(reason(held, true, "7-9.000000002"), "writable", "replaced by one with the same number");
  assert.equal(reason(held, true, null), "writable");
  assert.equal(reason(session("t", "aaaa/bot/hidden"), null), null, "nobody can say whose it is");
  assert.equal(reason(held, null), null);
  assert.equal(reason(session("t", "aaaa/bot/hidden/held.-"), true), null, "a worktree with no folder of the bot's");
  assert.equal(
    reason(session("t", "aaaa/bot/hidden/held.unknown"), true),
    "writable",
    "nothing told which files it holds",
  );
  assert.equal(reason(held, false), "read-only");
  assert.equal(reason(session("t", "aaaa/bot/hidden"), false), null);
});

const threads = [
  thread("t-alpha", "p-alpha", { title: "Alpha" }),
  thread("t-help", "p-other", { lineage: { parentThreadId: "t-alpha" } }),
  thread("t-room", "p-other"),
  thread("t-site", "p-site"),
  thread("t-site-help", "p-site", { lineage: { parentThreadId: "t-site" } }),
  thread("t-mine-in-site", "p-site"),
  thread("t-mine", "p-mine"),
];
const rooms = [{ members: [{ slug: "beta", threadId: "t-room" }] }];

test("a bot's chat, its room and its helpers are listed; the owner's own sessions never are", () => {
  const all = threads.map(({ id }) => session(id, null));
  const rows = listSessions({ sessions: all, threads, bots, rooms, now: NOW });
  assert.deepEqual(rows.map(({ slug, threadId, kind }) => [slug, threadId, kind]).toSorted(), [
    ["alpha", "t-alpha", "chat"],
    ["alpha", "t-help", "helper"],
    ["beta", "t-room", "room"],
    ["site", "t-site", "chat"],
    ["site", "t-site-help", "helper"],
  ]);
});

test("a session with no thread is the bot's whose folder it is in, with nothing to restart, and never a project's", () => {
  const rows = listSessions({
    sessions: [session(null, null, { cwd: "/bots/beta/x" }), session("unknown", null, { cwd: "/code/site" })],
    threads,
    bots,
    rooms,
    now: NOW,
  });
  assert.deepEqual(
    rows.map(({ slug, threadId }) => [slug, threadId]),
    [["beta", null]],
  );
});

test("a thread with two sessions is shown once, for the worst", () => {
  const rows = listSessions({
    sessions: [session("t-alpha", "bbbb/bot/hidden"), session("t-alpha", null), session("t-alpha", "aaaa/bot/")],
    threads,
    bots,
    rooms,
    now: NOW,
  });
  assert.deepEqual(
    rows.map(({ reason }) => reason),
    ["open"],
  );
});

// ---- restarting -------------------------------------------------------------------------------------------------

/** A T3 whose sessions end when it is told to detach them. */
function fakeT3(
  over: {
    threads?: SessionThread[];
    archived?: SessionThread[];
    /** The conversations people read or write. */
    people?: string[];
    /** The ones Kinbot's engine didn't answer for. */
    unknown?: string[];
    running?: T3Session[];
    sessions?: () => Promise<T3Session[]>;
    stubborn?: boolean;
    down?: boolean;
    /** How many looks a bot that is told to stop takes to. */
    slow?: number;
    endMs?: number;
  } = {},
) {
  const shown = structuredClone(over.threads ?? threads);
  let running: T3Session[] = over.running ?? [
    session("t-alpha", null, { pid: 1 }),
    session("t-room", "bbbb/bot/hidden", { pid: 2 }),
    session("t-mine", null, { pid: 3 }),
    session("t-mine-in-site", null, { pid: 4 }),
  ];
  const sent: any[] = [];
  const looks = { sessions: 0, threads: 0, archived: 0 };
  let stopping = Infinity;
  const control = createBotSessions({
    supported: () => true,
    sessions: async () => (looks.sessions++, over.sessions ? over.sessions() : running),
    threads: async () => {
      looks.threads++;
      if (over.down) throw new Error("T3 is down");
      if (stopping-- <= 0) for (const one of shown) one.status = "idle";
      return shown;
    },
    archived: async () => {
      looks.archived++;
      if (!over.archived) throw new Error("not asked for");
      return over.archived;
    },
    bots: async () => bots,
    rooms: async () => rooms,
    setup: async () => (over.people ? { ...NOW, peopleHere: true, files: () => "7-9.000000001" } : NOW),
    whose: async (_slug, ids) =>
      new Map(
        ids.map((id) => [id, over.unknown?.includes(id) ? "unknown" : over.people?.includes(id) ? "people" : "owner"]),
      ),
    t3: {
      dispatch: async (command: any) => {
        sent.push(command);
        if (command.type === "thread.stop" && over.slow) stopping = Math.min(stopping, over.slow);
        else if (command.type === "thread.stop") shown.find(({ id }) => id === command.threadId)!.status = "idle";
        if (command.type === "provider-session.detach" && !over.stubborn)
          running = running.filter(({ threadId }) => threadId !== command.threadId);
      },
      providerSessions: async (id) => [
        { id: `old-${id}`, status: "stopped" },
        { id: `live-${id}`, status: "ready" },
      ],
    },
    stopMs: over.slow ? 5_000 : 50,
    endMs: over.endMs ?? 50,
    stepMs: 5,
  });
  return { control, sent, shown, looks };
}

test("a quiet bot's session is ended the way T3 ends a settled thread's, and leaves the list", async () => {
  const { control, sent } = fakeT3();
  assert.deepEqual(await control.restart([{ id: "t-alpha", stop: false }]), { "t-alpha": "ended" });
  assert.deepEqual(
    sent.map(({ type, threadId, providerSessionId }) => [type, threadId, providerSessionId]),
    [["provider-session.detach", "t-alpha", "live-t-alpha"]],
  );
  assert.deepEqual(
    (await control.list()).sessions.map(({ threadId }) => threadId),
    ["t-room"],
  );
});

test("a bot in the middle of work, waiting for an answer, or with commands running is left alone until the owner says so", async () => {
  const busy: Partial<SessionThread>[] = [
    { status: "running" },
    { pendingRuntimeRequest: { id: "r" } },
    { pendingBackgroundTasks: [{}] },
    { runningSubagentCount: 1 },
  ];
  for (const state of busy) {
    const { control, sent } = fakeT3({ threads: [thread("t-alpha", "p-alpha", state)], archived: [] });
    assert.deepEqual(await control.restart([{ id: "t-alpha", stop: false }]), { "t-alpha": "busy" });
    assert.deepEqual(sent, []);
    assert.deepEqual(await control.restart([{ id: "t-alpha", stop: true }]), { "t-alpha": "ended" });
    assert.deepEqual(
      sent.map(({ type, stopDelegatedTasks }) => [type, stopDelegatedTasks]),
      [
        ["thread.stop", false],
        ["provider-session.detach", undefined],
      ],
    );
  }
});

test("ten busy bots restarted at once look at T3 and at the processes no more than one would", async () => {
  const many = Array.from({ length: 10 }, (_, at) => `t-${at}`);
  const { control, sent, looks } = fakeT3({
    threads: many.map((id) => thread(id, "p-alpha", { status: "running" })),
    running: many.map((id, pid) => session(id, null, { pid })),
    slow: 5,
  });
  const results = await control.restart(many.map((id) => ({ id, stop: true })));
  assert.deepEqual(new Set(Object.values(results)), new Set(["ended"]));
  assert.equal(sent.filter(({ type }) => type === "provider-session.detach").length, 10);
  // Once for the list, once before each is stopped, and once per look while they stop: ten times fewer than one each.
  assert.ok(looks.threads <= 10, `${looks.threads} looks at T3's threads`);
  assert.ok(looks.sessions <= 6, `${looks.sessions} looks at the processes`);
  assert.equal(looks.archived, 0);
});

test("the archived threads are asked for only when a session's, or one above it, is missing", async () => {
  const usual = fakeT3();
  assert.equal((await usual.control.list()).checked, true);
  assert.equal(usual.looks.archived, 0);
  const helper = thread("t-help", "p-other", { lineage: { parentThreadId: "t-alpha" } });
  const away = fakeT3({
    threads: [helper],
    archived: [thread("t-alpha", "p-alpha")],
    running: [session("t-help", null)],
  });
  assert.deepEqual(
    (await away.control.list()).sessions.map(({ threadId, slug }) => [threadId, slug]),
    [["t-help", "alpha"]],
  );
  assert.equal(away.looks.archived, 1);
  const refused = fakeT3({ threads: [helper], running: [session("t-help", null)] });
  assert.deepEqual(await refused.control.list(), { checked: false, sessions: [] });
});

const detached = (sent: any[]) => sent.filter(({ type }) => type === "provider-session.detach").length;

test("a message to a conversation with people waits until its session holds the bot's instructions", async () => {
  const over = { threads: [thread("t-alpha", "p-alpha", { pendingBackgroundTasks: [{}] })], people: ["t-alpha"] };
  for (const [setup, ends] of [
    ["aaaa/bot/hidden/held.7-9.000000001", 0],
    ["aaaa/bot/hidden", 1], // from before they joined
    ["aaaa/bot/hidden/held.6-9.000000001", 1], // its AGENTS.md was replaced
    ["bbbb/bot/hidden/held.7-9.000000001", 1], // from before an update
  ] as const) {
    const { control, sent } = fakeT3({ ...over, running: [session("t-alpha", setup)] });
    await control.settle("alpha", "t-alpha");
    assert.equal(detached(sent), ends, setup);
  }
  const none = fakeT3({ ...over, running: [] });
  await none.control.settle("alpha", "t-alpha");
  assert.deepEqual(none.sent, []);
  const stuck = fakeT3({ ...over, running: [session("t-alpha", "aaaa/bot/hidden")], stubborn: true });
  await assert.rejects(stuck.control.settle("alpha", "t-alpha"), /couldn't be restarted/);
  // Nothing to tell by: every session it has ends.
  const blind = fakeT3({
    ...over,
    sessions: async () => {
      throw new Error("no process table");
    },
  });
  await blind.control.settle("alpha", "t-alpha");
  assert.equal(detached(blind.sent), 1);
});

const noTable = async (): Promise<T3Session[]> => {
  throw new Error("no process table");
};
const withAlpha = (state: Partial<SessionThread>) => [thread("t-alpha", "p-alpha", state), thread("t-room", "p-other")];

test("a session that became people's with no message of Kinbot's ends when it is quiet, whatever it left running", async () => {
  const running = [session("t-alpha", "aaaa/bot/hidden"), session("t-room", "aaaa/bot/hidden/held.7-9.000000001")];
  const people = ["t-alpha", "t-room"];
  const busy = fakeT3({ threads: withAlpha({ status: "running" }), running, people });
  await busy.control.sweep();
  assert.deepEqual(busy.sent, []);
  const left = fakeT3({ threads: withAlpha({ pendingBackgroundTasks: [{}] }), running, people });
  await left.control.sweep();
  assert.deepEqual(
    left.sent.map(({ type, threadId }) => [type, threadId]),
    [
      ["thread.stop", "t-alpha"],
      ["provider-session.detach", "t-alpha"],
    ],
  );
});

test("a conversation Kinbot's engine didn't answer for keeps what it has running; a message ends its session only when it is quiet", async () => {
  const over = {
    threads: withAlpha({ pendingBackgroundTasks: [{}] }),
    running: [session("t-alpha", "aaaa/bot/hidden")],
    people: [],
    unknown: ["t-alpha"],
  };
  const { control, sent } = fakeT3(over);
  await control.sweep();
  assert.deepEqual(sent, [], "one timeout ends nothing");
  assert.deepEqual((await control.list()).sessions, []);
  // The message waits, in a session from before an update too: it may be the owner's alone.
  await assert.rejects(control.settle("alpha", "t-alpha", true), /Try again in a moment/);
  const older = fakeT3({ ...over, running: [session("t-alpha", "bbbb/bot/hidden")] });
  await assert.rejects(older.control.settle("alpha", "t-alpha", true), /Try again in a moment/);
  const down = fakeT3({ ...over, down: true });
  await assert.rejects(down.control.settle("alpha", "t-alpha", true), /Try again in a moment/);
  assert.deepEqual([...sent, ...older.sent, ...down.sent], []);
  // Known to be people's, or with nothing running: it ends.
  await control.settle("alpha", "t-alpha");
  assert.equal(detached(sent), 1);
  const quiet = fakeT3({ ...over, threads: withAlpha({}) });
  await quiet.control.settle("alpha", "t-alpha", true);
  assert.equal(detached(quiet.sent), 1);
  const blind = fakeT3({ ...over, sessions: noTable });
  await assert.rejects(blind.control.settle("alpha", "t-alpha", true), /Try again in a moment/);
  const blindQuiet = fakeT3({ ...over, sessions: noTable, threads: withAlpha({}) });
  await blindQuiet.control.settle("alpha", "t-alpha", true);
  assert.deepEqual([detached(blind.sent), detached(blindQuiet.sent)], [0, 1]);
});

test("while one bot's session ends, another bot's message doesn't wait for it", async () => {
  const { control } = fakeT3({
    threads: [thread("t-alpha", "p-alpha"), thread("t-beta", "p-beta")],
    running: [session("t-alpha", "aaaa/bot/hidden"), session("t-beta", "aaaa/bot/hidden/held.7-9.000000001")],
    people: ["t-alpha", "t-beta"],
    stubborn: true, // Alpha's takes all the time it is given
    endMs: 60_000,
  });
  const slow = control.settle("alpha", "t-alpha");
  let ended = false;
  void slow.catch(() => {}).finally(() => (ended = true));
  await control.settle("beta", "t-beta");
  assert.equal(ended, false);
});

test("the owner's sessions, and a thread that isn't in the list, are never touched", async () => {
  const { control, sent } = fakeT3();
  const ids = ["t-mine", "t-mine-in-site", "t-help", "nothing"];
  const results = await control.restart(ids.map((id) => ({ id, stop: true })));
  assert.deepEqual(new Set(Object.values(results)), new Set<RestartOutcome>(["gone"]));
  assert.deepEqual(sent, []);
});

test("a process that stays is said to be ending, and stays in the list; a T3 that is down says nothing at all", async () => {
  const stuck = fakeT3({ stubborn: true });
  assert.deepEqual(await stuck.control.restart([{ id: "t-alpha", stop: false }]), { "t-alpha": "ending" });
  assert.equal((await stuck.control.list()).sessions.length, 2);
  const down = fakeT3({ down: true });
  assert.deepEqual(await down.control.list(), { checked: false, sessions: [] });
  assert.deepEqual(await down.control.restart([{ id: "t-alpha", stop: true }]), { "t-alpha": "failed" });
  assert.deepEqual(down.sent, []);
});

test("the routes answer the list and restart what is named, only for the owner's own page", async (t) => {
  const { control, sent } = fakeT3();
  let origin = true;
  const routes = createBotSessionRoutes({
    control,
    send: (res, status, body, headers) => res.writeHead(status, headers).end(JSON.stringify(body)),
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text);
    },
    requireJson: () => {},
    checkOrigin: () => origin,
  });
  const server = http.createServer(
    (req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")).then((done) => done || res.end("no")),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const ask = async (method: string, at: string, body?: unknown) => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/isolation/sessions${at}`;
    const res = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  assert.equal((await ask("GET", "")).body.sessions.length, 2);
  for (const bad of [{}, { threads: [] }, { threads: ["t-alpha"] }, { threads: [{ id: "t-alpha", stop: "yes" }] }])
    assert.equal((await ask("POST", "/restart", bad)).status, 400);
  origin = false;
  assert.equal((await ask("POST", "/restart", { threads: [{ id: "t-alpha" }] })).status, 403);
  assert.deepEqual(sent, []);
  origin = true;
  const done = await ask("POST", "/restart", { threads: [{ id: "t-alpha" }] });
  assert.equal(done.body.results["t-alpha"], "ended");
  assert.equal(done.body.sessions.length, 1);
});

// ---- the wrapper's mark, with real bubblewrap -------------------------------------------------------------------

const bwrap = bwrapStatus();
const idOf = (name: string) => `test-${process.pid}-${name}`;

/**
 * A program that only waits, and keeps doing so under the name `claude`: `sleep` where it is a program of its own; where it is one
 * name of a multi-call coreutils (GitHub's Ubuntu: "coreutils: unknown program 'claude'"), a copy of Bun (Node names its process
 * `MainThread`, so a copy of Node isn't one).
 */
function waiter(at: string): { from: string; wait: string[] } {
  mkdirSync(path.dirname(at), { recursive: true });
  copyFileSync("/usr/bin/sleep", at);
  const named = spawnSync(at, ["0"]).status === 0;
  rmSync(at);
  if (named) return { from: "/usr/bin/sleep", wait: ["60"] };
  const bun = process.versions.bun
    ? process.execPath
    : (process.env.PATH ?? "")
        .split(path.delimiter)
        .map((dir) => path.join(dir, "bun"))
        .find((file) => spawnSync(file, ["--version"]).status === 0);
  assert.ok(bun, "no program here waits under the name claude: /usr/bin/sleep is multi-call and Bun isn't on PATH");
  return { from: bun, wait: ["-e", "setTimeout(() => {}, 60_000)"] };
}

function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "sess-"));
  const system = mkdtempSync(path.join(tmpdir(), "sess-sys-"));
  t.after(() => [root, system].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const at = { alpha: path.join(botsRoot, "alpha"), project: path.join(root, "project"), own: path.join(root, "own") };
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    adoptedProjects: [at.project],
    containers: { systemDir: system },
  });
  // A program with the name and the nature of Claude's: one that only waits. T3 is a folder of that name.
  const bin = path.join(root, "t3");
  for (const dir of [...plan.required, at.alpha, at.project, at.own, bin]) mkdirSync(dir, { recursive: true });
  const program = path.join(bin, "claude");
  const { from, wait } = waiter(program);
  copyFileSync(from, program);
  const launcher = path.join(bin, "launch.mjs");
  writeFileSync(
    launcher,
    `import { spawn } from "node:child_process";
const [program, cwd, ...args] = process.argv.slice(2);
spawn(program, args, { cwd, stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 0));`,
  );
  const bubblewrap = (bwrap as { bwrap: string }).bwrap;
  const script = renderWrapper({ bwrap: bubblewrap, claude: program, plan });
  ownersConversations(plan);
  const wrapper = installWrapper({ binDir: path.join(kinbotHome, "bin"), script });
  /** What T3's sessions of thread `id` are, `count` of them, once T3 starts one in `cwd`. */
  const startAll = async (cwd: string, id: string, count: number, command: string, args: string[]) => {
    const child = spawn(process.execPath, [launcher, command, cwd, ...args], {
      env: { PATH: process.env.PATH, HOME: home, T3CODE_THREAD_ID: id },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let said = "";
    child.stderr!.on("data", (chunk) => (said += chunk));
    let exited: number | null | undefined;
    const gone = new Promise<void>((resolve) => child.once("exit", (code) => resolve(void (exited = code))));
    let all: T3Session[] = [];
    let found: T3Session[] = [];
    for (let tries = 0; found.length < count && tries < 100; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      // A session that ended at once never ran: say why, not that no T3 was there.
      if (exited !== undefined) assert.fail(`the session ended at once (exit ${exited}): ${said.trim()}`);
      all = await t3Sessions({ known: { claude: program }, bwrap: [bubblewrap], mark: SETUP_MARK });
      found = all.filter(({ threadId }) => threadId === id);
    }
    for (const { pid } of found)
      try {
        process.kill(pid, "SIGKILL");
      } catch {} // it ended with the other one's sandbox
    if (!found.length) child.kill("SIGKILL");
    await gone;
    return { found, all };
  };
  const start = async (cwd: string, id: string, command = wrapper) =>
    (await startAll(cwd, id, 1, command, wait)).found[0];
  /** A bot that leaves a Claude of its own running in the sandbox, in another folder and with another thread's id. */
  const startForging = async (cwd: string, id: string, forged: { id: string; cwd: string }) => {
    const shell = renderWrapper({ bwrap: bubblewrap, claude: "/bin/sh", plan });
    const command = installWrapper({ binDir: path.join(kinbotHome, "shell"), script: shell });
    const args = wait.map((arg) => `'${arg}'`).join(" ");
    const line = `(cd "$1" && T3CODE_THREAD_ID="$2" exec "$0" ${args} &) ; exec "$0" ${args}`;
    return startAll(cwd, id, 2, command, ["-c", line, program, forged.cwd, forged.id]);
  };
  return { ...at, plan, script, program, start, startForging };
}

test(
  "a real session says what it started with: whose it is, whether the sockets were hidden, and with which wrapper",
  { skip: !bwrap.ok && bwrap.reason },
  async (t) => {
    const l = install(t);
    const setup = setupOf(l.script)!;
    assert.match(setup, /^[0-9a-f]{16}$/);
    assert.equal((await l.start(l.alpha, idOf("bot")))?.setup, `${setup}/bot/hidden`);
    assert.equal((await l.start(l.project, idOf("project")))?.setup, `${setup}/project/hidden`);
    assert.equal((await l.start(l.own, idOf("own")))?.setup, `${setup}//`);
    assert.equal((await l.start(l.alpha, idOf("open"), l.program))?.setup, null);
    const tree = path.join(path.dirname(l.plan.botWorktreeRoots[0]!), "worktrees", "helper");
    mkdirSync(tree, { recursive: true });
    await writeBotWorktrees(l.plan, new Map([[tree, l.alpha]]));
    assert.equal((await l.start(tree, idOf("helper")))?.setup, `${setup}/bot/hidden`);
    await writeContainerBots(l.plan, [l.alpha]);
    assert.equal((await l.start(l.alpha, idOf("allowed")))?.setup, `${setup}/bot/`);
  },
);

test(
  "a Claude a bot leaves running in the real sandbox, with another bot's thread and folder, is still that bot's session",
  { skip: !bwrap.ok && bwrap.reason },
  async (t) => {
    const l = install(t);
    const other = idOf("other");
    const { found, all } = await l.startForging(l.alpha, idOf("forging"), { id: other, cwd: l.own });
    assert.deepEqual(
      found.map(({ program, cwd }) => [program, cwd]),
      [
        ["claude", l.alpha],
        ["claude", l.alpha],
      ],
    );
    assert.ok(found.every(({ setup }) => setup?.endsWith("/bot/hidden")));
    assert.ok(!all.some(({ threadId }) => threadId === other), "the other bot's thread isn't in the list");
  },
);

test(
  "the wrapper's mark changes with what it hides and not with which Claude it runs; one from before it has none",
  { skip: !bwrap.ok && bwrap.reason },
  (t) => {
    const l = install(t);
    const render = (over: Partial<typeof l.plan>, claudeAt = l.program) =>
      setupOf(renderWrapper({ bwrap: "/usr/bin/bwrap", claude: claudeAt, plan: { ...l.plan, ...over } }));
    assert.equal(render({}), render({}, "/opt/claude/versions/9.9.9"));
    assert.notEqual(render({}), render({ hideDirs: [...l.plan.hideDirs, l.own] }));
    assert.equal(setupOf("#!/bin/sh\nBWRAP='/usr/bin/bwrap'\n"), null);
  },
);
