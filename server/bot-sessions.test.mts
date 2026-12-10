// (#160) Which bot sessions run with another isolation setup than the one now, and restarting them: the kernel's word for what a session
// started with (a made-up /proc, and real bubblewrap), what each is called, and T3's commands for ending one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
import { testDir } from "./testdirs.mts";
import { t3Sessions, type T3Session } from "./unsandboxed-sessions.mts";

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

test("a session is read with its thread and the setup on the wrapper's bubblewrap, or none outside it", async () => {
  const { root, add, read } = table();
  add(100, { name: "t3code" });
  add(200, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: wrapped("aaaa/bot/hidden") });
  add(201, { name: "bwrap", ppid: 200, exe: BWRAP, ns: "201\t1", cmd: wrapped("aaaa/bot/hidden") });
  add(202, { ...claude("t-alpha"), ppid: 201, ns: "202\t2", cwd: "/bots/alpha" });
  add(300, { name: "bwrap", ppid: 100, exe: BWRAP, cmd: wrapped() }); // an older Kinbot's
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
});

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
function fakeT3(over: { threads?: SessionThread[]; stubborn?: boolean; down?: boolean } = {}) {
  const shown = structuredClone(over.threads ?? threads);
  let running: T3Session[] = [
    session("t-alpha", null, { pid: 1 }),
    session("t-room", "bbbb/bot/hidden", { pid: 2 }),
    session("t-mine", null, { pid: 3 }),
    session("t-mine-in-site", null, { pid: 4 }),
  ];
  const sent: any[] = [];
  const control = createBotSessions({
    supported: () => true,
    sessions: async () => running,
    threads: async () => {
      if (over.down) throw new Error("T3 is down");
      return shown;
    },
    bots: async () => bots,
    rooms: async () => rooms,
    setup: async () => NOW,
    t3: {
      dispatch: async (command: any) => {
        sent.push(command);
        if (command.type === "thread.stop") shown.find(({ id }) => id === command.threadId)!.status = "idle";
        if (command.type === "provider-session.detach" && !over.stubborn)
          running = running.filter(({ threadId }) => threadId !== command.threadId);
      },
      providerSessions: async (id) => [
        { id: `old-${id}`, status: "stopped" },
        { id: `live-${id}`, status: "ready" },
      ],
    },
    stopMs: 50,
    endMs: 50,
    stepMs: 5,
  });
  return { control, sent, shown };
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
    const { control, sent } = fakeT3({ threads: [thread("t-alpha", "p-alpha", state)] });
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
  copyFileSync("/usr/bin/sleep", program);
  const launcher = path.join(bin, "launch.mjs");
  writeFileSync(
    launcher,
    `import { spawn } from "node:child_process";
const [program, cwd] = process.argv.slice(2);
spawn(program, ["60"], { cwd, stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 0));`,
  );
  const script = renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: program, plan });
  const wrapper = installWrapper({ binDir: path.join(kinbotHome, "bin"), script });
  const start = async (cwd: string, id: string, command = wrapper) => {
    const child = spawn(process.execPath, [launcher, command, cwd], {
      env: { PATH: process.env.PATH, HOME: home, T3CODE_THREAD_ID: id },
      stdio: "ignore",
    });
    const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    let found: T3Session | undefined;
    const stop = async () => {
      if (found) process.kill(found.pid, "SIGKILL");
      else child.kill("SIGKILL");
      await gone;
    };
    for (let tries = 0; !found && tries < 100; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      found = (
        await t3Sessions({ known: { claude: program }, bwrap: [(bwrap as { bwrap: string }).bwrap], mark: SETUP_MARK })
      ).find(({ threadId }) => threadId === id);
    }
    await stop();
    return found;
  };
  return { ...at, plan, script, program, start };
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

test("the wrapper's mark changes with what it hides and not with which Claude it runs; one from before it has none", (t) => {
  const l = install(t);
  const render = (over: Partial<typeof l.plan>, claudeAt = l.program) =>
    setupOf(renderWrapper({ bwrap: "/usr/bin/bwrap", claude: claudeAt, plan: { ...l.plan, ...over } }));
  assert.equal(render({}), render({}, "/opt/claude/versions/9.9.9"));
  assert.notEqual(render({}), render({ hideDirs: [...l.plan.hideDirs, l.own] }));
  assert.equal(setupOf("#!/bin/sh\nBWRAP='/usr/bin/bwrap'\n"), null);
});
