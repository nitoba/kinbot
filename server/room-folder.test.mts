// (beta) A room's project folder: who may give one and when it can be used, which account the room's messages go on, that no other
// conversation or account is touched, and what is left when it is taken away. T3 is a fake with the rules read from the real one:
// `scripts/t3-real.mts` asks that one, and `room-folder-claude.test.mts` the real Claude.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { accountOf, parseModelSelection } from "../shared/model.mts";
import { unquiet } from "../shared/prompt-words.mts";
import { holdsHome } from "./home-folder.mts";
import { bwrapStatus, isolationPlan } from "./isolation.mts";
import { createIsolation } from "./isolation-control.mts";
import { copyId, copyOf, createRoomFolders } from "./room-folder.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, type Room } from "./rooms.mts";
import { createRoomRoutes } from "./rooms-routes.mts";
import { testDir } from "./testdirs.mts";
import { realT3 } from "../scripts/t3-methods.mts";

const BOTS = [
  { slug: "alpha", name: "Alpha" },
  { slug: "beta", name: "Beta" },
  { slug: "gamma", name: "Gamma" },
];
const roster = new Map(
  BOTS.map((bot) => [bot.slug, { ...bot, projectId: `project-${bot.slug}`, mainThreadId: `main-${bot.slug}` }]),
);
const on = (instanceId: string, model = "claude-opus-5-6") => ({ instanceId, model });
const ACCOUNT = {
  driver: "claudeAgent",
  displayName: "Claude",
  enabled: true,
  config: { binaryPath: "/opt/own claude", launchArgs: "--verbose" },
  environment: [{ name: "FOO", value: "bar", sensitive: false }],
};

function fakeT3() {
  const accounts: Record<string, any> = {
    claudeAgent: structuredClone(ACCOUNT),
    codex: { driver: "codex", config: {} },
  };
  const threads: Record<string, { id: string; modelSelection: any; busy?: boolean }> = {
    "main-alpha": { id: "main-alpha", modelSelection: on("claudeAgent") },
  };
  const tasks: any[] = [];
  const messages: any[] = [];
  const written: any[] = [];
  const t3 = realT3({
    fails: null as string | null,
    off: null as string | null,
    async call(tag: string, payload: any): Promise<any> {
      if (t3.fails === tag) throw new Error("T3 went away");
      if (tag === "server.getSettings") return { providerInstances: structuredClone(accounts) };
      if (tag === "server.updateSettings") {
        const { operation, instanceId, instance } = payload.providerInstanceMutation;
        assert.ok(instanceId.length <= 64, "T3 takes no longer id");
        written.push([operation, instanceId]);
        if (operation === "remove") delete accounts[instanceId];
        else accounts[instanceId] = structuredClone(instance);
        return {};
      }
      if (tag === "scheduledTasks.upsert") {
        Object.assign(
          tasks.find((task) => task.id === payload.id),
          payload,
        );
        return {};
      }
      if (tag === "orchestration.launchThread") {
        threads[payload.threadId] = { id: payload.threadId, modelSelection: payload.modelSelection };
        return {};
      }
      if (tag !== "orchestration.getThreadProjection") throw new Error(`unexpected ${tag}`);
      const thread = threads[payload.threadId];
      const own = messages.filter((message) => message.threadId === payload.threadId);
      return {
        thread: thread && { modelSelection: thread.modelSelection },
        runs: own.map(({ messageId }) => ({ id: `run-${messageId}`, status: "completed", userMessageId: messageId })),
        turnItems: own.map(({ messageId }) => ({
          id: `item-${messageId}`,
          runId: `run-${messageId}`,
          type: "assistant_message",
          status: "completed",
          text: `answer ${messages.findIndex((message) => message.messageId === messageId)}`,
          completedAt: new Date().toISOString(),
        })),
      };
    },
    async dispatch(command: any) {
      const thread = threads[command.threadId]!;
      if (command.modelSelection && command.type === "thread.model-selection.set" && thread.busy)
        throw new Error("the thread is busy");
      const next = command.modelSelection ?? thread.modelSelection;
      if (!accounts[next.instanceId] || next.instanceId === t3.off)
        throw new Error(`Provider instance "${next.instanceId}" is disabled for project`);
      thread.modelSelection = next;
      if (command.type === "message.dispatch") messages.push(command);
      return {};
    },
  });
  return { t3, accounts, threads, tasks, messages, written };
}

async function setup(t: TestContext) {
  const root = testDir("room-folder-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "My project");
  mkdirSync(project);
  const facts = { enabled: true, isolated: false, alone: true, away: new Set<string>(), fresh: true };
  const world = fakeT3();
  const rooms = createRooms({ file: path.join(root, "rooms.json") });
  const forgotten: string[] = [];
  const folders = createRoomFolders({
    rooms,
    enabled: async () => facts.enabled,
    isolated: () => facts.isolated,
    alone: async () => facts.alone,
    refuse: async (folder) => ((await holdsHome(folder)) ? "That is your home folder." : null),
    here: async (slug) => !facts.away.has(slug),
    modelOf: async () => on("claudeAgent"),
    rpc: async () => world.t3,
    exclusive: (change) => change(),
    forget: async (id) => void forgotten.push(id),
    threads: async () => Object.values(world.threads),
    tasks: async () => world.tasks,
    startsFresh: async () => facts.fresh,
    now: () => Infinity, // the view asks each time
  });
  const engine = createRoomEngine({
    rooms,
    rpc: world.t3,
    bots: async () => roster,
    defaults: async () => ({ model: on("claudeAgent") }),
    pollMs: 1,
    folders,
  });
  /** One message in the room, and the commands it became, once it is answered. */
  async function say(room: Room, text: string) {
    const from = world.messages.length;
    const { turn } = await engine.send(room.id, { text });
    for (let waited = 0; waited < 400; waited++) {
      const now = (await rooms.get(room.id))!.turns.find((one) => one.id === turn.id);
      if (now && !["queued", "running"].includes(now.status)) {
        assert.equal(now.status, "done", JSON.stringify(now.runs));
        return world.messages.slice(from);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("the turn never ended");
  }
  const make = (name: string, more: object = {}) =>
    rooms.create({ name, members: BOTS.slice(0, 2), settings: { mode: "roundtable" }, ...more });
  const room = await make("site");
  return { root, project, facts, ...world, rooms, folders, engine, say, make, room, forgotten };
}
const accountsOf = (messages: any[]) => messages.map((message) => message.modelSelection?.instanceId ?? null);

test("a copy of an account is that account with the folder loaded, and nothing else", () => {
  const copy = copyOf(ACCOUNT, `/home/x/it's "q" $a \`b\` \\c`)!;
  assert.deepEqual(copy, {
    ...ACCOUNT,
    displayName: `Claude · it's "q" $a \`b\` \\c`,
    config: {
      binaryPath: "/opt/own claude",
      launchArgs: '--add-dir="/home/x/it\'s \\"q\\" \\$a \\`b\\` \\\\c" --verbose',
    },
    environment: [
      { name: "FOO", value: "bar", sensitive: false },
      { name: "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD", value: "1", sensitive: false },
      { name: "BASH_MAX_TIMEOUT_MS", value: "21600000", sensitive: false },
    ],
  });
  assert.equal(copyOf(undefined, "/p")!.config!.launchArgs, '--add-dir="/p"', "T3 hasn't written the first one out");
  // What T3 hides can't be sent back: the copy would sign in to nothing.
  assert.equal(copyOf({ ...ACCOUNT, environment: [{ name: "K", valueRedacted: true }] }, "/p"), null);
  assert.equal(copyOf({ ...ACCOUNT, environment: [{ name: "K", value: "", sensitive: true }] }, "/p"), null);
});

test("everywhere else a copy reads as the account it is of", () => {
  const id = copyId("claudeAgent_kinbot-work", "/p");
  assert.match(id, /^claudeAgent_kinbot-work_room-[0-9a-f]{8}$/);
  assert.equal(accountOf(id), "claudeAgent_kinbot-work");
  assert.deepEqual(parseModelSelection(on(id)), on("claudeAgent_kinbot-work"));
  for (const own of ["claudeAgent", "claudeAgent_kinbot-room-12345678", "claude_room"])
    assert.equal(accountOf(own), own);
});

test("the room's messages go on the copy, its topics' too; the bots' other conversations and the account stay", async (t) => {
  const s = await setup(t);
  const other = await s.make("other");
  await s.folders.set(s.room, s.project);
  const copy = copyId("claudeAgent", s.project);

  const [first] = await s.say(s.room, "one");
  assert.deepEqual(first.modelSelection, on(copy));
  assert.equal(first.freshContext, undefined, "a conversation that was going keeps what it had");
  assert.match(
    unquiet(first.text),
    new RegExp(`works on the project in ${s.project}\\. .*whoever coordinates the work, that is Alpha`),
  );
  const [second] = await s.say(s.room, "two");
  assert.deepEqual([second.modelSelection, second.freshContext], [undefined, undefined], "it is there already");

  const topic = await s.make("site › menu", { parentId: s.room.id });
  assert.deepEqual(accountsOf(await s.say(topic, "three")), [copy]);

  const [elsewhere] = await s.say(other, "four");
  assert.equal(elsewhere.modelSelection, undefined);
  assert.doesNotMatch(elsewhere.text, /works on the project/);
  assert.equal(s.threads["main-alpha"]!.modelSelection.instanceId, "claudeAgent");
  assert.deepEqual(s.accounts.claudeAgent, ACCOUNT);
  assert.deepEqual(s.written, [["upsert", copy]], "one write, and never of the account itself");

  // The owner changed the account in T3: its copy follows with the next message.
  s.accounts.claudeAgent.config.binaryPath = "/opt/newer claude";
  await s.say(s.room, "five");
  assert.equal(s.accounts[copy].config.binaryPath, "/opt/newer claude");
});

test("with the switch off a saved folder isn't used and nothing is asked of T3 about it", async (t) => {
  const s = await setup(t);
  await s.folders.set(s.room, s.project);
  s.facts.enabled = false;
  const [message] = await s.say(s.room, "one");
  assert.deepEqual([message.modelSelection, message.freshContext], [undefined, undefined]);
  assert.doesNotMatch(message.text, /works on the project/);
  assert.deepEqual(s.written, []);
  const view = (await s.folders.view((await s.rooms.get(s.room.id))!))!;
  assert.deepEqual([view.usable, view.reason], [false, "off"]);
  await assert.rejects(s.folders.set(s.room, s.project), { code: "off", status: 409 });
});

test("a changed or cleared folder is forgotten: the conversation starts over, told again what was said in the room", async (t) => {
  const s = await setup(t);
  const second = path.join(s.root, "second");
  mkdirSync(second);
  const room = await s.folders.set(s.room, s.project);
  await s.say(room, "remember the colour blue");
  await s.folders.set(room, second);
  const [changed] = await s.say(room, "next");
  assert.deepEqual([changed.modelSelection.instanceId, changed.freshContext], [copyId("claudeAgent", second), true]);
  assert.match(changed.text, /remember the colour blue/);
  await s.folders.set(room, null);
  const [cleared] = await s.say(room, "last");
  assert.deepEqual([cleared.modelSelection.instanceId, cleared.freshContext], ["claudeAgent", true]);
  assert.match(cleared.text, /remember the colour blue/);
  assert.doesNotMatch(cleared.text, /works on the project/);
  const [after] = await s.say(room, "and on");
  assert.deepEqual([after.modelSelection, after.freshContext], [undefined, undefined], "once");
});

test("isolation turned on, or the folder gone, takes the room back to the bots' own account", async (t) => {
  for (const [breaks, reason] of [
    [(s: any) => (s.facts.isolated = true), "isolated"],
    [(s: any) => rmSync(s.project, { recursive: true }), "missing"],
    [(s: any) => (s.facts.alone = false), "people"],
  ] as const) {
    const s = await setup(t);
    const room = await s.folders.set(s.room, s.project);
    await s.say(room, "one");
    breaks(s);
    const [message] = await s.say(room, "two");
    assert.deepEqual([message.modelSelection.instanceId, message.freshContext], ["claudeAgent", true], reason);
    const view = (await s.folders.view(room))!;
    assert.deepEqual([view.usable, view.reason, view.members[0]!.loads], [false, reason, false]);
    assert.ok(view.message);
  }
});

test("whatever fails in T3, the bot answers on its own account", async (t) => {
  for (const fails of ["server.getSettings", "server.updateSettings"]) {
    const s = await setup(t);
    const room = await s.folders.set(s.room, s.project);
    s.t3.fails = fails;
    const [message] = await s.say(room, "one");
    assert.equal(message.modelSelection, undefined, fails);
    s.t3.fails = null;
    assert.deepEqual(accountsOf(await s.say(room, "two")), [copyId("claudeAgent", s.project)], "and is back with T3");
  }
});

test("an account T3 has switched off for the bot's project leaves the bot answering on its own", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  s.t3.off = copyId("claudeAgent", s.project);
  const [message] = await s.say(room, "one");
  assert.equal(message.modelSelection.instanceId, "claudeAgent");
});

test("a bot that isn't on Claude, or whose account can't be copied, or on another computer, works without it and the view says which", async (t) => {
  const s = await setup(t);
  s.accounts.secret = { ...ACCOUNT, environment: [{ name: "K", valueRedacted: true }] };
  const room = await s.folders.set(await s.make("mixed", { members: BOTS }), s.project);
  for (const [slug, model] of [
    ["alpha", on("codex", "gpt")],
    ["beta", on("secret")],
    ["gamma", on("claudeAgent")],
  ] as const) {
    s.threads[slug] = { id: slug, modelSelection: model };
    await s.rooms.setMember(room.id, slug, { threadId: slug, status: "ready", model });
  }
  s.facts.away.add("gamma");
  const messages = await s.say(room, "@Alpha @Beta @Gamma hi");
  const by = Object.fromEntries(messages.map((message) => [message.threadId, message]));
  for (const slug of ["alpha", "beta", "gamma"]) assert.equal(by[slug].modelSelection, undefined);
  assert.match(by.alpha.text, /works on the project/, "it is told of the folder all the same");
  assert.doesNotMatch(by.gamma.text, /works on the project/, "it has no such folder there");
  assert.deepEqual((await s.folders.view((await s.rooms.get(room.id))!))!.members, [
    { slug: "alpha", loads: false, reason: "provider" },
    { slug: "beta", loads: false, reason: "account" },
    { slug: "gamma", loads: false, reason: "computer" },
  ]);
});

test("a copy goes when no room uses it, never from under a conversation, and never leaves a routine on it", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  await s.say(room, "one");
  const copy = copyId("claudeAgent", s.project);
  const thread = Object.values(s.threads).find((one) => one.modelSelection.instanceId === copy)!;
  s.threads.helper = { id: "helper", modelSelection: on(copy), busy: true };
  s.tasks.push({ id: "daily", title: "Daily", modelSelection: on(copy) });
  await s.folders.tidy();
  assert.ok(s.accounts[copy], "the room uses it");
  assert.equal(s.tasks[0].modelSelection.instanceId, "claudeAgent", "a routine's conversations aren't the room's");

  await s.folders.set(room, null);
  await s.folders.tidy();
  assert.equal(thread.modelSelection.instanceId, "claudeAgent");
  assert.ok(s.accounts[copy], "a helper is still at work on it");
  s.threads.helper.busy = false;
  await s.folders.tidy();
  assert.deepEqual(Object.keys(s.accounts), ["claudeAgent", "codex"]);
  assert.deepEqual(s.forgotten, [copy]);
  assert.deepEqual(accountsOf(await s.say(room, "two")), [null], "the room goes on");
});

test("what can't be a room's folder is refused with why", async (t) => {
  const s = await setup(t);
  const file = path.join(s.root, "a-file");
  writeFileSync(file, "x");
  for (const [given, code] of [
    ["relative/path", "path"],
    ["", "path"],
    [7, "path"],
    ["/a\nb", "path"],
    [path.join(s.root, "nope"), "missing"],
    [file, "not-folder"],
    [homedir(), "refused"],
    ["/", "refused"],
  ] as const)
    await assert.rejects(s.folders.set(s.room, given), { code }, String(given));
  if (process.getuid?.() !== 0) {
    const shut = path.join(s.root, "shut");
    mkdirSync(shut, { mode: 0 });
    await assert.rejects(s.folders.set(s.room, shut), { code: "unreadable" });
    chmodSync(shut, 0o700);
  }
  s.facts.alone = false;
  await assert.rejects(s.folders.set(s.room, s.project), { code: "people", status: 409 });
  s.facts.alone = true;
  s.facts.isolated = true;
  await assert.rejects(s.folders.set(s.room, s.project), { code: "isolated", status: 409 });
  s.facts.isolated = false;
  const topic = await s.make("topic", { parentId: s.room.id });
  await assert.rejects(s.folders.set(topic, s.project), { code: "topic", status: 400 });
  assert.equal((await s.rooms.get(s.room.id))!.folder, undefined);
});

test("the store takes a folder only by its own way in, and drops one the file has that isn't a path", async (t) => {
  const s = await setup(t);
  const made = await s.rooms.create({ name: "x", members: BOTS.slice(0, 2), folder: "/a" } as never);
  assert.equal((await s.rooms.update(made.id, { folder: "/a" })).folder, undefined);
  await s.rooms.setFolder(made.id, s.project);
  const file = path.join(s.root, "rooms.json");
  assert.equal((await createRooms({ file }).get(made.id))!.folder, s.project);
  const saved = {
    version: 1,
    rooms: [
      { ...made, folder: "../up" },
      { ...made, id: "b", parentId: made.id, folder: "/a" },
    ],
  };
  writeFileSync(file, JSON.stringify(saved));
  assert.deepEqual(
    (await createRooms({ file }).list()).map((room) => room.folder),
    [undefined, undefined],
  );
});

test("only the server's owner gives, changes or takes away a folder, and the room's view says how it stands", async (t) => {
  const s = await setup(t);
  type Asked = { method: string; headers: object; body?: unknown; owner?: boolean };
  let changed = 0;
  const routes = createRoomRoutes<any, any>({
    rooms: s.rooms,
    engine: s.engine,
    rpc: s.t3 as never,
    bots: async () => [...roster.values()],
    launch: async () => ({}),
    send: (res, status, body) => Object.assign(res, { status, body }),
    readBody: async (req) => req.body,
    requireJson: () => {},
    checkOrigin: () => true,
    folders: { ...s.folders, mine: (req: Asked) => req.owner !== false, changed: () => void changed++ },
  });
  const ask = async (method: string, at: string, more: Partial<Asked> = {}, as: object = {}) => {
    const res: any = {};
    await routes.handle({ method, headers: {}, ...more }, res, new URL(`http://x/api/rooms/${at}`), as);
    return res;
  };
  const at = `${s.room.id}/folder`;
  const body = { path: `${s.project}/` };
  const key = { name: "bridge", pace: (deliver: () => Promise<unknown>) => deliver() };
  for (const [more, as] of [
    [{ owner: false }, {}],
    [{}, { person: {} }],
    [{}, { key }],
  ] as const)
    for (const method of ["PUT", "DELETE"]) {
      const res = await ask(method, at, { body, ...more }, as);
      assert.deepEqual([res.status, res.body.code], [403, "server-owner-only"]);
    }
  assert.equal("folder" in (await ask("GET", s.room.id)).body.room, false, "a room without one is as it was");
  const refused = await ask("PUT", at, { body: { path: "x" } });
  assert.deepEqual([refused.status, refused.body.code], [400, "path"]);
  const given = await ask("PUT", at, { body });
  assert.equal(given.status, 200, JSON.stringify(given.body));
  assert.deepEqual(given.body.room.folder, {
    path: s.project,
    usable: true,
    members: [
      { slug: "alpha", loads: true },
      { slug: "beta", loads: true },
    ],
  });
  const topic = await s.make("topic", { parentId: s.room.id });
  assert.equal((await ask("GET", topic.id)).body.room.folder.path, s.project, "a topic shows its room's");
  const list = (await ask("GET", "")).body.rooms;
  assert.equal(JSON.stringify(list).includes(s.project), false);
  assert.equal("folder" in (await ask("DELETE", at)).body.room, false);
  assert.equal(changed, 2);
});

const bwrap = bwrapStatus();
test(
  "isolation on and off with a copy there: each account starts its own Claude every time, and a wrapper is never wrapped",
  { skip: bwrap.ok ? false : bwrap.reason },
  async (t) => {
    const s = await setup(t);
    const home = path.join(s.root, "home");
    const kinbotHome = path.join(home, ".kinbot");
    const bin = path.join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const claude = path.join(bin, "own-claude");
    writeFileSync(claude, '#!/bin/sh\necho "own ${KINBOT_ISOLATED:-loose} $*"\nexit 7\n', { mode: 0o755 });
    s.accounts.claudeAgent.config = { binaryPath: claude };
    const paths = {
      home,
      kinbotHome,
      botsRoot: path.join(kinbotHome, "bots"),
      vaultFile: path.join(kinbotHome, "vault.enc"),
      vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    };
    for (const dir of [path.join(home, ".claude"), ...isolationPlan(paths).required])
      mkdirSync(dir, { recursive: true });
    const isolation = createIsolation({
      paths,
      rpc: async () => s.t3,
      platform: "linux",
      claudeSearchPath: "/usr/bin",
      onChange: async () => {
        if (s.facts.isolated) await s.folders.tidy();
      },
      beforeOn: async () => void (s.facts.isolated = true),
    });
    const start = (id: string) => {
      const run = spawnSync(s.accounts[id].config.binaryPath, ["-p", "hi there"], {
        cwd: s.project,
        encoding: "utf8",
        env: { HOME: home, PATH: "/usr/bin:/bin" },
      });
      return `${run.stdout.trim()} ${run.status}${run.stderr}`;
    };
    const room = await s.folders.set(s.room, s.project);
    await s.say(room, "one");
    const copy = copyId("claudeAgent", s.project);
    const before = structuredClone(s.accounts);
    assert.equal(start(copy), "own loose -p hi there 7");

    // The conversation is still at work when the switch goes on: its account stays, in a wrapper of its own.
    const thread = Object.values(s.threads).find((one) => one.modelSelection.instanceId === copy)!;
    thread.busy = true;
    assert.equal((await isolation.enable()).error, null);
    for (const id of ["claudeAgent", copy]) assert.equal(start(id), "own 1 -p hi there 7", id);
    await isolation.enable();
    isolation.refresh(); // the gateway starts again
    assert.equal(start(copy), "own 1 -p hi there 7");
    s.facts.isolated = false;
    await isolation.disable();
    assert.deepEqual(s.accounts, before, "both are as they were");

    thread.busy = false;
    assert.equal((await isolation.enable()).error, null);
    assert.equal(s.accounts[copy], undefined, "with nobody on it, it goes as the switch goes on");
    assert.equal(start("claudeAgent"), "own 1 -p hi there 7");
    s.facts.isolated = false;
    await isolation.disable();
    assert.equal(start("claudeAgent"), "own loose -p hi there 7");
  },
);
