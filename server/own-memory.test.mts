// A bot's memory in two parts (`own-memory.mts`): what goes to each side, what survives a stop at every step, and who is given what.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { MemoryEntry, MemorySource } from "../shared/memory-review.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createOwnMemory, type OwnMemory } from "./own-memory.mts";
import { addText } from "./own-memory-files.mts";
import { ownRoutineNotes } from "./own-memory-tools.mts";
import { saveRoutineProgress } from "./routine-progress.mts";
import { testDir } from "./testdirs.mts";

const AUTO = { mode: "auto", showInChat: true } as const;
const KEY = "a".repeat(64);
/** The rooms people read here, and the conversations that are the owner's. */
const PEOPLES = new Set(["t-room"]);
const said = (threadId: string | null): (() => Promise<Evidence>) => {
  const origin = threadId ? { kind: "chat" as const, label: threadId, threadId } : null;
  return async () => ({ readable: origin !== null, origin, outside: [], runId: null });
};

const place = async (id: string) => (id === "t-room" ? "common" : id === "t-owner" ? "mine" : null);

function setup() {
  const root = testDir("own-memory-");
  const botDir = path.join(root, "bots", "atlas");
  const keys = path.join(root, "keys");
  mkdirSync(path.join(botDir, "memory", "notes"), { recursive: true });
  mkdirSync(keys);
  const memory = path.join(botDir, "memory");
  writeFileSync(path.join(memory, "MEMORY.md"), "# Atlas memory\n\n- From before anybody asked where from\n");
  writeFileSync(path.join(memory, "log.md"), "# Work log\n\n- 12 Dec: signed the Horizonte contract\n");
  writeFileSync(path.join(memory, "notes", "house.md"), "# House\n\n- The rent is due on the 5th\n");
  writeFileSync(path.join(memory, "tombstones.json"), JSON.stringify(["- An old thing taken out"]));
  mkdirSync(path.join(memory, "people"));
  writeFileSync(path.join(memory, "people", "ana.txt"), "Ana's salary is 9000\n");
  const bot = { slug: "atlas", botDir };
  const common = createMemoryLedger({ dir: path.join(keys, "memory-ledger") });
  const rewritten: string[] = [];
  const apartFile = path.join(root, "bin", "apart");
  /** Throws at the nth write to the keys' folder, as a stop there would. */
  let writesLeft = Number.POSITIVE_INFINITY;
  const beforeWrite = () => {
    if (writesLeft-- <= 0) throw new Error("stopped here");
  };
  const open = (): OwnMemory => {
    const own: OwnMemory = createOwnMemory({
      dir: path.join(keys, "bot-memory"),
      apartFile,
      beforeWrite,
      common: createMemoryLedger({ dir: path.join(keys, "memory-ledger"), beforeWrite }),
      mine: createMemoryLedger({ dir: path.join(keys, "bot-memory-ledger"), beforeWrite }),
      botOf: async (slug) => (slug === "atlas" ? { ...bot, name: "Atlas", folder: botDir } : null),
      isOwners: async (_slug, id) => id === "t-owner",
      fromPeople: async (_slug, id) => PEOPLES.has(id),
      rewrite: async (slug) => {
        rewritten.push(own.phase(slug) ?? "one");
      },
      talks: async () => ({ people: ["t-room"], owners: ["t-owner"] }),
      routines: ownRoutineNotes(async () => ["scheduled-task:room"]),
    });
    return own;
  };
  const common2 = common;
  const remember = (text: string, threadId: string | null) =>
    common2.remember(bot, { text }, { settings: AUTO, evidence: said(threadId) });
  const everything = () => {
    const read = (dir: string): string =>
      readdirSync(dir, { withFileTypes: true })
        .map((entry) => {
          const at = path.join(dir, entry.name);
          return entry.isDirectory() ? read(at) : readFileSync(at, "utf8");
        })
        .join("\n");
    return read(botDir);
  };
  return {
    root,
    bot,
    botDir,
    keys,
    memory,
    common,
    open,
    remember,
    rewritten,
    apartFile,
    everything,
    stopAfter: (writes: number) => (writesLeft = writes),
  };
}
const texts = (entries: readonly MemoryEntry[], status = "active") =>
  entries.filter((entry) => entry.status === status).map((entry) => entry.text);

async function filled() {
  const s = setup();
  await s.common.review(s.bot, AUTO, said(null)); // what was there before is taken in
  await s.remember("The accountant is Paulo", "t-owner");
  await s.remember("Invoices go to Ana by the 5th", "t-room");
  await s.remember("Nobody knows where this came from", null); // it waits
  await s.common.add(s.bot, { text: "The company closes on 24 December" });
  await s.remember("Something the owner forgot", "t-owner");
  const gone = (await s.common.snapshot(s.bot)).entries.find((entry) => entry.text === "Something the owner forgot")!;
  await s.common.forget(s.bot, gone.id);
  await saveRoutineProgress({
    botDir: s.botDir,
    routineId: "scheduled-task:own",
    content: "Paid the rent up to March",
  });
  await saveRoutineProgress({ botDir: s.botDir, routineId: "scheduled-task:room", content: "Posted up to #60" });
  return s;
}
const SECRET =
  /Horizonte|rent is due|taken out|salary|Paulo|24 December|before anybody|where this came|owner forgot|Paid the rent/u;

test("only what people already heard stays common; the rest, and all with no known origin, is the owner's", async () => {
  const s = await filled();
  const own = s.open();
  assert.equal(own.apart("atlas"), false);
  await own.separate("atlas", ["Ana Beatriz"]);

  assert.deepEqual(s.rewritten, ["separating", "separate"], "first nothing of it is in AGENTS.md, then what is common");
  assert.equal(
    readFileSync(path.join(s.memory, "MEMORY.md"), "utf8").trim(),
    "# Atlas memory\n\n- Invoices go to Ana by the 5th",
  );
  assert.doesNotMatch(s.everything(), SECRET, "nothing of the owner's is left anywhere in the bot's folder");
  assert.match(s.everything(), /Posted up to #60/, "a routine that posts in a room keeps its note");
  const common = await s.common.snapshot(s.bot);
  assert.deepEqual(
    common.entries.map(({ text, common: yes }) => [text, yes]),
    [["Invoices go to Ana by the 5th", true]],
  );

  const mine = await own.mine.snapshot(own.ownBot("atlas"));
  assert.deepEqual(texts(mine.entries).toSorted(), [
    "From before anybody asked where from",
    "The accountant is Paulo",
    "The company closes on 24 December",
  ]);
  assert.deepEqual(texts(mine.entries, "pending"), ["Nobody knows where this came from"]);
  assert.match(await own.snapshot("atlas"), /The company closes on 24 December <!-- yours -->/);
  assert.match((await own.page("atlas", "own/log.md"))!.body, /Horizonte/);
  assert.match((await own.page("atlas", "own/notes/house.md"))!.body, /rent is due/);
  assert.match((await own.page("atlas", "own/people/ana.txt"))!.body, /salary/);
  assert.equal(await own.page("atlas", "own/../state.json"), null);
  assert.equal(await own.forgot("atlas", "something the owner FORGOT"), true);
  assert.equal(await own.forgot("atlas", "An old thing taken out"), true, "also from before there was a ledger");

  const state = own.state("atlas")!;
  assert.deepEqual(state.counts, { mine: 3, common: 1 });
  assert.deepEqual([state.renew, state.stale, state.who, state.card], [["t-room"], ["t-owner"], ["Ana Beatriz"], true]);
  const copy = path.join(own.ownDir("atlas"), state.copy!.name);
  assert.match(readFileSync(path.join(copy, "memory", "MEMORY.md"), "utf8"), /Paulo[\s\S]*24 December/);
  assert.match(readFileSync(path.join(copy, "ledger.json"), "utf8"), /owner forgot/);

  // Known again after a restart, and asked again it does nothing.
  const again = s.open();
  assert.equal(again.phase("atlas"), "separate");
  await again.separate("atlas", ["Somebody else"]);
  assert.deepEqual(again.state("atlas"), state);
});

test("words said once in a room and once to the owner alone are the owner's", async () => {
  const s = await filled();
  const { entries } = await s.common.snapshot(s.bot);
  const heard = entries.find((entry) => entry.text.startsWith("Invoices"))!;
  const twice: MemorySource = { kind: "chat", label: "x", threadId: "t-owner" };
  const file = path.join(s.keys, "memory-ledger", "atlas.json");
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  ledger.entries.push({ ...heard, id: "mem_other", status: "removed", source: twice });
  writeFileSync(file, JSON.stringify(ledger));
  const own = s.open();
  await own.separate("atlas", []);
  assert.deepEqual((await s.common.snapshot(s.bot)).entries, []);
});

test("stopped at any write, a split shows nothing and loses nothing, and goes on from there", async () => {
  for (let writes = 0; ; writes += 1) {
    const s = await filled();
    const own = s.open();
    s.stopAfter(writes);
    const stopped = await own.separate("atlas", ["Ana"]).then(
      () => false,
      () => true,
    );
    s.stopAfter(Number.POSITIVE_INFINITY);
    const next = s.open();
    const phase = next.phase("atlas");
    if (stopped) assert.ok(phase === null || phase === "separating", `after ${writes}: ${phase}`);
    if (phase === null) {
      // Nothing had begun: the memory is whole where it was.
      assert.match(s.everything(), /Paulo/);
      continue;
    }
    // The owner's bot went on writing meanwhile.
    writeFileSync(
      path.join(s.memory, "log.md"),
      `${readFileSync(path.join(s.memory, "log.md"), "utf8")}- 13 Dec: called Horizonte\n`,
    );
    await next.resume();
    await next.sweep("atlas", async () => null);
    assert.equal(next.phase("atlas"), "separate", `after ${writes}`);
    assert.doesNotMatch(s.everything(), SECRET, `after ${writes}`);
    const mine = await next.mine.snapshot(next.ownBot("atlas"));
    assert.equal(texts(mine.entries).length, 3, `after ${writes}: each line once`);
    assert.deepEqual(texts((await s.common.snapshot(s.bot)).entries), ["Invoices go to Ana by the 5th"]);
    const log = (await next.page("atlas", "own/log.md"))!.body;
    assert.equal(log.match(/signed the Horizonte/gu)?.length, 1, `after ${writes}`);
    assert.equal(log.match(/called Horizonte/gu)?.length, 1, `after ${writes}`);
    if (!stopped) break;
  }
});

test("put together again, everything is back where it was, whatever step it stopped at", async () => {
  for (let writes = 0; ; writes += 1) {
    const s = await filled();
    const own = s.open();
    await own.separate("atlas", []);
    s.stopAfter(writes);
    const stopped = await own.join("atlas").then(
      () => false,
      () => true,
    );
    s.stopAfter(Number.POSITIVE_INFINITY);
    const next = s.open();
    if (next.phase("atlas") === "separate") await next.join("atlas");
    else await next.resume();
    assert.equal(next.phase("atlas"), null, `after ${writes}`);
    const { entries } = await s.common.snapshot(s.bot);
    assert.deepEqual(texts(entries).toSorted(), [
      "From before anybody asked where from",
      "Invoices go to Ana by the 5th",
      "The accountant is Paulo",
      "The company closes on 24 December",
    ]);
    assert.deepEqual(texts(entries, "pending"), ["Nobody knows where this came from"]);
    assert.deepEqual(texts(entries, "forgotten"), ["Something the owner forgot"]);
    const file = readFileSync(path.join(s.memory, "MEMORY.md"), "utf8");
    for (const text of texts(entries)) assert.equal(file.split(text).length, 2, `after ${writes}: "${text}" once`);
    assert.match(file, /24 December <!-- yours -->/);
    assert.equal(readFileSync(path.join(s.memory, "log.md"), "utf8").match(/Horizonte/gu)?.length, 1);
    assert.match(readFileSync(path.join(s.memory, "notes", "house.md"), "utf8"), /rent is due/);
    assert.match(readFileSync(path.join(s.memory, "people", "ana.txt"), "utf8"), /salary/);
    assert.match(s.everything(), /Paid the rent up to March/);
    assert.ok(!existsSync(next.ownDir("atlas")));
    if (!stopped) break;
  }
});

test("a line changes sides once, and stopped in between it is never on neither", async () => {
  for (const to of ["common", "mine"] as const)
    for (let writes = 0; ; writes += 1) {
      const s = await filled();
      const own = s.open();
      await own.separate("atlas", []);
      const from = to === "common" ? await own.mine.snapshot(own.ownBot("atlas")) : await s.common.snapshot(s.bot);
      const line = from.entries.find((entry) => entry.status === "active")!;
      s.stopAfter(writes);
      const ids = new Set([line.id]);
      const stopped = await (to === "common" ? own.makeCommon : own.makeMine)("atlas", ids).then(
        () => false,
        () => true,
      );
      s.stopAfter(Number.POSITIVE_INFINITY);
      const next = s.open();
      const on = await next.sides("atlas", [line.id]);
      assert.ok(on.has(line.id), `${to}, after ${writes}`);
      if (stopped) await (to === "common" ? next.makeCommon : next.makeMine)("atlas", ids);
      assert.deepEqual([...(await next.sides("atlas", [line.id]))], [[line.id, to]]);
      const file = readFileSync(path.join(s.memory, "MEMORY.md"), "utf8");
      assert.equal(file.includes(line.text), to === "common");
      assert.equal((await next.snapshot("atlas")).includes(line.text), to === "mine");
      if (!stopped) break;
    }
});

test("what the bot writes in its folder in the owner's conversations leaves it; what it tidied stays", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const file = path.join(s.memory, "MEMORY.md");
  const line = (text: string) => writeFileSync(file, `${readFileSync(file, "utf8")}- ${text}\n`);
  line("The trip is a surprise");
  await s.common.reconcile(s.bot, AUTO, said("t-owner"));
  line("Reports go out as PDF");
  await s.common.reconcile(s.bot, AUTO, said("t-room"));
  writeFileSync(path.join(s.memory, "log.md"), "# Work log\n\n- booked the surprise trip\n");
  writeFileSync(
    path.join(s.memory, "notes", "mixed.md"),
    "# Mixed\n\n- Invoices go to Ana by the 5th\n- The surprise is Floripa\n",
  );
  await own.sweep("atlas", place);
  assert.doesNotMatch(s.everything(), /surprise/u);
  assert.match(s.everything(), /Reports go out as PDF/);
  assert.equal(readFileSync(path.join(s.memory, "notes", "mixed.md"), "utf8"), "- Invoices go to Ana by the 5th\n");
  assert.match(await own.snapshot("atlas"), /The trip is a surprise/);
  assert.match(
    (await own.page("atlas", "own/log.md"))!.body,
    /Horizonte[\s\S]*booked the surprise/,
    "after what was there",
  );
  assert.match((await own.page("atlas", "own/notes/mixed.md"))!.body, /surprise is Floripa/);
  const before = s.everything();
  await own.sweep("atlas", place);
  assert.equal(s.everything(), before);
});

test("a link the bot put in its memory takes nothing in or out", async () => {
  const s = await filled();
  writeFileSync(path.join(s.root, "outside.md"), "- outside\n");
  symlinkSync(path.join(s.root, "outside.md"), path.join(s.memory, "notes", "link.md"));
  const own = s.open();
  await own.separate("atlas", []);
  assert.equal(readFileSync(path.join(s.root, "outside.md"), "utf8"), "- outside\n");
  assert.equal(await own.page("atlas", "own/notes/link.md"), null);
});

test("the owner's part is given for the key of a conversation that is the owner's now, and for nothing else", async () => {
  const s = await filled();
  const own = s.open();
  await own.open(KEY, "atlas", "t-owner");
  await own.separate("atlas", []);
  assert.equal(await own.atStart("atlas", KEY, "t-owner"), null, "a key from before there were two parts");
  assert.equal(own.missed("t-owner"), true, "and the owner is told");
  await own.open(KEY, "atlas", "t-owner");
  const text = (await own.atStart("atlas", KEY, "t-owner"))!;
  assert.match(text, /^<own-memory>[\s\S]*The accountant is Paulo[\s\S]*<\/own-memory>/);
  assert.doesNotMatch(text, /Nobody knows/, "what waits for a yes isn't told");
  assert.equal(own.missed("t-owner"), false);
  for (const [slug, key] of [
    ["atlas", "b".repeat(64)],
    ["atlas", ""],
    ["other", KEY],
  ])
    assert.equal(await own.atStart(slug!, key!, "t-owner"), null);
  await own.open("c".repeat(64), "atlas", "t-room");
  assert.equal(await own.conversation("atlas", "c".repeat(64)), null, "its conversation is a room's now");
  assert.equal(await s.open().conversation("atlas", KEY), "t-owner", "kept over a restart");
  assert.doesNotMatch(readFileSync(path.join(s.keys, "bot-memory", "conversations.json"), "utf8"), new RegExp(KEY));
});

test("a state that can't be read gives nobody anything, and is never taken for one memory", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  await own.open(KEY, "atlas", "t-owner");
  writeFileSync(path.join(own.ownDir("atlas"), "state.json"), "{");
  const next = s.open();
  assert.equal(next.phase("atlas"), "unreadable");
  assert.equal(await next.atStart("atlas", KEY, "t-owner"), null);
  await assert.rejects(next.separate("atlas", []));
  await assert.rejects(next.settled("atlas"));
});

test("a bot that is gone leaves nothing to one made later with its name", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  await own.forget("atlas");
  assert.equal(own.apart("atlas"), false);
  assert.equal(s.open().apart("atlas"), false);
  assert.deepEqual((await own.mine.snapshot(own.ownBot("atlas"))).entries, []);
});

test("the wrapper's list says which bots' AGENTS.md is for everybody", async () => {
  const s = setup();
  const own = s.open();
  await own.fileIsCommon(s.botDir, false);
  assert.ok(!existsSync(s.apartFile), "a bot only the owner uses leaves nothing");
  await own.fileIsCommon(s.botDir, true);
  assert.equal(readFileSync(s.apartFile, "utf8"), `${s.botDir}\n`);
  await own.fileIsCommon(s.botDir, false);
  assert.equal(readFileSync(s.apartFile, "utf8"), "");
});

test("putting two texts together again changes nothing", () => {
  assert.equal(addText("", "a\n"), "a\n");
  assert.equal(addText("a\n", "a\nb\n"), "a\nb\n");
  const both = addText("# Work log\n\n- a\n", "# Work log\n\n- b\n");
  assert.equal(both, "# Work log\n\n- a\n\n- b\n");
  assert.equal(addText(both, "# Work log\n\n- b\n"), both);
});
