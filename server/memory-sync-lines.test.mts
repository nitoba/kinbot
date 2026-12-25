// A bot's memory between linked computers (#444): the real sync and ledgers, with the network in between made up.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MEMORY_SETTINGS, MAX_PENDING } from "../shared/memory-review.mts";
import { UNREADABLE, type Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { createMemoryLines, readMarks } from "./memory-sync-lines.mts";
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
function computer(name: string, { older = false } = {}) {
  const root = testDir(`kinbot-lines-${name}-`);
  const botsRoot = path.join(root, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  mkdirSync(appDir, { recursive: true });
  const bot = { slug: "atlas", botDir: path.join(botsRoot, "atlas") };
  const file = path.join(bot.botDir, "memory", "MEMORY.md");
  const profile = path.join(bot.botDir, ".bot", "bot.json");
  const ledgerFile = path.join(root, "keys", "atlas.json");
  const settings = { ...DEFAULT_MEMORY_SETTINGS };
  const ledger = createMemoryLedger({ dir: path.dirname(ledgerFile), now: () => new Date((time += 1000)) });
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
          botOf: async (slug) => (slug === "atlas" && existsSync(profile) ? bot : null),
          ledgerOf: ledger.snapshot,
          takes: async () => settings.mode !== "off",
        }),
    fetcher: async (url, init = {}) => {
      const [at, there] = [new URL(url), fetcher.of!];
      if (at.pathname.endsWith("/manifest"))
        return Response.json({
          files: await there.sync.manifest(),
          ...(there.older ? {} : JSON.parse(JSON.stringify(await there.sync.memories()))),
        });
      if (init.method === "PUT") {
        const body = JSON.parse(String(init.body));
        const bytes = Buffer.from(body.contentBase64, "base64");
        const marks = there.older ? null : readMarks(body.marks);
        return Response.json({
          applied: await there.sync.applyIncomingFile(body.path, bytes, body.mtimeMs, body.epoch, { marks }),
        });
      }
      const found = await there.sync.readSyncFile(at.searchParams.get("path")!);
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
    look: async () => {
      if (existsSync(file)) await ledger.reconcile(bot, settings, async () => UNREADABLE);
    },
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
