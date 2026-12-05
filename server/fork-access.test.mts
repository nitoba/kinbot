// fork: where a bot's access level lives (operator state, not its own bot.json), how it reaches T3's runtime mode,
// and the route that changes it.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createAccessLevelStore, createAccessReconciler, withLevel, withLevels, withoutLevel } from "./fork-access.mts";
import { createAccessRoutes } from "./fork-access-routes.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { launchMain } from "./provisioner.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, validateMembers, DEFAULT_SETTINGS } from "./rooms.mts";
import { resolveMemberLaunch } from "./rooms-threads.mts";

const save = async () => ({}) as never;

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "fork-access-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("the store keeps levels in its own file, ignores junk and clears with null", async (t) => {
  const file = path.join(await tempDir(t), ".botapp", "access-levels.json");
  const store = createAccessLevelStore({ file });
  assert.deepEqual(await store.all(), {});
  await store.set("alpha", "ask-first");
  await store.set("beta", "full-access");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { alpha: "ask-first", beta: "full-access" });
  await store.set("alpha", null);
  assert.deepEqual(await store.all(), { beta: "full-access" });
  await store.remove("beta");
  await store.remove("ghost");
  assert.deepEqual(await store.all(), {});
  await writeFile(file, JSON.stringify({ alpha: "root", beta: 3, gamma: "auto-review" }));
  assert.deepEqual(await store.all(), { gamma: "auto-review" }, "an entry nobody can interpret is no level");
  await writeFile(file, "{ not json");
  await assert.rejects(store.all(), /won't guess/);
  await assert.rejects(store.set("alpha", "ask-first"), /won't guess/, "a damaged file is never written over");
});

test("a bot that writes accessLevel into its own bot.json gets no access from it", async (t) => {
  const botsRoot = await tempDir(t);
  await mkdir(path.join(botsRoot, "alpha", ".bot"), { recursive: true });
  const botJson = path.join(botsRoot, "alpha", ".bot", "bot.json");
  const writeBotJson = (extra: object) =>
    writeFile(botJson, JSON.stringify({ name: "Alpha", createdAt: "2026-01-01T00:00:00Z", ...extra }));
  await writeBotJson({});
  const registry = createMainBotRegistry({ botsRoot });
  const store = createAccessLevelStore({ file: path.join(botsRoot, ".botapp", "access-levels.json") });
  const shown = async () => (await withLevels(await registry.list(), store)).find((bot) => bot.slug === "alpha")!;

  await store.set("alpha", "ask-first");
  await writeBotJson({ accessLevel: "full-access" });
  assert.equal((await shown()).accessLevel, "ask-first", "the saved level wins over what the bot wrote");
  await store.set("alpha", null);
  assert.equal((await shown()).accessLevel, undefined, "with no saved level the bot's own value is not read");
  const mode = await (async () => {
    const launches: Array<{ runtimeMode: string }> = [];
    const client = { call: async (_tag: string, payload: { runtimeMode: string }) => void launches.push(payload) };
    await launchMain(client as never, await shown(), { autoReview: true }, null, async () => ({}) as never);
    return launches[0].runtimeMode;
  })();
  assert.equal(mode, "auto", "the provisioner launches the main thread at the default, not at the bot's claim");
});

test("withLevel and withoutLevel drop only the level", () => {
  assert.deepEqual(withLevel({ slug: "a", accessLevel: "full-access" }, {}), { slug: "a" });
  assert.deepEqual(withLevel({ slug: "a" }, { a: "ask-first" }), { slug: "a", accessLevel: "ask-first" });
  assert.deepEqual(withoutLevel({ name: "A", accessLevel: "full-access" }), { name: "A" });
  assert.deepEqual(withoutLevel({ name: "A" }), { name: "A" });
});

const projection = (runtimeMode: string) => ({ call: async () => ({ thread: { runtimeMode } }) });

test("a room thread follows the bot's level, else the global default, never the main thread's mode", async () => {
  const settings = { model: "inherit" } as never;
  const bot = { slug: "a", name: "A", projectId: "p", mainThreadId: "t" };
  const own = await resolveMemberLaunch({
    rpc: projection("auto-accept-edits"),
    bot: { ...bot, accessLevel: "ask-first" },
    settings,
    defaults: { runtimeMode: "auto" },
  });
  assert.equal(own.runtimeMode, "approval-required");
  const followsDefault = await resolveMemberLaunch({
    rpc: projection("auto-accept-edits"),
    bot,
    settings,
    defaults: { runtimeMode: "full-access" },
  });
  assert.equal(followsDefault.runtimeMode, "full-access", "the main thread's stale mode is not inherited");
  const fresh = await resolveMemberLaunch({
    rpc: projection("x"),
    bot: { ...bot, mainThreadId: null, accessLevel: "full-access" },
    settings,
    defaults: { runtimeMode: "auto" },
  });
  assert.equal(fresh.runtimeMode, "full-access");
});

test("a bot's main thread launches with its own level, and with the global setting without one", async () => {
  const launches: Array<{ runtimeMode: string }> = [];
  const client = {
    call: async (_tag: string, payload: { runtimeMode: string }) => void launches.push(payload),
  } as never;
  const bot = { slug: "a", name: "A", projectId: "p" } as never;
  await launchMain(
    client,
    { ...(bot as object), accessLevel: "ask-first" } as never,
    { autoReview: false },
    null,
    save,
  );
  await launchMain(client, bot, { autoReview: false }, null, save);
  await launchMain(client, bot, { autoReview: true }, null, save);
  assert.deepEqual(
    launches.map((launch) => launch.runtimeMode),
    ["approval-required", "full-access", "auto"],
  );
});

const noDelay = async () => {};

// A fake T3: threads with a mode, a shell listing them, and a dispatch that can be delayed.
type FakeThread = { id: string; projectId: string; runtimeMode: string; archivedAt?: string | null };
async function world(t: TestContext, { autoReview = true }: { autoReview?: boolean } = {}) {
  const dir = await tempDir(t);
  const store = createAccessLevelStore({ file: path.join(dir, "access-levels.json") });
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const bots = [
    { slug: "alpha", name: "Alpha", projectId: "project-alpha", mainThreadId: "main-alpha" },
    { slug: "beta", name: "Beta", projectId: "project-beta", mainThreadId: "main-beta" },
  ];
  const threads: FakeThread[] = [
    { id: "main-alpha", projectId: "project-alpha", runtimeMode: "auto" },
    { id: "chat-alpha", projectId: "project-alpha", runtimeMode: "auto-accept-edits" },
    { id: "old-alpha", projectId: "project-alpha", runtimeMode: "auto", archivedAt: "2026-01-01T00:00:00Z" },
    { id: "room-alpha", projectId: "project-alpha", runtimeMode: "auto" },
    { id: "main-beta", projectId: "project-beta", runtimeMode: "auto" },
    { id: "chat-beta", projectId: "project-beta", runtimeMode: "auto" },
    { id: "room-beta", projectId: "project-beta", runtimeMode: "auto" },
  ];
  const room = await rooms.create({
    name: "Design",
    members: validateMembers(["alpha", "beta"], bots),
    settings: DEFAULT_SETTINGS,
  });
  await rooms.setMember(room.id, "alpha", { threadId: "room-alpha", status: "ready", runtimeMode: "auto" });
  await rooms.setMember(room.id, "beta", { threadId: "room-beta", status: "ready", runtimeMode: "auto" });
  const settings = { autoReview };
  const log: string[] = [];
  let delay: (command: { threadId: string; runtimeMode: string }) => Promise<void> = noDelay;
  const reconciler = createAccessReconciler({
    store,
    bots: async () => bots,
    settings: async () => settings,
    threads: async () => threads.map(({ id, projectId, archivedAt }) => ({ id, projectId, archivedAt })),
    rooms,
    dispatch: async (command) => {
      const set = command as { type: string; threadId: string; runtimeMode: string };
      assert.equal(set.type, "thread.runtime-mode.set");
      await delay(set);
      const thread = threads.find((candidate) => candidate.id === set.threadId)!;
      thread.runtimeMode = set.runtimeMode;
      log.push(`${set.threadId}=${set.runtimeMode}`);
    },
  });
  const modes = (ids: string[]) => ids.map((id) => threads.find((thread) => thread.id === id)!.runtimeMode);
  return {
    store,
    rooms,
    room,
    reconciler,
    threads,
    settings,
    log,
    modes,
    bots,
    setDelay: (next: typeof delay) => void (delay = next),
    memberMode: async (slug: string) =>
      (await rooms.get(room.id))!.members.find((member) => member.slug === slug)!.runtimeMode,
  };
}

test("a level reaches the bot's main thread, chats and room thread, and nobody else's", async (t) => {
  const w = await world(t);
  await w.reconciler.setLevel("alpha", "ask-first");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), [
    "approval-required",
    "approval-required",
    "approval-required",
  ]);
  assert.equal(
    w.threads.find((thread) => thread.id === "old-alpha")!.runtimeMode,
    "auto",
    "an archived chat waits for reopening",
  );
  assert.deepEqual(w.modes(["main-beta", "chat-beta", "room-beta"]), ["auto", "auto", "auto"]);
  assert.equal(await w.memberMode("alpha"), "approval-required", "the room's stored mode follows");
  assert.equal(await w.memberMode("beta"), "auto");
  await w.reconciler.setLevel("alpha", null);
  assert.deepEqual(
    w.modes(["main-alpha", "chat-alpha", "room-alpha"]),
    ["auto", "auto", "auto"],
    "null: back to the default",
  );
  assert.equal(await w.memberMode("alpha"), "auto");
});

test("two quick changes end with T3 at the last saved level, even when the first is slow", async (t) => {
  const w = await world(t);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  w.setDelay(async (command) => {
    if (command.runtimeMode === "approval-required") await gate; // the first change is slow
  });
  const first = w.reconciler.setLevel("alpha", "ask-first");
  const second = w.reconciler.setLevel("alpha", "full-access");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await w.store.get("alpha"), "ask-first", "the second waits its turn");
  release();
  await Promise.all([first, second]);
  assert.equal(await w.store.get("alpha"), "full-access");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
  assert.equal(await w.memberMode("alpha"), "full-access");
});

test("a failed dispatch is reported, keeps the saved level, and the next run finishes the job", async (t) => {
  const w = await world(t);
  let fail = true;
  w.setDelay(async (command) => {
    if (fail && command.threadId === "chat-alpha") throw new Error("T3 refused");
  });
  await assert.rejects(w.reconciler.setLevel("alpha", "full-access"), /1 of 3 chats didn't switch/);
  assert.equal(await w.store.get("alpha"), "full-access");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha"]), ["full-access", "auto-accept-edits"]);
  fail = false;
  await w.reconciler.reconcileBot("alpha");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
});

test("the global setting reaches chats and room threads of bots without a level, and skips the others", async (t) => {
  const w = await world(t, { autoReview: true });
  await w.reconciler.setLevel("beta", "ask-first");
  w.settings.autoReview = false;
  await w.reconciler.reconcileDefaults();
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
  assert.equal(await w.memberMode("alpha"), "full-access");
  assert.deepEqual(w.modes(["main-beta", "chat-beta", "room-beta"]), [
    "approval-required",
    "approval-required",
    "approval-required",
  ]);
  assert.equal(w.threads.find((thread) => thread.id === "old-alpha")!.runtimeMode, "auto");
});

// The access route.
function fakeRes() {
  return { status: 0, body: undefined as any };
}
async function callRoute(routes: ReturnType<typeof createAccessRoutes>, method: string, pathname: string) {
  const res = fakeRes();
  const handled = await routes.handle({ method } as never, res as never, new URL(`http://x${pathname}`));
  return { handled, res };
}

test("the access route validates, saves, clears with null and 404s an unknown bot", async (t) => {
  const w = await world(t);
  let body: unknown = {};
  const changed: string[] = [];
  const routes = createAccessRoutes({
    reconciler: w.reconciler,
    botExists: async (slug) => w.bots.some((bot) => bot.slug === slug),
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
    changed: (slug) => void changed.push(slug),
  });
  const put = (slug: string, payload: unknown) => {
    body = payload;
    return callRoute(routes, "PUT", `/api/bots/${slug}/access`);
  };

  for (const bad of [{ level: "root" }, { level: "" }, { level: 3 }, {}, null, "full-access"]) {
    const { res } = await put("alpha", bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal(await w.store.get("alpha"), undefined, "a rejected value changed nothing");
  assert.equal((await put("ghost", { level: "ask-first" })).res.status, 404);

  const saved = await put("alpha", { level: "ask-first" });
  assert.equal(saved.res.status, 200);
  assert.equal(await w.store.get("alpha"), "ask-first");
  assert.equal(w.modes(["main-alpha"])[0], "approval-required");
  const cleared = await put("alpha", { level: null });
  assert.equal(cleared.res.status, 200);
  assert.equal(await w.store.get("alpha"), undefined);
  assert.equal(w.modes(["main-alpha"])[0], "auto");
  assert.deepEqual(changed, ["alpha", "alpha"]);
  assert.equal((await callRoute(routes, "GET", "/api/bots/alpha/access")).handled, false);
  assert.equal((await callRoute(routes, "PUT", "/api/bots/alpha")).handled, false);
});

test("a room message corrects a member launched at another mode before it runs", async (t) => {
  const dir = await tempDir(t);
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const roster = [
    { slug: "alpha", name: "Alpha" },
    { slug: "beta", name: "Beta" },
  ];
  const room = await rooms.create({
    name: "Pair",
    members: validateMembers(["alpha", "beta"], roster),
    settings: DEFAULT_SETTINGS,
  });
  await rooms.setMember(room.id, "alpha", { threadId: "room-alpha", status: "ready", runtimeMode: "full-access" });
  await rooms.setMember(room.id, "beta", { threadId: "room-beta", status: "ready", runtimeMode: "auto" });
  const dispatched: Array<{ type: string; runtimeMode?: string; threadId?: string }> = [];
  const rpc = {
    call: async () => ({ runs: [], turnItems: [] }),
    dispatch: async (command: { type: string; runtimeMode?: string; threadId?: string }) =>
      void dispatched.push(command),
  };
  const engine = createRoomEngine({
    rooms,
    rpc,
    bots: async () =>
      new Map([
        ["alpha", { slug: "alpha", name: "Alpha", projectId: "p", mainThreadId: null, accessLevel: "ask-first" }],
        ["beta", { slug: "beta", name: "Beta", projectId: "q", mainThreadId: null }],
      ]),
    defaults: async () => ({ runtimeMode: "auto" }),
    notify: async () => {},
    pollMs: 1,
  });
  await engine.send(room.id, { text: "hello", mentions: ["alpha"] });
  await waitFor(() => dispatched.some((command) => command.type === "message.dispatch"), "the message");
  await engine.stop(room.id);
  const types = dispatched.map((command) => command.type);
  assert.deepEqual(
    dispatched.filter((command) => command.type === "thread.runtime-mode.set"),
    [{ type: "thread.runtime-mode.set", threadId: "room-alpha", runtimeMode: "approval-required" }],
  );
  assert.ok(
    types.indexOf("thread.runtime-mode.set") < types.indexOf("message.dispatch"),
    "the mode is set before the message goes out",
  );
  assert.equal((await rooms.get(room.id))!.members[0].runtimeMode, "approval-required");
});

const waitFor = async (check: () => boolean, label: string) => {
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};
