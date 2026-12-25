// Which conversation has the owner's part of a bot's memory, when the split happens, and what the bot's own calls save where.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { MemoryReader } from "../shared/memory-review.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { createMemoryReview } from "./memory-review.mts";
import { createOwnMemory, type OwnMemory } from "./own-memory.mts";
import { createMemorySide, createOwnMemoryWire, routinesFrom } from "./own-memory-wire.mts";
import { forOthers } from "./own-memory-elsewhere.mts";
import type { BoundTask } from "./room-routines.mts";
import { testDir } from "./testdirs.mts";

const threads = [
  { id: "main" },
  { id: "helper", lineage: { parentThreadId: "main" } },
  { id: "room" },
  { id: "room-helper", lineage: { parentThreadId: "room" } },
  { id: "room-copy", lineage: { parentThreadId: "room-helper" } },
  { id: "routine" },
  { id: "tidy" },
  { id: "lost" },
];
const sideOf = (over: Partial<Parameters<typeof createMemorySide>[0]> = {}) =>
  createMemorySide({
    threads: async () => threads,
    rooms: async () => ["room"],
    whose: async (_slug, id) => (id === "lost" ? "unknown" : id === "persons" ? "people" : "owner"),
    mainOf: async () => "main",
    tidies: async () => ["task-tidy"],
    writtenIn: async (id) => ({
      runs: [],
      messages: [{ scheduledTaskId: id === "tidy" ? "task-tidy" : "task-other" }],
    }),
    ...over,
  });

test("only a conversation of the owner's outside every room has the owner's part", async () => {
  const side = sideOf();
  const answers = Object.fromEntries(
    await Promise.all([...threads.map(({ id }) => id), "persons"].map(async (id) => [id, await side("atlas", id)])),
  );
  assert.deepEqual(answers, {
    main: "mine",
    helper: "mine",
    routine: "mine",
    // A room, also one only the owner reads now, with what was started or copied from it.
    room: "common",
    "room-helper": "common",
    "room-copy": "common",
    // It rewrites the files of the bot's folder.
    tidy: "common",
    persons: "common",
    lost: null,
  });
  assert.equal(await sideOf({ writtenIn: async () => null })("atlas", "routine"), null, "one T3 can't show");
  await assert.rejects(sideOf({ threads: async () => Promise.reject(new Error("T3 is away")) })("atlas", "main"));
});

const ANA: MemoryReader = { id: "ana", name: "Ana", color: null, rooms: ["Financeiro"], alone: true, manages: false };
function world() {
  const root = testDir("own-wire-");
  const keysDir = path.join(root, "keys");
  const botDir = path.join(root, "bots", "atlas");
  mkdirSync(path.join(botDir, "memory"), { recursive: true });
  mkdirSync(keysDir);
  writeFileSync(path.join(botDir, "memory", "MEMORY.md"), "# Atlas memory\n\n- Something old\n");
  const state = {
    readers: [] as MemoryReader[] | null,
    serves: true,
    side: "mine" as "mine" | "common" | null,
    busy: false,
    alone: true,
    tasks: [] as BoundTask[],
    saved: [] as Record<string, unknown>[],
    rested: [] as string[],
    /** The status of the last answer. */
    answered: 0,
    evidence: {
      readable: true,
      origin: { kind: "chat", label: "x", threadId: "t" },
      outside: [],
      runId: null,
    } as Evidence,
  };
  const bot = { slug: "atlas", botDir };
  const wire = () => {
    const review = createMemoryReview({
      keysDir,
      sharedFile: path.join(root, "shared.md"),
      botOf: async (slug) => (slug === "atlas" ? bot : null),
      evidence: async () => state.evidence,
      own: {
        memory: () => own,
        place: async () => state.side,
        alone: async () => state.alone,
        sharedAsks: async () => true,
        asks: () => true,
        split: async () => null,
      },
      send: () => {},
      readBody: async () => ({}),
      requireJson: () => {},
      checkOrigin: () => true,
    });
    const own: OwnMemory = createOwnMemory({
      dir: path.join(keysDir, "bot-memory"),
      apartFile: path.join(root, "apart"),
      common: review.ledger,
      mine: createMemoryLedger({
        dir: path.join(keysDir, "bot-memory-ledger"),
        sharedFile: path.join(root, "shared.md"),
      }),
      botOf: async (slug) => (slug === "atlas" ? { ...bot, name: "Atlas", folder: botDir } : null),
      isOwners: async () => state.side === "mine",
      heard: async () => null,
      rewrite: async () => {},
      talks: async () => ({ people: ["t-room"], owners: ["t-open"] }),
    });
    const wired = createOwnMemoryWire({
      own,
      world: {
        bots: async () => [{ slug: "atlas" }],
        readers: async () => state.readers,
        serves: async () => state.serves,
        place: async () => state.side,
        sessions: {
          open: async () => [],
          rest: async (_slug, id) => (state.busy ? false : (state.rested.push(id), true)),
        },
        tasks: async () => state.tasks,
        upsert: async (_slug, task) => state.saved.push(task),
      },
      send: (_res, status) => void (state.answered = status),
      readBody: async (req) => (req as { body?: unknown }).body ?? {},
      requireJson: () => {},
      checkOrigin: () => true,
    });
    return { review, own, wire: wired };
  };
  return { root, bot, botDir, state, ...wire() };
}
const remember = async (w: ReturnType<typeof world>, text: string, more: object = {}, conversation?: string) => {
  const answer = (await w.review.tools.call(
    "memory_remember",
    { text, ...more },
    {
      auth: { botSlug: "atlas", ...(conversation ? { conversation } : {}) },
      botFor: async () => ({ slug: "atlas" }) as never,
    },
  )) as { content: { text: string }[] };
  return answer.content[0]!.text;
};
const KEY = "a".repeat(64);

test("no list of routines yet isn't having none", async () => {
  let listed: { id: string; projectId: string; threadId: string | null }[] | null = null;
  let up = false;
  const list = [
    { id: "room", projectId: "p", threadId: "t-room" },
    { id: "free", projectId: "p", threadId: null },
    { id: "other", projectId: "q", threadId: "t-q" },
  ];
  const routinesOf = routinesFrom(
    () => listed,
    async () => {
      if (!up) throw new Error("T3 is starting");
      return list;
    },
  );
  await assert.rejects(routinesOf("p"));
  up = true;
  assert.deepEqual(await routinesOf("p"), [{ id: "room", threadId: "t-room" }]);
  up = false;
  listed = [];
  assert.deepEqual(await routinesOf("p"), [], "T3 said there are none");
});

test("the memory stays one while nobody else reaches the bot, or while it can't work for them", async () => {
  const w = world();
  await w.wire.look();
  assert.equal(w.own.apart("atlas"), false);
  w.state.readers = null; // it can't be told: nothing is done on a guess
  await w.wire.look();
  assert.equal(w.own.apart("atlas"), false);
  w.state.readers = [ANA];
  w.state.serves = false;
  await w.wire.look();
  await w.wire.ensure("atlas");
  assert.equal(w.own.apart("atlas"), false);
  assert.equal(await w.wire.split("atlas"), null);
  w.state.serves = true;
  await w.wire.look();
  assert.equal(w.own.phase("atlas"), "separate");
  assert.deepEqual((await w.wire.split("atlas"))!.who, ["Ana"]);
});

test("where a line goes is the conversation's to say, and one nobody can place waits for the owner in the owner's part", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.look();
  await w.own.open(KEY, "atlas", "t");
  const at = async () => {
    const texts = async (ledger: typeof w.own.mine, bot: { slug: string; botDir: string }) =>
      (await ledger.snapshot(bot)).entries
        .filter((one) => one.status !== "forgotten")
        .map((one) => `${one.status}: ${one.text}`);
    return { mine: await texts(w.own.mine, w.own.ownBot("atlas")), common: await texts(w.review.ledger, w.bot) };
  };
  assert.match(await remember(w, "One of the owner's", {}, KEY), /"saved"/);
  w.state.side = "common";
  assert.match(await remember(w, "One of a room's"), /"saved"/);
  assert.match(
    await remember(w, "One of a room's again", {}, KEY),
    /"saved"/,
    "the key of a conversation that is a room's now",
  );
  w.state.side = null;
  assert.match(await remember(w, "One nobody can place"), /"pending"/);
  w.state.evidence = { readable: false, origin: null, outside: [], runId: null };
  w.state.side = "common";
  assert.match(await remember(w, "One T3 says nothing of"), /"pending"/);
  assert.deepEqual(await at(), {
    mine: [
      "active: Something old",
      "active: One of the owner's",
      "pending: One nobody can place",
      "pending: One T3 says nothing of",
    ],
    common: ["active: One of a room's", "active: One of a room's again"],
  });
  assert.doesNotMatch(readFileSync(path.join(w.botDir, "memory", "MEMORY.md"), "utf8"), /owner|old|nobody|T3/);
});

test("a refusal in a room says nothing of the owner's part", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.look();
  const mine = w.own.ownBot("atlas");
  const add = async (text: string) => {
    const added = await w.own.mine.add(mine, { text });
    assert.ok(added.ok);
    return added.entry.id;
  };
  await add("The contract ends in March");
  await w.own.mine.forget(mine, await add("The old address"));
  w.state.side = "common";
  // Known to the owner alone, it is as new here as anything.
  const plain = await remember(w, "Something else entirely");
  assert.equal(await remember(w, "The contract ends in March"), plain);
  // Taken out by the owner, it doesn't come back by itself: it waits, in the words of anything that does.
  w.state.evidence = {
    ...w.state.evidence,
    outside: [{ outside: "web", label: "evil.test", turnsAgo: 0 }] as Evidence["outside"],
  };
  const waits = /It waits for the user's yes|waits for the user's yes before it is saved/;
  assert.match(await remember(w, "Read on a page"), waits);
  w.state.evidence = { ...w.state.evidence, outside: [] };
  const answer = await remember(w, "the OLD address");
  assert.match(answer, waits);
  assert.doesNotMatch(answer, /removed|earlier|owner|forg/i);
});

test("the bot corrects and takes out a line of its own on either side, and only in the owner's conversations", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.look();
  await w.own.open(KEY, "atlas", "t");
  const at = async () => {
    const texts = async (ledger: typeof w.own.mine, bot: { slug: string; botDir: string }) =>
      (await ledger.snapshot(bot)).entries.filter((one) => one.status === "active").map((one) => one.text);
    return [await texts(w.own.mine, w.own.ownBot("atlas")), await texts(w.review.ledger, w.bot)];
  };
  await remember(w, "The price is 5", {}, KEY);
  w.state.side = "common";
  await remember(w, "Reports go out as PDF");
  w.state.side = "mine";
  const old = "Something old";
  assert.deepEqual(await at(), [[old, "The price is 5"], ["Reports go out as PDF"]]);
  assert.match(await remember(w, "The price is 7", { instead: "- the price is 5" }, KEY), /Corrected/);
  assert.deepEqual(await at(), [[old, "The price is 7"], ["Reports go out as PDF"]]);
  assert.doesNotMatch(await w.own.snapshot("atlas"), /is 5/);

  // Without the key it finds no more there than in a memory that never had it, and in people's conversations it changes nothing.
  const nothing = await remember(w, "", { instead: "Never said" });
  assert.equal(await remember(w, "", { instead: "The price is 7" }), nothing);
  w.state.alone = false;
  const refused = await remember(w, "", { instead: "Reports go out as PDF" });
  assert.equal(await remember(w, "", { instead: "The price is 7" }), refused);
  assert.match(refused, /"refused"/);
  assert.doesNotMatch(refused, /owner|part/i);
  w.state.alone = true;

  // What waits for a yes, or is the owner's own words, leaves the old line where it is.
  w.state.evidence = {
    ...w.state.evidence,
    outside: [{ outside: "web", label: "evil.test", turnsAgo: 0 }] as Evidence["outside"],
  };
  assert.match(await remember(w, "The price is 9", { instead: "The price is 7" }, KEY), /"pending"/);
  w.state.evidence = { ...w.state.evidence, outside: [] };
  await w.own.mine.add(w.own.ownBot("atlas"), { text: "My own words" });
  assert.match(await remember(w, "", { instead: "My own words" }, KEY), /"refused"/);
  assert.deepEqual(await at(), [[old, "The price is 7", "My own words"], ["Reports go out as PDF"]]);

  assert.match(await remember(w, "", { instead: "The price is 7" }, KEY), /Taken out/);
  const told = await remember(w, "Reports go out as slides", { instead: "Reports go out as PDF" }, KEY);
  assert.match(told, /only your owner's now/, "the rooms knew the old one, and don't know the new");
  assert.match(await remember(w, "", { instead: "Reports go out as slides" }, KEY), /Taken out/);
  assert.deepEqual(await at(), [[old, "My own words"], []]);
});

test("what a person confirmed or the owner wrote waits for a split that is on, and is lost to none", async () => {
  const w = world();
  w.state.readers = [ANA];
  // The split stops half way: the memory is on neither side as far as anybody is told, and nothing is saved in one that would go.
  const { fill } = w.own.mine;
  w.own.mine.fill = async () => {
    throw new Error("the disk is full");
  };
  await assert.rejects(w.wire.ensure("atlas"));
  const confirm = () => w.review.rememberConfirmed("atlas", { text: "Ana prefers e-mail" }, { name: "Ana" });
  const file = path.join(w.botDir, "memory", "MEMORY.md");
  const editor = () =>
    w.review.ownerSave({} as never, w.bot, async (input) => {
      const before = readFileSync(file, "utf8");
      const written = `${before}- Written by the owner\n`;
      writeFileSync(file, written);
      await input.adopt?.(written, before);
      return { ok: true } as never;
    });
  await assert.rejects(confirm());
  await assert.rejects(editor());
  w.own.mine.fill = fill;
  assert.equal((await confirm()).result, "saved");
  await editor();
  await w.review.reconcile(w.bot);
  const { entries } = await w.review.ledger.snapshot(w.bot);
  assert.deepEqual(
    entries.map((entry) => [entry.text, entry.common]),
    [
      ["Ana prefers e-mail", true],
      ["Written by the owner", true],
    ],
  );
});

test("a look at who came in, as the owner puts the memory together, doesn't split it again", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.ensure("atlas");
  assert.equal(w.own.phase("atlas"), "separate");
  w.state.readers = [];
  const joining = w.own.join("atlas");
  while (w.own.phase("atlas") === "separate") await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.own.phase("atlas"), "joining");
  await Promise.all([w.wire.look(), joining]);
  assert.equal(w.own.phase("atlas"), null);
});

test("a joining that fails says so, and trying again ends it: the memory isn't split again", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.ensure("atlas");
  w.state.readers = [];
  const { give } = w.review.ledger;
  w.review.ledger.give = async () => {
    throw new Error("the disk is full");
  };
  const ask = async (what: string) => {
    const req = { method: "POST", headers: {}, body: { do: what } };
    await w.wire.handle(req as never, {} as never, new URL("http://x/api/own-memory/atlas/split"));
    return w.state.answered;
  };
  assert.equal(await ask("join"), 500);
  const stopped = async () => {
    const { phase, joining } = (await w.wire.split("atlas"))!;
    return [phase, joining];
  };
  assert.deepEqual(await stopped(), ["failed", true]);
  await w.wire.look();
  assert.deepEqual(await stopped(), ["failed", true], "also when it is tried by itself");
  w.review.ledger.give = give;
  // Who talks to it can't be told: it is neither ended nor split again.
  w.state.readers = null;
  assert.equal(await ask("again"), 500);
  await w.wire.look();
  assert.equal(w.own.phase("atlas"), "joining");
  w.state.readers = [];
  assert.equal(await ask("again"), 200);
  assert.equal(await w.wire.split("atlas"), null, "one again");
  assert.equal(w.own.apart("atlas"), false);
});

test("a line forgotten while it changes sides is forgotten where it ends up", async () => {
  const w = world();
  w.state.readers = [ANA];
  await w.wire.look();
  const mine = w.own.ownBot("atlas");
  const added = await w.own.mine.add(mine, { text: "The old address" });
  assert.ok(added.ok);
  const { id } = added.entry;
  // The line is asked to move after it was found on the owner's side and before it is forgotten there.
  const { forget } = w.own.mine;
  let reached: (() => void) | undefined;
  const there = new Promise<void>((resolve) => (reached = resolve));
  w.own.mine.forget = async (...args) => {
    reached?.();
    await new Promise((resolve) => setTimeout(resolve, 200));
    return forget(...args);
  };
  const asked = w.review.handle(
    { method: "POST", headers: {} } as never,
    {} as never,
    new URL(`http://x/api/bots/atlas/memory/entries/${id}/forget`),
  );
  await there;
  await Promise.all([w.own.makeCommon("atlas", new Set([id])), asked]);
  const active = [
    ...(await w.own.mine.snapshot(mine)).entries,
    ...(await w.review.ledger.snapshot(w.bot)).entries,
  ].filter((one) => one.id === id && one.status === "active");
  assert.deepEqual(active, []);
});

test("a fact for every bot from the owner's conversation asks first; from a room it is as before", async () => {
  const w = world();
  const shared = () => {
    try {
      return readFileSync(path.join(w.root, "shared.md"), "utf8");
    } catch {
      return "";
    }
  };
  assert.match(await remember(w, "All should know", { everyBot: true }), /"pending"/, "also while the memory is one");
  w.state.readers = [ANA];
  await w.wire.look();
  await w.own.open(KEY, "atlas", "t");
  assert.match(await remember(w, "All of them too", { everyBot: true }, KEY), /"pending"/);
  assert.equal(shared(), "");
  assert.equal(
    (await w.review.ledger.snapshot(w.bot)).entries.length,
    0,
    "who manages the bot sees none of it waiting",
  );
  w.state.side = "common";
  assert.match(await remember(w, "Everybody heard this", { everyBot: true }), /"saved"/);
  assert.match(shared(), /Everybody heard this/);
});

test("what was open before the split starts again: the owner's with a key, the rooms' from nothing", async () => {
  const w = world();
  w.state.readers = [ANA];
  w.state.busy = true;
  const task = { id: "task", threadId: "t-room", threadMode: "continue", enabled: true, title: "x" };
  w.state.tasks = [task, { id: "other", threadId: "t-else", threadMode: "continue" }];
  await w.wire.look();
  await w.wire.sweep();
  assert.deepEqual(w.own.state("atlas")!.stale, ["t-open"], "one at work is left to end");
  assert.deepEqual(
    w.state.saved.map(({ id, threadMode, enabled }) => [id, threadMode, enabled]),
    [["task", "fresh_session", true]],
  );
  w.state.busy = false;
  w.state.tasks = [];
  await w.wire.sweep();
  assert.deepEqual([w.own.state("atlas")!.stale, w.state.rested], [[], ["t-open"]]);
  assert.equal(await w.wire.startsOver.needs("atlas", "t-room"), true);
  await w.wire.startsOver.done("atlas", "t-room");
  assert.equal(await w.wire.startsOver.needs("atlas", "t-room"), false);
  // One of the owner's that a person's routine runs in from now on had the owner's part.
  await w.own.open(KEY, "atlas", "t-mine");
  await w.wire.sweep();
  assert.equal(await w.wire.startsOver.needs("atlas", "t-mine"), false);
  w.state.side = "common";
  await w.wire.sweep();
  assert.equal(await w.wire.startsOver.needs("atlas", "t-mine"), true);
});

const fileWith = (memory: string) => `Be kind.\n${memory}\nAfter.\n`;
test("another computer always gets some instructions, never with more of the memory than what is common", () => {
  const block = "<memory>\n- common\n</memory>";
  assert.equal(forOthers(fileWith(block), block), fileWith(block));
  for (const [memory, common] of [
    [block, null],
    ["<memory>\n- PRIVATE\n</memory>", block],
  ] as const) {
    const given = forOthers(fileWith(memory), common);
    assert.match(given, /Be kind\.[\s\S]*After\./);
    assert.doesNotMatch(given, /memory|common|PRIVATE/);
  }
});
