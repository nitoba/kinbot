// A bot's memory in two parts (`own-memory.mts`): what goes to each side, what survives a stop at every step, and who is given what.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { MemoryEntry, MemorySource } from "../shared/memory-review.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createOwnMemory, type Heard, type OwnMemory } from "./own-memory.mts";
import { addText } from "./own-memory-files.mts";
import { ownRoutineNotes } from "./own-memory-tools.mts";
import { createRoutineProgressTools } from "./routine-progress-mcp.mts";
import { routineProgressFile, saveRoutineProgress } from "./routine-progress.mts";
import { testDir } from "./testdirs.mts";
import { isSaving, savedIn } from "./memory-evidence.mts";
import { createWholeThreads } from "./whole-thread.mts";

const AUTO = { mode: "auto", showInChat: true } as const;
const KEY = "a".repeat(64);
/** The rooms people read here, and the conversations that are the owner's. */
const PEOPLES = new Set(["t-room"]);
const said = (threadId: string | null): (() => Promise<Evidence>) => {
  const origin = threadId ? { kind: "chat" as const, label: threadId, threadId } : null;
  return async () => ({ readable: origin !== null, origin, outside: [], runId: null });
};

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
  const record = {
    away: false,
    /** The one conversation T3 doesn't tell about. */
    mute: null as string | null,
    /** Instead of all of this, for a test with its own T3. */
    tell: null as ((id: string) => Promise<Heard | null>) | null,
    /** How often it was asked, and how far the clock is ahead. */
    asked: 0,
    later: 0,
    lines: new Set<string>(),
    notes: [{ routineId: "scheduled-task:room", content: "Posted up to #60" }],
  };
  let current: OwnMemory | null = null;
  const apart = (slug: string) => current?.apart(slug) === true;
  const common = createMemoryLedger({ dir: path.join(keys, "memory-ledger"), apart });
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
      common: createMemoryLedger({ dir: path.join(keys, "memory-ledger"), beforeWrite, apart }),
      mine: createMemoryLedger({ dir: path.join(keys, "bot-memory-ledger"), beforeWrite }),
      botOf: async (slug) => (slug === "atlas" ? { ...bot, name: "Atlas", folder: botDir } : null),
      isOwners: async (_slug, id) => id === "t-owner",
      isCommon: async (_slug, id) => id === "t-tidy",
      heard: async (_slug, id) => {
        record.asked += 1;
        if (record.tell) return record.tell(id);
        if (record.away || record.mute === id) throw new Error("T3 is away");
        return PEOPLES.has(id) ? record : null;
      },
      answers: async () => !record.away,
      now: () => new Date(Date.now() + record.later),
      routinesOf: async () => [
        { id: "scheduled-task:room", threadId: "t-room" },
        { id: "scheduled-task:own", threadId: "t-owner" },
      ],
      rewrite: async (slug) => {
        rewritten.push(own.phase(slug) ?? "one");
      },
      talks: async () => ({ people: ["t-room"], owners: ["t-owner"] }),
      routines: ownRoutineNotes,
    });
    return (current = own);
  };
  const common2 = common;
  /** Saved with the bot's own tool, as T3 has it on record. */
  const remember = (text: string, threadId: string | null) => {
    if (threadId && PEOPLES.has(threadId)) record.lines.add(text);
    return common2.remember(bot, { text }, { settings: AUTO, evidence: said(threadId) });
  };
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
    record,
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
    await next.sweep("atlas");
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
  // Kinbot can only guess who wrote a line of the file: a room that was at work then makes it nobody else's to hear.
  line("The divorce lawyer is Dr. Reis");
  writeFileSync(file, `${readFileSync(file, "utf8")}## The divorce\n\n\`\`\`\nthe divorce is in March\n\`\`\`\n`);
  await s.common.reconcile(s.bot, AUTO, said("t-room"));
  const judge = (await s.common.judge(s.bot))!;
  assert.doesNotMatch(judge.main(readFileSync(file, "utf8")), /surprise|divorce/u, "not even before it is moved");
  assert.match(judge.main(readFileSync(file, "utf8")), /^# Atlas memory[\s\S]*Invoices go to Ana/);
  writeFileSync(path.join(s.memory, "log.md"), "# Work log\n\n- booked the surprise trip\n");
  writeFileSync(
    path.join(s.memory, "notes", "mixed.md"),
    "# Mixed\n\n- Invoices go to Ana by the 5th\n- The surprise is Floripa\n",
  );
  await own.sweep("atlas");
  assert.doesNotMatch(s.everything(), /surprise|divorce|lawyer/u);
  assert.match(s.everything(), /Invoices go to Ana by the 5th/);
  assert.equal(readFileSync(path.join(s.memory, "notes", "mixed.md"), "utf8"), "- Invoices go to Ana by the 5th\n");
  assert.match(await own.snapshot("atlas"), /The trip is a surprise[\s\S]*The divorce lawyer/);
  assert.match((await own.page("atlas", "own/main.md"))!.body, /## The divorce\n+```\nthe divorce is in March/);
  assert.match(
    (await own.page("atlas", "own/log.md"))!.body,
    /Horizonte[\s\S]*booked the surprise/,
    "after what was there",
  );
  assert.match((await own.page("atlas", "own/notes/mixed.md"))!.body, /surprise is Floripa/);
  const before = s.everything();
  await own.sweep("atlas");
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
  assert.equal(
    await own.atStart("atlas", KEY, "t-tidy"),
    "",
    "where only what is common is heard, nothing to say or wait for",
  );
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
  await assert.rejects(next.settled("atlas"));

  // One that only can't be read now is as it was once it can.
  const file = path.join(own.ownDir("atlas"), "state.json");
  rmSync(file);
  mkdirSync(file);
  await assert.rejects(next.separate("atlas", []));
  assert.equal(next.phase("atlas"), "unreadable");
});

test("a damaged state is made again from what is on each side, whatever step it was at", async () => {
  for (let writes = 3; ; writes += 1) {
    const s = await filled();
    const own = s.open();
    s.stopAfter(writes);
    const stopped = await own.separate("atlas", ["Ana"]).then(
      () => false,
      () => true,
    );
    s.stopAfter(Number.POSITIVE_INFINITY);
    if (!stopped) await own.mine.add(own.ownBot("atlas"), { text: "Said after the split" });
    const file = path.join(own.ownDir("atlas"), "state.json");
    writeFileSync(file, "{");
    const next = s.open();
    await next.separate("atlas", []);
    assert.equal(next.phase("atlas"), "separate", `after ${writes}`);
    assert.doesNotMatch(s.everything(), SECRET, `after ${writes}`);
    const mine = texts((await next.mine.snapshot(next.ownBot("atlas"))).entries);
    for (const text of ["From before anybody asked where from", "The accountant is Paulo"])
      assert.equal(mine.filter((one) => one === text).length, 1, `after ${writes}: ${text}`);
    assert.equal(mine.includes("Said after the split"), !stopped, "nothing newer is lost to the copy");
    assert.ok(readdirSync(path.dirname(file)).some((name) => name.startsWith("state.json.broken-")));
    assert.deepEqual(next.state("atlas")!.renew, ["t-room"]);
    assert.equal(s.open().phase("atlas"), "separate", "also after a restart");
    if (!stopped) break;
  }
});

test("what the owner took out doesn't come back by the file", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const file = path.join(s.memory, "MEMORY.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}- Something the owner FORGOT\n- Something new\n`);
  await s.common.reconcile(s.bot, AUTO, said("t-owner"));
  await own.sweep("atlas");
  const { entries } = await own.mine.snapshot(own.ownBot("atlas"));
  assert.ok(texts(entries).includes("Something new"));
  assert.deepEqual(
    texts(entries).filter((text) => /forgot/iu.test(text)),
    [],
  );
  assert.deepEqual(texts(entries, "forgotten"), ["Something the owner forgot"]);
  assert.doesNotMatch(s.everything(), /FORGOT/);
});

test("a copy that can't be read stops the split, and is never taken for an empty memory", async () => {
  const s = await filled();
  const own = s.open();
  s.stopAfter(4); // the copy is made and said, and nothing has moved
  await assert.rejects(own.separate("atlas", []));
  s.stopAfter(Number.POSITIVE_INFINITY);
  const copy = path.join(own.ownDir("atlas"), own.state("atlas")!.copy!.name, "memory", "MEMORY.md");
  renameSync(copy, `${copy}.kept`);
  mkdirSync(copy);
  const next = s.open();
  await assert.rejects(next.separate("atlas", []));
  assert.equal(next.phase("atlas"), "separating");
  rmSync(copy, { recursive: true });
  renameSync(`${copy}.kept`, copy);
  await next.separate("atlas", []);
  assert.equal(texts((await next.mine.snapshot(next.ownBot("atlas"))).entries).length, 3);
});

test("a note written again takes the place of the one before, which is kept out of the way", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const write = async (text: string) => {
    mkdirSync(path.join(s.memory, "notes"), { recursive: true });
    writeFileSync(path.join(s.memory, "notes", "house.md"), text);
    await own.sweep("atlas");
    return (await own.page("atlas", "own/notes/house.md"))!.body;
  };
  // Not read first, the one there may say what the bot has no idea of: what it wrote is added.
  assert.match(await write("# House\n\n- The plumber is Beto\n"), /due on the 5th[\s\S]*plumber is Beto/);
  assert.deepEqual(readdirSync(own.ownDir("atlas")).includes("older"), false);
  // Read, as `write` just did, it takes its place.
  assert.equal(await write("# House\n\n- The rent is due on the 7th\n"), "# House\n\n- The rent is due on the 7th\n");
  assert.match(await write("- The key is with Bia\n"), /7th[\s\S]*with Bia/, "a line added is added");
  assert.deepEqual(
    (await own.search("atlas", "rent", 10)).map((hit) => hit.lines.join()),
    ["- The rent is due on the 7th"],
  );
  const older = path.join(own.ownDir("atlas"), "older", "notes", "house.md");
  assert.match(readFileSync(path.join(older, readdirSync(older)[0]!), "utf8"), /due on the 5th/);
});

test("one conversation that makes a note, reads it and writes it again and again keeps one note, as it last wrote it", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const page = async () => (await own.page("atlas", "own/notes/trip.md"))!.body;
  const write = async (text: string) => {
    mkdirSync(path.join(s.memory, "notes"), { recursive: true });
    writeFileSync(path.join(s.memory, "notes", "trip.md"), text);
    await own.sweep("atlas");
  };
  await write("# Trip\n\n- Leaves on the 3rd\n- Hotel in Lisbon\n");
  for (let day = 4; day < 12; day += 1) {
    await page();
    const text = `# Trip\n\n- Leaves on the ${day}th\n`;
    await write(text);
    assert.equal(await page(), text, "corrected, and what it took out is out");
  }
});

test("a room routine's note saved while T3 doesn't answer is read by its next run, and one of the owner's stays theirs", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const routineId = "scheduled-task:room";
  const tool = createRoutineProgressTools({
    saving: (_auth, { slug, content }, save) => own.noteLater(slug, { routineId, content }, save),
    place: (slug, id) => own.placeNote(slug, id),
  });
  const call = (name: string, more: object = {}) =>
    tool(
      name,
      { routineId, threadId: "t-room", ...more },
      { botFor: async () => ({ slug: "atlas", workspaceRoot: s.botDir }) as never },
    );
  const progress = async () => JSON.parse((await call("routine_progress_read")).content[0]!.text).progress;
  s.record.away = true;
  await call("routine_progress_save", { content: "Posted up to #75" });
  await own.sweep("atlas");
  assert.doesNotMatch(s.everything(), /#75/, "nobody can say yet that people read it");
  const refused = await call("routine_progress_read");
  assert.equal(refused.isError, true);
  assert.match(refused.content[0]!.text, /Don't start the work over/);
  s.record.away = false;
  s.record.notes.push({ routineId, content: "Posted up to #75" });
  assert.equal(await progress(), "Posted up to #75");
  await own.sweep("atlas");
  assert.equal(await progress(), "Posted up to #75", "and there it stays");

  // One T3 has no record of in the room isn't said there.
  await call("routine_progress_save", { content: "Waiting for the divorce papers" });
  await own.sweep("atlas");
  assert.equal(await progress(), null);
  assert.match(readFileSync(routineProgressFile(own.ownDir("atlas"), routineId), "utf8"), /divorce/);
});

test("of a routine's two notes the last one saved is read, whole", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const tool = createRoutineProgressTools({ ownDir: async () => own.ownDir("atlas") });
  const routineId = "scheduled-task:own";
  const call = async (name: string, more: object = {}) => {
    const answer = await tool(
      name,
      { routineId, threadId: "t", ...more },
      { botFor: async () => ({ slug: "atlas", workspaceRoot: s.botDir }) as never },
    );
    return JSON.parse(answer.content[0]!.text).progress;
  };
  assert.equal(await call("routine_progress_read"), "Paid the rent up to March");
  // An older Kinbot, or a run without its key.
  await saveRoutineProgress({ botDir: s.botDir, routineId, content: "Paid the rent up to May" });
  const later = new Date(Date.now() + 5_000);
  utimesSync(routineProgressFile(s.botDir, routineId), later, later);
  assert.equal(await call("routine_progress_read"), "Paid the rent up to May");
  // Moved, it is still the last; and one cut short there gives way to it.
  writeFileSync(routineProgressFile(own.ownDir("atlas"), routineId), "");
  await own.sweep("atlas");
  assert.ok(!existsSync(routineProgressFile(s.botDir, routineId)));
  assert.equal(await call("routine_progress_read"), "Paid the rent up to May");
  await saveRoutineProgress({ botDir: s.botDir, routineId, content: "An old one" });
  utimesSync(routineProgressFile(s.botDir, routineId), new Date(0), new Date(0));
  await own.sweep("atlas");
  assert.equal(await call("routine_progress_read"), "Paid the rent up to May");
  await call("routine_progress_save", { content: "" });
  assert.equal(await call("routine_progress_read"), null);
});

test("a line is common only on record: what the ledger guesses of one the bot wrote in its file is no proof", async () => {
  const s = await filled();
  const file = path.join(s.memory, "MEMORY.md");
  // The owner's conversation wrote it while a room was at work, and the ledger took the room for its origin.
  writeFileSync(file, `${readFileSync(file, "utf8")}- The divorce lawyer is Dr. Reis\n`);
  await s.common.reconcile(s.bot, AUTO, said("t-room"));
  const guessed = (await s.common.snapshot(s.bot)).entries.find((entry) => /lawyer/.test(entry.text))!;
  assert.equal(guessed.source.threadId, "t-room");
  // And a routine's note the bot wrote over the one Kinbot saved for the room.
  writeFileSync(routineProgressFile(s.botDir, "scheduled-task:room"), "Waiting for the divorce papers");
  const own = s.open();
  await own.separate("atlas", ["Ana"]);
  assert.doesNotMatch(s.everything(), /lawyer|divorce/);
  assert.match(await own.snapshot("atlas"), /lawyer/);
  assert.match(readFileSync(routineProgressFile(own.ownDir("atlas"), "scheduled-task:room"), "utf8"), /divorce/);
  assert.deepEqual(texts((await s.common.snapshot(s.bot)).entries), ["Invoices go to Ana by the 5th"]);
  // Put together and split again, it is asked again and is the owner's again.
  await own.join("atlas");
  await own.separate("atlas", ["Ana"]);
  assert.doesNotMatch(s.everything(), /lawyer|divorce/);
  assert.match(s.everything(), /Invoices go to Ana/);
});

test("with no answer from T3 the split waits, and nothing is taken for the owner's on it", async () => {
  const s = await filled();
  const own = s.open();
  s.record.away = true;
  await assert.rejects(own.separate("atlas", ["Ana"]), /T3 is away/);
  assert.equal(own.phase("atlas"), "separating", "nobody hears any of it meanwhile");
  assert.equal(own.state("atlas")!.copy, null);
  assert.doesNotMatch((await s.common.judge(s.bot))!.main(readFileSync(path.join(s.memory, "MEMORY.md"), "utf8")), /-/);
  s.record.away = false;
  const next = s.open();
  await next.resume();
  assert.equal(next.phase("atlas"), "separate");
  assert.deepEqual(texts((await s.common.snapshot(s.bot)).entries), ["Invoices go to Ana by the 5th"]);
});

test("a try Kinbot's engine didn't answer is shared, and answers the next minute at once; the owner's own asks again", async () => {
  const s = await filled();
  const own = s.open();
  s.record.away = true;
  await own.open(KEY, "atlas", "t-owner");
  const all = await Promise.allSettled([
    own.separate("atlas", ["Ana"]),
    own.separate("atlas", ["Ana"]),
    own.settled("atlas"),
    own.steady("atlas", async () => {}),
  ]);
  assert.ok(all.every(({ status }) => status === "rejected"));
  const once = s.record.asked;
  await assert.rejects(own.separate("atlas", []));
  assert.equal(s.record.asked, once, "one try for all of them, and none within the minute");
  await assert.rejects(own.separate("atlas", [], { again: true }));
  assert.equal(s.record.asked, once * 2, "but for who says to try again");
  s.record.later = 60_000;
  await assert.rejects(own.separate("atlas", []));
  assert.equal(s.record.asked, once * 3);

  // Meanwhile nothing has moved: the owner's own chat hears it all, and nobody else's any of it.
  await own.open(KEY, "atlas", "t-owner");
  const heard = (await own.atStart("atlas", KEY, "t-owner"))!;
  assert.match(heard, /The accountant is Paulo[\s\S]*Invoices go to Ana/);
  assert.equal(own.missed("t-owner"), false);
  await own.open("d".repeat(64), "atlas", "t-room");
  for (const key of ["d".repeat(64), "e".repeat(64), ""]) assert.equal(await own.atStart("atlas", key, "t-room"), null);
  s.record.away = false;
  await own.separate("atlas", [], { again: true });
  assert.doesNotMatch((await own.atStart("atlas", KEY, "t-owner"))!, /Invoices go to Ana/, "from then on, its part");
});

test("one conversation T3 never tells about holds the split for some minutes, not for good", async () => {
  const s = await filled();
  PEOPLES.add("t-other");
  try {
    await s.remember("Said in the other room", "t-other");
    const own = s.open();
    s.record.mute = "t-other";
    const minutes = async (from: number, to: number) => {
      for (let at = from; at <= to; at++) {
        s.record.later = at * 60_000;
        await assert.rejects(own.separate("atlas", ["Ana"]), `after ${at} min`);
      }
    };
    await minutes(0, 4);
    // T3 away altogether is no word on that one.
    s.record.away = true;
    await minutes(5, 14);
    s.record.away = false;
    s.record.later = 15 * 60_000;
    await own.separate("atlas", ["Ana"]);
    assert.equal(own.phase("atlas"), "separate");
    assert.deepEqual(texts((await s.common.snapshot(s.bot)).entries), ["Invoices go to Ana by the 5th"]);
    assert.match(await own.snapshot("atlas"), /Said in the other room/, "the safe side");
  } finally {
    PEOPLES.delete("t-other");
  }
});

/** Long ago, before all that T3 gives when asked: one that takes its time to give the rest. */
const whole = (id: string) => ({
  runs: [{ id: "run", ordinal: 1, userMessageId: "first" }],
  messages: [{ id: "first", role: "user" }],
  turnItems: [
    {
      id: "saved",
      ordinal: 1,
      type: "dynamic_tool",
      toolName: "memory_remember",
      input: { text: `Said in ${id}` },
    },
    { id: "newest", ordinal: 2, type: "assistant_message" },
  ],
});
test("the split of a bot with many slow conversations ends, with what each of them saved", async () => {
  const s = await filled();
  const rooms = Array.from({ length: 6 }, (_, n) => `t-slow-${n}`);
  for (const id of rooms) await s.remember(`Said in ${id}`, id);
  const own = s.open();
  let reads = 0;
  const { picked } = createWholeThreads({
    window: async (id) => ({
      ...whole(id),
      turnItems: whole(id).turnItems.slice(1),
    }),
    whole: async (id) => {
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return whole(id);
    },
    pick: isSaving,
    waitMs: 5,
    restMs: 0,
  });
  s.record.tell = async (id) => (rooms.includes(id) ? savedIn((await picked(id)) as never) : null);
  await assert.rejects(own.separate("atlas", []), /takes long/);
  await new Promise((resolve) => setTimeout(resolve, 100));
  s.record.later = 60_000;
  await own.separate("atlas", []);
  assert.equal(reads, rooms.length);
  const common = texts((await s.common.snapshot(s.bot)).entries);
  for (const id of rooms) assert.ok(common.includes(`Said in ${id}`), id);
});

test("in the bot's folder a routine's note stays only as Kinbot saved it", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const routineId = "scheduled-task:room";
  const file = routineProgressFile(s.botDir, routineId);
  const save = (content: string) => () => saveRoutineProgress({ botDir: s.botDir, routineId, content });
  await own.commonNote("atlas", { routineId, content: "Posted up to #61\n" }, save("Posted up to #61\n"));
  await own.sweep("atlas");
  assert.equal(readFileSync(file, "utf8"), "Posted up to #61");
  await save("Paid the divorce lawyer")();
  await own.sweep("atlas");
  assert.ok(!existsSync(file));
});

test("what is saved while the memory is being split is on one side, and never on neither", async () => {
  const s = await filled();
  const own = s.open();
  s.stopAfter(4); // the copy is made and said, and nothing has moved
  await assert.rejects(own.separate("atlas", []));
  s.stopAfter(Number.POSITIVE_INFINITY);
  await s.common.add(s.bot, { text: "Said by the owner after the copy" });
  await s.remember("Said in a room after the copy", "t-room");
  const next = s.open();
  await next.separate("atlas", []);
  await next.sweep("atlas");
  const all = [
    ...texts((await next.mine.snapshot(next.ownBot("atlas"))).entries),
    ...texts((await s.common.snapshot(s.bot)).entries),
  ];
  for (const text of ["Said by the owner after the copy", "Said in a room after the copy"])
    assert.equal(all.filter((one) => one === text).length, 1, text);
  assert.doesNotMatch(s.everything(), /by the owner after/);
});

test("kept only for the owner, a line leaves what the rooms' conversations had loaded too", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  await own.patch("atlas", { renew: [] });
  const line = (await s.common.snapshot(s.bot)).entries.find((entry) => entry.text.startsWith("Invoices"))!;
  await own.makeMine("atlas", new Set([line.id]));
  assert.deepEqual(own.state("atlas")!.renew, ["t-room"]);
  await own.patch("atlas", { renew: [] });
  const file = path.join(s.memory, "MEMORY.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}- Never common\n`);
  await s.common.reconcile(s.bot, AUTO, said("t-owner"));
  await own.sweep("atlas");
  assert.deepEqual(own.state("atlas")!.renew, [], "one that never was common was in none of them");
});

test("a memory that was in two parts is this computer's alone from then on, put together or not", async () => {
  const s = await filled();
  const own = s.open();
  assert.equal(own.kept("atlas"), false);
  await own.separate("atlas", []);
  assert.equal(own.kept("atlas"), true);
  await own.join("atlas");
  assert.deepEqual([own.apart("atlas"), own.kept("atlas"), own.wasInTwo("atlas")], [false, true, true]);
  assert.deepEqual([s.open().kept("atlas"), s.open().kept("other")], [true, false]);
  writeFileSync(path.join(s.keys, "bot-memory", "kept-here.json"), "{");
  assert.equal(s.open().kept("other"), true, "with no telling which, none leaves");
  assert.equal(s.open().wasInTwo("other"), false, "and nobody is told it of each of them");
  writeFileSync(path.join(s.keys, "bot-memory", "kept-here.json"), '["atlas"]');
  const last = s.open();
  await last.forget("atlas");
  assert.equal(last.kept("atlas"), false, "a new bot with its name is as any");
});

test("put together and split again, a line that was common is looked at anew", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  await own.join("atlas");
  const line = (await s.common.snapshot(s.bot)).entries.find((entry) => entry.text.startsWith("Invoices"))!;
  assert.equal(line.common, undefined);
  assert.ok((await s.common.edit(s.bot, line.id, { text: "The divorce is in March" })).ok);
  await own.separate("atlas", []);
  assert.doesNotMatch(s.everything(), /divorce/);
  assert.match(await own.snapshot("atlas"), /divorce/);
});

test("a long page is given in parts, the work log's newest first", async () => {
  const s = await filled();
  const lines = Array.from({ length: 6_000 }, (_, at) => `- entry ${at} ${"x".repeat(40)}`);
  writeFileSync(path.join(s.memory, "log.md"), `# Work log\n\n${lines.join("\n")}\n- the ZEBRA came last\n`);
  const own = s.open();
  await own.separate("atlas", []);
  const last = (await own.page("atlas", "own/log.md"))!;
  assert.match(last.body, /ZEBRA/);
  assert.ok(last.body.length <= 20_000);
  const { of } = last.parts as { of: number };
  assert.equal(last.path, `own/log.md#${of}`);
  let all = "";
  for (let part = 1; part <= of; part += 1) all += (await own.page("atlas", `own/log.md#${part}`))!.body;
  assert.equal(all.match(/- entry /gu)!.length, 6_000);
  assert.equal(await own.page("atlas", `own/log.md#${of + 1}`), null);
  assert.equal((await own.search("atlas", "zebra", 5))[0]!.path, last.path);
});

test("a conversation's older keys stop working, and keys that can't be read now are not written over", async () => {
  const s = await filled();
  const own = s.open();
  await own.separate("atlas", []);
  const [a, b, c] = ["a", "b", "c"].map((one) => one.repeat(64)) as [string, string, string];
  for (const key of [a, b, c]) await own.open(key, "atlas", "t-owner");
  assert.equal(await own.conversation("atlas", a), null);
  assert.equal(await own.conversation("atlas", b), "t-owner", "the one before may still be ending");
  assert.equal(await own.conversation("atlas", c), "t-owner");
  const file = path.join(s.keys, "bot-memory", "conversations.json");
  renameSync(file, `${file}.kept`);
  mkdirSync(file);
  const next = s.open();
  assert.equal(await next.conversation("atlas", c), null);
  await assert.rejects(next.open(a, "atlas", "t-owner"));
  rmSync(file, { recursive: true });
  renameSync(`${file}.kept`, file);
  assert.equal(await next.conversation("atlas", c), "t-owner");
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
  assert.equal(readFileSync(s.apartFile, "utf8"), `${realpathSync.native(s.botDir)}\n`);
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
