// What the bot or the person writes in a memory file while Kinbot is writing it: never lost, at worst there twice (#413).
import assert from "node:assert/strict";
import {
  appendFileSync,
  closeSync,
  openSync,
  promises as fs,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MEMORY_SETTINGS } from "../shared/memory-review.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { readMemory, replaceMemory } from "./memory-write.mts";
import { readMemoryFiles, revisionOf, saveMemoryFile } from "./memory.mts";
import { testDir } from "./testdirs.mts";

const SETTINGS = { ...DEFAULT_MEMORY_SETTINGS };
const chat: Evidence = {
  readable: true,
  runId: "run-1",
  outside: [],
  origin: { kind: "chat", label: "Chat", threadId: "t", messageId: "m", quote: null, quoteAt: null },
};
const START = "# Atlas memory\n\n- Prefers Postgres\n";
const LINE = "- The rent is due on the 5th";

async function setup({ apart = false } = {}) {
  const root = testDir("kinbot-memory-write-");
  const botDir = path.join(root, "bots", "atlas");
  const file = path.join(botDir, "memory", "MEMORY.md");
  const sharedFile = path.join(root, "bots", ".botapp", "shared-memory.md");
  for (const at of [file, sharedFile]) mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(file, START);
  writeFileSync(sharedFile, "# Shared facts\n\n- The office closes at 6\n");
  const ledger = createMemoryLedger({ dir: path.join(root, "keys"), sharedFile, apart: () => apart });
  const bot = { slug: "atlas", botDir };
  await ledger.begin(bot);
  const read = (at = file) => readFileSync(at, "utf8");
  return { ledger, bot, botDir, file, sharedFile, read };
}
const times = (text: string, line: string) => text.split("\n").filter((one) => one === line).length;
const until = async (done: () => boolean, what: string) => {
  for (let tries = 0; !done(); tries += 1) {
    assert.ok(tries < 1000, what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
/** As the tools that write a file whole do: the new one takes the name of the old. */
const replaced = (file: string, text: string) => {
  writeFileSync(`${file}.new`, text);
  renameSync(`${file}.new`, file);
};

for (const apart of [false, true])
  for (const [how, write] of [
    ["added at the end", (file: string) => appendFileSync(file, `${LINE}\n`)],
    ["written whole", (file: string) => writeFileSync(file, `${readFileSync(file, "utf8")}${LINE}\n`)],
    ["put in its place", (file: string) => replaced(file, `${readFileSync(file, "utf8")}${LINE}\n`)],
  ] as const)
    test(`a line ${how} between the read and the write of a save stays, the memory in ${apart ? "two parts" : "one"}`, async () => {
      const t = await setup({ apart });
      const saved = await t.ledger.remember(
        t.bot,
        { text: "Deploys after 6 PM" },
        { settings: SETTINGS, common: apart, evidence: async () => (write(t.file), chat) },
      );
      assert.equal(saved.result, "saved");
      assert.equal(times(t.read(), LINE), 1);
      assert.equal(times(t.read(), "- Deploys after 6 PM"), 1);
      assert.equal(times(t.read(), "- Prefers Postgres"), 1);
      // Nobody judged it yet, and the next tick does.
      assert.equal((await t.ledger.snapshot(t.bot)).entries.length, 2);
      await t.ledger.reconcile(t.bot, SETTINGS, async () => chat);
      assert.ok((await t.ledger.snapshot(t.bot)).entries.some((entry) => `- ${entry.text}` === LINE));
    });

test("a line written as the owner's lines leave the common part stays, and nothing of theirs does", async () => {
  const t = await setup({ apart: true });
  writeFileSync(t.file, `${START}\n## The owner's house\n`);
  let taken = "";
  await t.ledger.takeBlocks(t.bot, async (text) => {
    taken = text;
    appendFileSync(t.file, `${LINE}\n`);
  });
  assert.match(taken, /owner's house/);
  assert.equal(times(t.read(), LINE), 1);
  for (const name of readdirSync(path.dirname(t.file), { withFileTypes: true }))
    if (name.isFile()) assert.doesNotMatch(t.read(path.join(path.dirname(t.file), name.name)), /owner's house/);
});

test("one who had the file open before the write, and wrote after it, loses nothing: the bot's file and the shared one", async () => {
  const t = await setup();
  for (const [file, everyBot] of [
    [t.file, false],
    [t.sharedFile, true],
  ] as const) {
    const open = openSync(file, "a");
    const text = `Said for ${everyBot ? "all" : "one"}`;
    const late = () => {
      writeSync(open, `${LINE}\n`);
      closeSync(open);
    };
    // Windows replaces no file that somebody has open: there the save tries again until they are done, and finds their line.
    if (process.platform === "win32") setTimeout(late, 100);
    await t.ledger.remember(t.bot, { text, everyBot }, { settings: SETTINGS, evidence: async () => chat });
    if (process.platform !== "win32") late();
    await until(() => times(t.read(file), LINE) > 0, `the late line is in ${path.basename(file)}`);
    assert.equal(times(t.read(file), LINE), 1);
    assert.equal(times(t.read(file), `- ${text}`), 1);
    await until(() => !readdirSync(path.dirname(file)).some((name) => name.endsWith(".tmp")), "nothing is left beside");
  }
});

test("the person's save keeps a line the bot wrote meanwhile: not as theirs, and their next save hears of it", async () => {
  const t = await setup();
  const input = { botDir: t.botDir, sharedFile: t.sharedFile, scope: "bot" as const };
  const mine = `${START}- Mine\n`;
  const saved = await saveMemoryFile({
    ...input,
    text: mine,
    expectedRevision: revisionOf(START),
    adopt: async (written) => {
      appendFileSync(t.file, `${LINE}\n`);
      await t.ledger.adoptLocked(t.bot, SETTINGS, written);
    },
  });
  assert.ok(saved.ok);
  assert.equal(times(t.read(), LINE), 1);
  const { entries } = await t.ledger.snapshot(t.bot);
  assert.deepEqual(
    entries.filter((entry) => entry.author === "owner").map((entry) => entry.text),
    ["Mine"],
  );
  const next = await saveMemoryFile({ ...input, text: `${mine}- More\n`, expectedRevision: saved.revision });
  assert.ok(!next.ok && next.code === "conflict" && next.text.includes(LINE));
  const { bot } = await readMemoryFiles(input);
  const last = await saveMemoryFile({ ...input, text: `${bot.text}- More\n`, expectedRevision: bot.revision });
  assert.ok(last.ok);
  assert.equal(last.revision, revisionOf(t.read()));
});

test("what was changed in the file is joined, and what the gateway took out stays out", async () => {
  const t = await setup();
  replaced(t.file, "# Atlas memory\n\n- Prefers SQLite\n```\n- in a fence\n```\n");
  const now = await replaceMemory({ file: t.file, root: t.botDir }, START, "# Atlas memory\n\n");
  assert.equal(now, "# Atlas memory\n\n- Prefers SQLite\n```\n- in a fence\n```\n");
  assert.equal(t.read(), now);
});

test("a gateway that stopped right after a write: the next one joins what the replaced file got", async () => {
  const t = await setup();
  const target = { file: t.file, root: t.botDir };
  await replaceMemory(target, START, "# Atlas memory\n\n");
  const dir = path.dirname(t.file);
  const [aside] = readdirSync(dir).filter((name) => name.endsWith(".was.tmp"));
  assert.ok(aside);
  // The same names, as another process left them: one as it was read, and one somebody wrote in.
  const as = (last: string) => path.join(dir, aside.replace(/[0-9a-f]{12}(?=\.was)/u, last));
  writeFileSync(as("000000000001"), START);
  writeFileSync(as("000000000002"), `${START}${LINE}\n`);
  assert.equal(await readMemory(target), "# Atlas memory\n\n", "young ones may be another process's");
  const { ctimeMs } = await fs.stat(as("000000000002"));
  const clock = Date.now;
  Date.now = () => ctimeMs + 60_000;
  try {
    const text = await readMemory(target);
    assert.equal(times(text, LINE), 1);
  } finally {
    Date.now = clock;
  }
  assert.deepEqual(
    readdirSync(dir).filter((name) => /00000000000\d\.was/u.test(name)),
    [],
  );
});
