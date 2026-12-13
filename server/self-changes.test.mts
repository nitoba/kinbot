import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSelfChangeTools, settingSubject, skillSubject } from "./self-change-mcp.mts";
import { createSelfChanges, shortDiff, type ChangeSubject } from "./self-changes.mts";
import { appConnectWords, appConnectedCardId, appConnectedMessageId, sameApp } from "../shared/app-connect.mts";

async function temp(t: import("node:test").TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "self-changes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A thing to change that lives in memory: what the instructions look like to the ledger. */
function memory(initial: string | null): ChangeSubject & { value: string | null } {
  const box = {
    value: initial,
    read: async () => box.value,
    write: async (next: string | null) => {
      box.value = next;
    },
  };
  return box;
}

test("a change keeps what was there, and Undo puts it back", async (t) => {
  const dir = await temp(t);
  const changes = createSelfChanges({ dir: path.join(dir, "keys", "self-changes") });
  const subject = memory("Summarise emails with every detail.");
  const change = await changes.apply(
    "atlas",
    { kind: "instructions", target: "", summary: "Adjusted my instructions", detail: "Bank emails in 3 lines." },
    subject,
    "Summarise the bank's emails in at most 3 lines.",
  );
  assert.ok(change);
  assert.equal(subject.value, "Summarise the bank's emails in at most 3 lines.");
  const [listed] = await changes.list("atlas");
  assert.equal(listed?.summary, "Adjusted my instructions");
  assert.deepEqual(listed?.diff, [
    { op: "-", text: "Summarise emails with every detail." },
    { op: "+", text: "Summarise the bank's emails in at most 3 lines." },
  ]);
  assert.equal("before" in listed!, false, "the page gets a short diff, never the whole texts");
  const undone = await changes.undo("atlas", change.id, () => subject);
  assert.equal(undone.ok, true);
  assert.equal(subject.value, "Summarise emails with every detail.");
  assert.deepEqual(await changes.undo("atlas", change.id, () => subject), {
    ok: false,
    reason: "undone",
    change: (await changes.list("atlas"))[0],
  });
  // The record is the gateway's: only its owner can read it.
  const mode = (await stat(path.join(dir, "keys", "self-changes", "atlas.json"))).mode & 0o777;
  if (process.platform !== "win32") assert.equal(mode, 0o600);
});

test("Undo never writes over a later change, and says why", async (t) => {
  const dir = await temp(t);
  const changes = createSelfChanges({ dir });
  const subject = memory("one");
  const change = (await changes.apply(
    "atlas",
    { kind: "instructions", target: "", summary: "s", detail: "" },
    subject,
    "two",
  ))!;
  subject.value = "three"; // the person edited them afterwards
  const stale = await changes.undo("atlas", change.id, () => subject);
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.reason, "stale");
  assert.equal(subject.value, "three");
  subject.value = null; // and then the thing was deleted
  const gone = await changes.undo("atlas", change.id, () => subject);
  assert.equal(!gone.ok && gone.reason, "gone");
  assert.deepEqual(await changes.undo("atlas", "chg_0000000000000000", () => subject), {
    ok: false,
    reason: "unknown",
  });
});

test("writing what is already there records nothing", async (t) => {
  const changes = createSelfChanges({ dir: await temp(t) });
  const subject = memory("same");
  assert.equal(
    await changes.apply("atlas", { kind: "instructions", target: "", summary: "s", detail: "" }, subject, "same"),
    null,
  );
  assert.deepEqual(await changes.list("atlas"), []);
});

test("a skill is written in both skill folders, and Undo of a new one removes it", async (t) => {
  const root = await temp(t);
  const subject = skillSubject(root, "invoices");
  const changes = createSelfChanges({ dir: path.join(root, "ledger") });
  const change = (await changes.apply(
    "atlas",
    { kind: "skill", target: "invoices", summary: "Made the Invoices skill", detail: "" },
    subject,
    "---\nname: invoices\n---\nCheck the tax id.\n",
  ))!;
  for (const folder of [".claude/skills", ".agents/skills"])
    assert.match(await readFile(path.join(root, folder, "invoices", "SKILL.md"), "utf8"), /Check the tax id/);
  assert.equal(change.before, null);
  assert.equal((await changes.undo("atlas", change.id, () => subject)).ok, true);
  await assert.rejects(stat(path.join(root, ".agents/skills", "invoices")));
  assert.throws(() => skillSubject(root, "../escape"), /lower case/);
});

test("a setting changes one field of bot.json and leaves the rest", async (t) => {
  const root = await temp(t);
  await mkdir(path.join(root, ".bot"));
  await writeFile(path.join(root, ".bot", "bot.json"), JSON.stringify({ name: "Atlas", mainThreadId: "thr_1" }));
  const subject = settingSubject(root, "name");
  await subject.write("Atlas Two");
  assert.deepEqual(JSON.parse(await readFile(path.join(root, ".bot", "bot.json"), "utf8")), {
    name: "Atlas Two",
    mainThreadId: "thr_1",
  });
  assert.throws(() => settingSubject(root, "model"), /setting is one of/);
});

test("the tools check the bot's words and settings before anything is written", async (t) => {
  const root = await temp(t);
  await mkdir(path.join(root, ".bot"));
  await writeFile(path.join(root, ".bot", "bot.json"), JSON.stringify({ name: "Atlas", color: "teal" }));
  const tools = createSelfChangeTools({
    changes: createSelfChanges({ dir: path.join(root, "ledger") }),
    bot: async ({ slug }) => ({ slug, workspaceRoot: root }),
    subjectOf: (bot, change) => settingSubject(bot.workspaceRoot, change.target),
  });
  const context = { botFor: async () => ({ slug: "atlas" }), auth: { botSlug: "atlas", legacy: false } };
  const call = async (name: string, args: Record<string, unknown>) =>
    (await tools.call(name, { threadId: "thr_1", ...args }, context)) as {
      content: { text: string }[];
      isError?: boolean;
    };
  const noWords = await call("self_change_setting", { setting: "color", value: "blue", summary: "  " });
  assert.equal(noWords.isError, true);
  const model = await call("self_change_setting", { setting: "model", value: "sonnet", summary: "Switched model" });
  assert.equal(model.isError, true, "the model is the person's (#197)");
  const badColour = await call("self_change_setting", { setting: "color", value: "url(x)", summary: "Recoloured" });
  assert.equal(badColour.isError, true);
  const done = await call("self_change_setting", { setting: "color", value: "#3FA7D6", summary: "New colour" });
  assert.equal(done.isError, undefined);
  assert.match(done.content[0]!.text, /"changeId":"chg_[a-f0-9]{16}"/);
  assert.equal(JSON.parse(await readFile(path.join(root, ".bot", "bot.json"), "utf8")).color, "#3fa7d6");
  const ask = await call("app_connect", { app: "Gmail", why: "To read the bank's emails." });
  assert.match(ask.content[0]!.text, /Stop here/);
  assert.equal((await call("app_connect", { app: "", why: "x" })).isError, true);
});

test("a bot whose folder is on another machine is told to change the file there", async (t) => {
  const root = await temp(t);
  const tools = createSelfChangeTools({
    changes: createSelfChanges({ dir: path.join(root, "ledger") }),
    bot: async () => null,
    subjectOf: (bot, change) => settingSubject(bot.workspaceRoot, change.target),
  });
  const context = { botFor: async () => ({ slug: "atlas" }), auth: { botSlug: "atlas", legacy: false } };
  const result = (await tools.call(
    "self_change_setting",
    { threadId: "thr_1", setting: "name", value: "Ava", summary: "Renamed myself" },
    context,
  )) as { content: { text: string }[]; isError?: boolean };
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /\.bot\/bot\.json/, "it still has a way to rename itself");
});

test("a diff shows only what changed, and how much more there is", () => {
  const before = ["a", "b", "c"].join("\n");
  const after = ["a", "B", "c", "d"].join("\n");
  assert.deepEqual(shortDiff(before, after), {
    diff: [
      { op: "-", text: "b" },
      { op: "+", text: "B" },
      { op: "+", text: "d" },
    ],
    more: 0,
  });
  const many = shortDiff(null, Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n"), 8);
  assert.equal(many.diff.length, 8);
  assert.equal(many.more, 12);
});

test("the app a bot asks for is checked, and its answer finds its card", () => {
  assert.deepEqual(appConnectWords(" Gmail ", "To read\nemails."), { app: "Gmail", why: "To read emails." });
  assert.ok("error" in appConnectWords("x".repeat(41), ""));
  assert.equal(appConnectedCardId(appConnectedMessageId("item-1")), "item-1");
  assert.equal(appConnectedCardId("ui-answer:item-1"), null);
  assert.ok(sameApp("Google Calendar", "google-calendar"));
  assert.ok(sameApp("gmail", "Other", "gmail"));
  assert.ok(!sameApp("Gmail", "Google Drive"));
});
