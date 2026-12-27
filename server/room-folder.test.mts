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
import { copyId, copyOf, createRoomFolders, leftToRead, type FolderRefusal } from "./room-folder.mts";
import { setOwnerLanguage, tr } from "./owner-language.mts";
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
  const off: Record<string, Record<string, { enabled: boolean }>> = {};
  type Thread = { id: string; modelSelection: any; busy?: boolean; lineage?: any; status?: string } & Record<
    string,
    any
  >;
  const threads: Record<string, Thread> = {
    "main-alpha": { id: "main-alpha", modelSelection: on("claudeAgent") },
  };
  const tasks: any[] = [];
  const messages: any[] = [];
  const written: any[] = [];
  const t3 = realT3({
    fails: null as string | null,
    off: null as string | null,
    slow: null as Promise<void> | null,
    async call(tag: string, payload: any): Promise<any> {
      if (t3.fails === tag) throw new Error("T3 went away");
      if (tag === "server.getSettings")
        return {
          providerInstances: structuredClone(accounts),
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(off).map(([projectId, providerInstances]) => [projectId, { providerInstances }]),
          ),
        };
      if (tag === "server.updateSettings") {
        const { operation, instanceId, instance } = payload.providerInstanceMutation;
        assert.ok(instanceId.length <= 64, "T3 takes no longer id");
        written.push([operation, instanceId]);
        if (operation === "remove") delete accounts[instanceId];
        else accounts[instanceId] = structuredClone(instance);
        return {};
      }
      if (tag === "scheduledTasks.upsert") {
        const task = tasks.find((one) => one.id === payload.id);
        if (!task && payload.requireExisting) throw new Error("Schedule task not found.");
        if (task) Object.assign(task, payload);
        else tasks.push(payload);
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
      await t3.slow;
      const next = command.modelSelection ?? thread.modelSelection;
      if (!accounts[next.instanceId] || next.instanceId === t3.off)
        throw new Error(`Provider instance "${next.instanceId}" is disabled for project`);
      thread.modelSelection = next;
      if (command.type === "message.dispatch") messages.push(command);
      return {};
    },
  });
  return { t3, accounts, off, threads, tasks, messages, written };
}

async function setup(t: TestContext) {
  const root = testDir("room-folder-");
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 })); // Windows: something may still be saved in it
  const project = path.join(root, "My project");
  mkdirSync(project);
  const facts = {
    enabled: true,
    isolated: false,
    alone: true,
    away: new Set<string>(),
    fresh: true,
    made: 0,
    breaks: false,
    refused: null as FolderRefusal | null,
  };
  const world = fakeT3();
  const rooms = createRooms({ file: path.join(root, "rooms.json") });
  const forgotten: string[] = [];
  const deps: Parameters<typeof createRoomFolders>[0] = {
    rooms,
    enabled: async () => facts.enabled,
    isolated: () => facts.isolated,
    alone: async () => facts.alone,
    refuse: async (folder) => {
      if (facts.breaks) throw new Error("the disk went away");
      return (await holdsHome(folder)) ? { why: "home" } : facts.refused;
    },
    here: async (slug) => !facts.away.has(slug),
    modelOf: async () => on("claudeAgent"),
    projectOf: async (slug) => `project-${slug}`,
    made: () => void facts.made++,
    rpc: async () => world.t3,
    exclusive: (change) => change(),
    forget: async (id) => void forgotten.push(id),
    threads: async () => Object.values(world.threads),
    tasks: async () => structuredClone(world.tasks),
    startsFresh: async () => facts.fresh,
    now: () => Infinity, // the view asks each time
  };
  const folders = createRoomFolders(deps);
  const foldersWith = (more: Partial<typeof deps>) => createRoomFolders({ ...deps, ...more });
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
  return { root, project, facts, ...world, rooms, folders, foldersWith, engine, say, make, room, forgotten };
}
const accountsOf = (messages: any[]) => messages.map((message) => message.modelSelection?.instanceId ?? null);

test("a copy of an account is that account with the folder loaded, and nothing else", () => {
  const folder = `/home/x/it's "q" $a \`b\` \\c`;
  const copy = copyOf(ACCOUNT, folder)!;
  assert.deepEqual(copy, {
    ...ACCOUNT,
    displayName: `Claude · ${path.basename(folder)}`,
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
  assert.ok(unquiet(first.text).includes(`works on the project in ${s.project}. `));
  assert.match(unquiet(first.text), /whoever coordinates the work, that is Alpha/);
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
  const lineage = { parentThreadId: thread.id, relationshipToParent: "subagent" };
  s.threads.helper = { id: "helper", modelSelection: on(copy), busy: true, lineage };
  s.tasks.push({ id: "daily", title: "Daily", modelSelection: on(copy) });
  await s.folders.tidy();
  assert.ok(s.accounts[copy], "the room uses it");
  assert.equal(s.tasks[0].modelSelection.instanceId, "claudeAgent", "a routine's conversations aren't the room's");

  await s.folders.set(room, null);
  await s.folders.tidy();
  assert.equal(thread.modelSelection.instanceId, "claudeAgent");
  assert.ok(s.accounts[copy], "a helper is still at work on it");
  s.threads.helper!.busy = false;
  await s.folders.tidy();
  assert.ok(s.accounts[copy], "nothing is on it now, and a message may be on its way");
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
    [path.parse(homedir()).root, "refused"],
  ] as const)
    await assert.rejects(s.folders.set(s.room, given), { code }, String(given));
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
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
  const stopped: string[] = [];
  let madeFor: string | null = null;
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
    stopWork: async (room) => void stopped.push(room.id),
    folders: {
      ...s.folders,
      mine: (req: Asked) => req.owner !== false,
      changed: () => void changed++,
      keys: (ids) => (madeFor && ids.includes(madeFor) ? ["bridge"] : []),
    },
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
  // An access key's program isn't told of the folder, and what it sends, maybe other people's words, isn't taken.
  for (const id of [s.room.id, topic.id]) {
    const read = await ask("GET", id, {}, { key });
    assert.equal(read.status, 200);
    assert.equal(JSON.stringify(read.body).includes(s.project), false);
    const sent = await ask("POST", `${id}/messages`, { body: { text: "hi" } }, { key });
    assert.deepEqual([sent.status, sent.body.code], [409, "room-folder"]);
  }
  assert.equal("keys" in given.body, false);
  assert.deepEqual(stopped.splice(0), [s.room.id], "nothing was changed by what was refused");
  for (const id of [s.room.id, topic.id]) {
    madeFor = id;
    const again = await ask("PUT", at, { body });
    assert.deepEqual(again.body.keys, ["bridge"]);
    assert.match(again.body.message, /bridge/);
  }
  s.facts.enabled = false;
  assert.equal((await ask("POST", `${s.room.id}/messages`, { body: { text: "hi" } }, { key })).status, 202);
  s.facts.enabled = true;
  const list = (await ask("GET", "")).body.rooms;
  assert.equal(JSON.stringify(list).includes(s.project), false);
  assert.deepEqual(stopped, [], "the same folder again stops nothing");
  assert.equal("folder" in (await ask("DELETE", at)).body.room, false);
  assert.deepEqual(stopped.toSorted(), [s.room.id, topic.id].toSorted());
  assert.equal(changed, 2);
});

test("the folder of a bot made from a project is refused, also when the bot is made after the room had it", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  await s.say(room, "one");
  s.facts.refused = { why: "bot", bot: "Gamma" };
  await assert.rejects(s.folders.set(s.room, s.project), { code: "bot", status: 409, message: /already is Gamma's/ });
  const [message] = await s.say(room, "two");
  assert.deepEqual([message.modelSelection.instanceId, message.freshContext], ["claudeAgent", true]);
  assert.doesNotMatch(message.text, /works on the project/);
  assert.equal((await s.folders.view(room))!.reason, "bot");
});

test("what can't be a room's folder is said in the room's words, in the owner's language", async (t) => {
  const s = await setup(t);
  t.after(() => setOwnerLanguage({ language: "en" }));
  for (const language of ["en", "pt-BR"]) {
    setOwnerLanguage({ language });
    for (const why of ["home", "bots", "holds-bots", "link"] as const) {
      s.facts.refused = { why };
      await assert.rejects(s.folders.set(s.room, s.project), (error: any) => {
        assert.equal(error.code, "refused");
        assert.equal(error.message, tr(`roomFolder.refused.${why}`));
        assert.doesNotMatch(error.message, /T3|Bots folder|roomFolder/);
        return true;
      });
    }
    s.facts.refused = { why: "unreadable" };
    await assert.rejects(s.folders.set(s.room, s.project), { code: "unreadable" });
  }
});

test("the rules that don't load with the folder are named to the bots, only those that are there", async (t) => {
  const s = await setup(t);
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(s.project, file)), { recursive: true });
    writeFileSync(path.join(s.project, file), text);
  };
  const room = await s.folders.set(s.room, s.project);
  const [none] = await s.say(room, "one");
  assert.doesNotMatch(none.text, /don't load by themselves/);
  put("docs/style.md", "@docs/deep.md");
  put("docs/deep.md", "x");
  put(".claude/more.md", "x");
  put("secret.md", "x");
  writeFileSync(path.join(s.root, "outside.md"), "x");
  put(
    "CLAUDE.md",
    "See @docs/style.md, and @nope.md @../outside.md @docs me@secret.md `@secret.md`\n```\n@secret.md\n```\n",
  );
  put(".claude/CLAUDE.md", "@more.md");
  assert.deepEqual(await leftToRead(s.project), ["docs/style.md", ".claude/more.md"]);
  put("AGENTS.md", "x");
  const [told] = await s.say(room, "two");
  assert.match(
    unquiet(told.text),
    /read these files in its folder.*: AGENTS\.md, docs\/style\.md, \.claude\/more\.md\n/,
  );
});

test("a folder that can't be checked now takes the message to the bot's own account, and nothing starts over", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  await s.say(room, "one");
  const kept = (await s.rooms.get(room.id))!.members[0]!.folder;
  s.facts.breaks = true;
  assert.equal((await s.folders.view(room))!.reason, "unreadable", "the room still opens");
  const [message] = await s.say(room, "two");
  assert.deepEqual([message.modelSelection.instanceId, message.freshContext], ["claudeAgent", undefined]);
  assert.deepEqual((await s.rooms.get(room.id))!.members[0]!.folder, kept);
  s.facts.breaks = false;
  const [back] = await s.say(room, "three");
  assert.deepEqual(
    [back.modelSelection.instanceId, back.freshContext],
    [copyId("claudeAgent", s.project), undefined],
    "the same conversation, with the folder",
  );
});

test("with the folder gone and T3 not saying where the conversation is, the message doesn't go on the copy", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  await s.say(room, "one");
  const [member] = (await s.rooms.get(room.id))!.members;
  s.t3.fails = "orchestration.getThreadProjection";
  assert.equal((await s.folders.turn(room, member!))!.folder, s.project, "with the folder there it goes on");
  rmSync(s.project, { recursive: true });
  await assert.rejects(s.folders.turn(room, member!), /couldn't be taken out of the old one/);
  // One that changes model says the account itself.
  assert.deepEqual((await s.folders.turn(room, member!, on("claudeAgent", "claude-sonnet-5-6")))!.selection, {
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-6",
  });
});

test("a routine goes back to its account as it is at that moment, and one deleted meanwhile stays deleted", async (t) => {
  const s = await setup(t);
  await s.folders.set(s.room, s.project);
  await s.say(s.room, "one");
  const copy = copyId("claudeAgent", s.project);
  const task = (id: string) => ({ id, title: id, enabled: true, runCount: 3, modelSelection: on(copy) });
  s.tasks.push(task("off"), task("gone"), task("cut"));
  // Each is changed as soon as the list was read once, and the last between its own reading and the save.
  let read = 0;
  const saved: any[] = [];
  const { call } = s.t3;
  s.t3.call = async (tag: string, payload: any) => {
    if (tag === "scheduledTasks.upsert") {
      saved.push(payload);
      if (payload.id === "cut")
        s.tasks.splice(
          s.tasks.findIndex((one) => one.id === "cut"),
          1,
        );
    }
    return call(tag, payload);
  };
  const folders = s.foldersWith({
    tasks: async () => {
      const list = structuredClone(s.tasks);
      if (!read++) {
        s.tasks[0].enabled = false;
        s.tasks.splice(1, 1);
      }
      return list;
    },
  });
  await folders.tidy();
  assert.deepEqual(
    s.tasks.map(({ id, enabled, modelSelection }) => [id, enabled, modelSelection.instanceId]),
    [["off", false, "claudeAgent"]],
  );
  assert.deepEqual(
    saved.map(({ id, requireExisting, runCount }) => [id, requireExisting, runCount]),
    [
      ["off", true, undefined],
      ["cut", true, undefined],
    ],
  );
});

test("a copy a message is going to stays, from before T3 has it until its conversation is on it", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  const copy = copyId("claudeAgent", s.project);
  let go!: () => void;
  s.t3.slow = new Promise((resolve) => (go = resolve));
  const said = s.say(room, "one");
  while (!s.accounts[copy]) await new Promise((resolve) => setTimeout(resolve, 5));
  await s.folders.set(room, null);
  for (let look = 0; look < 3; look++) await s.folders.tidy();
  assert.ok(s.accounts[copy], "T3 hasn't taken it yet");
  s.t3.slow = null;
  go();
  const [message] = await said;
  assert.equal(message.modelSelection.instanceId, copy);

  // In the queue behind another answer: T3 lists the account of the one that is going, and names the copy in the history.
  const thread = Object.values(s.threads).find((one) => one.modelSelection.instanceId === copy)!;
  Object.assign(thread, {
    modelSelection: on("claudeAgent"),
    status: "queued",
    activityRunStatus: "running",
    providerInstanceHistory: ["claudeAgent", copy],
  });
  for (let look = 0; look < 3; look++) await s.folders.tidy();
  assert.ok(s.accounts[copy], "the queued message names it");
  Object.assign(thread, { status: "completed", activityRunStatus: null });
  await s.folders.tidy();
  assert.ok(s.accounts[copy], "one look isn't enough");
  await s.folders.tidy();
  assert.equal(s.accounts[copy], undefined);
});

test("an account that is off in the bot's project gets no copy there, and a new copy is told of once", async (t) => {
  const s = await setup(t);
  const room = await s.folders.set(s.room, s.project);
  s.off["project-alpha"] = { claudeAgent: { enabled: false } };
  const messages = await s.say(room, "@Alpha @Beta hi");
  assert.deepEqual(accountsOf(messages), [null, copyId("claudeAgent", s.project)]);
  assert.deepEqual(
    (await s.folders.view(room))!.members.map(({ loads, reason }) => [loads, reason]),
    [
      [false, "account"],
      [true, undefined],
    ],
  );
  assert.equal(s.facts.made, 1);
  await s.say(room, "@Beta again");
  assert.equal(s.facts.made, 1);
});

test("a conversation on a copy that isn't of a room with that folder goes back to its account", async (t) => {
  const s = await setup(t);
  const second = path.join(s.root, "second");
  mkdirSync(second);
  const room = await s.folders.set(s.room, s.project);
  const topic = await s.make("site › menu", { parentId: room.id });
  const other = await s.folders.set(await s.make("other"), second);
  for (const one of [room, topic, other]) await s.say(one, "one");
  const threadOf = async (of: Room) => (await s.rooms.get(of.id))!.members[0]!.threadId!;
  const copy = copyId("claudeAgent", s.project);
  const helper = (parentThreadId: string, relationshipToParent = "subagent") => ({
    modelSelection: on(copy),
    lineage: { parentThreadId, relationshipToParent },
  });
  const [mine, its, others] = [await threadOf(room), await threadOf(topic), await threadOf(other)];
  Object.assign(s.threads, {
    helper: { id: "helper", ...helper(its) },
    deeper: { id: "deeper", ...helper("helper") },
    fork: { id: "fork", ...helper(mine, "fork") },
    routine: { id: "routine", modelSelection: on(copy) },
    delegated: { id: "delegated", ...helper("main-alpha") },
    stray: { id: "stray", ...helper(others) }, // of a room, with another folder
  });
  await s.folders.tidy();
  const where = Object.fromEntries(Object.values(s.threads).map((one) => [one.id, one.modelSelection.instanceId]));
  for (const id of [mine, its, "helper", "deeper"]) assert.equal(where[id], copy, id);
  for (const id of ["fork", "routine", "delegated", "stray"]) assert.equal(where[id], "claudeAgent", id);
  assert.equal(where[others], copyId("claudeAgent", second));
  // The bot left the room.
  await s.rooms.update(room.id, { members: BOTS.slice(1) });
  await s.folders.tidy();
  assert.equal(s.threads[mine]!.modelSelection.instanceId, "claudeAgent");
});

test("the copy of an account that is gone goes too, though a conversation is on it, but not while it answers", async (t) => {
  const s = await setup(t);
  s.accounts.work = structuredClone(ACCOUNT);
  const copy = copyId("work", s.project);
  const room = await s.folders.set(s.room, s.project);
  s.accounts[copy] = structuredClone(ACCOUNT);
  s.threads.old = { id: "old", modelSelection: on(copy), status: "running", busy: true };
  delete s.accounts.work;
  await s.folders.tidy();
  assert.ok(s.accounts[copy]);
  s.threads.old.status = "completed";
  await s.folders.tidy();
  assert.equal(s.accounts[copy], undefined);
  assert.deepEqual(s.forgotten, [copy]);
  assert.equal((await s.rooms.get(room.id))!.folder, s.project);
});

test("a program's message that waited while the room got its folder doesn't run; a person's does", async (t) => {
  const s = await setup(t);
  let go!: () => void;
  s.t3.slow = new Promise((resolve) => (go = resolve));
  const first = await s.engine.send(s.room.id, { text: "one" });
  const key = await s.engine.send(s.room.id, { text: "from a program", fromKey: "bridge" });
  const last = await s.engine.send(s.room.id, { text: "three" });
  await s.folders.set(s.room, s.project);
  s.t3.slow = null;
  go();
  const status = async (id: string) => (await s.rooms.get(s.room.id))!.turns.find((turn) => turn.id === id)!.status;
  for (let waited = 0; waited < 400 && (await status(last.turn.id)) !== "done"; waited++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(await Promise.all([first, key, last].map(({ turn }) => status(turn.id))), [
    "done",
    "failed",
    "done",
  ]);
  // Nor is it asked in that turn. It is still in the room's history, as a program's words.
  assert.equal(s.messages.length, 2);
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
    await s.folders.tidy();
    assert.equal(s.accounts[copy], undefined, "with nobody on it, it goes once the switch is on");
    assert.equal(start("claudeAgent"), "own 1 -p hi there 7");
    s.facts.isolated = false;
    await isolation.disable();
    assert.equal(start("claudeAgent"), "own loose -p hi there 7");
  },
);
