// fork: a bot's accessLevel in bot.json, and where the server turns it into a runtime mode.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { accessLevelProblem, withoutBadAccessLevel, withoutClearedAccessLevel } from "./fork-access.mts";
import { createMainBotRegistry } from "./main-bot.mts";
import { launchMain } from "./provisioner.mts";
import { resolveMemberLaunch } from "./rooms-threads.mts";

async function registryWith(t: TestContext, entries: Record<string, Record<string, unknown>>) {
  const botsRoot = await mkdtemp(path.join(tmpdir(), "fork-access-"));
  t.after(() => rm(botsRoot, { recursive: true, force: true }));
  const file = (slug: string) => path.join(botsRoot, slug, ".bot", "bot.json");
  for (const [slug, meta] of Object.entries(entries)) {
    await mkdir(path.dirname(file(slug)), { recursive: true });
    await writeFile(file(slug), JSON.stringify({ name: slug, createdAt: "2026-01-01T00:00:00Z", ...meta }));
  }
  return { file, registry: createMainBotRegistry({ botsRoot }) };
}

test("accessLevel is optional and only the three levels are valid", () => {
  assert.equal(accessLevelProblem({}), null);
  assert.equal(accessLevelProblem({ accessLevel: null }), null);
  for (const level of ["ask-first", "auto-review", "full-access"])
    assert.equal(accessLevelProblem({ accessLevel: level }), null);
  for (const bad of ["full", "", 3, true, {}])
    assert.match(accessLevelProblem({ accessLevel: bad }) ?? "", /accessLevel must be one of/);
});

test("a bot.json with a bad level still loads, without it", async (t) => {
  const { registry } = await registryWith(t, { alpha: { accessLevel: "yolo" }, beta: { accessLevel: "ask-first" } });
  const bots = await registry.list();
  assert.equal(
    bots.find((bot) => bot.slug === "alpha")?.accessLevel,
    undefined,
    "ignored, so the global default applies",
  );
  assert.equal(bots.find((bot) => bot.slug === "beta")?.accessLevel, "ask-first");
});

test("saving stores a valid level, rejects a bad one and clears with null", async (t) => {
  const { registry, file } = await registryWith(t, { alpha: {} });
  assert.equal((await registry.save("alpha", { accessLevel: "full-access" })).accessLevel, "full-access");
  assert.equal(JSON.parse(await readFile(file("alpha"), "utf8")).accessLevel, "full-access");
  await assert.rejects(registry.save("alpha", { accessLevel: "root" }), { status: 400 });
  assert.equal(
    (await registry.list()).find((bot) => bot.slug === "alpha")?.accessLevel,
    "full-access",
    "the bad save changed nothing",
  );
  const cleared = await registry.save("alpha", { accessLevel: null });
  assert.equal(cleared.accessLevel, undefined);
  assert.equal("accessLevel" in JSON.parse(await readFile(file("alpha"), "utf8")), false, "null removes the key");
});

test("the helpers drop only what they should", () => {
  assert.deepEqual(withoutBadAccessLevel({ name: "a", accessLevel: "nope" }), { name: "a" });
  assert.deepEqual(withoutBadAccessLevel({ name: "a", accessLevel: "ask-first" }), {
    name: "a",
    accessLevel: "ask-first",
  });
  assert.deepEqual(withoutClearedAccessLevel({ name: "a", accessLevel: null }), { name: "a" });
  assert.deepEqual(withoutClearedAccessLevel({ name: "a", accessLevel: "ask-first" }), {
    name: "a",
    accessLevel: "ask-first",
  });
});

const projection = (runtimeMode: string) => ({ call: async () => ({ thread: { runtimeMode } }) });

test("a room thread follows the bot's level, else its main thread, else the defaults", async () => {
  const settings = { model: "inherit" } as never;
  const bot = { slug: "a", name: "A", projectId: "p", mainThreadId: "t" };
  const own = await resolveMemberLaunch({
    rpc: projection("auto"),
    bot: { ...bot, accessLevel: "ask-first" },
    settings,
    defaults: { runtimeMode: "auto" },
  });
  assert.equal(own.runtimeMode, "approval-required");
  const inherited = await resolveMemberLaunch({
    rpc: projection("full-access"),
    bot,
    settings,
    defaults: { runtimeMode: "auto" },
  });
  assert.equal(inherited.runtimeMode, "full-access", "no level: the main thread's mode, as before");
  const fresh = await resolveMemberLaunch({
    rpc: projection("x"),
    bot: { ...bot, mainThreadId: null, accessLevel: "full-access" },
    settings,
    defaults: { runtimeMode: "auto" },
  });
  assert.equal(fresh.runtimeMode, "full-access");
  const none = await resolveMemberLaunch({
    rpc: projection("x"),
    bot: { ...bot, mainThreadId: null },
    settings,
    defaults: { runtimeMode: "full-access" },
  });
  assert.equal(none.runtimeMode, "full-access");
});

const save = async () => ({}) as never;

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
