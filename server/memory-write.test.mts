// What the bot or the person writes in a memory file while Kinbot is writing it: never lost, at worst there twice (#413).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  promises as fs,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MEMORY_SETTINGS } from "../shared/memory-review.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { readMemory, replaceMemory, settleMemory } from "./memory-write.mts";
import { readMemoryFiles, revisionOf, saveMemoryFile } from "./memory.mts";
import { notOnWindows } from "./test-platform.mts";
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

const START_LESS = "# Atlas memory\n\n";
/** What the write just made left beside the file, as a process that is gone would have: the same, under its number. */
const leftBy = (file: string, pid = 999_999_999) => {
  const dir = path.dirname(file);
  const names = readdirSync(dir).filter((name) => name.includes(`.${process.pid}.`));
  assert.deepEqual(names.map((name) => /(\w+)\.tmp$/u.exec(name)![1]).toSorted(), ["known", "was"]);
  for (const name of names)
    writeFileSync(path.join(dir, name.replace(`.${process.pid}.`, `.${pid}.`)), readFileSync(path.join(dir, name)));
  return path.join(dir, names.find((name) => name.endsWith(".was.tmp"))!.replace(`.${process.pid}.`, `.${pid}.`));
};
const beside = (file: string) => readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp"));

test("a gateway that stopped right after a write: the next one joins what came late, and nothing that was taken out", async () => {
  const t = await setup();
  const target = { file: t.file, root: t.botDir };
  await replaceMemory(target, START, START_LESS);
  const aside = leftBy(t.file);
  assert.equal(await readMemory(target), START_LESS, "Prefers Postgres was taken out");
  assert.ok(!existsSync(aside));
  await settleMemory();
  assert.deepEqual(beside(t.file), []);

  await replaceMemory(target, START_LESS, `${START_LESS}- New\n`);
  appendFileSync(leftBy(t.file), `${LINE}\n`);
  const text = await readMemory(target);
  assert.deepEqual([times(text, LINE), times(text, "- New"), times(text, "- Prefers Postgres")], [1, 1, 0]);
  await settleMemory();
  assert.deepEqual(beside(t.file), []);
});

test("one of a process that still runs is let be, and one whose list is gone brings nothing back", async () => {
  const t = await setup();
  const target = { file: t.file, root: t.botDir };
  await replaceMemory(target, START, START_LESS);
  const running = leftBy(t.file, process.ppid);
  appendFileSync(running, `${LINE}\n`);
  assert.equal(await readMemory(target), START_LESS);
  assert.ok(existsSync(running));
  const unlisted = leftBy(t.file);
  rmSync(unlisted.replace(".was.", ".known."));
  assert.equal(await readMemory(target), START_LESS);
  assert.ok(!existsSync(unlisted));
});

test(
  "a gateway that stops joins what is still to be looked at first",
  notOnWindows("no file somebody has open is replaced"),
  async () => {
    const t = await setup();
    const open = openSync(t.file, "a");
    await replaceMemory({ file: t.file, root: t.botDir }, START, START_LESS);
    writeSync(open, `${LINE}\n`);
    closeSync(open);
    await settleMemory();
    assert.equal(t.read(), `${START_LESS}${LINE}\n`);
    assert.deepEqual(beside(t.file), []);
  },
);

test("what the last gateway left of the shared file is joined at the start, as nobody's yet", async () => {
  const t = await setup();
  const text = t.read(t.sharedFile);
  await replaceMemory({ file: t.sharedFile }, text, text.replace("6", "7"));
  appendFileSync(leftBy(t.sharedFile), `${LINE}\n`);
  await settleMemory();
  const judge = await createMemoryLedger({ dir: path.join(t.botDir, "..", "keys"), sharedFile: t.sharedFile });
  await judge.judgeShared();
  assert.equal(times(t.read(t.sharedFile), LINE), 1);
  assert.equal(times(t.read(t.sharedFile), "- The office closes at 6"), 0);
});

const CODE = "```\ndeploy --now\n```\n";
for (const [how, soon] of [
  ["the gateway stops", false],
  ["the memory is split", true],
] as const)
  test(
    `a code block written late in a file with an open one is joined once, as ${how}`,
    { ...notOnWindows("no file somebody has open is replaced"), timeout: 10_000 },
    async () => {
      const t = await setup();
      const fence = `${START}\n\`\`\`\n- never closed\n`;
      writeFileSync(t.file, fence);
      const open = openSync(t.file, "a");
      const saving = replaceMemory({ file: t.file, root: t.botDir }, fence, `${fence}- New\n`, { soon });
      await until(() => t.read().includes("- New"), "the swap");
      writeSync(open, CODE);
      closeSync(open);
      await saving;
      await settleMemory();
      assert.equal(times(t.read(), "deploy --now"), 1);
      assert.deepEqual(beside(t.file), []);
      for (let reads = 0; reads < 3; reads += 1) await readMemory({ file: t.file, root: t.botDir });
      assert.equal(times(t.read(), "deploy --now"), 1);
    },
  );

test("a leftover that can't be removed is joined once all the same", async () => {
  const t = await setup();
  const target = { file: t.file, root: t.botDir };
  const fence = `${START}\n\`\`\`\n- never closed\n`;
  writeFileSync(t.file, fence);
  await replaceMemory(target, fence, `${fence}- New\n`);
  appendFileSync(leftBy(t.file), CODE);
  await settleMemory();
  const real = fs.rm;
  fs.rm = async (file, options) => {
    if (!String(file).includes(".999999999.")) await real(file, options);
  };
  try {
    for (let reads = 0; reads < 4; reads += 1) await readMemory(target);
  } finally {
    fs.rm = real;
  }
  assert.equal(times(t.read(), "deploy --now"), 1);
});

test("a list that was cut, emptied or damaged brings nothing back", async () => {
  for (const damage of [
    (text: string) => text.slice(0, -2),
    () => "",
    (text: string) => "\0".repeat(text.length),
    (text: string) => text.split("\n")[0]!,
  ]) {
    const t = await setup();
    const target = { file: t.file, root: t.botDir };
    await replaceMemory(target, START, START_LESS);
    const list = leftBy(t.file).replace(".was.", ".known.");
    writeFileSync(list, damage(readFileSync(list, "utf8")));
    assert.equal(await readMemory(target), START_LESS);
  }
});

test("with the disk full and something left aside the memory is still read, and it is joined once there is room", async () => {
  const t = await setup();
  const target = { file: t.file, root: t.botDir };
  await replaceMemory(target, START, START_LESS);
  appendFileSync(leftBy(t.file), `${LINE}\n`);
  await settleMemory();
  const release = fullDisk(() => true);
  try {
    assert.equal(await readMemory(target), START_LESS);
    assert.equal((await t.ledger.reconcile(t.bot, SETTINGS, async () => chat)).restored, 0);
  } finally {
    release();
  }
  assert.equal(times(await readMemory(target), LINE), 1);
});

test("a folder or a pipe a bot puts at such a name holds nothing up", { timeout: 10_000 }, async () => {
  const t = await setup();
  const name = (kind: string, n: number) =>
    path.join(path.dirname(t.file), `.MEMORY.md.999999999.00000000-0000-0000-0000-00000000000${n}.${kind}.tmp`);
  mkdirSync(name("was", 1));
  mkdirSync(name("known", 2));
  writeFileSync(name("was", 2), LINE);
  writeFileSync(name("was", 4), LINE);
  if (process.platform !== "win32") execFileSync("mkfifo", [name("was", 3), name("known", 4)]);
  assert.equal(await readMemory({ file: t.file, root: t.botDir }), START);
});

/** The nth writes of the file `fails` says fail, until it is called. */
function fullDisk(fails: (write: number) => boolean) {
  const real = fs.writeFile;
  let writes = 0;
  fs.writeFile = (async (file: string, ...rest: [never]) => {
    if (/^\.MEMORY\.md\.[0-9a-f-]{36}\.tmp$/u.test(path.basename(file)) && fails(++writes))
      throw new Error("the disk is full");
    return real(file, ...rest);
  }) as typeof real;
  return () => void (fs.writeFile = real);
}

for (const [how, fails] of [
  ["for a moment", (write: number) => write === 2],
  ["for good", (write: number) => write >= 2],
] as const)
  test(`the disk full ${how} as the bot's line is being joined: nothing of it goes, nor of what was to wait`, async () => {
    const t = await setup();
    appendFileSync(t.file, "- Read on a page\n");
    const page = { outside: "web" as const, label: "x.test", url: "https://x.test", fileName: null };
    const web: Evidence = { ...chat, outside: [page] };
    let release: (() => void) | undefined;
    const evidence = async () => {
      appendFileSync(t.file, `${LINE}\n`);
      release = fullDisk(fails);
      return web;
    };
    try {
      await assert.rejects(t.ledger.reconcile(t.bot, SETTINGS, evidence), /the disk is full/);
    } finally {
      release?.();
    }
    await settleMemory();
    await t.ledger.reconcile(t.bot, SETTINGS, async () => web);
    const { entries } = await t.ledger.snapshot(t.bot);
    const waiting = entries.filter((entry) => entry.status === "pending").map((entry) => `- ${entry.text}`);
    assert.deepEqual(waiting.toSorted(), ["- Read on a page", LINE]);
  });

test("the date given goes with the swap, and not on a file something was joined to", async () => {
  const t = await setup();
  const mtime = new Date(Date.UTC(2026, 10, 1));
  const target = { file: t.file, root: t.botDir };
  await replaceMemory(target, START, START_LESS, { mtime });
  assert.equal(statSync(t.file).mtimeMs, mtime.getTime());
  await replaceMemory(target, START_LESS, `${START_LESS}- New\n`, { mtime });
  assert.equal(statSync(t.file).mtimeMs, mtime.getTime());
  appendFileSync(t.file, `${LINE}\n`);
  await replaceMemory(target, `${START_LESS}- New\n`, START, { mtime });
  assert.ok(statSync(t.file).mtimeMs > mtime.getTime());
});
