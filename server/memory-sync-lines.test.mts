// A bot's memory between linked computers (#444): the real sync and ledgers, with the network in between made up.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MEMORY_SETTINGS, foldText, lineKey, MAX_PENDING } from "../shared/memory-review.mts";
import { UNREADABLE, type Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { renderAgentsMd, mergeManaged } from "./bot-template.mts";
import { renderMemoryBlock } from "./memory.mts";
import { createMemoryLines, markOf, readMarks } from "./memory-sync-lines.mts";
import { settleMemory } from "./memory-write.mts";
import { createNodeSync } from "./node-sync.mts";
import { testDir } from "./testdirs.mts";

const chat: Evidence = {
  readable: true,
  runId: null,
  outside: [],
  origin: { kind: "chat", label: "Chat", threadId: "t", messageId: "m", quote: null, quoteAt: null },
};
/** One clock for all of them, and later at each look. */
let time = Date.UTC(2026, 11, 1);

type Reached = { older: boolean; sync: ReturnType<typeof createNodeSync> };
type Computer = ReturnType<typeof computer>;
function computer(name: string, { older = false, clock = 0 } = {}) {
  /** What is on the disk as the ledger is about to be written: what a process that is gone just then, or just after, leaves. */
  const last = { wrote: false, ledger: null as string | null, file: "" };
  const root = testDir(`kinbot-lines-${name}-`);
  const botsRoot = path.join(root, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  mkdirSync(appDir, { recursive: true });
  const bot = { slug: "atlas", botDir: path.join(botsRoot, "atlas") };
  const file = path.join(bot.botDir, "memory", "MEMORY.md");
  const profile = path.join(bot.botDir, ".bot", "bot.json");
  const ledgerFile = path.join(root, "keys", "atlas.json");
  const settings = { ...DEFAULT_MEMORY_SETTINGS };
  const ledger = createMemoryLedger({
    dir: path.dirname(ledgerFile),
    now: () => new Date((time += 1000) + clock),
    beforeWrite: () => {
      last.wrote = true;
      last.ledger = existsSync(ledgerFile) ? readFileSync(ledgerFile, "utf8") : null;
      last.file = existsSync(file) ? readFileSync(file, "utf8") : "";
    },
  });
  const agentsFile = path.join(bot.botDir, "AGENTS.md");
  const block = async () => {
    const judge = await ledger.judge(bot);
    const said = judge?.main(existsSync(file) ? readFileSync(file, "utf8") : "") ?? "";
    return renderMemoryBlock({
      bot: said,
      shared: "",
      revision: "",
      sharedRevision: "",
      truncated: { bot: false, shared: false },
    });
  };
  const fetcher = { of: null as Reached | null };
  const sync = createNodeSync({
    botsRoot,
    appDir,
    vaultFile: path.join(root, "vault.enc"),
    vaultKeyFile: path.join(root, "key"),
    sessionSecretFile: path.join(root, "secret"),
    lines: older
      ? null
      : createMemoryLines({
          ledger,
          settingsOf: async () => settings,
        }),
    memoryBlock: block,
    fetcher: async (url, init = {}) => {
      const [at, there] = [new URL(url), fetcher.of!];
      const bare = !there.older && at.searchParams.get("bare") === "1";
      if (at.pathname.endsWith("/manifest"))
        return Response.json({
          files: await there.sync.manifest({ bare }),
          ...(bare ? { bare } : {}),
          ...(there.older || older ? {} : JSON.parse(JSON.stringify(await there.sync.memories()))),
        });
      if (init.method === "PUT") {
        const body = JSON.parse(String(init.body));
        const bytes = Buffer.from(body.contentBase64, "base64");
        const marks = there.older ? null : readMarks(body.marks);
        return Response.json({
          applied: await there.sync.applyIncomingFile(body.path, bytes, body.mtimeMs, body.epoch, { marks }),
        });
      }
      const found = await there.sync.readSyncFile(at.searchParams.get("path")!, { bare });
      return found ? new Response(new Uint8Array(found.bytes)) : new Response("", { status: 404 });
    },
  });
  const text = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const has = async (status: string) =>
    (await ledger.snapshot(bot)).entries.filter((entry) => entry.status === status).map((entry) => entry.text);
  const id = async (line: string) => (await ledger.snapshot(bot)).entries.find((entry) => entry.text === line)!.id;
  return {
    name,
    older,
    last,
    root,
    bot,
    file,
    ledgerFile,
    settings,
    ledger,
    sync,
    fetcher,
    text,
    has,
    id,
    /** The bot is made here, with nothing to remember. */
    async made() {
      mkdirSync(path.dirname(profile), { recursive: true });
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(profile, "{}");
      writeFileSync(file, "# Atlas memory\n\n");
      await ledger.begin(bot);
    },
    save: (line: string) => ledger.remember(bot, { text: line }, { settings, evidence: async () => chat }),
    /** The watcher's look: nothing says where a line in the file came from. */
    look: async (evidence: Evidence = UNREADABLE) => {
      if (!existsSync(file)) return;
      await ledger.reconcile(bot, settings, async () => evidence);
      const was = existsSync(agentsFile) ? readFileSync(agentsFile, "utf8") : "";
      const said = await block();
      const next = mergeManaged(
        was,
        `${renderAgentsMd({ bot: { name: "Atlas", slug: "atlas" }, settings: {}, botsRoot: "/bots" }).replace("\n## Visuals", said && `\n${said}\n\n## Visuals`)}`,
      );
      if (next !== was) writeFileSync(agentsFile, next);
    },
    agents: () => (existsSync(agentsFile) ? readFileSync(agentsFile, "utf8") : ""),
  };
}
/** Both ways, from each, and each looks at what it has then, as a gateway does. */
async function meet(a: Computer, b: Computer, times = 3) {
  for (let round = 0; round < times; round += 1)
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      from.fetcher.of = to;
      const at = { id: to.name, label: to.name, url: `https://${to.name}.test`, lastSyncedAt: null, lastError: null };
      await from.sync.syncWithPeer(at);
      await a.look();
      await b.look();
      await settleMemory();
    }
}
const marks = (...all: Computer[]) => all.map((one) => [statSync(one.file).mtimeMs, one.text()]);

test("a line that waits here stays where it was saved, and nothing goes back and forth", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.save("Reports go out as PDF");
  await b.save("The office closes at 6");
  await meet(a, b);
  assert.deepEqual(
    [await a.has("active"), await a.has("pending")],
    [["Reports go out as PDF"], ["The office closes at 6"]],
  );
  assert.deepEqual(
    [await b.has("active"), await b.has("pending")],
    [["The office closes at 6"], ["Reports go out as PDF"]],
  );
  const before = marks(a, b);
  await meet(a, b);
  assert.deepEqual(marks(a, b), before);
  // A yes keeps it on both; a no takes it from where it was saved too.
  await b.ledger.keep(b.bot, await b.id("Reports go out as PDF"));
  await a.ledger.decline(a.bot, await a.id("The office closes at 6"));
  await meet(a, b);
  assert.deepEqual(
    [await a.has("active"), await b.has("active")],
    [["Reports go out as PDF"], ["Reports go out as PDF"]],
  );
  assert.doesNotMatch(a.text() + b.text(), /closes at 6/);
});

test("a computer new to the bot never gets a line nobody said yes to", async () => {
  for (const from of ["a", "b"] as const) {
    const [a, b, c] = [computer("a"), computer("b"), computer("c")];
    await a.made();
    await b.made();
    await a.save("Reports go out as PDF");
    // Written straight in the file, from a page, and nobody looked at it yet: the file isn't sent, nor the bot without its memory.
    writeFileSync(a.file, `${a.text()}- HOSTILE\n`);
    c.fetcher.of = a;
    const peer = { id: "a", label: "a", url: "https://a.test", lastSyncedAt: null, lastError: null };
    await c.sync.syncWithPeer(peer);
    assert.ok(!existsSync(c.bot.botDir), "the next time, once it was looked at");
    await a.look();
    await meet(a, b);
    assert.deepEqual([await a.has("pending"), await b.has("pending")], [["HOSTILE"], ["Reports go out as PDF"]]);

    await meet(from === "a" ? a : b, c);
    const all = (await c.ledger.snapshot(c.bot)).entries.map((entry) => [entry.text, entry.status]);
    // From the one that saved it, it is what the bot knows; from the one where it waits, it isn't there.
    assert.deepEqual(all, from === "a" ? [["Reports go out as PDF", "active"]] : []);
    assert.doesNotMatch(c.text(), /HOSTILE/);
    assert.ok(existsSync(path.join(c.bot.botDir, ".bot", "bot.json")));
    // Nor does what the manifest says of the lines tell one that waits.
    const said = JSON.stringify([await b.sync.memories(), await a.sync.memories()]);
    assert.doesNotMatch(said, /HOSTILE|Reports/);
  }
});

test("a line corrected on one computer isn't left as it was on the other", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.save("Lives in Rio");
  await a.save("prefers tea");
  await meet(a, b);
  await b.ledger.keep(b.bot, await b.id("Lives in Rio"));
  await b.ledger.edit(b.bot, await b.id("Lives in Rio"), { text: "Lives in Recife" });
  // Over one that waits, said again by the person in other capitals.
  assert.ok((await b.ledger.add(b.bot, { text: "Prefers Tea" })).ok);
  await meet(a, b);
  assert.deepEqual(await a.has("active"), []);
  assert.deepEqual((await a.has("pending")).toSorted(), ["Lives in Recife", "Prefers Tea"]);
  for (const line of ["Lives in Recife", "Prefers Tea"]) await a.ledger.keep(a.bot, await a.id(line));
  await meet(a, b);
  for (const one of [a, b]) {
    assert.deepEqual((await one.has("active")).toSorted(), ["Lives in Recife", "Prefers Tea"]);
    assert.deepEqual(await one.has("pending"), []);
    assert.doesNotMatch(one.text(), /Rio|prefers tea/);
  }
});

test("what is forgotten on one goes from the other, and said again it is back", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.save("The code is on the fridge");
  await meet(a, b);
  await b.ledger.keep(b.bot, await b.id("The code is on the fridge"));
  await meet(a, b);
  // The bot takes it out of its own file on one.
  writeFileSync(a.file, "# Atlas memory\n\n");
  await a.look();
  await meet(a, b);
  assert.deepEqual([await a.has("active"), await b.has("active")], [[], []]);
  await a.save("The code is on the fridge");
  await meet(a, b);
  assert.deepEqual(
    [await a.has("active"), await b.has("active")],
    [["The code is on the fridge"], ["The code is on the fridge"]],
  );
});

test("a memory whose ledger can't be read stays as it is, and holds up nothing else", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.save("Reports go out as PDF");
  await meet(a, b);
  const was = b.text();
  writeFileSync(a.ledgerFile, "{ half");
  writeFileSync(a.file, "# Atlas memory\n\n- Raw\n");
  mkdirSync(path.join(a.bot.botDir, "library"));
  writeFileSync(path.join(a.bot.botDir, "library", "report.md"), "still goes over\n");
  assert.deepEqual((await a.sync.memories()).held, ["atlas"]);
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    from.fetcher.of = to;
    await from.sync.syncWithPeer({ id: "x", label: "x", url: "https://x.test", lastSyncedAt: null, lastError: null });
  }
  assert.equal(readFileSync(path.join(b.bot.botDir, "library", "report.md"), "utf8"), "still goes over\n");
  assert.equal(b.text(), was);
  assert.equal(a.text(), "# Atlas memory\n\n- Raw\n");
});

test("more lines than may wait at once come as the ones before are answered, and none with memory turned off", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  const lines = Array.from({ length: MAX_PENDING + 3 }, (_, n) => `Fact number ${n}`);
  for (const line of lines) await a.save(line);
  b.settings.mode = "off";
  await meet(a, b, 2);
  assert.deepEqual([await b.has("pending"), (await a.has("active")).length], [[], lines.length]);
  b.settings.mode = "auto";
  time += 1000;
  await a.save("One more");
  await meet(a, b, 2);
  assert.equal((await b.has("pending")).length, MAX_PENDING);
  const before = marks(a, b);
  await meet(a, b, 2);
  assert.deepEqual(marks(a, b), before);
  for (const line of (await b.has("pending")).slice(0, 10)) await b.ledger.keep(b.bot, await b.id(line));
  await meet(a, b, 2);
  assert.deepEqual(
    [...(await b.has("active")), ...(await b.has("pending"))].toSorted(),
    [...lines, "One more"].toSorted(),
  );
  assert.equal((await a.has("active")).length, lines.length + 1);
});

test("with a Kinbot from before this the newest file wins, as it did", async () => {
  const [a, b] = [computer("a"), computer("b", { older: true })];
  await a.made();
  await b.made();
  await a.save("Reports go out as PDF");
  const later = new Date(Date.now() + 60_000);
  utimesSync(a.file, later, later);
  a.fetcher.of = b;
  await a.sync.syncWithPeer({ id: "b", label: "b", url: "https://b.test", lastSyncedAt: null, lastError: null });
  assert.equal(b.text(), a.text());
});

/** Both ways, once, with no look after. */
async function touch(from: Computer, to: Computer) {
  from.fetcher.of = to;
  const at = { id: to.name, label: to.name, url: `https://${to.name}.test`, lastSyncedAt: null, lastError: null };
  await from.sync.syncWithPeer(at);
  await settleMemory();
}

test("a memory that is held isn't written over by another computer's", async () => {
  for (const [why, older] of [
    ["unreadable", false],
    ["not looked at", false],
    ["not looked at", true],
  ] as const) {
    const [a, b] = [computer("a"), computer("b", { older })];
    await a.made();
    await b.made();
    await a.save("Mine");
    await b.save("Theirs");
    const good = readFileSync(a.ledgerFile, "utf8");
    if (why === "unreadable") writeFileSync(a.ledgerFile, "{ half");
    else writeFileSync(a.file, `${a.text()}- Just written\n`);
    const later = new Date(Date.now() + 60_000);
    utimesSync(b.file, later, later);
    const was = a.text();
    await touch(a, b);
    await touch(b, a);
    assert.equal(a.text(), was, `${why}, ${older}`);
    writeFileSync(a.ledgerFile, good);
    await a.look();
    assert.deepEqual(await a.has("active"), ["Mine"]);
  }
});

test("a memory brought back isn't lost to somebody who heard late that it had been forgotten", async () => {
  for (const clock of [0, 10_000]) {
    const [a, b] = [computer("a"), computer("b", { clock })];
    await a.made();
    await b.made();
    await a.save("The code is on the fridge");
    await meet(a, b);
    await b.ledger.keep(b.bot, await b.id("The code is on the fridge"));
    await meet(a, b);
    const id = await a.id("The code is on the fridge");
    await a.ledger.forget(a.bot, id);
    await touch(a, b);
    await a.ledger.restore(a.bot, id);
    await b.look();
    await meet(a, b);
    for (const one of [a, b]) assert.deepEqual(await one.has("active"), ["The code is on the fridge"], `${clock}`);
  }
  // Three: a yes given after somebody else forgot it, by who didn't know.
  const [a, b, c] = [computer("a"), computer("b"), computer("c")];
  for (const one of [a, b, c]) await one.made();
  await a.save("The rent is due on the 5th");
  await meet(a, b);
  await b.ledger.keep(b.bot, await b.id("The rent is due on the 5th"));
  await meet(b, c);
  await b.ledger.forget(b.bot, await b.id("The rent is due on the 5th"));
  await c.ledger.keep(c.bot, await c.id("The rent is due on the 5th"));
  await touch(a, b);
  await a.look();
  for (let round = 0; round < 2; round++) {
    await meet(a, c);
    await meet(a, b);
  }
  for (const one of [a, c]) assert.deepEqual(await one.has("active"), ["The rent is due on the 5th"]);
});

test("two clocks ten minutes apart agree all the same", async () => {
  for (const clock of [-600_000, 600_000]) {
    const [a, b] = [computer("a"), computer("b", { clock })];
    await a.made();
    await b.made();
    await a.save("Likes the window seat");
    await meet(a, b);
    await b.ledger.keep(b.bot, await b.id("Likes the window seat"));
    await meet(a, b);
    await b.ledger.forget(b.bot, await b.id("Likes the window seat"));
    await meet(a, b);
    assert.deepEqual([await a.has("active"), await b.has("active")], [[], []]);
    await a.ledger.restore(a.bot, (await a.ledger.snapshot(a.bot)).entries[0]!.id);
    await meet(a, b);
    assert.deepEqual([await a.has("active"), await b.has("active")], [["Likes the window seat"], []]);
    await b.ledger.keep(b.bot, await b.id("Likes the window seat"));
    await meet(a, b);
    await a.ledger.forget(a.bot, await a.id("Likes the window seat"));
    await meet(a, b);
    assert.deepEqual([await a.has("active"), await b.has("active")], [[], []], "the later one, knowing of the other");
  }
});

test("a second no, to a line said again since the first, holds too", async () => {
  const [a, b] = [computer("a"), computer("b", { clock: -600_000 })];
  await a.made();
  await b.made();
  await a.save("Plays chess");
  await a.ledger.forget(a.bot, await a.id("Plays chess"));
  await meet(a, b);
  await b.ledger.add(b.bot, { text: "Plays chess" });
  await meet(a, b);
  await a.ledger.decline(a.bot, await a.id("Plays chess"));
  await meet(a, b);
  assert.deepEqual([await a.has("pending"), await b.has("active")], [[], []]);
});

test("a line of the person's own goes when they correct it elsewhere, and not when a bot tidies it up there", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.ledger.add(a.bot, { text: "Lives in Rio" });
  await a.ledger.add(a.bot, { text: "Has two cats" });
  await meet(a, b);
  for (const line of ["Lives in Rio", "Has two cats"]) await b.ledger.keep(b.bot, await b.id(line));
  await b.ledger.edit(b.bot, await b.id("Lives in Rio"), { text: "Lives in Recife" });
  await b.ledger.drop(b.bot, await b.id("Has two cats"));
  await meet(a, b);
  assert.deepEqual([await a.has("active"), await a.has("pending")], [["Has two cats"], ["Lives in Recife"]]);
  assert.deepEqual([await b.has("active"), await b.has("pending")], [["Lives in Recife"], ["Has two cats"]]);
});

test("a line from another computer waits for a yes, whatever the bot was talking about just then", async () => {
  for (const older of [false, true]) {
    const [a, b] = [computer("a", { older }), computer("b")];
    await a.made();
    await b.made();
    await a.save("Reports go out as PDF");
    const later = new Date(Date.now() + 60_000);
    utimesSync(a.file, later, later);
    await touch(b, a);
    await b.look(chat);
    const [entry] = (await b.ledger.snapshot(b.bot)).entries;
    assert.deepEqual([entry!.status, entry!.source.kind, entry!.source.threadId ?? null], ["pending", "unknown", null]);
    assert.equal(entry!.source.elsewhere === true, !older);
    assert.doesNotMatch(b.text(), /Reports/);
  }
});

test("memory turned on again gets what it missed, and the same fact in other letters isn't asked about", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  b.settings.mode = "off";
  await a.save("Reports go out as PDF");
  await meet(a, b);
  assert.deepEqual(await b.has("pending"), []);
  b.settings.mode = "auto";
  await meet(a, b);
  assert.deepEqual(await b.has("pending"), ["Reports go out as PDF"]);
  // Forgotten where it was saved: there is nothing left to ask.
  await a.ledger.forget(a.bot, await a.id("Reports go out as PDF"));
  await meet(a, b);
  assert.deepEqual(await b.has("pending"), []);

  await a.save("Prefere chá");
  await b.save("prefere cha");
  await meet(a, b);
  for (const one of [a, b]) assert.deepEqual(await one.has("pending"), []);
  await a.save("Mora no Recife");
  await meet(a, b);
  await b.ledger.decline(b.bot, await b.id("Mora no Recife"));
  await meet(a, b);
  await a.look();
  const [d] = [computer("d")];
  await d.made();
  await d.save("mora no recife");
  time -= 3_600_000; // said there before the no
  await meet(b, d);
  time += 3_600_000;
  assert.equal((await b.has("pending")).length, 1, "a yes given after the no is asked about");
});

test("a line saved for every bot and written in the bot's own file too doesn't keep its memory here", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  await a.save("Reports go out as PDF");
  const ledger = JSON.parse(readFileSync(a.ledgerFile, "utf8"));
  const [own] = ledger.entries;
  ledger.entries.push({ ...own, id: "mem_all", text: "The office closes at 6", scope: "shared" });
  writeFileSync(a.ledgerFile, JSON.stringify(ledger));
  writeFileSync(a.file, `${a.text()}- The office closes at 6\n`);
  await a.look();
  assert.deepEqual((await a.sync.memories()).held, []);
  await meet(a, b);
  assert.deepEqual(await b.has("pending"), ["Reports go out as PDF"], "and it isn't said as the bot's own");
});

test("a fact that waits in two spellings is answered once, and forgotten for good after", async () => {
  const [a, b] = [computer("a"), computer("b")];
  await a.made();
  await b.made();
  for (const line of ["Likes tea", "likes téa"]) {
    writeFileSync(a.file, `${a.text()}- ${line}\n`);
    await a.look();
  }
  assert.equal((await a.has("pending")).length, 2);
  assert.ok((await a.ledger.add(a.bot, { text: "likes téa" })).ok);
  assert.deepEqual([await a.has("active"), await a.has("pending")], [["likes téa"], []]);
  await meet(a, b);
  await b.ledger.keep(b.bot, await b.id("likes téa"));
  await meet(a, b);
  await a.ledger.forget(a.bot, await a.id("likes téa"));
  await meet(a, b);
  assert.deepEqual([await a.has("active"), await b.has("active")], [[], []]);
});

test("a word from far ahead of any clock isn't heard, and stops nothing", async () => {
  const [a] = [computer("a")];
  await a.made();
  await a.save("Reports go out as PDF");
  const hash = markOf(lineKey("Reports go out as PDF"));
  const [now, year] = [Date.now(), 365 * 86_400_000];
  assert.deepEqual(readMarks({ [hash]: [0, 7_999_999_999_999_999] }, now), {});
  assert.deepEqual(readMarks({ [hash]: [0, now + 11 * year] }, now), {});
  assert.deepEqual(readMarks({ [hash]: [0, now + year] }, now), { [hash]: [0, now + year] });
  // The furthest that is heard: what is decided next still holds, here and for the next one who hears of it.
  await a.ledger.join(a.bot, "", readMarks({ [hash]: [-1, now + 9 * year] }, now)!, { takes: true });
  await a.ledger.restore(a.bot, (await a.ledger.snapshot(a.bot)).entries[0]!.id);
  await a.look();
  assert.deepEqual(await a.has("active"), ["Reports go out as PDF"]);
  assert.deepEqual(readMarks((await a.ledger.snapshot(a.bot)).marks, now)![hash], [1, now + 9 * year + 1]);
});

test("what was taken out long ago isn't said to be taken out now, however much was since", async () => {
  const [a] = [computer("a")];
  await a.made();
  await a.save("Plays chess");
  await a.ledger.forget(a.bot, await a.id("Plays chess"));
  const [, at] = (await a.ledger.snapshot(a.bot)).marks[markOf(lineKey("Plays chess"))]!;
  const many = Object.fromEntries(Array.from({ length: 3500 }, (_, n) => [markOf(`Line ${n}`), [0, at + 1 + n]]));
  await a.ledger.join(a.bot, "", readMarks(many, time)!, { takes: true });
  for (const line of ["One", "Two"]) await a.save(line);
  assert.equal(((await a.ledger.snapshot(a.bot)).marks[markOf(lineKey("Plays chess"))] ?? [0, at])[1], at);
});

/** The same numbers for the same seed. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const LINES = [
  "Likes tea",
  "likes téa",
  "Rent on the 5th",
  "Has a cat",
  "Lives in Rio",
  "Lives in Recife",
  "Plays chess",
];
/** Each once: a line the bot wrote in its file and then saved with its tool is there twice. */
const linesIn = (text: string) => [
  ...new Set([...text.matchAll(/^- (.*?)(?: <!-- .*-->)?$/gmu)].map(([, line]) => line!)),
];
const rememberedIn = (agents: string) =>
  linesIn(/### This Bot[^\n]*\n([\s\S]*?)<\/memory>/u.exec(agents)?.[1] ?? "").filter(
    (line) => !/nothing saved yet/u.test(line),
  );

/**
 * What happens to three computers in any order: things saved, answered, corrected, forgotten and brought back, a bot at its file, clocks
 * apart, a memory nobody looked at yet or whose ledger is damaged, and a process that is gone between two writes.
 */
async function history(seed: number, steps = 45) {
  const random = numbers(seed);
  const pick = <T,>(all: readonly T[]) => all[Math.floor(random() * all.length)]!;
  const all = ["a", "b", "c"].map((name) => computer(name, { clock: pick([0, 0, 5_000, -5_000, 600_000, -600_000]) }));
  await all[0]!.made();
  if (random() < 0.7) await all[1]!.made();
  /** What was ever said yes to on each, or was its bot's own. */
  const accepted = new Map(all.map((one) => [one, new Set<string>()]));
  /** The last that was decided of each line, anywhere. */
  const word = new Map<string, readonly [number, number]>();
  const damaged = new Map<Computer, string>();
  const did: string[] = [];
  const say = (text: string) => `seed ${seed}: ${text}\n${did.join("\n")}`;
  const marksOn = async (one: Computer) =>
    existsSync(one.ledgerFile) ? (await one.ledger.snapshot(one.bot)).marks : {};
  const decided = async (one: Computer) => {
    for (const [hash, mark] of Object.entries(await marksOn(one)))
      if (mark[1] > (word.get(hash)?.[1] ?? -1) || (mark[1] === word.get(hash)?.[1] && mark[0] === 1))
        word.set(hash, mark); // of two at the same hour, not knowing of each other, the yes
  };
  const check = async () => {
    for (const one of all) {
      for (const line of rememberedIn(one.agents()))
        assert.ok(accepted.get(one)!.has(line), say(`${one.name}'s bot reads "${line}"`));
      if (damaged.has(one) || !existsSync(one.ledgerFile)) continue;
      for (const line of await one.has("active"))
        assert.ok(accepted.get(one)!.has(line), say(`"${line}" got in ${one.name} without a yes`));
    }
  };
  /** The first memory of a computer that is new to the bot is what the one it came from had. */
  const settled = async (one: Computer, isNew: boolean) => {
    if (isNew && existsSync(one.ledgerFile))
      for (const line of await one.has("active")) {
        assert.ok(
          all.some((other) => other !== one && accepted.get(other)!.has(line)),
          say(`"${line}" came to ${one.name}`),
        );
        accepted.get(one)!.add(line);
      }
  };
  const meets = async (from: Computer, to: Computer) => {
    const isNew = [from, to].filter((one) => !existsSync(one.ledgerFile));
    await touch(from, to);
    for (const one of isNew) await settled(one, true);
    // A line of the person's that a bot tidied up elsewhere is said again.
    for (const one of [from, to])
      if (!damaged.has(one) && existsSync(one.ledgerFile)) {
        const { entries, marks: now } = await one.ledger.snapshot(one.bot);
        for (const { author, status, text } of entries) {
          const hash = markOf(lineKey(text));
          if (author !== "owner" || status !== "active" || !word.has(hash) || word.get(hash)![0] === 1) continue;
          if (now[hash]![1] === word.get(hash)![1]) word.set(hash, now[hash]!);
        }
      }
  };

  for (let step = 0; step < steps; step++) {
    const one = pick(all);
    const other = pick(all.filter((two) => two !== one));
    const there = existsSync(one.file);
    const what = random();
    if (what < 0.35 || !there) {
      did.push(`${one.name} meets ${other.name}`);
      if (there || existsSync(other.bot.botDir)) await meets(one, other);
    } else if (damaged.has(one)) {
      did.push(`${one.name}'s ledger is mended`);
      writeFileSync(one.ledgerFile, damaged.get(one)!);
      damaged.delete(one);
    } else if (what < 0.4 && existsSync(one.ledgerFile)) {
      did.push(`${one.name}'s ledger is damaged`);
      damaged.set(one, readFileSync(one.ledgerFile, "utf8"));
      writeFileSync(one.ledgerFile, "{ half");
    } else if (what < 0.5) {
      const line = pick(LINES);
      did.push(`${one.name}: "${line}" is written in the file, from who knows where`);
      if (!linesIn(one.text()).includes(line) && !accepted.get(one)!.has(line))
        writeFileSync(one.file, `${one.text().replace(/\n*$/u, "\n")}- ${line}\n`);
    } else {
      const { entries } = await one.ledger.snapshot(one.bot);
      const of = (...status: string[]) => pick(entries.filter((entry) => status.includes(entry.status)));
      const [line, waits, saved, gone] = [pick(LINES), of("pending"), of("active"), of("forgotten")];
      const yes = accepted.get(one)!;
      const acts: [string, () => Promise<unknown>][] = [
        [`saves "${line}"`, async () => (await one.save(line)).result === "saved" && yes.add(line)],
        [`adds "${line}"`, async () => (await one.ledger.add(one.bot, { text: line })).ok && yes.add(line)],
        [`looks`, async () => one.look()],
      ];
      if (waits) {
        acts.push([
          `keeps "${waits.text}"`,
          async () => (await one.ledger.keep(one.bot, waits.id)).ok && yes.add(waits.text),
        ]);
        acts.push([`declines "${waits.text}"`, () => one.ledger.decline(one.bot, waits.id)]);
      }
      if (saved) {
        const into = pick(LINES);
        acts.push([`forgets "${saved.text}"`, () => one.ledger.forget(one.bot, saved.id)]);
        acts.push([`tidies "${saved.text}"`, () => one.ledger.drop(one.bot, saved.id)]);
        acts.push([
          `corrects "${saved.text}" into "${into}"`,
          async () => (await one.ledger.edit(one.bot, saved.id, { text: into })).ok && yes.add(into),
        ]);
      }
      if (gone) acts.push([`brings back "${gone.text}"`, () => one.ledger.restore(one.bot, gone.id)]);
      const [name, act] = pick(acts);
      const before = JSON.stringify(await marksOn(one));
      did.push(`${one.name} ${name}`);
      one.last.wrote = false;
      await act();
      const crashed = random() < 0.12 && one.last.wrote;
      if (crashed) {
        await settleMemory();
        const whole = random() < 0.5;
        did.push(`  and is gone ${whole ? "after" : "before"} its ledger was written`);
        writeFileSync(one.file, one.last.file);
        if (!whole && one.last.ledger !== null) writeFileSync(one.ledgerFile, one.last.ledger);
        await one.look();
      } else if (name === "looks" && [...yes].every((had) => !linesIn(one.text()).includes(had) || saved))
        for (const [hash, mark] of Object.entries(await marksOn(one)))
          if (mark[1] > (word.get(hash)?.[1] ?? -1) && before.includes(hash))
            assert.fail(say(`${one.name} only looked, and says ${JSON.stringify(mark)}`));
      await decided(one);
    }
    await settleMemory();
    await check();
  }

  did.push("everybody looks and meets");
  for (const [one, text] of damaged) writeFileSync(one.ledgerFile, text);
  damaged.clear();
  const looks = async () => {
    for (const one of all) await one.look();
    for (const one of all) await decided(one);
  };
  await looks();
  let quiet = 0;
  for (let round = 0; round < 12 && quiet < 2; round++) {
    const before = JSON.stringify(
      await Promise.all(all.map(async (one) => [one.text(), one.agents(), await marksOn(one)])),
    );
    for (const [from, to] of [
      [0, 1],
      [1, 2],
      [2, 0],
    ] as const) {
      await meets(all[from]!, all[to]!);
      await meets(all[to]!, all[from]!);
    }
    for (const one of all) await one.look();
    const now = JSON.stringify(
      await Promise.all(all.map(async (one) => [one.text(), one.agents(), await marksOn(one)])),
    );
    quiet = now === before ? quiet + 1 : 0;
  }
  assert.equal(quiet, 2, say("they go on for ever"));
  await check();
  const state = await Promise.all(
    all.map(async (one) => ({
      one,
      saved: await one.has("active"),
      waits: await one.has("pending"),
      no: [...(await one.has("declined")), ...(await one.has("forgotten"))],
    })),
  );
  for (const { one, saved } of state) {
    assert.deepEqual(rememberedIn(one.agents()).toSorted(), saved.toSorted(), say(`what ${one.name}'s bot reads`));
    assert.deepEqual(linesIn(one.text()).toSorted(), saved.toSorted(), say(`${one.name}'s file`));
    for (const line of saved)
      for (const two of state) {
        // A no to the same fact in other letters is an answer too.
        const known = [...two.saved, ...two.waits, ...two.no.filter((said) => said !== line)].map(foldText);
        assert.ok(
          known.includes(foldText(line)),
          say(`${two.one.name} never heard of "${line}", saved on ${one.name}`),
        );
      }
  }
  for (const line of LINES) {
    const last = word.get(markOf(lineKey(line)));
    const on = state.filter(({ saved }) => saved.includes(line)).map(({ one }) => one.name);
    if (last)
      assert.equal(on.length > 0, last[0] === 1, say(`the last word on "${line}" is ${last}, and it is on "${on}"`));
  }
}

test("whatever happens to three computers, they agree in the end, lose nothing saved, and take nothing without a yes", async () => {
  const from = Number(process.env.SYNC_SEED ?? 1);
  const wrong: string[] = [];
  for (let seed = from; seed < from + Number(process.env.SYNC_SEEDS ?? 25); seed++)
    await history(seed).catch((error: Error) => wrong.push(error.message));
  assert.equal(wrong.length, 0, wrong.slice(0, 4).join("\n\n"));
});
