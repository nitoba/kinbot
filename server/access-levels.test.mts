// Where a bot's access level lives (operator state, not its own bot.json), how it reaches T3's runtime mode,
// and the route that changes it.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createAccessLevelStore,
  createAccessReconciler,
  createReconnector,
  migrateAccessLevels,
  createSharedConnection,
  threadNotFound,
  withLevel,
  withLevels,
  withoutLevel,
} from "./access-levels.mts";
import type { ApprovalRule } from "../shared/approval-rules.mts";
import { createAccessRoutes } from "./access-routes.mts";
import { realT3 } from "../scripts/t3-methods.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { deliverBrief, launchMain } from "./provisioner.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, validateMembers, DEFAULT_SETTINGS } from "./rooms.mts";
import { createRoomRoutes } from "./rooms-routes.mts";
import { resolveMemberLaunch } from "./rooms-threads.mts";
import { T3Client, T3TimeoutError } from "./t3rpc.mts";

const save = async () => ({}) as never;
/** The other machine's environment id, in the tests that reach its T3 through the pool. */
const PEER = "env-peer";

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "access-"));
  // The room engine drains in the background and may still be renaming rooms.json into place when a test ends;
  // Windows then refuses the rmdir (ENOTEMPTY). Retry, as Kinbot's room-turn tests do.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  return dir;
}

test("the store keeps levels in its own file, ignores junk and clears with null", async (t) => {
  const file = path.join(await tempDir(t), ".botapp", "access-levels.json");
  const store = createAccessLevelStore({ file });
  assert.deepEqual([...(await store.all())], []);
  await store.set("alpha", "ask-first");
  await store.set("beta", "full-access");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { alpha: "ask-first", beta: "full-access" });
  await store.set("alpha", null);
  assert.deepEqual([...(await store.all())], [["beta", "full-access"]]);
  await store.remove("beta");
  await store.remove("ghost");
  assert.deepEqual([...(await store.all())], []);
  await writeFile(file, JSON.stringify({ alpha: "root", beta: 3, gamma: "auto-review" }));
  assert.deepEqual([...(await store.all())], [["gamma", "auto-review"]], "an entry nobody can interpret is no level");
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
    const client = realT3({
      call: async (_tag: string, payload: { runtimeMode: string }) => void launches.push(payload),
    });
    await launchMain(client as never, await shown(), { autoReview: true }, null, async () => ({}) as never);
    return launches[0].runtimeMode;
  })();
  assert.equal(mode, "auto", "the provisioner launches the main thread at the default, not at the bot's claim");
});

test("withLevel and withoutLevel drop only the level", () => {
  assert.deepEqual(withLevel({ slug: "a", accessLevel: "full-access" }, new Map()), { slug: "a" });
  assert.deepEqual(withLevel({ slug: "a" }, new Map([["a", "ask-first" as const]])), {
    slug: "a",
    accessLevel: "ask-first",
  });
  assert.deepEqual(withoutLevel({ name: "A", accessLevel: "full-access" }), { name: "A" });
  assert.deepEqual(withoutLevel({ name: "A" }), { name: "A" });
});

const projection = (runtimeMode: string) => realT3({ call: async () => ({ thread: { runtimeMode } }) });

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
  const client = realT3({
    call: async (_tag: string, payload: { runtimeMode: string }) => void launches.push(payload),
  }) as never;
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

/** What T3's client does with a call that has its own deadline: fail it after that, however slow the work is. */
const withTransportDeadline = <T,>(work: Promise<T>, options?: { timeoutMs?: number }) => {
  if (!options?.timeoutMs) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new T3TimeoutError("T3 did not answer in time")), options.timeoutMs);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

const noDelay = async () => {};
/** Polls `check` until it holds, for up to 5 s. */
const waitFor = async (check: () => boolean, label: string) => {
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};
const never = (_command: Record<string, any>) => false;

// A fake T3: threads with a mode, a shell listing them, and a dispatch that can be delayed.
type FakeThread = {
  id: string;
  projectId: string;
  runtimeMode: string;
  archivedAt?: string | null;
  tags?: string[];
  lineage?: {
    parentThreadId?: string | null;
    rootThreadId?: string | null;
    sideChat?: boolean;
    workflowStep?: boolean;
  };
};
const TAGGED = ["kinbot:chat"];
async function world(
  t: TestContext,
  {
    autoReview = true,
    callTimeoutMs,
    retryMs,
    maxRetryMs,
  }: { autoReview?: boolean; callTimeoutMs?: number; retryMs?: number; maxRetryMs?: number } = {},
) {
  const dir = await tempDir(t);
  const store = createAccessLevelStore({ file: path.join(dir, "access-levels.json") });
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const bots = [
    { slug: "alpha", name: "Alpha", projectId: "project-alpha", mainThreadId: "main-alpha", adopted: true },
    { slug: "beta", name: "Beta", projectId: "project-beta", mainThreadId: "main-beta" },
    // A slug that is also a property of every object: it must still be a bot like any other.
    { slug: "constructor", name: "Constructor", projectId: "project-constructor", mainThreadId: "main-constructor" },
  ];
  const threads: FakeThread[] = [
    { id: "main-alpha", projectId: "project-alpha", runtimeMode: "auto" },
    { id: "chat-alpha", projectId: "project-alpha", runtimeMode: "auto-accept-edits", tags: TAGGED },
    {
      id: "old-alpha",
      projectId: "project-alpha",
      runtimeMode: "auto",
      archivedAt: "2026-01-01T00:00:00Z",
      tags: TAGGED,
    },
    { id: "room-alpha", projectId: "project-alpha", runtimeMode: "auto" },
    // alpha's project also holds threads that aren't Kinbot's: the user's own T3 conversation (an adopted bot's
    // project), and a side chat and a workflow step of a chat.
    { id: "user-alpha", projectId: "project-alpha", runtimeMode: "full-access" },
    {
      id: "side-alpha",
      projectId: "project-alpha",
      runtimeMode: "full-access",
      tags: TAGGED,
      lineage: { parentThreadId: "chat-alpha", sideChat: true },
    },
    {
      id: "step-alpha",
      projectId: "project-alpha",
      runtimeMode: "full-access",
      tags: TAGGED,
      lineage: { workflowStep: true },
    },
    // (#62) What a bot's own threads start: a helper the main thread launched (alpha is adopted, so only lineage says it is
    // hers), and a routine's thread and one the bot launched in its own project (beta's project is Kinbot's own).
    {
      id: "helper1",
      projectId: "project-alpha",
      runtimeMode: "full-access",
      lineage: { parentThreadId: "main-alpha", rootThreadId: "main-alpha" },
    },
    { id: "routine-b", projectId: "project-beta", runtimeMode: "full-access" },
    {
      id: "launched-b",
      projectId: "project-beta",
      runtimeMode: "full-access",
      lineage: { parentThreadId: "main-beta", rootThreadId: "main-beta" },
    },
    { id: "main-beta", projectId: "project-beta", runtimeMode: "auto" },
    { id: "chat-beta", projectId: "project-beta", runtimeMode: "auto", tags: TAGGED },
    { id: "room-beta", projectId: "project-beta", runtimeMode: "auto" },
    { id: "main-constructor", projectId: "project-constructor", runtimeMode: "auto" },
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
  /** Every command the fake T3 got, in the order it got them. */
  const commands: Array<Record<string, any>> = [];
  let snapshots = 0;
  let delay: (command: { threadId: string; runtimeMode: string }) => Promise<void> = noDelay;
  let failOn = never;
  let chats = 0;
  /** Messages the fake T3 took, with the mode their thread had at that moment. */
  const sent: Array<{ threadId: string; text: string; mode: string }> = [];
  const pendingChanges: string[] = [];
  const pendingSlugs = new Set<string>();
  /** The bots whose threads live on another machine's T3, reached through the environment pool (`PEER`). */
  const remoteSlugs = new Set<string>();
  /** That machine's threads, and every command it got. A bot's threads are moved there with `moveToPeer`. */
  const peerThreads: FakeThread[] = [];
  const peerCommands: Array<Record<string, any>> = [];
  let peerDown = false;
  const machineT3 = async (command: object, list: FakeThread[], seen: Array<Record<string, any>>) => {
    const set = command as Record<string, any>;
    seen.push(set);
    if (failOn(set)) throw new Error("T3 refused");
    if (set.type === "thread.create") {
      list.push({ id: set.threadId, projectId: set.projectId, runtimeMode: set.runtimeMode });
      await lostAck(set);
    } else if (set.type === "thread.tag.set") {
      list.find((candidate) => candidate.id === set.threadId)!.tags = [set.tag];
    } else if (set.type === "thread.unarchive") {
      list.find((candidate) => candidate.id === set.threadId)!.archivedAt = null;
    } else if (set.type === "thread.delete") {
      list.splice(
        list.findIndex((candidate) => candidate.id === set.threadId),
        1,
      );
    } else if (set.type === "message.dispatch") {
      sent.push({
        threadId: set.threadId,
        text: set.text,
        mode: list.find((c) => c.id === set.threadId)!.runtimeMode,
      });
    } else {
      assert.equal(set.type, "thread.runtime-mode.set");
      await delay(set as never);
      list.find((candidate) => candidate.id === set.threadId)!.runtimeMode = set.runtimeMode;
      log.push(`${set.threadId}=${set.runtimeMode}`);
    }
  };
  const t3 = (command: object) => machineT3(command, threads, commands);
  /** Runs after T3 created a thread: throw to make the answer get lost. */
  let lostAck: (command: Record<string, any>) => Promise<void> = noDelay;
  /** Each bot's approval rules (issue #62). */
  const ruleSets = new Map<string, ApprovalRule[]>();
  const reconciler = createAccessReconciler({
    rules: async (slug) => ruleSets.get(slug) ?? [],
    store,
    bots: async () => bots,
    settings: async () => settings,
    threads: async (environmentId) => {
      snapshots += 1;
      if (environmentId) {
        assert.equal(environmentId, PEER);
        if (peerDown) throw new Error("the peer doesn't answer");
        return peerThreads.filter((thread) => !thread.archivedAt).map((thread) => ({ ...thread }));
      }
      return threads.filter((thread) => !thread.archivedAt).map((thread) => ({ ...thread }));
    },
    thread: async (id, options) => {
      if (options.environmentId && peerDown) throw new Error("the peer doesn't answer");
      const found = (options.environmentId ? peerThreads : threads).find((candidate) => candidate.id === id);
      return found ? { ...found } : null;
    },
    rooms,
    newId: () => `new-chat-${++chats}`,
    ...(callTimeoutMs ? { callTimeoutMs } : {}),
    dispatch: (command, options) => {
      if (!options.environmentId) return withTransportDeadline(t3(command), options);
      assert.equal(options.environmentId, PEER);
      if (peerDown) {
        peerCommands.push(command as Record<string, any>);
        return Promise.reject(new Error("the peer doesn't answer"));
      }
      return withTransportDeadline(machineT3(command, peerThreads, peerCommands), options);
    },
    ...(retryMs ? { retryMs } : {}),
    ...(maxRetryMs ? { maxRetryMs } : {}),
    pending: pendingSlugs,
    onPendingChange: (slug, pending) => void pendingChanges.push(`${slug}:${pending}`),
    environmentOf: async (slug) => (remoteSlugs.has(slug) ? PEER : undefined),
  });
  const modes = (ids: string[]) => ids.map((id) => threads.find((thread) => thread.id === id)!.runtimeMode);
  /** The bot's threads (its project's) go to the peer machine's T3, and the bot is on it. */
  const moveToPeer = (slug: string) => {
    const project = `project-${slug}`;
    for (const thread of threads.filter((candidate) => candidate.projectId === project)) {
      threads.splice(threads.indexOf(thread), 1);
      peerThreads.push(thread);
    }
    remoteSlugs.add(slug);
  };
  return {
    ruleSets,
    remoteSlugs,
    peerThreads,
    peerCommands,
    moveToPeer,
    setPeerDown: (down: boolean) => void (peerDown = down),
    store,
    rooms,
    room,
    reconciler,
    threads,
    settings,
    log,
    modes,
    bots,
    commands,
    sent,
    t3,
    pendingChanges,
    pendingSlugs,
    loseCreateAck: (next: typeof lostAck) => void (lostAck = next),
    snapshots: () => snapshots,
    failOn: (next: typeof failOn) => void (failOn = next),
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
  assert.deepEqual(
    w.modes(["user-alpha", "side-alpha", "step-alpha"]),
    ["full-access", "full-access", "full-access"],
    "the user's own thread in the bot's project, a side chat and a workflow step are not the bot's",
  );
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
  const second = w.reconciler.setLevel("alpha", "full-access", { confirmFullAccess: true });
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
  await assert.rejects(
    w.reconciler.setLevel("alpha", "full-access", { confirmFullAccess: true }),
    /1 of 3 chats didn't switch/,
  );
  assert.equal(await w.store.get("alpha"), "full-access");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha"]), ["full-access", "auto-accept-edits"]);
  fail = false;
  await w.reconciler.reconcileAll();
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
});

test("a settings save reaches bots that follow the default, and repairs the ones with a level of their own", async (t) => {
  const w = await world(t, { autoReview: true });
  await w.reconciler.setLevel("beta", "ask-first");
  w.threads.find((thread) => thread.id === "chat-beta")!.runtimeMode = "full-access"; // drifted while T3 was away
  w.settings.autoReview = false;
  await w.reconciler.reconcileAll();
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
  assert.equal(await w.memberMode("alpha"), "full-access");
  assert.deepEqual(
    w.modes(["main-beta", "chat-beta", "room-beta"]),
    ["approval-required", "approval-required", "approval-required"],
    "an explicit level is applied again by the same pass, so the drifted chat is repaired",
  );
  assert.equal(w.threads.find((thread) => thread.id === "old-alpha")!.runtimeMode, "auto");
  assert.equal(w.modes(["user-alpha"])[0], "full-access", "the user's own thread stays as it was");
  assert.equal(
    w.modes(["main-constructor"])[0],
    "full-access",
    "a bot whose slug is `constructor` follows the default like any other",
  );
});

test("only Kinbot's threads change: an untagged thread of an adopted bot's project is never touched", async (t) => {
  const w = await world(t);
  const user = w.threads.find((thread) => thread.id === "user-alpha")!;
  user.runtimeMode = "auto-accept-edits";
  await w.reconciler.setLevel("alpha", "ask-first");
  await w.reconciler.reconcileAll();
  w.settings.autoReview = false;
  await w.reconciler.reconcileAll();
  assert.equal(user.runtimeMode, "auto-accept-edits");
  assert.ok(!w.log.some((line) => line.startsWith("user-alpha=")), "no command was sent to it");
  assert.ok(w.log.some((line) => line.startsWith("main-alpha=")));
  assert.ok(w.log.some((line) => line.startsWith("chat-alpha=")));
  assert.ok(w.log.some((line) => line.startsWith("room-alpha=")));
});

test("a pass writes the mode to every owned live thread, and the rooms file only when its stored mode differs", async (t) => {
  const w = await world(t);
  await w.reconciler.setLevel("alpha", "ask-first");
  const roomWrites = (await w.rooms.get(w.room.id))!;
  w.commands.length = 0;
  await w.reconciler.reconcileAll();
  const writes = w.commands.filter((command) => command.threadId?.endsWith("-alpha"));
  assert.deepEqual(
    writes.map((command) => command.threadId).toSorted(),
    ["chat-alpha", "main-alpha", "room-alpha"],
    "idempotent: a thread that already runs the mode is written again, the snapshot is never trusted to skip it",
  );
  assert.equal(await w.memberMode("alpha"), "approval-required");
  assert.deepEqual((await w.rooms.get(w.room.id))!, roomWrites, "the rooms file is not written again");
});

test("a stale shell snapshot never skips a write: two settings saves, two bots, one write still pending", async (t) => {
  const w = await world(t, { autoReview: true });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  w.setDelay(async (command) => {
    // The first write to alpha's main thread (the first save, to Full access) hangs until the second save is in.
    if (command.threadId === "main-alpha" && command.runtimeMode === "full-access" && !held) {
      held = true;
      await gate;
    }
  });
  w.settings.autoReview = false; // save 1: the default becomes Full access
  const first = w.reconciler.reconcileAll();
  await waitFor(() => held, "alpha's write is pending");
  w.settings.autoReview = true; // save 2: back to auto, issued while save 1's write to alpha is unacknowledged
  const second = w.reconciler.reconcileAll(); // its shell snapshot still shows alpha's main thread at "auto"
  await waitFor(() => w.log.includes("main-beta=auto"), "the second pass's snapshot was taken and beta was written");
  release();
  await Promise.all([first, second]);
  assert.deepEqual(
    w.modes(["main-alpha", "chat-alpha", "room-alpha", "main-beta", "chat-beta", "room-beta"]),
    ["auto", "auto", "auto", "auto", "auto", "auto"],
    "every thread ends at the last save",
  );
});

test("a pass over every bot reads the shell once and writes a room only when its stored mode differs", async (t) => {
  const w = await world(t);
  await w.store.set("alpha", "ask-first");
  await w.store.set("beta", "ask-first");
  let roomSaves = 0;
  const setMember = w.rooms.setMember.bind(w.rooms);
  w.rooms.setMember = async (...args: Parameters<typeof setMember>) => (roomSaves++, setMember(...args));
  const before = w.snapshots();
  await w.reconciler.reconcileAll();
  assert.equal(w.snapshots() - before, 1, "three bots, one shell snapshot");
  assert.equal(roomSaves, 2, "one write per member whose stored mode was behind");
  await w.reconciler.reconcileAll();
  assert.equal(roomSaves, 2, "nothing left to write");
});

test("a thread is put at the saved mode in the bot's queue, behind a slow change, and T3 must acknowledge it", async (t) => {
  const w = await world(t);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  w.setDelay(async (command) => {
    if (command.runtimeMode === "approval-required") await gate;
  });
  const first = w.reconciler.setLevel("alpha", "ask-first");
  const second = w.reconciler.setLevel("alpha", "auto-review");
  const ensured = w.reconciler.withThreadAccess("alpha", "room-alpha", async (mode) => mode);
  let settled = false;
  void ensured.then(() => (settled = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false, "it waits for the changes ahead of it");
  release();
  await Promise.all([first, second]);
  assert.equal(await ensured, "auto", "the level saved by the time it ran, not the one when it was asked");
  assert.equal(w.modes(["room-alpha"])[0], "auto");
  w.failOn((command) => command.type === "thread.runtime-mode.set" && command.threadId === "main-alpha");
  await assert.rejects(
    w.reconciler.withThreadAccess("alpha", "main-alpha", async () => assert.fail("not sent")),
    /T3 refused/,
  );
});

test("with a command left running T3 changes no level: a message goes at the one it has, and not past a lowered one", async (t) => {
  const w = await world(t);
  // As T3 0.1.17 answers, for the mode the conversation already has too.
  w.failOn((command) => {
    if (command.type !== "thread.runtime-mode.set" || command.threadId !== "room-alpha") return false;
    throw new Error(
      "The current session is still running background agents or commands, and this change would end them.",
    );
  });
  assert.equal(await w.reconciler.withThreadAccess("alpha", "room-alpha", async (mode) => mode), "auto");
  await w.reconciler.reconcileAll();
  assert.equal(w.pendingSlugs.has("alpha"), false);
  assert.equal(await w.reconciler.looser("alpha", "room-alpha"), false);
  await assert.rejects(w.reconciler.setLevel("alpha", "ask-first"), /didn't switch/u);
  assert.equal(await w.reconciler.looser("alpha", "room-alpha"), true, "it still has more");
  await assert.rejects(
    w.reconciler.withThreadAccess("alpha", "room-alpha", async () => assert.fail("not sent")),
    /still running background/u,
  );
});

test("a dispatch T3 never answers times out, and the bot's queue moves on", async (t) => {
  const w = await world(t, { callTimeoutMs: 30 });
  w.setDelay(async (command) => {
    if (command.threadId === "main-alpha") await new Promise(() => {}); // never answers
  });
  await assert.rejects(
    w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => mode),
    {
      name: "TimeoutError",
      status: 504,
    },
  );
  const next = await w.reconciler.withThreadAccess("alpha", "chat-alpha", async (mode) => mode);
  assert.equal(next, "auto", "the next change in the same queue ran");
  w.setDelay(async () => new Promise(() => {}));
  await assert.rejects(w.reconciler.setLevel("alpha", "ask-first"), /didn't switch/, "a hung reconcile reports it too");
  w.setDelay(noDelay);
  await w.reconciler.reconcileAll();
  assert.equal(w.modes(["main-alpha"])[0], "approval-required");
});

test("reconcileAll never throws: a malformed access file, a failing bot list or a failing shell is logged", async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, "access-levels.json");
  const store = createAccessLevelStore({ file });
  const lines: string[] = [];
  const make = (overrides: Partial<Parameters<typeof createAccessReconciler>[0]> = {}) =>
    createAccessReconciler({
      store,
      bots: async () => [{ slug: "alpha", projectId: "p", mainThreadId: "main" }],
      settings: async () => ({}),
      threads: async () => [{ id: "main", projectId: "p", runtimeMode: "auto" }],
      thread: async () => null,
      rooms: { list: async () => [], setMember: async () => {} },
      dispatch: async () => {},
      log: (line) => void lines.push(line),
      ...overrides,
    });
  await writeFile(file, "{ not json");
  await make().reconcileAll();
  assert.ok(
    lines.some((line) => /won't guess/.test(line)),
    `logged: ${lines}`,
  );
  // The same file through the bot list, the way the gateway reads it (listBots merges the saved levels).
  await make({ bots: async () => (await withLevels([{ slug: "alpha" }], store)) as never }).reconcileAll();
  await make({ bots: async () => Promise.reject(new Error("list failed")) }).reconcileAll();
  await make({ threads: async () => Promise.reject(new Error("shell down")) }).reconcileAll();
  assert.ok(lines.some((line) => /list failed/.test(line)));
  assert.ok(lines.some((line) => /shell down/.test(line)));
});

test("every bot is reconciled at startup or after a reconnect, and a failed one is retried by the next run", async (t) => {
  const w = await world(t);
  await w.store.set("alpha", "ask-first");
  await w.store.set("beta", "full-access");
  w.threads.find((thread) => thread.id === "main-alpha")!.runtimeMode = "full-access"; // drifted while T3 was down
  w.threads.find((thread) => thread.id === "main-beta")!.runtimeMode = "auto";
  let fail = true;
  w.setDelay(async (command) => {
    if (fail && command.threadId === "chat-beta") throw new Error("T3 refused");
  });
  await w.reconciler.reconcileAll(); // logs the failure, doesn't throw
  assert.deepEqual(w.modes(["main-alpha", "room-alpha"]), ["approval-required", "approval-required"]);
  assert.deepEqual(w.modes(["main-beta", "chat-beta"]), ["full-access", "auto"]);
  fail = false;
  await w.reconciler.reconcileAll();
  assert.deepEqual(w.modes(["main-beta", "chat-beta", "room-beta"]), ["full-access", "full-access", "full-access"]);
  assert.equal(w.modes(["main-constructor"])[0], "auto", "no level of its own: the default");
});

test("the reconnector retries until T3 answers and again after a drop", async () => {
  let up = false;
  let attempts = 0;
  let connected = 0;
  const reconnector = createReconnector(
    async () => {
      attempts += 1;
      if (!up) throw new Error("T3 down");
      connected += 1;
    },
    1,
    4,
  );
  reconnector.soon(0);
  await waitFor(() => attempts >= 3, "retries while T3 is down");
  up = true;
  await waitFor(() => connected === 1, "the connect that works");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(connected, 1, "connected: no more attempts");
  reconnector.soon();
  await waitFor(() => connected === 2, "a reconnect after a drop");
});

test("the reconnector has one attempt in flight, and backs off up to a bound while T3 stays down", async () => {
  const waits: number[] = [];
  let due: (() => void) | null = null;
  const release: (() => void)[] = [];
  const reconnector = createReconnector(
    () => new Promise((_resolve, reject) => release.push(() => reject(new Error("T3 down")))),
    10,
    40,
    (job, ms) => {
      assert.equal(due, null, "one wait at a time");
      waits.push(ms);
      due = job;
    },
  );
  const run = () => {
    const job = due!;
    due = null;
    job();
  };
  reconnector.soon(0);
  run();
  reconnector.soon(0); // a drop reported while an attempt is still pending
  reconnector.soon(0);
  assert.deepEqual([release.length, due], [1, null], "no second attempt while one is pending");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    release[attempt]!();
    await new Promise((resolve) => setImmediate(resolve));
    run();
  }
  assert.equal(release.length, 6, "failing attempts keep coming");
  assert.deepEqual(waits, [0, 10, 20, 40, 40, 40], "the wait grows up to the bound");
});

test("callers that arrive while T3 connects share one connection, and a replaced socket's close is ignored", async () => {
  type Link = { id: number };
  const opened: Link[] = [];
  const events: string[] = [];
  let releaseOpen!: () => void;
  const gate = new Promise<void>((resolve) => (releaseOpen = resolve));
  const listeners = new Map<number, () => void>();
  const link = createSharedConnection<Link>({
    open: async () => {
      await gate;
      const connection = { id: opened.length + 1 };
      opened.push(connection);
      return connection;
    },
    watchClose: (connection, closed) => void listeners.set(connection.id, closed),
    onConnected: (connection) => void events.push(`connected:${connection.id}`),
    onLost: () => void events.push("lost"),
  });
  const callers = [link.get(), link.get(), link.get()];
  releaseOpen();
  const connections = await Promise.all(callers);
  assert.equal(opened.length, 1, "one real connection for three callers");
  assert.ok(connections.every((connection) => connection === connections[0]));
  assert.deepEqual(events, ["connected:1"], "one reconcile per real connection");
  assert.equal(await link.get(), connections[0], "an open connection is reused");

  listeners.get(1)!(); // the socket drops
  assert.deepEqual(events, ["connected:1", "lost"]);
  const next = await link.get();
  assert.equal(next.id, 2);
  listeners.get(1)!(); // the old socket reports its close again, late
  assert.deepEqual(events, ["connected:1", "lost", "connected:2"], "a close from a superseded socket is no loss");
  assert.equal(await link.get(), next, "the new connection is still the live one");
});

test("a connection that never finishes opening times out, frees the slot, backs off, and the next caller gets a fresh attempt", async () => {
  type Link = { id: number };
  const events: string[] = [];
  const closed: number[] = [];
  let opens = 0;
  let hang = true;
  const lateOpens: Array<() => void> = [];
  const link = createSharedConnection<Link>({
    openTimeoutMs: 25,
    open: () => {
      const id = ++opens;
      if (!hang) return Promise.resolve({ id });
      return new Promise<Link>((resolve) => lateOpens.push(() => resolve({ id })));
    },
    watchClose: () => {},
    onConnected: (connection) => void events.push(`connected:${connection.id}`),
    onFailed: () => void events.push("failed"),
    close: (connection) => void closed.push(connection.id),
  });
  const callers = await Promise.allSettled([link.get(), link.get()]);
  assert.deepEqual(
    callers.map((caller) => caller.status),
    ["rejected", "rejected"],
    "both callers share the attempt, and both give up at the deadline",
  );
  assert.equal(opens, 1, "one attempt for both");
  assert.deepEqual(events, ["failed"], "the failure was reported once, for backoff");
  hang = false;
  const next = await link.get();
  assert.equal(next.id, 2, "the next caller starts a fresh attempt instead of waiting on the dead one");
  assert.deepEqual(events, ["failed", "connected:2"]);
  lateOpens[0](); // the first attempt finally opens, after its deadline
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(closed, [1], "a connection that opens after its deadline is closed, never kept");
  assert.equal(await link.get(), next, "and the live connection is still the second one");
  assert.deepEqual(events, ["failed", "connected:2"]);
});

test("a connection that fails to open reports it, and the next caller retries", async () => {
  let attempts = 0;
  const failures: unknown[] = [];
  const link = createSharedConnection<{ id: number }>({
    open: async () => {
      if (++attempts === 1) throw new Error("ticket refused");
      return { id: attempts };
    },
    watchClose: () => {},
    onFailed: (error) => void failures.push(error),
  });
  await assert.rejects(link.get(), /ticket refused/);
  assert.equal(failures.length, 1);
  assert.deepEqual(await link.get(), { id: 2 });
});

test("a bot removed while a save waits in its queue gets no entry back", async (t) => {
  const w = await world(t);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  w.setDelay(async () => void (await gate));
  const first = w.reconciler.setLevel("alpha", "ask-first"); // holds the queue on a slow dispatch
  const queued = w.reconciler.setLevel("alpha", "auto-review");
  const removal = w.reconciler.removeBot("alpha", async () => {
    w.bots.splice(
      w.bots.findIndex((bot) => bot.slug === "alpha"),
      1,
    );
  });
  const late = w.reconciler.setLevel("alpha", "ask-first");
  release();
  await first;
  await queued;
  await removal;
  await assert.rejects(late, { status: 404 });
  assert.equal(await w.store.get("alpha"), undefined, "the entry went with the bot and nothing wrote it back");
});

test("Full access needs the gateway's confirmation when the bot isn't there yet", async (t) => {
  const w = await world(t);
  const refused = { status: 409, code: "confirm-full-access" };
  await assert.rejects(w.reconciler.setLevel("alpha", "full-access"), refused);
  assert.equal(await w.store.get("alpha"), undefined, "nothing was saved");
  assert.equal(w.modes(["main-alpha"])[0], "auto");
  await w.reconciler.setLevel("alpha", "full-access", { confirmFullAccess: true });
  assert.equal(w.modes(["main-alpha"])[0], "full-access");
  await w.reconciler.setLevel("alpha", "full-access"); // already there: nothing to confirm
  await w.reconciler.setLevel("alpha", "ask-first"); // lowering never asks
  // `null` follows the default, which is Full access in this world: that is a raise from Ask first.
  w.settings.autoReview = false;
  await assert.rejects(w.reconciler.setLevel("alpha", null), refused);
  assert.equal(await w.store.get("alpha"), "ask-first");
  await w.reconciler.setLevel("alpha", null, { confirmFullAccess: true });
  assert.equal(w.modes(["main-alpha"])[0], "full-access");
  // A bot that already resolves to Full access through the default can say so again without asking.
  await w.reconciler.setLevel("alpha", "full-access");
});

// What a send does: the order of the commands a fake T3 sees.
/** The bot as the provisioner sees it, and a client whose launch and dispatch land in the world's fake T3. */
function briefWorld(w: Awaited<ReturnType<typeof world>>) {
  const client = realT3({
    call: async (tag: string, payload: { threadId: string; projectId: string; runtimeMode: string }) => {
      if (tag === "orchestration.launchThread") {
        w.threads.push({ id: payload.threadId, projectId: payload.projectId, runtimeMode: payload.runtimeMode });
      }
    },
    dispatch: w.t3,
  }) as never;
  const bot = { slug: "alpha", name: "Alpha", projectId: "project-alpha", brief: "Say hi", accessLevel: "full-access" };
  return { client, bot: bot as never };
}
const typesOf = (commands: Array<Record<string, any>>) => commands.map((command) => command.type);

test("a brief is sent in the mode write's own queue turn, after T3 acknowledged it, and not at all when that fails", async (t) => {
  const w = await world(t);
  await w.store.set("alpha", "ask-first");
  const { client, bot } = briefWorld(w);
  await launchMain(client, bot, { autoReview: true }, null, save, Date.now, w.reconciler.withThreadAccess);
  assert.deepEqual(typesOf(w.commands), ["thread.runtime-mode.set", "message.dispatch"]);
  assert.deepEqual(
    w.sent.map((message) => message.mode),
    ["approval-required"],
    "the thread was launched from a stale view of the level (full-access), and the brief still arrived at the saved one",
  );

  // A level change asked while the mode write is unacknowledged waits for the brief: nothing lands between them.
  w.commands.length = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  w.setDelay(async () => void (await gate));
  const brief = deliverBrief(
    client,
    { slug: "alpha", mainThreadId: "main-alpha", brief: "Again" } as never,
    save,
    w.reconciler.withThreadAccess,
  );
  await waitFor(() => w.commands.length === 1, "the mode write is on its way");
  const change = w.reconciler.setLevel("alpha", "auto-review");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(
    typesOf(w.commands),
    ["thread.runtime-mode.set"],
    "the brief waits for the ack, the change for the brief",
  );
  release();
  await Promise.all([brief, change]);
  assert.deepEqual(
    typesOf(w.commands).slice(0, 2),
    ["thread.runtime-mode.set", "message.dispatch"],
    "the send is the very next command after the acknowledged mode write",
  );
  assert.equal(w.sent.at(-1)!.mode, "approval-required", "the level at the moment of the check");
  assert.equal(w.modes(["main-alpha"])[0], "auto", "then the change landed");

  // A write T3 refuses: the brief stays owed.
  w.setDelay(noDelay);
  w.commands.length = 0;
  w.failOn((command) => command.type === "thread.runtime-mode.set");
  await assert.rejects(
    deliverBrief(
      client,
      { slug: "alpha", mainThreadId: "main-alpha", brief: "Say hi" } as never,
      save,
      w.reconciler.withThreadAccess,
    ),
    /T3 refused/,
  );
  assert.ok(!typesOf(w.commands).includes("message.dispatch"), "nothing was sent");
  assert.ok(w.pendingSlugs.has("alpha"), "and the level is marked as not applied");

  // No brief: the thread is still put at its level.
  w.failOn(never);
  w.commands.length = 0;
  await launchMain(
    client,
    { ...(bot as object), brief: undefined } as never,
    { autoReview: true },
    null,
    save,
    Date.now,
    w.reconciler.withThreadAccess,
  );
  assert.deepEqual(typesOf(w.commands), ["thread.runtime-mode.set"]);
});

test("a send is not made at a mode a settings save replaced while T3 was acknowledging", async (t) => {
  const w = await world(t, { autoReview: true });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  w.setDelay(async () => {
    if (!held) {
      held = true;
      await gate; // the first ack is slow
    }
  });
  const send = (mode: string) => w.t3({ type: "message.dispatch", threadId: "main-beta", text: mode });
  const pending = w.reconciler.withThreadAccess("beta", "main-beta", async (mode) => (await send(mode), mode));
  await waitFor(() => held, "the first ack is pending");
  w.settings.autoReview = false; // a settings save: the default is now Full access
  const reconciled = w.reconciler.reconcileAll();
  release();
  assert.equal(await pending, "full-access", "the send ran at the new mode");
  await reconciled;
  assert.deepEqual(
    w.sent.map((message) => message.mode),
    ["full-access"],
  );
  const order = w.commands
    .filter((command) => command.threadId === "main-beta")
    .map((command) => `${command.type}:${command.runtimeMode ?? ""}`);
  assert.deepEqual(order.slice(0, 3), [
    "thread.runtime-mode.set:auto",
    "thread.runtime-mode.set:full-access",
    "message.dispatch:",
  ]);

  // A second write the new mode needs that T3 refuses: the send is not made at all.
  w.sent.length = 0;
  w.settings.autoReview = true;
  w.failOn((command) => command.type === "thread.runtime-mode.set" && command.runtimeMode === "auto");
  await assert.rejects(
    w.reconciler.withThreadAccess("beta", "main-beta", async (mode) => send(mode)),
    /T3 refused/,
  );
  assert.deepEqual(w.sent, [], "not sent");
});

test("a slow send is not cut off, and past the access limit the bot's other work goes on, its own thread included", async (t) => {
  const w = await world(t, { callTimeoutMs: 20 });
  const order: string[] = [];
  let sent!: () => void;
  const sending = new Promise<void>((resolve) => (sent = resolve));
  const slow = w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => {
    await sending; // past the access call limit: until the others are done
    order.push("slow send done");
    return mode;
  });
  await w.reconciler.withThreadAccess("alpha", "chat-alpha", async (mode) => (order.push("other thread"), mode));
  await w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => (order.push("same thread"), mode));
  sent();
  assert.equal(await slow, "auto", "the slow send's own answer, not a timeout");
  assert.deepEqual(order, ["other thread", "same thread", "slow send done"], "nothing waited for it past the limit");
  const failing = w.reconciler.withThreadAccess("alpha", "main-alpha", async () => {
    throw new Error("send refused");
  });
  await assert.rejects(failing, /send refused/);
  assert.equal(
    await w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => mode),
    "auto",
    "a failed send releases the queue too",
  );
});

async function roomWorld(t: TestContext, ensure: (slug: string, threadId: string) => Promise<string>) {
  const dir = await tempDir(t);
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const roster = [
    { slug: "alpha", name: "Alpha" },
    { slug: "beta", name: "Beta" },
  ];
  const room = await rooms.create({
    name: "Pair",
    members: validateMembers(["alpha", "beta"], roster),
    settings: { ...DEFAULT_SETTINGS, mode: "roundtable", maxWaves: 1 },
  });
  await rooms.setMember(room.id, "alpha", { threadId: "room-alpha", status: "ready", runtimeMode: "auto" });
  await rooms.setMember(room.id, "beta", { threadId: "room-beta", status: "ready", runtimeMode: "auto" });
  /** What a fake T3 saw, in order: `ensure:` when a mode write started, `acknowledged:` when Kinbot's engine answered it. */
  const seen: string[] = [];
  const messages = new Map<string, string>();
  const rpc = realT3({
    // A thread that was sent a message has answered it by the time anyone asks.
    call: async (_tag: string, { threadId }: { threadId: string }) => {
      const messageId = messages.get(threadId);
      return messageId
        ? {
            runs: [{ id: `run-${threadId}`, status: "completed", userMessageId: messageId }],
            turnItems: [
              { id: `u-${threadId}`, type: "user_message", messageId },
              {
                id: `a-${threadId}`,
                runId: `run-${threadId}`,
                type: "assistant_message",
                status: "completed",
                text: "ok",
                completedAt: "2026-01-01T00:00:05.000Z",
              },
            ],
          }
        : { runs: [], turnItems: [] };
    },
    dispatch: async (command: { type: string; threadId?: string; messageId?: string }) => {
      seen.push(`${command.type}:${command.threadId}`);
      if (command.type === "message.dispatch") messages.set(command.threadId!, command.messageId!);
    },
  });
  const engine = createRoomEngine({
    rooms,
    rpc,
    bots: async () =>
      new Map([
        ["alpha", { slug: "alpha", name: "Alpha", projectId: "p", mainThreadId: null, accessLevel: "full-access" }],
        ["beta", { slug: "beta", name: "Beta", projectId: "q", mainThreadId: null }],
      ]),
    defaults: async () => ({ runtimeMode: "auto" }),
    notify: async () => {},
    pollMs: 1,
    withAccess: async (slug, threadId, send) => {
      seen.push(`ensure:${threadId}`);
      await new Promise((resolve) => setTimeout(resolve, 5)); // T3 takes a moment to acknowledge
      const mode = await ensure(slug, threadId);
      seen.push(`acknowledged:${threadId}`);
      return send(mode);
    },
  });
  return { rooms, room, seen, engine, rpc };
}

test("a room message is not dispatched until its thread's mode is acknowledged, for every speaker of a roundtable", async (t) => {
  const w = await roomWorld(t, async (slug) => (slug === "alpha" ? "approval-required" : "auto"));
  await w.engine.send(w.room.id, { text: "hello", mentions: ["all"] });
  await waitFor(() => w.seen.filter((line) => line.startsWith("message.dispatch")).length === 2, "both messages");
  await w.engine.stop(w.room.id);
  for (const threadId of ["room-alpha", "room-beta"]) {
    const message = w.seen.indexOf(`message.dispatch:${threadId}`);
    assert.ok(w.seen.indexOf(`ensure:${threadId}`) < w.seen.indexOf(`acknowledged:${threadId}`));
    assert.ok(
      w.seen.indexOf(`acknowledged:${threadId}`) < message,
      `${threadId}: acknowledged before the message: ${w.seen}`,
    );
  }
  assert.equal(
    (await w.rooms.get(w.room.id))!.members[0].runtimeMode,
    "approval-required",
    "the room shows the mode that was set",
  );
});

test("a room message to a member whose mode write fails is not dispatched, and the part reports why", async (t) => {
  const w = await roomWorld(t, async (slug) => {
    if (slug === "alpha") throw new Error("T3 refused");
    return "auto";
  });
  await w.engine.send(w.room.id, { text: "hello", mentions: ["alpha", "beta"] });
  await waitFor(() => w.seen.includes("message.dispatch:room-beta"), "beta's message");
  await w.engine.stop(w.room.id);
  assert.ok(w.seen.includes("ensure:room-alpha"), "the mode write was tried");
  assert.ok(!w.seen.includes("message.dispatch:room-alpha"), "and the message never went out");
  const alpha = (await w.rooms.get(w.room.id))!.turns[0].runs.find((run) => run.slug === "alpha")!;
  assert.equal(alpha.status, "failed");
  assert.match(alpha.error ?? "", /T3 refused/);
});

test("a room dispatch slower than the access call limit still records the reply", async (t) => {
  const w = await world(t, { callTimeoutMs: 25 });
  await w.store.set("alpha", "ask-first");
  const answered = new Map<string, string>();
  const rpc = realT3({
    call: async (_tag: string, { threadId }: { threadId: string }) => {
      const messageId = answered.get(threadId);
      return messageId
        ? {
            thread: { runtimeMode: "approval-required" },
            runs: [{ id: `run-${threadId}`, status: "completed", userMessageId: messageId }],
            turnItems: [
              { id: `u-${threadId}`, type: "user_message", messageId },
              {
                id: `a-${threadId}`,
                runId: `run-${threadId}`,
                type: "assistant_message",
                status: "completed",
                text: "here is my answer",
                completedAt: "2026-01-01T00:00:05.000Z",
              },
            ],
          }
        : { thread: { runtimeMode: "approval-required" }, runs: [], turnItems: [] };
    },
    dispatch: async (command: { type: string; threadId?: string; messageId?: string }) => {
      if (command.type === "message.dispatch") {
        await new Promise((resolve) => setTimeout(resolve, 150)); // a slow dispatch, several times the call limit
        answered.set(command.threadId!, command.messageId!);
      }
      await w.t3(command);
    },
  });
  const engine = createRoomEngine({
    rooms: w.rooms,
    rpc,
    bots: async () => new Map(w.bots.map((candidate) => [candidate.slug, candidate])),
    defaults: async () => ({ runtimeMode: "auto" }),
    notify: async () => {},
    pollMs: 1,
    withAccess: w.reconciler.withThreadAccess,
  });
  await engine.send(w.room.id, { text: "hello", mentions: ["alpha"] });
  const alphaPart = async () => (await w.rooms.get(w.room.id))!.turns[0]?.runs.find((run) => run.slug === "alpha");
  for (let i = 0; i < 500 && (await alphaPart())?.status !== "replied"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const part = (await alphaPart())!;
  assert.equal(part.status, "replied", "the reply was recorded, not lost");
  assert.equal(part.runId, "run-room-alpha", "with its run id");
  await engine.stop(w.room.id);
});

/** `work`, or "still waiting" when it hasn't settled in a second. */
const within = <T,>(work: Promise<T>) =>
  Promise.race([work, new Promise<"still waiting">((resolve) => setTimeout(() => resolve("still waiting"), 1_000))]);
test("a room send T3 takes late holds the bot's queue only for the access limit, and runs at the bot's level then", async (t) => {
  const w = await world(t, { callTimeoutMs: 25 });
  await w.store.set("alpha", "ask-first");
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let waiting = false;
  const rpc = realT3({
    call: async () => ({ thread: { runtimeMode: "approval-required" }, runs: [], turnItems: [] }),
    dispatch: async (command: { type: string; threadId?: string }) => {
      // T3 takes the message to alpha's room thread only once the test lets it.
      if (command.type === "message.dispatch" && command.threadId === "room-alpha") {
        waiting = true;
        await answered;
      }
      await w.t3(command);
    },
  });
  const engine = createRoomEngine({
    rooms: w.rooms,
    rpc,
    bots: async () => new Map(w.bots.map((candidate) => [candidate.slug, candidate])),
    defaults: async () => ({ runtimeMode: "auto" }),
    notify: async () => {},
    pollMs: 1,
    withAccess: w.reconciler.withThreadAccess,
  });
  t.after(() => {
    answer();
    return engine.stop(w.room.id);
  });
  const roomWrites = () =>
    w.commands
      .filter((command) => command.threadId === "room-alpha" && command.type === "thread.runtime-mode.set")
      .map((command) => command.runtimeMode);
  await engine.send(w.room.id, { text: "hello", mentions: ["alpha"] });
  await waitFor(() => waiting, "alpha's room message to be on its way");
  assert.equal(
    await within(w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => mode)),
    "approval-required",
    "another thread of the same bot is not held behind the unanswered send",
  );
  assert.equal(
    await within(w.reconciler.withThreadAccess("alpha", "room-alpha", async (mode) => mode)),
    "approval-required",
    "nor is the same thread, once the access limit passed",
  );
  // A level change while T3 still hasn't taken the message reaches every thread, the waiting one included.
  await within(w.reconciler.setLevel("alpha", "auto-review"));
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["auto", "auto", "auto"]);
  assert.ok(!w.pendingSlugs.has("alpha"), "nothing is left pending");
  assert.deepEqual(roomWrites(), ["approval-required", "approval-required", "auto"], "each write was the level then");
  answer();
  await waitFor(() => w.sent.some((message) => message.threadId === "room-alpha"), "T3 to take the late message");
  assert.equal(
    w.sent.find((message) => message.threadId === "room-alpha")!.mode,
    "auto",
    "the late message runs at the bot's level now",
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(roomWrites(), ["approval-required", "approval-required", "auto"], "no older mode follows it");
  assert.equal(await w.memberMode("alpha"), "auto", "the room still shows the bot's level now");
});

test("a later speaker is put at its bot's level read when it speaks, not the roster the turn started with", async (t) => {
  let betaLevel = "auto";
  const w = await roomWorld(t, async (slug) => (slug === "beta" ? betaLevel : "auto"));
  const dispatch = w.rpc.dispatch;
  w.rpc.dispatch = async (command: { type: string; threadId?: string }) => {
    await dispatch(command);
    // The level changes while alpha is speaking, after the turn read its roster.
    if (command.type === "message.dispatch" && command.threadId === "room-alpha") betaLevel = "approval-required";
  };
  await w.engine.send(w.room.id, { text: "hello", mentions: ["alpha", "beta"] });
  await waitFor(() => w.seen.includes("message.dispatch:room-beta"), "beta's message");
  await w.engine.stop(w.room.id);
  assert.equal((await w.rooms.get(w.room.id))!.members[1].runtimeMode, "approval-required");
  assert.ok(w.seen.indexOf("acknowledged:room-beta") < w.seen.indexOf("message.dispatch:room-beta"));
});

test("a reset that keeps the room's threads puts each member at its bot's saved mode through the same primitive", async (t) => {
  const dir = await tempDir(t);
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const roster = [
    { slug: "alpha", name: "Alpha", projectId: "project-alpha", mainThreadId: "main-alpha" },
    { slug: "beta", name: "Beta", projectId: "project-beta", mainThreadId: "main-beta" },
  ];
  const room = await rooms.create({
    name: "Pair",
    members: validateMembers(["alpha", "beta"], roster),
    settings: DEFAULT_SETTINGS,
  });
  await rooms.setMember(room.id, "alpha", { threadId: "room-alpha", status: "ready", runtimeMode: "auto" });
  await rooms.setMember(room.id, "beta", { threadId: "room-beta", status: "ready", runtimeMode: "auto" });
  const seen: string[] = [];
  const routes = createRoomRoutes({
    rooms,
    engine: { isBusy: () => false, stop: async () => true } as never,
    rpc: realT3({
      call: async (tag: string) =>
        tag === "orchestration.getThreadProjection" ? { thread: { runtimeMode: "auto" } } : {},
      dispatch: async (command: { type: string }) => void seen.push(command.type),
    }),
    bots: async () => roster,
    launch: async () => ({ runtimeMode: "auto" }),
    freshContext: async () => true,
    send: (res: any, status: number, body: unknown) => void Object.assign(res, { status, body }),
    readBody: async () => ({}),
    requireJson: () => {},
    checkOrigin: () => true,
    withAccess: async (slug, threadId, send) => {
      seen.push(`ensure:${slug}:${threadId}`);
      return send("approval-required");
    },
  });
  const res = { status: 0, body: undefined as any };
  await routes.handle(
    { method: "POST", headers: {} } as never,
    res as never,
    new URL(`http://x/api/rooms/${room.id}/reset`),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(seen.toSorted(), ["ensure:alpha:room-alpha", "ensure:beta:room-beta"]);
  assert.deepEqual(
    (await rooms.get(room.id))!.members.map((member) => member.runtimeMode),
    ["approval-required", "approval-required"],
  );
});

const guard = <T,>(work: Promise<T>, what: string) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} never finished: it waited for its own bot's queue`)), 3_000).unref(),
    ),
  ]);

test("every server send finishes inside its queue turn: none waits for its own bot's queue (a hang would fail here)", async (t) => {
  // A long call limit, so a send that queued behind its own turn would sit here until the guard below fires.
  const w = await world(t, { callTimeoutMs: 60_000 });
  const { client, bot } = briefWorld(w);
  await guard(
    launchMain(client, bot, { autoReview: true }, null, save, Date.now, w.reconciler.withThreadAccess),
    "the brief",
  );
  assert.equal(w.sent.length, 1);

  const answered = new Map<string, string>();
  const rpc = realT3({
    call: async (_tag: string, { threadId }: { threadId: string }) => {
      const messageId = answered.get(threadId);
      return messageId
        ? {
            thread: { runtimeMode: "auto" },
            runs: [{ id: `run-${threadId}`, status: "completed", userMessageId: messageId }],
            turnItems: [
              { id: `u-${threadId}`, type: "user_message", messageId },
              {
                id: `a-${threadId}`,
                runId: `run-${threadId}`,
                type: "assistant_message",
                status: "completed",
                text: "ok",
                completedAt: "2026-01-01T00:00:05.000Z",
              },
            ],
          }
        : { thread: { runtimeMode: "auto" }, runs: [], turnItems: [] };
    },
    dispatch: async (command: { type: string; threadId?: string; messageId?: string }) => {
      await w.t3(command);
      if (command.type === "message.dispatch") answered.set(command.threadId!, command.messageId!);
    },
  });
  await w.store.set("alpha", "ask-first");
  const engine = createRoomEngine({
    rooms: w.rooms,
    rpc,
    bots: async () => new Map(w.bots.map((candidate) => [candidate.slug, candidate])),
    defaults: async () => ({ runtimeMode: "auto" }),
    notify: async () => {},
    pollMs: 1,
    withAccess: w.reconciler.withThreadAccess,
  });
  w.sent.length = 0;
  w.commands.length = 0;
  await engine.send(w.room.id, { text: "hello", mentions: ["alpha", "beta"] });
  await guard(
    waitFor(() => w.sent.length === 2, "both room messages"),
    "the room messages",
  );
  await engine.stop(w.room.id);
  for (const threadId of ["room-alpha", "room-beta"]) {
    const own = w.commands.filter((command) => command.threadId === threadId).map((command) => command.type);
    assert.deepEqual(
      own.slice(0, 2),
      ["thread.runtime-mode.set", "message.dispatch"],
      `${threadId}: ack, then the message`,
    );
  }
  assert.equal(w.sent.find((message) => message.threadId === "room-alpha")!.mode, "approval-required");

  const reset = createRoomRoutes({
    rooms: w.rooms,
    engine: { isBusy: () => false, stop: async () => true } as never,
    rpc,
    bots: async () => w.bots,
    launch: async () => ({ runtimeMode: "auto" }),
    freshContext: async () => true,
    send: (res: any, status: number, body: unknown) => void Object.assign(res, { status, body }),
    readBody: async () => ({}),
    requireJson: () => {},
    checkOrigin: () => true,
    withAccess: w.reconciler.withThreadAccess,
  });
  const res = { status: 0, body: undefined as any };
  await guard(
    reset.handle(
      { method: "POST", headers: {} } as never,
      res as never,
      new URL(`http://x/api/rooms/${w.room.id}/reset`),
    ),
    "the room reset",
  );
  assert.equal(res.status, 200);
  assert.equal(w.modes(["room-alpha"])[0], "approval-required");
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
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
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
  await assert.rejects(put("ghost", { level: "ask-first" }), { status: 404 });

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

test("a thread named by its id alone is put at the mode of the bot that owns it; any other thread is answered as no bot's", async (t) => {
  const w = await world(t);
  await w.store.set("alpha", "ask-first");
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => ({}),
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const ensure = (threadId: string) => callRoute(routes, "POST", `/api/access/threads/${threadId}/ensure`);
  for (const [threadId, runtimeMode] of [
    ["chat-alpha", "approval-required"],
    ["main-alpha", "approval-required"],
    ["chat-beta", "auto"],
  ] as const) {
    const { handled, res } = await ensure(threadId);
    assert.equal(handled, true, threadId);
    assert.deepEqual([res.status, res.body], [200, { ok: true, runtimeMode }], threadId);
  }
  assert.deepEqual(w.modes(["chat-alpha", "main-alpha", "chat-beta"]), [
    "approval-required",
    "approval-required",
    "auto",
  ]);
  for (const threadId of ["user-alpha", "side-alpha", "step-alpha", "no-such-thread"]) {
    const { res } = await ensure(threadId);
    assert.deepEqual([res.status, res.body], [200, { ok: true, runtimeMode: null }], `${threadId} is no bot's`);
  }
  assert.deepEqual(w.modes(["user-alpha", "side-alpha", "step-alpha"]), ["full-access", "full-access", "full-access"]);
});

// Handlers reject with an error carrying a status; the gateway turns it into the response.
const statusOf = async (promise: Promise<unknown>) =>
  (
    (await promise.then(
      () => null,
      (error) => error,
    )) as { status?: number } | null
  )?.status;

test("the route asks for confirmFullAccess before raising to Full access, with a code the page can tell apart", async (t) => {
  const w = await world(t);
  let body: unknown = {};
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const call = async (method: string, pathname: string, payload?: unknown) => {
    body = payload;
    const res = fakeRes();
    const handled = await routes.handle({ method } as never, res as never, new URL(`http://x${pathname}`));
    return { handled, res };
  };

  assert.equal(await statusOf(call("PUT", "/api/bots/alpha/access", { level: "full-access" })), 409);
  assert.equal(await w.store.get("alpha"), undefined);
  assert.equal(
    await statusOf(call("PUT", "/api/bots/alpha/access", { level: "full-access", confirmFullAccess: "yes" })),
    409,
  );
  assert.equal(
    (await call("PUT", "/api/bots/alpha/access", { level: "full-access", confirmFullAccess: true })).res.status,
    200,
  );
  assert.equal(await w.store.get("alpha"), "full-access");
  assert.equal(await statusOf(call("PUT", "/api/bots/ghost/access", { level: "ask-first" })), 404);
  const refusal = await call("PUT", "/api/bots/beta/access", { level: "full-access" }).catch((error) => error);
  assert.equal(refusal.code, "confirm-full-access", "the 409 says which 409 it is");
  assert.equal(
    (await call("POST", "/api/bots/alpha/access/apply")).handled,
    false,
    "there is no apply route: a thread is put at its level when it is created, reopened or sent to",
  );
});

test("a new chat is created by the gateway at the mode the saved level gives it now, tagged, and returned", async (t) => {
  const w = await world(t);
  let body: unknown = {};
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const post = async (pathname: string, payload?: unknown) => {
    body = payload;
    const res = fakeRes();
    const handled = await routes.handle({ method: "POST" } as never, res as never, new URL(`http://x${pathname}`));
    return { handled, res };
  };
  await w.reconciler.setLevel("alpha", "ask-first");
  w.commands.length = 0;
  const { res } = await post("/api/bots/alpha/chats", { modelSelection: { provider: "codex", model: "m" } });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { threadId: "new-chat-1" });
  assert.deepEqual(
    w.commands.map((command) => command.type),
    ["thread.create", "thread.tag.set"],
    "the thread is born at its mode: create is the first and only mode write, nothing else touched it before",
  );
  assert.deepEqual(w.commands[0], {
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    threadId: "new-chat-1",
    projectId: "project-alpha",
    title: "New chat",
    modelSelection: { provider: "codex", model: "m" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  assert.deepEqual(w.commands[1], { type: "thread.tag.set", threadId: "new-chat-1", tag: "kinbot:chat", tagged: true });
  assert.equal(w.modes(["new-chat-1"])[0], "approval-required");
  // A level saved while another create waits in the queue is the one the chat gets.
  w.settings.autoReview = false;
  assert.equal(await statusOf(post("/api/bots/ghost/chats", {})), 404);
  assert.equal((await post("/api/bots/alpha/chats", { modelSelection: [] })).res.status, 400);
  const beta = await post("/api/bots/beta/chats", {});
  assert.equal(beta.res.status, 201);
  assert.equal(
    w.modes(["new-chat-2"])[0],
    "full-access",
    "a bot with no level of its own gets the default as it is now",
  );
  assert.equal((await post("/api/bots/alpha/chats/x/reopen/extra")).handled, false);
});

const lostAnswer = () =>
  Object.assign(new Error("T3 did not answer thread.create in 15000 ms"), { name: "TimeoutError", status: 504 });
const chatsOf = (w: Awaited<ReturnType<typeof world>>) =>
  w.threads.filter((thread) => thread.id.startsWith("lost-") || thread.id.startsWith("new-chat-"));

test("a chat whose create answer was lost is finished, not created twice: T3 has it, so it is tagged", async (t) => {
  const w = await world(t);
  w.loseCreateAck(async () => {
    throw lostAnswer(); // T3 made the thread, the answer never came
  });
  const created = await w.reconciler.createChat("alpha", { threadId: "lost-0001-aaaa" });
  assert.deepEqual(created, { threadId: "lost-0001-aaaa" });
  assert.deepEqual(w.commands.filter((command) => command.type === "thread.create").length, 1, "one create");
  assert.deepEqual(
    chatsOf(w).map((thread) => [thread.id, thread.tags]),
    [["lost-0001-aaaa", ["kinbot:chat"]]],
  );
});

test("a chat whose create answer was lost and whose existence can't be confirmed names its id, and a retry recovers the same thread", async (t) => {
  const w = await world(t);
  let t3Reachable = true;
  const lookup = w.threads;
  w.loseCreateAck(async () => {
    t3Reachable = false; // T3 can't be asked about the thread right after the lost answer
    throw lostAnswer();
  });
  const reconciler = createAccessReconciler({
    store: w.store,
    bots: async () => w.bots,
    settings: async () => w.settings,
    threads: async () => lookup.filter((thread) => !thread.archivedAt),
    thread: async (id) => {
      if (!t3Reachable) throw new Error("T3 unreachable");
      return lookup.find((candidate) => candidate.id === id) ?? null;
    },
    rooms: w.rooms,
    dispatch: w.t3,
  });
  const unchecked = await createAccessReconciler({
    store: w.store,
    bots: async () => w.bots,
    settings: async () => w.settings,
    threads: async () => lookup,
    thread: async () => {
      throw new Error("T3 unreachable");
    },
    rooms: w.rooms,
    dispatch: w.t3,
  })
    .createChat("alpha", { threadId: "lost-0005-eeee" })
    .catch((error) => error);
  assert.equal(unchecked.status, 502, "an id nobody reserved is not created while T3 can't say whether it has it");
  assert.equal(w.commands.length, 0);
  const failure = await reconciler.createChat("alpha", { threadId: "lost-0002-bbbb" }).catch((error) => error);
  assert.equal(failure.threadId, "lost-0002-bbbb", "the error carries the id");
  assert.equal(failure.status, 504);
  assert.equal(chatsOf(w).length, 1, "T3 did make it");
  assert.equal(chatsOf(w)[0].tags, undefined, "not tagged yet");

  t3Reachable = true;
  w.loseCreateAck(async () => {});
  assert.deepEqual(await reconciler.createChat("alpha", { threadId: "lost-0002-bbbb" }), {
    threadId: "lost-0002-bbbb",
  });
  assert.equal(w.commands.filter((command) => command.type === "thread.create").length, 1, "the retry created nothing");
  assert.deepEqual(
    chatsOf(w).map((thread) => [thread.id, thread.tags]),
    [["lost-0002-bbbb", ["kinbot:chat"]]],
  );
});

// What T3 actually sends for orchestration.getThreadProjection on an id it has never seen.
const notFound = () =>
  Object.assign(new Error("thread not found"), { cause: { _tag: "ProjectionStoreThreadNotFoundError" } });

test("a fresh chat id is created even though T3 answers an unknown id with a not-found error, not null", async (t) => {
  const w = await world(t);
  const reconciler = createAccessReconciler({
    store: w.store,
    bots: async () => w.bots,
    settings: async () => w.settings,
    threads: async () => w.threads.filter((thread) => !thread.archivedAt),
    thread: async (id) => {
      const found = w.threads.find((candidate) => candidate.id === id);
      if (!found) throw notFound();
      return found;
    },
    rooms: w.rooms,
    dispatch: w.t3,
  });
  assert.deepEqual(await reconciler.createChat("alpha", { threadId: "fresh-0001-aaaa" }), {
    threadId: "fresh-0001-aaaa",
  });
  assert.equal(w.commands.filter((command) => command.type === "thread.create").length, 1);
  assert.equal(threadNotFound(new Error("T3 unreachable")), false, "any other lookup failure is not absence");
});

test("a chat that never reached T3 is created by the retry under the id the failure named", async (t) => {
  const w = await world(t);
  w.failOn((command) => command.type === "thread.create");
  const failure = await w.reconciler.createChat("alpha").catch((error) => error);
  assert.equal(failure.threadId, "new-chat-1", "the gateway picked the id before it dispatched");
  assert.equal(chatsOf(w).length, 0);
  w.failOn(never);
  assert.deepEqual(await w.reconciler.createChat("alpha", { threadId: failure.threadId }), { threadId: "new-chat-1" });
  assert.deepEqual(
    chatsOf(w).map((thread) => thread.tags),
    [["kinbot:chat"]],
  );
});

test("a chat whose tag can't be set is kept and named, so the retry tags it instead of creating another", async (t) => {
  const w = await world(t);
  w.failOn((command) => command.type === "thread.tag.set");
  const failure = await w.reconciler.createChat("alpha").catch((error) => error);
  assert.match(failure.message, /T3 refused/);
  assert.equal(failure.threadId, "new-chat-1");
  assert.ok(!w.commands.some((command) => command.type === "thread.delete"), "nothing is deleted");
  w.failOn(never);
  await w.reconciler.createChat("alpha", { threadId: failure.threadId });
  assert.equal(w.commands.filter((command) => command.type === "thread.create").length, 1);
  assert.deepEqual(
    chatsOf(w).map((thread) => thread.tags),
    [["kinbot:chat"]],
  );
});

test("a chat id that belongs to another project, or isn't an id, is refused", async (t) => {
  const w = await world(t);
  assert.equal(await statusOf(w.reconciler.createChat("alpha", { threadId: "short" })), 400);
  assert.equal(
    await statusOf(w.reconciler.createChat("alpha", { threadId: "main-beta" })),
    409,
    "another bot's thread",
  );
  assert.ok(!w.commands.some((command) => command.type === "thread.create" || command.type === "thread.tag.set"));
});

test("a chat request never adopts a thread it didn't reserve: an untagged conversation in an adopted bot's project is left alone", async (t) => {
  const w = await world(t);
  // The user's own T3 conversation in alpha's project, as an adopted bot's project holds it.
  const before = structuredClone(w.threads.find((thread) => thread.id === "user-alpha"));
  const refused = await w.reconciler.createChat("alpha", { threadId: "user-alpha" }).catch((error) => error);
  assert.equal(refused.status, 409);
  assert.equal(refused.code, "chat-id-taken");
  assert.match(refused.message, /left alone/);
  assert.deepEqual(
    w.threads.find((thread) => thread.id === "user-alpha"),
    before,
    "not tagged, mode untouched",
  );
  assert.equal(w.commands.length, 0, "not one command was sent for it");
  // Asking again, or naming a tagged chat of the bot, is no different: a thread that exists is never finished by a client id.
  assert.equal(await statusOf(w.reconciler.createChat("alpha", { threadId: "chat-alpha" })), 409);
  assert.equal(w.commands.length, 0);
});

test("after a gateway restart a chat whose answer was lost can't be recovered by its id: it gets a clear error, and a new chat works", async (t) => {
  const w = await world(t);
  w.loseCreateAck(async () => {
    throw lostAnswer(); // T3 made the thread, the answer never came
  });
  w.failOn((command) => command.type === "thread.tag.set");
  const failure = await w.reconciler.createChat("alpha", { threadId: "lost-0004-dddd" }).catch((error) => error);
  assert.equal(failure.threadId, "lost-0004-dddd");
  w.failOn(never);
  w.loseCreateAck(async () => {});
  // The same gateway still recovers it (the earlier tests); a restarted one has no reservation.
  const restarted = createAccessReconciler({
    store: w.store,
    bots: async () => w.bots,
    settings: async () => w.settings,
    threads: async () => w.threads.filter((thread) => !thread.archivedAt),
    thread: async (id) => w.threads.find((candidate) => candidate.id === id) ?? null,
    rooms: w.rooms,
    dispatch: w.t3,
    newId: () => "fresh-chat-0001",
  });
  w.commands.length = 0;
  const refused = await restarted.createChat("alpha", { threadId: "lost-0004-dddd" }).catch((error) => error);
  assert.equal(refused.status, 409);
  assert.match(refused.message, /Start a new chat/);
  assert.equal(w.commands.length, 0, "the thread it can't vouch for was not touched");
  assert.deepEqual(await restarted.createChat("alpha", {}), { threadId: "fresh-chat-0001" });
  assert.deepEqual(typesOf(w.commands), ["thread.create", "thread.tag.set"]);
  // An id T3 doesn't have yet is made and reserved: a lost answer after that is recovered as before.
  assert.deepEqual(await restarted.createChat("alpha", { threadId: "client-pick-0002" }), {
    threadId: "client-pick-0002",
  });
  assert.deepEqual(
    await restarted.createChat("alpha", { threadId: "client-pick-0002" }),
    { threadId: "client-pick-0002" },
    "the same id again (the answer was lost on the wire) finishes nothing twice",
  );
  assert.equal(w.commands.filter((command) => command.type === "thread.create").length, 2, "no second create");
});

test("repeated access calls T3 never answers leave nothing behind in the client's pending map", async (t) => {
  const w = await world(t);
  const client = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t" }); // no client-wide deadline
  const sent: string[] = [];
  client.ws = { readyState: WebSocket.OPEN, send: (data: string) => void sent.push(data) } as unknown as WebSocket;
  const reconciler = createAccessReconciler({
    store: w.store,
    bots: async () => w.bots,
    settings: async () => w.settings,
    threads: async () => w.threads.filter((thread) => !thread.archivedAt),
    thread: async (threadId, options) =>
      (await client.call("orchestration.getThreadProjection", { threadId }, options))?.thread ?? null,
    rooms: w.rooms,
    dispatch: (command, options) => client.dispatch(command, options),
    callTimeoutMs: 15,
  });
  for (let round = 0; round < 4; round += 1) {
    assert.equal(
      await statusOf(reconciler.ensureChat("alpha", "main-alpha")),
      504,
      "the thread lookup is never answered",
    );
    assert.equal(
      await statusOf(reconciler.withThreadAccess("alpha", "main-alpha", async () => {})),
      504,
      "nor the mode write",
    );
    assert.equal(client.pending.size, 0, `round ${round}: every timed-out call was forgotten`);
  }
  assert.equal(sent.length, 8, "each one really went out");
  // Without a deadline of its own a call waits, as it always did for other callers.
  void client.call("orchestration.getThreadProjection", { threadId: "x" }).catch(() => {});
  assert.equal(client.pending.size, 1);
});

test("the chats route carries the failed chat's id in its answer and accepts it back", async (t) => {
  const w = await world(t);
  let body: unknown = {};
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const post = async (pathname: string, payload?: unknown) => {
    body = payload;
    const res = fakeRes();
    await routes.handle({ method: "POST" } as never, res as never, new URL(`http://x${pathname}`));
    return res;
  };
  w.loseCreateAck(async () => {
    throw lostAnswer();
  });
  w.failOn((command) => command.type === "thread.tag.set");
  const failed = await post("/api/bots/alpha/chats", { threadId: "lost-0003-cccc" });
  assert.equal(failed.status, 502, "T3 has the thread, so the failure is the tag's");
  assert.equal(failed.body.threadId, "lost-0003-cccc");
  assert.match(failed.body.error, /Try again/);
  w.failOn(never);
  w.loseCreateAck(async () => {});
  const retried = await post("/api/bots/alpha/chats", { threadId: failed.body.threadId });
  assert.equal(retried.status, 201);
  assert.deepEqual(retried.body, { threadId: "lost-0003-cccc" });
  assert.equal((await post("/api/bots/alpha/chats", { threadId: 7 })).status, 400);
});

test("ensure puts a main thread or chat at the bot's mode once T3 acknowledged it, and nothing else", async (t) => {
  const w = await world(t);
  await w.store.set("alpha", "ask-first");
  let body: unknown = {};
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: w.reconciler,
    send: (res: any, status, payload) => void Object.assign(res, { status, body: payload }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const ensure = async (threadId: string) => {
    const res = fakeRes();
    await routes.handle(
      { method: "POST" } as never,
      res as never,
      new URL(`http://x/api/bots/alpha/chats/${threadId}/ensure`),
    );
    return res;
  };
  w.commands.length = 0;
  for (const threadId of ["main-alpha", "chat-alpha"]) {
    const res = await ensure(threadId);
    assert.deepEqual([res.status, res.body], [200, { ok: true, runtimeMode: "approval-required" }]);
  }
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha"]), ["approval-required", "approval-required"]);
  assert.deepEqual(typesOf(w.commands), ["thread.runtime-mode.set", "thread.runtime-mode.set"]);
  w.commands.length = 0;
  assert.equal(await statusOf(ensure("user-alpha")), 404, "the user's own thread in the bot's project isn't the bot's");
  assert.equal(await statusOf(ensure("main-beta")), 404, "another bot's thread");
  assert.deepEqual(w.commands, [], "no write was sent");
  w.failOn((command) => command.type === "thread.runtime-mode.set");
  assert.equal(await statusOf(ensure("main-alpha")), undefined, "a refusal rejects (the gateway answers 500)");
});

test("a level that did not reach T3 is pending and retried with backoff until T3 acknowledges, then it is cleared", async (t) => {
  const w = await world(t, { retryMs: 5, maxRetryMs: 20 });
  w.failOn((command) => command.type === "thread.runtime-mode.set" && command.threadId === "chat-alpha");
  await assert.rejects(w.reconciler.setLevel("alpha", "ask-first"), /1 of 3 chats didn't switch/);
  assert.deepEqual([...w.reconciler.pending()], ["alpha"]);
  assert.deepEqual(w.pendingChanges, ["alpha:true"]);
  assert.equal(
    (withLevel({ slug: "alpha" }, new Map(), w.reconciler.pending()) as { accessPending?: boolean }).accessPending,
    true,
  );
  assert.equal(
    (withLevel({ slug: "beta" }, new Map(), w.reconciler.pending()) as { accessPending?: boolean }).accessPending,
    undefined,
  );
  const refused = () => w.commands.filter((command) => command.threadId === "chat-alpha").length;
  await waitFor(() => refused() >= 4, "the retry keeps trying while T3 refuses");
  assert.deepEqual([...w.reconciler.pending()], ["alpha"], "still not applied");
  w.failOn(never);
  await waitFor(() => w.reconciler.pending().size === 0, "the retry applies it");
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), [
    "approval-required",
    "approval-required",
    "approval-required",
  ]);
  assert.deepEqual(w.pendingChanges, ["alpha:true", "alpha:false"]);
  const settled = w.commands.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(w.commands.length, settled, "nothing is retried once it is applied");
});

test("a mode write that fails before a send marks the bot pending too, and a bot removed meanwhile is cleared", async (t) => {
  const w = await world(t, { retryMs: 5, maxRetryMs: 20 });
  w.failOn((command) => command.type === "thread.runtime-mode.set");
  await assert.rejects(
    w.reconciler.withThreadAccess("beta", "main-beta", async () => assert.fail("not sent")),
    /T3 refused/,
  );
  assert.deepEqual([...w.reconciler.pending()], ["beta"]);
  await w.reconciler.removeBot("beta", async () => {
    w.bots.splice(
      w.bots.findIndex((bot) => bot.slug === "beta"),
      1,
    );
  });
  assert.deepEqual([...w.reconciler.pending()], [], "a removed bot has nothing left to apply");
  w.failOn(never);
});

test("a reopened chat gets its mode first and is unarchived only after that is acknowledged; it stays archived when the write fails", async (t) => {
  const w = await world(t);
  await w.reconciler.setLevel("alpha", "ask-first");
  w.commands.length = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  w.setDelay(async () => void (await gate)); // T3 is slow to acknowledge the mode write
  const reopening = w.reconciler.reopenChat("alpha", "old-alpha");
  // Wait for the mode write to reach T3, however slow the lookup before it is; T3 holds its answer until release().
  await waitFor(() => w.commands.length > 0, "the mode write");
  assert.deepEqual(
    w.commands.map((command) => command.type),
    ["thread.runtime-mode.set"],
    "unarchive hasn't been sent: the mode isn't acknowledged yet",
  );
  assert.ok(w.threads.find((thread) => thread.id === "old-alpha")!.archivedAt);
  release();
  await reopening;
  assert.deepEqual(
    w.commands.map((command) => [command.type, command.threadId, command.runtimeMode]),
    [
      ["thread.runtime-mode.set", "old-alpha", "approval-required"],
      ["thread.unarchive", "old-alpha", undefined],
    ],
  );
  assert.equal(w.threads.find((thread) => thread.id === "old-alpha")!.archivedAt, null);

  w.threads.find((thread) => thread.id === "old-alpha")!.archivedAt = "2026-01-01T00:00:00Z";
  w.setDelay(noDelay);
  w.failOn((command) => command.type === "thread.runtime-mode.set");
  w.commands.length = 0;
  await assert.rejects(w.reconciler.reopenChat("alpha", "old-alpha"), /T3 refused/);
  assert.deepEqual(
    w.commands.map((command) => command.type),
    ["thread.runtime-mode.set"],
    "no unarchive after a failed write",
  );
  assert.ok(w.threads.find((thread) => thread.id === "old-alpha")!.archivedAt, "still archived");
});

test("only the bot's own chats can be reopened through its route", async (t) => {
  const w = await world(t);
  w.threads.find((thread) => thread.id === "user-alpha")!.archivedAt = "2026-01-01T00:00:00Z";
  await assert.rejects(w.reconciler.reopenChat("alpha", "user-alpha"), { status: 404 }, "the user's own thread");
  await assert.rejects(w.reconciler.reopenChat("alpha", "chat-beta"), { status: 404 }, "another bot's chat");
  await assert.rejects(w.reconciler.reopenChat("alpha", "nope"), { status: 404 });
  await assert.rejects(w.reconciler.reopenChat("ghost", "old-alpha"), { status: 404 });
  assert.deepEqual(w.commands, [], "nothing was sent for any of them");
});

test("a Kinbot thread whose mode is changed in T3 Code is put back from the shell stream, once, and nothing else is", async (t) => {
  const w = await world(t);
  await w.reconciler.setLevel("alpha", "ask-first");
  const shell = (threadIds: string[]) =>
    w.threads.filter((thread) => threadIds.includes(thread.id)).map((thread) => ({ ...thread }));
  const watched = ["main-alpha", "chat-alpha", "room-alpha", "user-alpha", "side-alpha"];
  w.reconciler.noticeShell({ kind: "snapshot", snapshot: { threads: shell(watched) } });
  const writes = () => w.commands.filter((command) => command.type === "thread.runtime-mode.set").length;
  const before = writes();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(writes(), before, "a connection's first snapshot is left to the reconcile");
  // The user switches threads in T3 Code: three of alpha's, then their own and a side chat.
  for (const id of watched) w.threads.find((thread) => thread.id === id)!.runtimeMode = "full-access";
  for (const thread of shell(watched)) w.reconciler.noticeShell({ kind: "thread.updated", thread });
  await waitFor(
    () => w.modes(["main-alpha", "chat-alpha", "room-alpha"]).every((mode) => mode === "approval-required"),
    "alpha's threads to be put back",
  );
  assert.deepEqual(w.modes(["user-alpha", "side-alpha"]), ["full-access", "full-access"], "not the bot's: left alone");
  // T3 reports the gateway's own writes back: the same mode as the bot's, so nothing more is written.
  const repaired = writes();
  assert.equal(repaired, before + 3);
  for (const thread of shell(watched)) w.reconciler.noticeShell({ kind: "thread.updated", thread });
  for (const thread of shell(watched)) w.reconciler.noticeShell({ kind: "thread.updated", thread });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(writes(), repaired, "no loop");
  assert.equal(w.pendingSlugs.has("alpha"), false);
});

test("a level reaches a bot's threads on another machine's T3, through the pool, and leaves this T3 alone", async (t) => {
  const w = await world(t);
  w.moveToPeer("alpha");
  const before = w.commands.length;
  await w.reconciler.setLevel("alpha", "ask-first");
  assert.equal(await w.store.get("alpha"), "ask-first", "saved: the level travels with the bot");
  assert.deepEqual(
    w.peerThreads
      .filter((thread) => ["main-alpha", "chat-alpha", "room-alpha"].includes(thread.id))
      .map((thread) => thread.runtimeMode),
    ["approval-required", "approval-required", "approval-required"],
    "the bot's own threads on the peer",
  );
  assert.deepEqual(
    w.peerThreads
      .filter((thread) => ["user-alpha", "side-alpha", "step-alpha"].includes(thread.id))
      .map((thread) => thread.runtimeMode),
    ["full-access", "full-access", "full-access"],
    "not the person's own conversations there",
  );
  assert.equal(w.commands.length, before, "this machine's T3 got nothing for it");
  assert.equal(await w.memberMode("alpha"), "approval-required", "the room's stored mode follows");
  assert.deepEqual([...w.reconciler.pending()], []);
  // Back to the default: the peer follows again.
  await w.reconciler.setLevel("alpha", null);
  assert.equal(w.peerThreads.find((thread) => thread.id === "main-alpha")!.runtimeMode, "auto");
});

test("changing the default reaches the bots that follow it on another machine too", async (t) => {
  const w = await world(t, { autoReview: true });
  w.moveToPeer("alpha");
  await w.reconciler.reconcileAll();
  assert.equal(w.peerThreads.find((thread) => thread.id === "main-alpha")!.runtimeMode, "auto");
  w.settings.autoReview = false;
  await w.reconciler.reconcileAll();
  assert.equal(w.peerThreads.find((thread) => thread.id === "main-alpha")!.runtimeMode, "full-access");
  assert.equal(w.threads.find((thread) => thread.id === "main-beta")!.runtimeMode, "full-access", "and the bot here");
  assert.equal(w.snapshots(), 2 * 2, "one shell read per machine for each pass, not one per bot");
});

test("a send to a bot on another machine has its mode written there first, then goes out", async (t) => {
  const w = await world(t);
  w.moveToPeer("alpha");
  const answer = await w.reconciler.withThreadAccess("alpha", "main-alpha", async (mode) => {
    assert.equal(
      w.peerThreads.find((thread) => thread.id === "main-alpha")!.runtimeMode,
      mode,
      "acknowledged by the peer",
    );
    return `sent at ${mode}`;
  });
  assert.equal(answer, "sent at auto");
  assert.deepEqual(
    w.peerCommands.map((command) => command.type),
    ["thread.runtime-mode.set"],
  );
  assert.deepEqual(
    w.commands.filter((command) => command.threadId === "main-alpha"),
    [],
    "nothing went to this T3",
  );
});

test("a machine that doesn't answer leaves its bot pending, and the level lands when it is back", async (t) => {
  const w = await world(t, { retryMs: 5, maxRetryMs: 20 });
  w.moveToPeer("alpha");
  w.setPeerDown(true);
  await assert.rejects(w.reconciler.setLevel("alpha", "ask-first"));
  assert.equal(await w.store.get("alpha"), "ask-first", "the choice is kept");
  assert.deepEqual([...w.reconciler.pending()], ["alpha"]);
  // The other bots are not held back by it.
  await w.reconciler.setLevel("beta", "ask-first");
  assert.equal(w.threads.find((thread) => thread.id === "main-beta")!.runtimeMode, "approval-required");
  w.setPeerDown(false);
  for (let attempt = 0; attempt < 100 && w.reconciler.pending().size; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([...w.reconciler.pending()], []);
  assert.equal(w.peerThreads.find((thread) => thread.id === "main-alpha")!.runtimeMode, "approval-required");
});

test("a chat of a bot on another machine is made, found and reopened there", async (t) => {
  const w = await world(t);
  w.moveToPeer("alpha");
  await w.reconciler.setLevel("alpha", "ask-first");
  const { threadId } = await w.reconciler.createChat("alpha", { threadId: "peer-chat-1" });
  const made = w.peerThreads.find((thread) => thread.id === threadId)!;
  assert.equal(made.runtimeMode, "approval-required");
  assert.deepEqual(made.tags, TAGGED);
  assert.equal(
    w.threads.some((thread) => thread.id === threadId),
    false,
    "not on this machine",
  );
  assert.equal(await w.reconciler.ensureThread(threadId), "approval-required", "found on the peer by its id alone");
  // An archived chat on the peer is reopened there.
  w.peerThreads.find((thread) => thread.id === "old-alpha")!.runtimeMode = "auto";
  await w.reconciler.reopenChat("alpha", "old-alpha");
  const old = w.peerThreads.find((thread) => thread.id === "old-alpha")!;
  assert.equal(old.archivedAt, null);
  assert.equal(old.runtimeMode, "approval-required");
});

// Issue #62. T3 asks nothing in Full access, so a "Never" rule can only be enforced if T3 is made to ask.
const blockRule: ApprovalRule = {
  id: "r1",
  effect: "never",
  scope: { type: "command", prefix: "rm -rf" },
  createdAt: "2026-12-07T00:00:00Z",
};
const allowRule: ApprovalRule = {
  id: "r2",
  effect: "allow",
  scope: { type: "command", prefix: "git status" },
  createdAt: "2026-12-07T00:00:00Z",
};

test("a bot with a Never rule runs at approval-required in every level, and goes back when the rule goes", async (t) => {
  const w = await world(t, { autoReview: true });
  await w.reconciler.setLevel("alpha", "full-access", { confirmFullAccess: true });
  assert.deepEqual(w.modes(["main-alpha", "chat-alpha", "room-alpha"]), ["full-access", "full-access", "full-access"]);
  w.ruleSets.set("alpha", [blockRule]);
  await w.reconciler.reapply("alpha");
  assert.deepEqual(
    w.modes(["main-alpha", "chat-alpha", "room-alpha"]),
    ["approval-required", "approval-required", "approval-required"],
    "T3 asks about everything, so the gateway can decline what a Never rule covers",
  );
  assert.equal(await w.memberMode("alpha"), "approval-required");
  assert.deepEqual(w.modes(["main-beta"]), ["auto"], "another bot is untouched");
  w.ruleSets.set("alpha", []);
  await w.reconciler.reapply("alpha");
  assert.deepEqual(
    w.modes(["main-alpha", "chat-alpha"]),
    ["full-access", "full-access"],
    "no Never rule: the level's own mode again",
  );
});

test("an Always allow rule alone does not change the mode, and a Never rule holds when a chat is made", async (t) => {
  const w = await world(t, { autoReview: true });
  await w.reconciler.setLevel("alpha", "auto-review");
  w.ruleSets.set("alpha", [allowRule]);
  await w.reconciler.reapply("alpha");
  assert.deepEqual(w.modes(["main-alpha"]), ["auto"], "an allow rule asks for nothing T3 wasn't already asking");
  w.ruleSets.set("alpha", [allowRule, blockRule]);
  const { threadId } = await w.reconciler.createChat("alpha");
  assert.equal(
    w.threads.find((thread) => thread.id === threadId)!.runtimeMode,
    "approval-required",
    "a new chat is born where T3 asks",
  );
});

test("a helper, a routine's thread and a launched thread follow the bot's mode too, and the person's own conversation in an adopted project does not", async (t) => {
  const w = await world(t, { autoReview: true });
  w.ruleSets.set("alpha", [blockRule]);
  w.ruleSets.set("beta", [blockRule]);
  await w.reconciler.setLevel("alpha", "full-access", { confirmFullAccess: true });
  await w.reconciler.setLevel("beta", "full-access", { confirmFullAccess: true });
  await w.reconciler.reapply("alpha");
  await w.reconciler.reapply("beta");
  assert.equal(
    w.modes(["helper1"])[0],
    "approval-required",
    "alpha is adopted: a helper started by its main thread is hers",
  );
  assert.deepEqual(
    w.modes(["routine-b", "launched-b"]),
    ["approval-required", "approval-required"],
    "beta's project is Kinbot's own: every thread there is hers",
  );
  assert.deepEqual(
    w.modes(["routine-b", "launched-b"]),
    ["approval-required", "approval-required"],
    "after the last Never rule they stay as they were put: stricter, never looser, since without a rule they are no longer the level's to change",
  );
  assert.equal(
    w.modes(["routine-b"])[0],
    "approval-required",
    "a thread that is the bot's only while it has a Never rule stays as it was put: stricter, never looser",
  );
});

test("without a Never rule a bot's other threads in its project are left as they were: the person may have made them", async (t) => {
  const w = await world(t, { autoReview: true });
  await w.reconciler.setLevel("beta", "ask-first");
  assert.equal(
    w.modes(["routine-b"])[0],
    "full-access",
    "a thread no one started from the bot is not the level's to change",
  );
  assert.equal(
    w.modes(["launched-b"])[0],
    "full-access",
    "a helper or a launched thread keeps the mode T3 gave it: without a rule it is not the level's to change",
  );
});

// ---------- the access levels move out of `.botapp` (where an isolated bot could write full-access for itself) ----------

const fileGone = (file: string) =>
  readFile(file, "utf8").then(
    () => false,
    () => true,
  );

async function migrationWorld(t: TestContext, old: string | null) {
  const dir = await tempDir(t);
  const oldFile = path.join(dir, ".botapp", "access-levels.json");
  const newFile = path.join(dir, "keys", "access-levels.json");
  if (old !== null) {
    await mkdir(path.dirname(oldFile), { recursive: true });
    await writeFile(oldFile, old);
  }
  const warnings: string[] = [];
  const store = createAccessLevelStore({ file: newFile });
  const run = (
    known: string[] | Error = ["alpha", "beta"],
    more: {
      defaultLevel?: "ask-first" | "auto-review" | "full-access";
      beforeVerify?: (temporary: string) => Promise<void>;
    } = {},
  ) =>
    migrateAccessLevels({
      oldFile,
      newFile,
      knownSlugs: async () => {
        if (known instanceof Error) throw known;
        return new Set(known);
      },
      warn: (message) => void warnings.push(message),
      ...more,
    });
  return { oldFile, newFile, store, run, warnings, gone: fileGone };
}

test("the levels move to the keys' folder: validated, written, read back, and only then the old file goes", async (t) => {
  const w = await migrationWorld(
    t,
    JSON.stringify({
      alpha: "full-access",
      beta: "ask-first",
      ghost: "full-access",
      gamma: "auto-review",
      delta: "root",
    }),
  );
  assert.equal(await w.run(["alpha", "beta", "delta"]), "moved");
  assert.deepEqual(
    [...(await w.store.all())].toSorted(),
    [
      ["alpha", "full-access"],
      ["beta", "ask-first"],
    ],
    "only known bots and known levels are taken",
  );
  assert.deepEqual(JSON.parse(await readFile(w.newFile, "utf8")), { alpha: "full-access", beta: "ask-first" });
  assert.equal(await w.gone(w.oldFile), true, "the old file is removed after the new one read back");
  assert.match(w.warnings.join("\n"), /Moved 2 access levels/);
  assert.match(w.warnings.join("\n"), /3 entries for no known bot, or a level that isn't one, left out/);
});

test("a file that can't be read is left where it is, nothing is written, and a warning says so", async (t) => {
  for (const broken of ["{ not json", "[1, 2]", "null", '"text"']) {
    const w = await migrationWorld(t, broken);
    assert.equal(await w.run(), "unreadable", broken);
    assert.equal(await readFile(w.oldFile, "utf8"), broken, "the old file is exactly as it was");
    assert.equal(await w.gone(w.newFile), true, "no new file: the levels are the defaults");
    assert.match(w.warnings.join("\n"), /Couldn't read .*The file is left where it is/s);
  }
});

test("when the bots can't be listed the old file is left alone, and a symlink is never followed", async (t) => {
  const unknown = await migrationWorld(t, JSON.stringify({ alpha: "ask-first" }));
  assert.equal(await unknown.run(new Error("roster down")), "unknown-bots");
  assert.equal(await unknown.gone(unknown.oldFile), false);
  assert.equal(await unknown.gone(unknown.newFile), true);
  const linked = await migrationWorld(t, null);
  await mkdir(path.dirname(linked.oldFile), { recursive: true });
  await writeFile(path.join(path.dirname(linked.oldFile), "elsewhere.json"), JSON.stringify({ alpha: "full-access" }));
  await symlink("elsewhere.json", linked.oldFile);
  assert.equal(await linked.run(), "unreadable", "a link at the name is refused, never read");
  assert.equal(await linked.gone(linked.newFile), true);
});

test("once the new file is there the old location is never read again: a copy a bot left is removed unread", async (t) => {
  const w = await migrationWorld(t, JSON.stringify({ alpha: "ask-first" }));
  await w.run();
  await writeFile(w.oldFile, JSON.stringify({ alpha: "full-access" })); // what a bot in the sandbox could write
  assert.equal(await w.run(), "already-moved");
  assert.equal(await w.gone(w.oldFile), true);
  assert.deepEqual([...(await w.store.all())], [["alpha", "ask-first"]], "the levels are the ones the person set");
  assert.equal(await w.run(), "none", "and with nothing left to move it does nothing");
});

test("a damaged file is moved over by the person's next change only after it was left alone", async (t) => {
  const w = await migrationWorld(t, "{ not json");
  assert.equal(await w.run(), "unreadable");
  await w.store.set("alpha", "ask-first");
  assert.equal(
    await w.run(),
    "already-moved",
    "the person chose a level: the new file is the truth, the damaged one is taken away",
  );
});

test("the store runs its guard before every write, so a keys' folder that became a link is never written through", async (t) => {
  const dir = await tempDir(t);
  let trusted = true;
  const store = createAccessLevelStore({
    file: path.join(dir, "keys", "access-levels.json"),
    beforeWrite: () => {
      if (!trusted) throw new Error("the keys' folder can't be trusted");
    },
  });
  await store.set("alpha", "ask-first");
  trusted = false;
  await assert.rejects(store.set("alpha", "full-access"), /can't be trusted/);
  await assert.rejects(store.setAll(new Map([["alpha", "full-access" as const]])), /can't be trusted/);
  assert.deepEqual([...(await store.all())], [["alpha", "ask-first"]]);
});

test("a level stricter than the default is kept even for a bot that can't be listed at this moment; a looser one is not", async (t) => {
  // A bot whose bot.json is unreadable right now still has its folder: the gateway lists folders too. But if the list misses it,
  // its strict level must not be the price.
  const w = await migrationWorld(
    t,
    JSON.stringify({ alpha: "ask-first", beta: "full-access", gamma: "auto-review", delta: "ask-first" }),
  );
  assert.equal(await w.run(["beta"], { defaultLevel: "full-access" }), "moved");
  assert.deepEqual(
    [...(await w.store.all())].toSorted(),
    [
      ["alpha", "ask-first"],
      ["beta", "full-access"],
      ["delta", "ask-first"],
      ["gamma", "auto-review"],
    ],
    "with a looser default every level of an unlisted bot is stricter, so none is dropped",
  );
  const other = await migrationWorld(
    t,
    JSON.stringify({ alpha: "ask-first", beta: "full-access", gamma: "auto-review", delta: "auto-review" }),
  );
  assert.equal(await other.run(["delta"], { defaultLevel: "auto-review" }), "moved");
  assert.deepEqual(
    [...(await other.store.all())].toSorted(),
    [
      ["alpha", "ask-first"],
      ["delta", "auto-review"],
    ],
    "with the usual default only a strict level of an unlisted bot is kept: an unlisted bot's full-access is left out",
  );
});

test("a write that doesn't read back leaves no new file and keeps the old, so the next start tries again", async (t) => {
  const w = await migrationWorld(t, JSON.stringify({ alpha: "ask-first" }));
  await assert.rejects(
    w.run(["alpha"], { beforeVerify: (temporary) => writeFile(temporary, "{ damaged") }),
    /couldn't be written to the keys' folder .*was kept and nothing was put in its place/s,
  );
  assert.equal(await w.gone(w.newFile), true, "no new file: it would have won at the next start");
  assert.equal(await w.gone(`${w.newFile}.migrating`), true, "and no half-written leftover");
  assert.equal(await readFile(w.oldFile, "utf8"), JSON.stringify({ alpha: "ask-first" }), "the old file is untouched");
  assert.equal(await w.run(["alpha"]), "moved", "the next start moves it");
  assert.deepEqual([...(await w.store.all())], [["alpha", "ask-first"]]);
  assert.equal(await w.gone(w.oldFile), true);
});

test("a stale temporary file from a crash is replaced, never trusted", async (t) => {
  const w = await migrationWorld(t, JSON.stringify({ alpha: "ask-first" }));
  await mkdir(path.dirname(w.newFile), { recursive: true });
  await writeFile(`${w.newFile}.migrating`, JSON.stringify({ alpha: "full-access" }));
  assert.equal(await w.run(["alpha"]), "moved");
  assert.deepEqual([...(await w.store.all())], [["alpha", "ask-first"]]);
  assert.equal(await w.gone(`${w.newFile}.migrating`), true);
});

test("a bot whose conversation isn't known (#237): its level only tightens what is in its own project, and stays pending", async (t) => {
  const w = await world(t, { retryMs: 60_000 });
  Object.assign(
    w.bots.find((bot) => bot.slug === "beta")!,
    { mainThreadId: null, homeProblem: "thread" },
  );
  w.threads.push({ id: "strict-b", projectId: "project-beta", runtimeMode: "approval-required" });
  await w.store.set("beta", "auto-review");
  await assert.rejects(w.reconciler.reapply("beta"), /which conversation/);
  assert.equal(w.pendingSlugs.has("beta"), true, "the app keeps saying it hasn't reached it");
  const mode = (id: string) => w.threads.find((thread) => thread.id === id)!.runtimeMode;
  assert.deepEqual(
    ["main-beta", "routine-b", "launched-b", "strict-b", "user-alpha"].map(mode),
    ["auto", "auto", "auto", "approval-required", "full-access"],
    "what may be its conversation is brought down; nothing is brought up, and no other bot's is touched",
  );
});
