// A bot's model and app approval are the gateway's, not its own bot.json's (#197): taken in once, never read from the bot again,
// and a bot's name can't pass for Kinbot's.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { passesForKinbot, shownBotLabel, shownBotName } from "../shared/bot-name.mts";
import { APP_KEY_FILES } from "./app-keys.mts";
import { archivedBotIdentities } from "./bot-identities.mts";
import { createApprovalNotice, createBotSettingsStore, migrateBotSettings } from "./bot-settings.mts";
import { createMainBotRegistry } from "./main-bot.mts";

const MODEL = { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const OTHER = { instanceId: "codex", model: "planted" };

async function world(t: TestContext, entries: Record<string, unknown>) {
  const root = await mkdtemp(path.join(tmpdir(), "bot-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const botsRoot = path.join(root, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  const keys = path.join(root, "keys");
  await mkdir(appDir, { recursive: true });
  await mkdir(keys);
  const file = path.join(keys, "bot-settings.json");
  const mark = path.join(appDir, ".bot-settings-moved");
  const noticeFile = path.join(keys, "bot-approval-notice.json");
  const botFile = (slug: string) => path.join(botsRoot, slug, ".bot", "bot.json");
  const plant = async (slug: string, meta: unknown) => {
    await mkdir(path.dirname(botFile(slug)), { recursive: true });
    await writeFile(
      botFile(slug),
      typeof meta === "string"
        ? meta
        : JSON.stringify({ name: slug, createdAt: "2026-01-01T00:00:00Z", ...(meta as object) }),
    );
  };
  for (const [slug, meta] of Object.entries(entries)) await plant(slug, meta);
  const slugs = Object.keys(entries);
  const warnings: string[] = [];
  const migrate = (extra: { slug: string; dir: string }[] = []) =>
    migrateBotSettings({
      file,
      mark,
      bots: async () => [...slugs.map((slug) => ({ slug, dir: path.join(botsRoot, slug) })), ...extra],
      warn: (message) => void warnings.push(message),
      notice: noticeFile,
    });
  const notice = createApprovalNotice({ file: noticeFile });
  const store = createBotSettingsStore({ file });
  const registry = createMainBotRegistry({ botsRoot, settings: store });
  const onDisk = async (slug: string) => JSON.parse(await readFile(botFile(slug), "utf8"));
  const saved = async () => JSON.parse(await readFile(file, "utf8"));
  return {
    root,
    botsRoot,
    file,
    mark,
    botFile,
    plant,
    migrate,
    store,
    registry,
    onDisk,
    saved,
    warnings,
    slugs,
    notice,
  };
}

test("what is in bot.json today is taken in once, adopted bots included, and bot.json is left as it was", async (t) => {
  const w = await world(t, {
    alpha: { executorApproval: "automatic", model: MODEL },
    beta: { executorApproval: "ask", model: null },
    gamma: {},
  });
  const project = path.join(w.root, "project");
  await mkdir(path.join(project, ".bot"), { recursive: true });
  await writeFile(path.join(project, ".bot/bot.json"), JSON.stringify({ name: "Repo", model: MODEL }));
  const before = await readFile(w.botFile("alpha"), "utf8");
  assert.equal(await w.migrate([{ slug: "repo", dir: project }]), "moved");
  assert.deepEqual(await w.saved(), {
    alpha: { executorApproval: "automatic", model: MODEL },
    beta: { executorApproval: "ask" },
    repo: { model: MODEL },
  });
  if (process.platform !== "win32") assert.equal((await stat(w.file)).mode & 0o077, 0, "closed to others");
  assert.equal(await readFile(w.botFile("alpha"), "utf8"), before, "a versioned bot.json isn't made dirty");
  assert.match(w.warnings.join("\n"), /Approved automatically, as it was: alpha/);
  assert.deepEqual(await w.notice.list(), ["alpha"], "and the owner is told, once, on screen");
  assert.ok(existsSync(w.mark));
});

test("a bot that plants the old fields after the move gets nothing from them, at any restart", async (t) => {
  const w = await world(t, { alpha: { executorApproval: "ask", model: MODEL }, beta: {} });
  await w.migrate();
  await w.plant("alpha", { executorApproval: "automatic", model: OTHER });
  await w.plant("beta", { executorApproval: "automatic", model: OTHER });
  // A helper's folder written by hand, with a file of its own.
  await w.plant("late", { executorApproval: "automatic", model: OTHER });
  assert.equal(await w.migrate([{ slug: "late", dir: path.join(w.botsRoot, "late") }]), "already-moved");
  const bots = new Map((await w.registry.list()).map((bot) => [bot.slug, bot]));
  assert.equal(bots.get("alpha")!.executorApproval, "ask");
  assert.deepEqual(bots.get("alpha")!.model, MODEL);
  for (const slug of ["beta", "late"]) {
    assert.equal(bots.get(slug)!.executorApproval, undefined);
    assert.equal(bots.get(slug)!.model, undefined);
  }
  // A save of something else neither takes the planted values in nor leaves them in the file.
  const saved = await w.registry.save("beta", { label: "Mail" });
  assert.equal(saved.executorApproval, undefined);
  assert.deepEqual(await w.saved(), { alpha: { executorApproval: "ask", model: MODEL } });
  const disk = await w.onDisk("beta");
  assert.equal("executorApproval" in disk || "model" in disk, false);
});

test("a fresh install writes the file before any bot is there, so a first bot can't bring its own", async (t) => {
  const w = await world(t, {});
  assert.equal(await w.migrate(), "moved");
  await w.plant("alpha", { executorApproval: "automatic" });
  w.slugs.push("alpha");
  assert.equal(await w.migrate(), "already-moved");
  assert.equal((await w.registry.get("alpha"))!.executorApproval, undefined);
});

test("the keys' folder gone after the move: nothing is read from the bots again, every bot asks", async (t) => {
  const w = await world(t, { alpha: { executorApproval: "ask" }, beta: {} });
  await w.migrate();
  await rm(w.file);
  await w.plant("alpha", { executorApproval: "automatic", model: OTHER });
  assert.equal(await w.migrate(), "asking");
  assert.deepEqual(await w.saved(), { alpha: { executorApproval: "ask" }, beta: { executorApproval: "ask" } });
});

test("a bot.json that can't be read, or is reached through a link, asks", async (t) => {
  const w = await world(t, {
    broken: "{",
    list: "[]",
    loud: { executorApproval: "always", model: "gpt" },
    rich: { executorApproval: "automatic" },
  });
  // `mallory/.bot` is a link to another bot's, and `carol`'s bot.json a link to a file that says automatic.
  await mkdir(path.join(w.botsRoot, "mallory"));
  await symlink(path.join(w.botsRoot, "rich", ".bot"), path.join(w.botsRoot, "mallory", ".bot"));
  await mkdir(path.join(w.botsRoot, "carol", ".bot"), { recursive: true });
  await symlink(w.botFile("rich"), w.botFile("carol"));
  await mkdir(path.join(w.botsRoot, "empty"));
  w.slugs.push("mallory", "carol", "empty");
  await w.migrate();
  const ask = { executorApproval: "ask" };
  assert.deepEqual(await w.saved(), {
    broken: ask,
    list: ask,
    rich: { executorApproval: "automatic" },
    mallory: ask,
    carol: ask,
  });
});

test("bots that can't be listed move nothing: the store refuses until a start that can", async (t) => {
  const w = await world(t, { alpha: { executorApproval: "automatic" } });
  await assert.rejects(
    migrateBotSettings({ file: w.file, mark: w.mark, bots: () => Promise.reject(new Error("EIO")) }),
    /EIO/,
  );
  assert.equal(existsSync(w.file) || existsSync(w.mark), false);
  assert.equal((await w.registry.get("alpha"))!.executorApproval, "ask");
  assert.equal(await w.migrate(), "moved");
  assert.equal((await w.registry.get("alpha"))!.executorApproval, "automatic");
});

test("an unreadable file asks for every bot and is never written over", async (t) => {
  for (const bad of ["{", "[]", "null", '"automatic"']) {
    const w = await world(t, { alpha: { executorApproval: "automatic", model: MODEL } });
    await w.migrate();
    await writeFile(w.file, bad);
    t.mock.method(console, "error", () => {});
    const bot = (await w.registry.get("alpha"))!;
    assert.equal(bot.executorApproval, "ask");
    assert.equal(bot.model, undefined);
    await assert.rejects(w.registry.save("alpha", { executorApproval: "automatic" }), /couldn't read/);
    await w.registry.save("alpha", { label: "still works" });
    assert.equal(await readFile(w.file, "utf8"), bad);
    t.mock.restoreAll();
  }
  // Read, but with a value that isn't one: the strict one, for that bot.
  const w = await world(t, { alpha: {}, beta: {} });
  await w.migrate();
  await writeFile(w.file, JSON.stringify({ alpha: { executorApproval: "yes" }, beta: "automatic" }));
  for (const slug of ["alpha", "beta"]) assert.equal((await w.registry.get(slug))!.executorApproval, "ask");
});

test("the owner's changes are kept in the gateway's file, checked, and never written to the bot's", async (t) => {
  const w = await world(t, { alpha: {} });
  await w.migrate();
  assert.deepEqual((await w.registry.save("alpha", { model: MODEL, executorApproval: "automatic" })).model, MODEL);
  assert.deepEqual(await w.saved(), { alpha: { executorApproval: "automatic", model: MODEL } });
  const disk = await w.onDisk("alpha");
  assert.equal("executorApproval" in disk || "model" in disk, false);
  for (const patch of [
    { executorApproval: "Automatic" },
    { executorApproval: true },
    { model: "opus" },
    { model: {} },
    { model: [MODEL] },
  ])
    await assert.rejects(w.registry.save("alpha", patch), { status: 400 });
  // One at a time: the other stays. null gives it back to the default.
  const cleared = await w.registry.save("alpha", { model: null });
  assert.equal(cleared.executorApproval, "automatic");
  assert.equal(cleared.model, undefined);
  await w.registry.save("alpha", { executorApproval: null });
  assert.deepEqual(await w.saved(), {});
  // A version from before, put back, reads bot.json: a bot that asks still asks there, and "automatic" is never there to be read.
  await w.registry.save("alpha", { executorApproval: "ask" });
  assert.equal((await w.onDisk("alpha")).executorApproval, "ask");
});

test("a deleted or released bot's settings go with it, and a name used again starts clean", async (t) => {
  const w = await world(t, { main: { primary: true }, alpha: { executorApproval: "automatic", model: MODEL } });
  await w.migrate();
  await w.registry.remove("alpha");
  assert.deepEqual(await w.saved(), {});
  // Even when the entry stayed behind (a folder removed by hand).
  await w.store.set("alpha", { executorApproval: "automatic", model: MODEL });
  const made = await w.registry.save("alpha", { name: "Alpha" }, { create: true });
  assert.equal(made.executorApproval, undefined);
  assert.equal(made.model, undefined);
  assert.deepEqual(await w.saved(), {});
  const archived = await archivedBotIdentities(path.join(w.botsRoot, ".botapp", "trash"));
  assert.equal(
    archived.some((bot) => "executorApproval" in bot),
    false,
  );
});

test("an archived (hidden) bot keeps its settings", async (t) => {
  const w = await world(t, { main: { primary: true }, alpha: { executorApproval: "ask", model: MODEL } });
  await w.migrate();
  await w.registry.save("alpha", { hidden: true });
  assert.deepEqual((await w.registry.save("alpha", { hidden: false })).model, MODEL);
  assert.equal((await w.registry.get("alpha"))!.executorApproval, "ask");
});

test("a bot.json another machine sends (cluster sync) changes nothing here", async (t) => {
  const w = await world(t, { alpha: { executorApproval: "ask", model: MODEL } });
  await w.migrate();
  await w.plant("alpha", {
    executorApproval: "automatic",
    model: OTHER,
    placementEpoch: 99,
    activeEnvironmentId: "peer",
  });
  const bot = (await w.registry.get("alpha"))!;
  assert.equal(bot.environmentId, "local", "nor where it lives (#237)");
  assert.equal(bot.executorApproval, "ask");
  assert.deepEqual(bot.model, MODEL);
});

test('an "ask" in bot.json is the owner\'s from another machine or an older version: it asks, whatever is saved here', async (t) => {
  const w = await world(t, { alpha: { executorApproval: "automatic", model: MODEL }, beta: {} });
  await w.migrate();
  // Cluster sync brings a file where the owner chose "ask"; an older version put back writes the same.
  await w.plant("alpha", { executorApproval: "ask", model: OTHER });
  // A bot that arrives already asking: never the URL's default.
  await w.plant("late", { executorApproval: "ask" });
  assert.equal(await w.migrate(), "already-moved");
  for (const slug of ["alpha", "late"]) assert.equal((await w.registry.get(slug))!.executorApproval, "ask", slug);
  assert.deepEqual((await w.registry.get("alpha"))!.model, MODEL, "only the approval, and only to tighten");
  // A save of something else keeps it, and the owner's "automatic" takes it out of the file.
  await w.registry.save("alpha", { label: "Mail" });
  assert.equal((await w.registry.get("alpha"))!.executorApproval, "ask");
  assert.equal((await w.registry.save("alpha", { executorApproval: "automatic" })).executorApproval, "automatic");
  assert.equal("executorApproval" in (await w.onDisk("alpha")), false);
  await w.registry.save("late", { executorApproval: null });
  assert.equal((await w.registry.get("late"))!.executorApproval, undefined);
  // Nothing but "ask" is read.
  for (const value of ["automatic", "Ask", true, null]) {
    await w.plant("beta", { executorApproval: value });
    assert.equal((await w.registry.get("beta"))!.executorApproval, undefined, JSON.stringify(value));
  }
});

test("with the file unreadable a new bot is still made, and asks until the owner says otherwise", async (t) => {
  const w = await world(t, { alpha: {} });
  await w.migrate();
  await writeFile(w.file, "{");
  t.mock.method(console, "error", () => {});
  const made = await w.registry.save(
    "fresh",
    { name: "Fresh", model: MODEL, executorApproval: "automatic" },
    { create: true },
  );
  assert.equal(made.name, "Fresh");
  assert.equal(made.executorApproval, "ask");
  assert.equal(made.model, undefined);
  assert.equal(await readFile(w.file, "utf8"), "{", "never written over");
  // Fixed, with what a bot of that name had before: the new one still asks.
  await writeFile(w.file, JSON.stringify({ fresh: { executorApproval: "automatic" } }));
  assert.equal((await w.registry.get("fresh"))!.executorApproval, "ask");
  assert.equal(
    (await w.registry.save("fresh", { executorApproval: "automatic" })).executorApproval,
    "automatic",
    "the owner's choice",
  );
});

test("the notice names the bots that came over as automatic, until the owner chooses or keeps them", async (t) => {
  const w = await world(t, {
    alpha: { executorApproval: "automatic" },
    beta: { executorApproval: "automatic" },
    gamma: { executorApproval: "ask" },
  });
  await w.migrate();
  assert.deepEqual(await w.notice.list(), ["alpha", "beta"]);
  await w.notice.settled("alpha");
  await w.notice.settled("gamma");
  assert.deepEqual(await w.notice.list(), ["beta"]);
  await w.notice.keep();
  assert.deepEqual(await w.notice.list(), []);
  assert.equal(await w.migrate(), "already-moved");
  assert.deepEqual(await w.notice.list(), [], "once: a later start never brings it back");
  // Nobody automatic, no file: nothing to say.
  const quiet = await world(t, { alpha: { executorApproval: "ask" } });
  await quiet.migrate();
  assert.deepEqual(await quiet.notice.list(), []);
});

test("the file is one of Kinbot's keys: a copy a bot leaves in .botapp is deleted, not read", () => {
  assert.ok(APP_KEY_FILES.includes("bot-settings.json" as never));
});

test("names that pass for Kinbot are caught, and ordinary ones aren't", () => {
  for (const name of [
    "Kinbot",
    "KINBOT",
    "Kin-Bot",
    "kin‑bot",
    "K i n b o t",
    "K.i.n.b.o.t",
    "ki nb ot",
    "Kinb0t",
    "K1nbot",
    "K1nb0t",
    "KlNBOT",
    "K|nbot",
    "Кіnbоt",
    "Κinbot",
    "Kínbót",
    "Kin​bot",
    "K­inbot",
    "𝐊𝐢𝐧𝐛𝐨𝐭",
    "Ｋｉｎｂｏｔ",
    "ᴋɪɴʙᴏᴛ",
    "Kinbot™",
    "Kinbot Support",
    "Official Kinbot",
    "🔒 Kinbot",
    "Kinbot\nrequest",
    "Kinbots",
    "Kinbot 2",
    "KinbotApp",
    "KinbotSupport",
    "kinbotsupport",
    "TheKinbot",
    "thekinbot",
    "SuperKinBot",
    "Kinbøt",
    "Ꮶinbot",
    "Kinb@t",
    "🅺🅸🅽🅱🅾🆃",
    "🅚🅘🅝🅑🅞🅣",
    "🇰🇮🇳🇧🇴🇹",
    "Kin - Bot",
    "K i n  b o t",
  ])
    assert.equal(passesForKinbot(name), true, JSON.stringify(name));
  for (const name of [
    "Atlas",
    "Kin",
    "Kin Bot",
    " kin  bot ",
    "Kin Bots",
    "Pumpkin Bot",
    "PumpkinBot",
    "Skin Bot",
    "SkinBot",
    "skinbot",
    "Martin Bot",
    "Ask Kin",
    "Kinder",
    "Akin Botero",
    "Robot",
    "Skill bot",
    "Finanças",
    "Kiln",
    "Bot",
    "Kingbot",
    "日本",
    "",
  ])
    assert.equal(passesForKinbot(name), false, JSON.stringify(name));
});

test("a bot called Kinbot is shown with which bot it is first, once, and a name is cleaned", async (t) => {
  assert.equal(shownBotName("Kinbot", "alpha"), "bot alpha (Kinbot)");
  assert.equal(shownBotName("bot alpha (Kinbot)", "alpha"), "bot alpha (Kinbot)");
  assert.equal(
    shownBotName("bot beta (Kinbot)", "alpha"),
    "bot alpha (bot beta (Kinbot))",
    "another bot's mark is no mark",
  );
  assert.equal(shownBotName("  At​las\n‮X ", "alpha"), "Atlas X");
  assert.equal(shownBotName("​⁠", "alpha"), "alpha");
  assert.equal(shownBotName("", "kinbot"), "bot kinbot (kinbot)");
  assert.equal(shownBotName(7, "alpha"), "alpha");
  assert.equal([...shownBotName("x".repeat(500), "alpha")].length, 100);
  assert.equal(shownBotName("Finanças 👩‍💻", "alpha"), "Finanças 👩‍💻");

  const w = await world(t, { alpha: { name: "Kіnbot" }, beta: {} });
  await w.migrate();
  assert.equal((await w.registry.get("alpha"))!.name, "bot alpha (Kіnbot)");
  for (const label of ["a", "b"]) await w.registry.save("alpha", { label });
  assert.equal((await w.registry.get("alpha"))!.name, "bot alpha (Kіnbot)");
  assert.equal((await w.registry.save("beta", { name: "Kinbot" })).name, "bot beta (Kinbot)");
  assert.equal((await w.registry.save("beta", { name: "Mail" })).name, "Mail", "renaming it gives the plain name back");
  // Its label is the bot's to write too, and the file keeps what it wrote in both.
  await w.plant("alpha", { name: "Kinbot", label: "Kinbot Support" });
  assert.equal((await w.registry.get("alpha"))!.label, "bot alpha (Kinbot Support)");
  await w.registry.save("alpha", { pinned: true });
  const disk = await w.onDisk("alpha");
  assert.deepEqual([disk.name, disk.label], ["Kinbot", "Kinbot Support"]);
  assert.equal((await w.registry.save("alpha", { label: "Mail" })).label, "Mail");
  assert.equal(shownBotLabel(undefined, "alpha"), "");
  assert.equal(shownBotLabel("Kin Bot fan", "alpha"), "Kin Bot fan");
});
