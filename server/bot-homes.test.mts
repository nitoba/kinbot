// Where a bot lives in T3 is the gateway's, not its own bot.json's (#237): taken in once, checked with T3, never read from the bot again.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ownsThread } from "./access-levels.mts";
import { APP_KEY_FILES } from "./app-keys.mts";
import {
  checkHome,
  claimOf,
  createBotHomeStore,
  prepareBotHomes,
  remakeBotHomes,
  threadFromShell,
  twoAtATime,
  type HomeProject,
  type HomeT3,
  type HomeThread,
} from "./bot-homes.mts";
import { recordFailoverPlacement } from "./bot-placement.mts";
import { createMainBotRegistry, type Bot } from "./main-bot.mts";
import { takenProjects } from "./remote-bots.mts";
import { shownTitle } from "../shared/bot-name.mts";

async function world(t: TestContext, entries: Record<string, object> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "bot-homes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const botsRoot = path.join(root, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  const keys = path.join(root, "keys");
  await mkdir(appDir, { recursive: true });
  await mkdir(keys);
  const file = path.join(keys, "bot-homes.json");
  const mark = path.join(appDir, ".bot-homes-moved");
  const dirOf = (slug: string) => path.join(botsRoot, slug);
  const plant = async (slug: string, meta: object, dir = dirOf(slug)) => {
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await writeFile(
      path.join(dir, ".bot", "bot.json"),
      JSON.stringify({ name: slug, createdAt: "2026-01-01T00:00:00Z", ...meta }),
    );
  };
  for (const [slug, meta] of Object.entries(entries)) await plant(slug, meta);
  const slugs = Object.keys(entries);
  const warnings: string[] = [];
  const prepare = () =>
    prepareBotHomes({ file, mark, slugs: async () => slugs, warn: (message) => void warnings.push(message) });
  const changed: Bot[] = [];
  const clock = { now: 0 };
  const start = () =>
    createMainBotRegistry({
      now: () => clock.now,
      botsRoot,
      homes: createBotHomeStore({ file }),
      onBotChanged: async (bot) => void changed.push(bot),
    });
  // T3: each bot's own project and conversation, unless a test changes them. Machines by environment id, "" for this one.
  const machines: Record<string, { projects: HomeProject[]; threads: HomeThread[] }> = {
    "": {
      projects: slugs.map((slug) => ({ id: `project-${slug}`, workspaceRoot: dirOf(slug) })),
      threads: slugs.map((slug) => ({ id: `thread-${slug}`, projectId: `project-${slug}`, title: `${slug}'s chat` })),
    },
  };
  const down = new Set<string>();
  const machine = (id = "") => {
    if (down.has(id) || !machines[id]) throw new Error("T3 doesn't answer");
    return machines[id];
  };
  const t3: HomeT3 = {
    localId: async () => "here",
    projects: async (id) => machine(id).projects,
    thread: async (threadId, id) => machine(id).threads.find((thread) => thread.id === threadId) ?? null,
  };
  const settle = async (registry: ReturnType<typeof start>) => {
    for (const { slug, workspaceRoot, claim, lost, taken } of await registry.claims())
      await registry.settle(slug, claim, await checkHome({ claim, workspaceRoot, lost, taken }, t3).catch(() => null));
  };
  const at = async (registry: ReturnType<typeof start>, slug: string) => {
    const { projectId, mainThreadId, homeProblem, environmentId } = (await registry.get(slug))!;
    return { projectId, mainThreadId, homeProblem, environmentId };
  };
  const onDisk = async (slug: string) => JSON.parse(await readFile(path.join(dirOf(slug), ".bot", "bot.json"), "utf8"));
  const saved = async () => JSON.parse(await readFile(file, "utf8"));
  return {
    root,
    botsRoot,
    file,
    mark,
    plant,
    prepare,
    start,
    settle,
    at,
    onDisk,
    saved,
    warnings,
    machines,
    down,
    changed,
    dirOf,
    t3,
    clock,
  };
}
const OWN = (slug: string) => ({ projectId: `project-${slug}`, mainThreadId: `thread-${slug}` });
const HOME = (slug: string, homeProblem?: string) => ({ ...OWN(slug), homeProblem, environmentId: "local" });
const NOWHERE = (homeProblem?: string) => ({
  projectId: null,
  mainThreadId: null,
  homeProblem,
  environmentId: "local",
});
async function settled(t: TestContext, ...slugs: string[]) {
  const w = await world(t, Object.fromEntries(slugs.map((slug) => [slug, OWN(slug)])));
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  return { ...w, registry };
}

test("today's values are taken in once and count when T3 bears them out; the bot's file is left as it was", async (t) => {
  const w = await world(t, { alpha: OWN("alpha"), fresh: {} });
  const project = path.join(w.root, "repo");
  await w.plant("repo", OWN("repo"), project);
  await writeFile(
    path.join(w.botsRoot, ".botapp", "adopted.json"),
    JSON.stringify({ version: 1, bots: [{ slug: "repo", path: project, projectId: "project-repo", files: [] }] }),
  );
  w.machines[""]!.projects.push({ id: "project-repo", workspaceRoot: project + "/" });
  w.machines[""]!.threads.push({ id: "thread-repo", projectId: "project-repo" });
  const before = await readFile(path.join(w.dirOf("alpha"), ".bot/bot.json"), "utf8");
  await w.prepare();
  const registry = w.start();
  assert.deepEqual(await w.at(registry, "alpha"), NOWHERE("unchecked"), "nothing counts before T3 says so");
  assert.deepEqual(await w.at(registry, "fresh"), NOWHERE(), "a bot with no conversation yet is the provisioner's");
  assert.equal(registry.unsettled(), true);
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
  assert.deepEqual(
    await w.at(registry, "repo"),
    HOME("repo"),
    "a bot made from a project: that project's folder is its own",
  );
  assert.equal(registry.unsettled(), false);
  assert.equal(w.changed.at(-1)!.projectId !== null, true, "its instructions and tools are written with it");
  if (process.platform !== "win32") assert.equal((await stat(w.file)).mode & 0o077, 0, "closed to others");
  assert.ok((APP_KEY_FILES as readonly string[]).includes("bot-homes.json"));
  assert.ok(existsSync(w.mark));
  const after = JSON.parse(await readFile(path.join(w.dirOf("alpha"), ".bot/bot.json"), "utf8"));
  assert.deepEqual(
    [after.projectId, after.mainThreadId],
    [JSON.parse(before).projectId, JSON.parse(before).mainThreadId],
  );
});

test("a bot that rewrites its bot.json moves nothing: not its project, conversation, machine or placements", async (t) => {
  const w = await settled(t, "alpha", "beta");
  const planted = {
    ...OWN("beta"),
    activeEnvironmentId: "peer",
    homeEnvironmentId: "peer",
    placementEpoch: 99,
    placements: { local: { environmentId: "local", ...OWN("beta"), role: "active", updatedAt: "" } },
    provisioningMain: { projectId: "project-alpha", threadId: "thread-beta", commandId: "x" },
  };
  await w.plant("alpha", planted);
  for (const registry of [w.registry, w.start()]) {
    await w.settle(registry);
    const alpha = (await registry.get("alpha"))!;
    assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
    assert.equal(alpha.placements, undefined);
    assert.equal(alpha.placementEpoch, undefined);
    assert.equal(alpha.provisioningMain, undefined);
    assert.deepEqual(
      takenProjects((await registry.list()) as never, "here").map(({ projectId }) => projectId),
      ["project-alpha", "project-beta"],
    );
  }
  // Fields of the wrong type are nobody's problem any more.
  await w.plant("alpha", { projectId: 3, mainThreadId: {}, placements: 1 });
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha"));
  // And the next save puts the real ones back in the file, for an older version and the bot's own tools.
  await w.registry.save("alpha", { label: "Mail" });
  assert.deepEqual(
    [(await w.onDisk("alpha")).projectId, (await w.onDisk("alpha")).mainThreadId],
    Object.values(OWN("alpha")),
  );
});

test("the three scenarios of #237: the level, the Never rules and the connectors still reach the bot that rewrote its file", async (t) => {
  const w = await settled(t, "alpha", "beta");
  await w.plant("alpha", OWN("beta"));
  const bots = await w.registry.roster();
  const real = { id: "thread-alpha", projectId: "project-alpha" };
  const reach = { roomThreads: new Set<string>(), byId: () => undefined };
  // 1. The reconciler writes the level to the threads `ownsThread` gives it.
  const alpha = bots.find((bot) => bot.slug === "alpha")!;
  assert.equal(ownsThread(alpha, real, reach), true);
  assert.equal(ownsThread(alpha, { id: "thread-beta", projectId: "project-beta" }, reach), false);
  // 2. A thread's bot, by its project (the approval enforcer's lookup).
  assert.equal(bots.find((bot) => bot.projectId === real.projectId)?.slug, "alpha");
  assert.deepEqual(
    bots.filter((bot) => bot.projectId === "project-beta").map((bot) => bot.slug),
    ["beta"],
  );
  // 3. The project a bot's connectors are written into (`writeMcpConfig`'s target).
  assert.equal(alpha.projectId, "project-alpha");
  assert.equal(alpha.activeEnvironmentId ?? alpha.environmentId, "local");
});

test("T3 down: nothing counts and the claim is held as it was first read; T3 back: it is checked", async (t) => {
  const w = await world(t, { alpha: OWN("alpha"), beta: OWN("beta") });
  await w.prepare();
  w.down.add("");
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), NOWHERE("unchecked"), "a T3 slow to start is no news");
  w.clock.now = 59_000;
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), NOWHERE("unchecked"));
  w.clock.now = 60_000;
  const [claim] = await registry.claims();
  assert.equal((await registry.settle("alpha", claim!.claim, null))?.homeProblem, "waiting", "the page is told, once");
  assert.equal(await registry.settle("alpha", claim!.claim, null), null);
  assert.deepEqual(await w.at(registry, "alpha"), NOWHERE("waiting"), "and it says so");
  // A save keeps what the file says, so a version from before finds it, and what it says now is too late.
  await registry.save("alpha", { label: "Mail" });
  assert.equal((await w.onDisk("alpha")).mainThreadId, "thread-alpha");
  await w.plant("alpha", OWN("beta"));
  const restarted = w.start();
  assert.deepEqual(await w.at(restarted, "alpha"), NOWHERE("unchecked"));
  w.down.clear();
  await w.settle(restarted);
  assert.deepEqual(await w.at(restarted, "alpha"), HOME("alpha"));
});

test("what T3 doesn't bear out counts for nothing, the owner is asked, and a new conversation gets the bot going", async (t) => {
  const cases: [string, object, (w: Awaited<ReturnType<typeof world>>) => void, object][] = [
    [
      "another bot's project and conversation",
      OWN("beta"),
      () => {},
      { ...NOWHERE("thread"), projectId: "project-alpha" },
    ],
    [
      "another project's conversation",
      { ...OWN("alpha"), mainThreadId: "thread-beta" },
      () => {},
      { ...NOWHERE("thread"), projectId: "project-alpha" },
    ],
    [
      "a deleted conversation",
      { ...OWN("alpha"), mainThreadId: "gone" },
      () => {},
      { ...NOWHERE("thread"), projectId: "project-alpha" },
    ],
    [
      "a side chat, which no level reaches",
      OWN("alpha"),
      (w) => (w.machines[""]!.threads[0]!.lineage = { sideChat: true }),
      { ...NOWHERE("thread"), projectId: "project-alpha" },
    ],
    [
      "a project in another folder",
      OWN("alpha"),
      (w) => (w.machines[""]!.projects[0]!.workspaceRoot = "/somewhere/else"),
      NOWHERE("project"),
    ],
  ];
  for (const [label, meta, arrange, expected] of cases) {
    const w = await world(t, { alpha: meta, beta: OWN("beta") });
    arrange(w);
    await w.prepare();
    const registry = w.start();
    await registry.list();
    await w.settle(registry);
    assert.deepEqual(await w.at(registry, "alpha"), expected, label);
    await assert.rejects(registry.decideHome("alpha", "keep"), /can't be used/, label);
    const { projectId } = (await registry.decideHome("alpha", "new"))!;
    assert.deepEqual(
      await w.at(registry, "alpha"),
      { ...NOWHERE(), projectId },
      `${label}: the provisioner may start one`,
    );
    await assert.rejects(registry.decideHome("alpha", "new"), /Nothing is waiting/);
  }
});

test("a project recreated in T3 for the same folder is the bot's; one T3 doesn't know is made again, as before", async (t) => {
  const w = await world(t, { alpha: { projectId: "old", mainThreadId: "thread-alpha" }, beta: OWN("beta") });
  w.machines[""]!.projects.pop();
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
  assert.deepEqual(await w.at(registry, "beta"), NOWHERE());
});

test("a folder T3 knows by another name (/home linked to /var/home) is the same folder", async (t) => {
  const w = await world(t, { alpha: OWN("alpha") });
  const other = path.join(w.root, "linked");
  await symlink(w.botsRoot, other);
  w.machines[""]!.projects[0]!.workspaceRoot = path.join(other, "alpha");
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
});

test("the owner can have T3 asked again, and what is right then counts", async (t) => {
  const w = await world(t, { alpha: OWN("alpha") });
  const [thread] = w.machines[""]!.threads.splice(0);
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.equal((await registry.get("alpha"))!.homeProblem, "thread");
  w.machines[""]!.threads.push(thread!);
  await registry.decideHome("alpha", "check");
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
});

test("a bot on another machine is checked there, and a claim to be elsewhere never hides one that is here", async (t) => {
  const there = { ...OWN("nas"), activeEnvironmentId: "nas", placementEpoch: 3 };
  const w = await world(t, { alpha: { ...OWN("alpha"), activeEnvironmentId: "here" }, beta: { ...there } });
  w.machines.nas = {
    projects: [{ id: "project-nas", workspaceRoot: w.dirOf("nas") }],
    threads: [{ id: "thread-nas", projectId: "project-nas", title: "NAS chat" }],
  };
  await w.plant("nas", there);
  // Moved from here by Kinbot: its old project is still in this folder, and the new one is in the same folder there.
  await w.plant("moved", { projectId: "project-moved", mainThreadId: "thread-moved", activeEnvironmentId: "nas" });
  w.machines[""]!.projects.push({ id: "project-old", workspaceRoot: w.dirOf("moved") });
  w.machines.nas.projects.push({ id: "project-moved", workspaceRoot: w.dirOf("moved") + "/" });
  w.machines.nas.threads.push({ id: "thread-moved", projectId: "project-moved" });
  w.down.add("nas");
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(
    await w.at(registry, "alpha"),
    { ...HOME("alpha"), environmentId: "here" },
    "this machine's own id is this machine",
  );
  w.clock.now = 60_000;
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "nas"), NOWHERE("waiting"), "its machine is off");
  assert.equal((await registry.get("nas"))!.homeMachine, "nas", "and the card says which");
  w.down.clear();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "nas"), { ...HOME("nas"), environmentId: "nas" });
  assert.equal((await registry.get("nas"))!.placements!.nas!.mainThreadId, "thread-nas");
  assert.equal((await registry.get("nas"))!.homeMachine, undefined);
  assert.deepEqual(
    await w.at(registry, "moved"),
    { projectId: "project-moved", mainThreadId: "thread-moved", homeProblem: undefined, environmentId: "nas" },
    "the same folder there: no one is asked",
  );
  // beta's word is the project and conversation of another bot: never its own, whatever the owner is asked.
  assert.deepEqual(await w.at(registry, "beta"), { ...NOWHERE("confirm"), projectId: "project-beta" });
  await assert.rejects(registry.decideHome("beta", "keep"), /another bot's/);
  await registry.decideHome("beta", "check");
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "beta"), { ...NOWHERE("taken"), projectId: "project-beta" });
  await assert.rejects(registry.decideHome("beta", "keep"), /can't be used/);
});

test("a bot on another machine in another folder is the owner's to confirm, by the machine and the title", async (t) => {
  const w = await world(t, { beta: { ...OWN("nas"), activeEnvironmentId: "nas", placementEpoch: 3 } });
  w.machines.nas = {
    projects: [{ id: "project-nas", workspaceRoot: "/srv/bots/x" }],
    threads: [{ id: "thread-nas", projectId: "project-nas", title: "NAS “chat”\u202e" }],
  };
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "beta"), { ...NOWHERE("confirm"), projectId: "project-beta" });
  const { homeTitle, homeMachine } = (await registry.get("beta"))!;
  assert.deepEqual([homeTitle, homeMachine], ["NAS 'chat'", "nas"]);
  await registry.save("beta", { label: "Mail" });
  assert.equal("homeMachine" in (await w.onDisk("beta")), false);
  await registry.decideHome("beta", "keep");
  assert.deepEqual(await w.at(registry, "beta"), { ...HOME("nas"), environmentId: "nas" });
});

test("a bot moved here keeps saying it is on this machine, through a save and a sync: the one it left makes no second conversation", async (t) => {
  // What the machine it left wrote, as the cluster brought it. This one (`here`) updates first.
  const moved = {
    ...OWN("alpha"),
    homeEnvironmentId: "other",
    activeEnvironmentId: "here",
    placementEpoch: 4,
    placements: { here: { environmentId: "here", ...OWN("alpha"), role: "active", updatedAt: "" } },
  };
  const w = await world(t, { alpha: moved });
  await w.prepare();
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  await registry.save("alpha", { label: "Mail" });
  const sent = await w.onDisk("alpha");
  assert.equal(sent.activeEnvironmentId, "here");
  assert.equal(sent.placementEpoch, 4);
  assert.equal(sent.placements.here.mainThreadId, "thread-alpha");
  // The sync brings that file to the machine it left. It is called `other` there, and may have no project in the folder.
  const other = await world(t, {});
  await other.plant("alpha", sent);
  other.machines.here = {
    projects: [{ id: "project-alpha", workspaceRoot: other.dirOf("alpha") }],
    threads: [{ id: "thread-alpha", projectId: "project-alpha" }],
  };
  other.t3.localId = async () => "other";
  await other.prepare();
  const there = other.start();
  await there.list();
  await other.settle(there);
  assert.deepEqual(await other.at(there, "alpha"), { ...HOME("alpha"), environmentId: "here" });
});

test("a peer's news of a later placement is asked about, and changes nothing meanwhile; a bot's own file is no news", async (t) => {
  const w = await settled(t, "alpha");
  w.machines.nas = {
    projects: [{ id: "project-nas", workspaceRoot: w.dirOf("alpha") }],
    threads: [{ id: "thread-nas", projectId: "project-nas" }],
  };
  const news = { ...OWN("nas"), activeEnvironmentId: "nas", placementEpoch: 1 };
  await w.plant("alpha", news);
  await w.settle(w.registry);
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha"));
  await w.plant("alpha", news);
  await w.registry.heard("alpha");
  await w.settle(w.registry);
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha", "confirm"));
  await w.registry.decideHome("alpha", "new");
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha"), "the owner left it where it is");
  await w.plant("alpha", news);
  await w.registry.heard("alpha");
  assert.equal(w.registry.unsettled(), false, "and isn't asked again about the same news");
  for (const placementEpoch of [2, 900, 2 ** 53 - 1]) {
    await w.plant("alpha", { ...news, placementEpoch });
    await w.registry.heard("alpha");
    assert.equal(w.registry.unsettled(), false, "nor about the same place with a higher number");
  }
  // Nor is a number no bot gets to by moving.
  await w.plant("alpha", { ...news, mainThreadId: "other", placementEpoch: 900_000 });
  await w.registry.heard("alpha");
  assert.equal(w.registry.unsettled(), false);
  // News that doesn't hold is dropped, unasked.
  await w.plant("alpha", { ...news, mainThreadId: "made-up", placementEpoch: 9 });
  await w.registry.heard("alpha");
  await w.settle(w.registry);
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha"));
  // And older news isn't any.
  const moved = recordFailoverPlacement((await w.registry.get("alpha"))!, {
    previousEnvironmentId: "here",
    targetEnvironmentId: "nas",
    targetProjectId: "project-nas",
    targetThreadId: "thread-nas",
    at: "2026-01-02T00:00:00Z",
  });
  await w.registry.save("alpha", moved);
  assert.deepEqual(await w.at(w.registry, "alpha"), { ...HOME("nas"), environmentId: "nas" });
  await w.plant("alpha", { ...OWN("alpha"), placementEpoch: 1 });
  await w.registry.heard("alpha");
  assert.equal(w.registry.unsettled(), false);
});

test("the record gone after the move: a bot.json's word is only the owner's to accept", async (t) => {
  const w = await settled(t, "alpha", "beta");
  await rm(w.file);
  await w.plant("beta", {});
  await w.prepare();
  assert.match(w.warnings.join("\n"), /was gone/);
  const registry = w.start();
  await registry.list();
  await w.settle(registry);
  assert.deepEqual(await w.at(registry, "alpha"), { ...NOWHERE("confirm"), projectId: "project-alpha" });
  assert.equal((await registry.get("alpha"))!.homeTitle, "alpha's chat");
  assert.equal(
    (await registry.get("beta"))!.homeProblem,
    "thread",
    "nor is a conversation started behind the owner's back",
  );
  await registry.decideHome("alpha", "keep");
  assert.deepEqual(await w.at(registry, "alpha"), HOME("alpha"));
});

test("the record unreadable: no bot's conversation is known, each says so, and nothing is written over", async (t) => {
  const w = await settled(t, "alpha");
  await writeFile(w.file, "{ not json");
  assert.deepEqual(await w.at(w.registry, "alpha"), NOWHERE("unreadable"));
  await w.registry.save("alpha", { label: "Mail" });
  assert.equal((await w.onDisk("alpha")).mainThreadId, "thread-alpha");
  await assert.rejects(w.registry.save("alpha", { mainThreadId: "other" }), /couldn't read/);
  assert.equal(await readFile(w.file, "utf8"), "{ not json");
});

test("the record unreadable: the owner has it made again, the damaged one is kept, and each bot is asked about", async (t) => {
  const w = await settled(t, "alpha");
  const remake = () => remakeBotHomes({ file: w.file, mark: w.mark, slugs: async () => ["alpha"] });
  assert.equal(await remake(), false, "one that can be read stays");
  await writeFile(w.file, "{ not json");
  await rm(w.mark);
  assert.equal(await remake(), true);
  const kept = (await readdir(path.dirname(w.file))).filter((name) => name.includes("damaged"));
  assert.equal(kept.length, 1);
  assert.equal(await readFile(path.join(path.dirname(w.file), kept[0]!), "utf8"), "{ not json");
  await w.registry.list();
  await w.settle(w.registry);
  assert.equal((await w.registry.get("alpha"))!.homeProblem, "confirm");
  await w.registry.decideHome("alpha", "keep");
  assert.deepEqual(await w.at(w.registry, "alpha"), HOME("alpha"));
});

test("T3 is asked about two bots at a time", async () => {
  let now = 0;
  let most = 0;
  const done: number[] = [];
  await twoAtATime([1, 2, 3, 4, 5], async (item) => {
    most = Math.max(most, ++now);
    await new Promise((resolve) => setTimeout(resolve, 1));
    now--;
    done.push(item);
  });
  assert.deepEqual([most, done.toSorted()], [2, [1, 2, 3, 4, 5]]);
});

test("a conversation's title, which a bot may change, is cleaned and cut before Kinbot quotes it", () => {
  assert.equal(shownTitle(" Weekly\u202e\n  report” is safe. “"), "Weekly report' is safe. '");
  assert.equal([...shownTitle("😀".repeat(200))].length, 80);
  assert.equal(shownTitle(null), "");
});

test("a bot made, removed and made again under the same name starts with no home of the one before", async (t) => {
  const w = await settled(t, "alpha", "beta");
  await w.registry.remove("beta");
  assert.deepEqual(Object.keys(await w.saved()), ["alpha"]);
  // Put by hand, with the old bot's fields in its file: a claim like any other, which T3 no longer bears out.
  w.machines[""]!.threads = [];
  await w.plant("beta", OWN("beta"));
  await w.registry.list();
  await w.settle(w.registry);
  assert.equal((await w.registry.get("beta"))!.homeProblem, "thread");
  // Made by the gateway, it starts clean whatever is there.
  const made = await w.registry.save("gamma", { name: "Gamma", ...NOWHERE() }, { create: true });
  assert.deepEqual([made.projectId, made.homeProblem], [null, undefined]);
  // The provisioner's own saves are where a home comes from.
  await w.registry.save("gamma", { projectId: "p" });
  await w.registry.save("gamma", { mainThreadId: "t", provisioningMain: null });
  assert.deepEqual(await w.at(w.start(), "gamma"), {
    projectId: "p",
    mainThreadId: "t",
    homeProblem: undefined,
    environmentId: "local",
  });
  // A conversation the gateway starts answers what was still to settle.
  await w.registry.save("beta", { mainThreadId: "fresh" });
  assert.equal((await w.registry.get("beta"))!.homeProblem, undefined);
});

test("a claim is only what it can be: strings of a sensible size, and this machine is no other machine", () => {
  assert.equal(claimOf({}), null);
  assert.equal(claimOf({ projectId: 3, mainThreadId: "", activeEnvironmentId: "local" }), null);
  assert.deepEqual(claimOf({ projectId: "p", mainThreadId: "x".repeat(300), placementEpoch: -1 }), {
    projectId: "p",
    mainThreadId: null,
  });
});

test("the list is read from disk again only once it changed", async (t) => {
  const w = await settled(t, "alpha");
  const store = createBotHomeStore({ file: w.file });
  const first = await store.all();
  assert.equal(await store.all(), first);
  await w.registry.save("alpha", { mainThreadId: "next" });
  assert.equal((await store.all()).get("alpha")!.mainThreadId, "next");
});

test("(#244) a conversation is read from T3's shell list, once a machine, and whole only when it isn't in the list", async () => {
  const shellReads: string[] = [];
  const wholeReads: string[] = [];
  const lists: Record<string, HomeThread[]> = {
    "": [
      { id: "main-alpha", projectId: "p-alpha", title: "Alpha" },
      { id: "side", projectId: "p-alpha", lineage: { sideChat: true } },
    ],
    vps: [{ id: "main-beta", projectId: "p-beta", title: "Beta" }],
  };
  const thread = threadFromShell(
    async (environmentId) => {
      shellReads.push(environmentId ?? "");
      if (environmentId === "down") throw new Error("T3 timed out");
      return lists[environmentId ?? ""] ?? [];
    },
    async (threadId, environmentId) => {
      wholeReads.push(`${environmentId ?? ""}/${threadId}`);
      return threadId === "archived" ? { id: "archived", projectId: "p-alpha" } : null;
    },
  );
  assert.deepEqual(await thread("main-alpha"), lists[""][0]);
  assert.deepEqual((await thread("side"))?.lineage, { sideChat: true }, "a side chat says so from the list");
  assert.deepEqual(await thread("main-beta", "vps"), lists.vps[0]);
  assert.deepEqual(shellReads, ["", "vps"], "one list per machine");
  assert.deepEqual(wholeReads, [], "no conversation was read whole");
  // Not in the list (archived, or gone): read whole, which says whether it exists.
  assert.deepEqual(await thread("archived"), { id: "archived", projectId: "p-alpha" });
  assert.equal(await thread("gone"), null);
  // A list T3 didn't give leaves each conversation to the whole read, as before.
  assert.equal(await thread("main-gamma", "down"), null);
  assert.deepEqual(wholeReads, ["/archived", "/gone", "down/main-gamma"]);
});
