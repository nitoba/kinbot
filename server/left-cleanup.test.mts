// What a deleted room left in T3 (left-cleanup.mts): Kinbot finishes a deletion just asked for, a button does the rest, and nothing that
// may be the owner's is ever stopped, moved or deleted.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { healthNeeds } from "../shared/health.mts";
import type { LateProjection } from "./late-work.mts";
import { createLeftCleanup, type FoundThread } from "./left-cleanup.mts";
import { createLeftThreads, FINISH_MS } from "./left-threads.mts";
import { testDir } from "./testdirs.mts";

const START = Date.parse("2026-12-24T12:00:00Z");
const ROOM = { threadId: "room-thread", slug: "ops", name: "#Finance", machine: "local" };
/** What the room said in it, before it was deleted. */
const said = { id: "m1", createdBy: "agent", creationSource: "server", createdAt: "2026-12-24T11:00:00Z" };
const typed = (createdAt?: string) => ({ id: "m2", createdBy: "user", creationSource: "web", createdAt });
const live = (id: string, more: Partial<FoundThread> = {}): FoundThread => ({
  id,
  title: "#Finance",
  status: "running",
  activeRunId: `run-${id}`,
  ...more,
});
const under = (parentThreadId: string, relationshipToParent = "subagent") => ({
  title: "Helper",
  lineage: { parentThreadId, relationshipToParent },
});

async function setup({ entry = ROOM as Partial<typeof ROOM> & { threadId: string; slug: string }, old = false } = {}) {
  const file = path.join(testDir("left-cleanup-"), "left-threads.json");
  const world = {
    now: START,
    machines: { local: [live("room-thread")] } as Record<string, FoundThread[]>,
    projections: { "room-thread": { messages: [said] } } as Record<string, LateProjection | Error>,
    rooms: new Set<string>(),
    bots: new Set(["ops-main"]),
    /** Which conversations a routine posts in, and whether it can be moved. */
    bound: new Set<string>(),
    stuckRoutines: false,
    /** What a machine refuses, and the ones that don't answer. */
    refuse: new Set<string>(),
    down: new Set<string>(),
    sent: [] as string[],
    moved: [] as string[],
    /** Something happens while T3 ends the runs. */
    meanwhile: () => {},
    /** Something happens as a conversation is read, or the routines are. */
    reading: (_id: string) => {},
  };
  if (old) writeFileSync(file, JSON.stringify({ version: 1, threads: { [entry.threadId]: entry.slug } }));
  const open = () =>
    createLeftThreads(
      file,
      () => {},
      () => world.now,
    );
  let left = open();
  if (!old) await left.add([entry]);
  const make = () =>
    createLeftCleanup({
      left,
      machines: async () => Object.keys(world.machines),
      threads: async (machine) => {
        if (world.down.has(machine)) throw new Error("T3 timed out");
        return world.machines[machine]!.map((thread) => ({ ...thread }));
      },
      projection: async (_machine, id) => {
        const seen = structuredClone(world.projections[id]) ?? { messages: [{ createdBy: "agent" }] };
        if (seen instanceof Error) throw seen;
        world.reading(id);
        return seen;
      },
      rooms: async () => {
        if (world.down.has("rooms")) throw new Error("rooms.json can't be read");
        return world.rooms;
      },
      bots: async () => world.bots,
      routines: async () => (world.reading("routines"), [...world.bound]),
      moveRoutines: async (threads) => {
        world.moved.push(...threads.map(({ threadId }) => threadId));
        if (!world.stuckRoutines) for (const { threadId } of threads) world.bound.delete(threadId);
      },
      dispatch: async (machine, { type, threadId }) => {
        world.sent.push(`${type} ${threadId} on ${machine}`);
        const all = world.machines[machine]!;
        const thread = all.find(({ id }) => id === threadId);
        if (!thread || world.refuse.has(type)) throw new Error("T3 refused");
        if (type === "thread.delete") return void (world.machines[machine] = all.filter((one) => one !== thread));
        thread.status = "idle";
        world.meanwhile();
      },
      pauseMs: 0,
      log: () => {},
    });
  let cleanup = make();
  return {
    world,
    file,
    get left() {
      return left;
    },
    get cleanup() {
      return cleanup;
    },
    async restart() {
      await left.add([]); // what is being written is
      left = open();
      cleanup = make();
    },
    /** What the button is shown for now. */
    shown: () => cleanup.checks()[0]?.action?.param,
    settled: () => left.list()[0]!.settled,
  };
}
const DELETE = "thread.delete room-thread on local";

test("a deletion just asked for is finished: what runs is stopped at any depth, routines move out, then it is deleted", async () => {
  const k = await setup();
  k.world.machines.local!.push(
    live("helper", under("room-thread")),
    live("deeper", under("helper")),
    live("owners", { title: "Mine" }),
  );
  k.world.bound = new Set(["deeper", "owners"]);
  await k.cleanup.pass();
  assert.deepEqual(k.world.sent, [
    "run.interrupt room-thread on local",
    "run.interrupt helper on local",
    "run.interrupt deeper on local",
    DELETE,
  ]);
  assert.deepEqual([...new Set(k.world.moved)], ["room-thread", "helper", "deeper"]);
  assert.deepEqual([...k.world.bound], ["owners"]);
  assert.equal(k.settled(), "deleted");
  assert.equal(k.left.has("room-thread"), true, "still on record for what it started");
  await k.restart();
  await k.cleanup.pass();
  assert.equal(k.world.sent.length, 4, "once");
});

test("by itself only for a while after it was asked, over a restart too; later, only with the button", async () => {
  assert.equal(FINISH_MS, 15 * 60_000);
  const k = await setup();
  k.world.refuse.add("thread.delete");
  await k.cleanup.pass();
  assert.deepEqual([k.world.sent.pop(), k.cleanup.checks()], [DELETE, []]);
  k.world.now += FINISH_MS - 1;
  await k.restart();
  await k.cleanup.pass();
  assert.equal(k.world.sent.pop(), DELETE, "the time runs from the deletion, not from the start");
  k.world.refuse.clear();
  k.world.now += 1;
  k.world.machines.local![0]!.status = "running";
  k.world.sent = [];
  for (let start = 0; start < 2; start++) {
    await k.restart();
    await k.cleanup.pass();
  }
  assert.deepEqual(k.world.sent, []);
  assert.equal(healthNeeds({ checks: k.cleanup.checks() }).length, 1);
  assert.equal(await k.cleanup.clear(k.shown()), "deleted");
  assert.deepEqual([k.world.sent.at(-1), k.cleanup.checks()], [DELETE, []]);
});

test("what an older version wrote down is never deleted without the button, idle, archived or running", async () => {
  const k = await setup({ old: true });
  k.world.machines.local![0] = live("room-thread", { status: "idle" });
  await k.cleanup.pass();
  assert.deepEqual([k.world.sent, k.cleanup.checks()], [[], []], "idle: in nobody's way");
  k.world.machines.local![0] = live("room-thread");
  k.world.machines.local!.push(live("helper", under("room-thread")));
  await k.cleanup.pass();
  assert.deepEqual(k.world.sent, []);
  const [row] = k.cleanup.checks();
  assert.match(row!.action!.confirm!, /deletes for good.*“#Finance” and 1 helper conversation it started/);
  assert.doesNotMatch(JSON.stringify(row), /T3/);
  assert.equal(await k.cleanup.clear(k.shown()), "deleted");
  assert.equal(k.world.sent.at(-1), DELETE);
});

test("the button does only what it named", async () => {
  const k = await setup({ old: true });
  await k.cleanup.pass();
  const before = k.shown();
  k.world.machines.local!.push(live("helper", under("room-thread")));
  await k.cleanup.pass();
  for (const shown of [before, undefined, ""]) assert.equal(await k.cleanup.clear(shown), "changed");
  assert.deepEqual(k.world.sent, []);
  k.world.refuse.add("thread.delete");
  assert.equal(await k.cleanup.clear(k.shown()), "failed");
  k.world.down.add("rooms");
  assert.equal(await k.cleanup.clear(k.shown()), "failed", "nothing is said to be done when the rooms can't be read");
  assert.equal(k.settled(), undefined);
});

type Kit = Awaited<ReturnType<typeof setup>>;
const OWNERS: [string, (k: Kit) => void][] = [
  [
    "the owner wrote in it after",
    (k) => (k.world.projections["room-thread"] = { messages: [said, typed("2026-12-24T12:00:01Z")] }),
  ],
  ["a message nobody knows when", (k) => (k.world.projections["room-thread"] = { messages: [said, typed()] })],
  ["it was renamed", (k) => (k.world.machines.local![0]!.title = "My plan")],
  ["it was pinned", (k) => (k.world.machines.local![0]!.pinnedAt = "2026-12-24T12:00:01Z")],
  ["it isn't Kinbot's", (k) => (k.world.projections["room-thread"] = { messages: [{ createdBy: "agent" }] })],
  ["it can't be read", (k) => (k.world.projections["room-thread"] = new Error("no projection"))],
  ["its messages aren't there", (k) => (k.world.projections["room-thread"] = {})],
  [
    "a helper's helper has the owner's words",
    (k) => {
      k.world.machines.local!.push(live("helper", under("room-thread")), live("deeper", under("helper")));
      k.world.projections.deeper = { messages: [typed("2026-12-24T12:05:00Z")] };
    },
  ],
  [
    "a helper can't be read",
    (k) => {
      k.world.machines.local!.push(live("helper", under("room-thread")));
      k.world.projections.helper = new Error("no projection");
    },
  ],
  [
    "a helper is pinned",
    (k) => k.world.machines.local!.push(live("helper", { ...under("room-thread"), pinnedAt: "x" })),
  ],
  [
    "a side conversation hangs from it",
    (k) => k.world.machines.local!.push(live("side", under("room-thread", "fork"))),
  ],
  [
    "a side chat hangs from a helper",
    (k) =>
      k.world.machines.local!.push(
        live("helper", under("room-thread")),
        live("side", { lineage: { parentThreadId: "helper", relationshipToParent: "subagent", sideChat: true } }),
      ),
  ],
  [
    "a room has a helper",
    (k) => {
      k.world.machines.local!.push(live("helper", under("room-thread")));
      k.world.rooms.add("helper");
    },
  ],
  ["it is a bot's own chat", (k) => k.world.bots.add("room-thread")],
];
for (const [what, change] of OWNERS)
  for (const old of [false, true])
    test(`left alone for good, ${old ? "with the button" : "by itself"}: ${what}`, async () => {
      const k = await setup({ old });
      if (old) await k.cleanup.pass();
      const shown = k.shown();
      change(k);
      // One with more in it than the button named is "changed", and looked at again.
      if (old) assert.equal(await k.cleanup.clear(shown), k.world.machines.local!.length > 1 ? "changed" : "kept");
      else await k.cleanup.pass();
      assert.deepEqual([k.world.sent, k.world.moved], [[], []]);
      assert.equal(k.settled(), "kept");
      await k.restart();
      k.world.now += FINISH_MS;
      await k.cleanup.pass();
      assert.deepEqual([k.world.sent, k.cleanup.checks()], [[], []]);
    });

test("the owner's words keep it whatever their date: a machine's clock may be behind", async () => {
  const k = await setup();
  k.world.projections["room-thread"] = { messages: [said, typed("2026-12-24T11:30:00Z")] };
  await k.cleanup.pass();
  assert.deepEqual([k.world.sent, k.settled()], [[], "kept"]);
});

test("a time that hasn't come is no time, and one that passed never comes back with the clock", async () => {
  const ahead = await setup();
  ahead.world.now -= 3_600_000; // written with the clock an hour ahead, then set right
  await ahead.cleanup.pass();
  ahead.world.now += 3_600_000 + 60_000;
  await ahead.restart();
  await ahead.cleanup.pass();
  assert.deepEqual(ahead.world.sent, []);
  const late = await setup();
  late.world.now += FINISH_MS;
  await late.cleanup.pass();
  late.world.now -= FINISH_MS - 60_000;
  await late.restart();
  await late.cleanup.pass();
  assert.deepEqual(late.world.sent, []);
  assert.equal(late.cleanup.checks().length, 1, "the button is there");
});

test("the time is looked at again right before the deletion: the computer may have slept", async () => {
  const k = await setup();
  k.world.meanwhile = () => void (k.world.now += FINISH_MS);
  await k.cleanup.pass();
  assert.deepEqual([k.world.sent, k.settled()], [["run.interrupt room-thread on local"], undefined]);
});

test("the last thing read before the deletion is the conversation itself, after the routines and its helpers", async () => {
  const k = await setup();
  k.world.machines.local!.push(live("helper", under("room-thread")));
  const order: string[] = [];
  k.world.reading = (id) => void order.push(id);
  await k.cleanup.pass();
  assert.equal(k.settled(), "deleted");
  assert.deepEqual(order.slice(-3), ["routines", "helper", "room-thread"]);
  for (const when of ["routines", "helper"]) {
    const again = await setup();
    again.world.machines.local!.push(live("helper", under("room-thread")));
    again.world.reading = (id) => {
      if (id === when) again.world.projections["room-thread"] = { messages: [said, typed()] };
    };
    await again.cleanup.pass();
    assert.deepEqual([again.settled(), again.world.sent.includes(DELETE)], ["kept", false], when);
  }
});

test("the button never touches a conversation it didn't name, one started since it was shown or while it works", async () => {
  const k = await setup({ old: true });
  await k.cleanup.pass();
  const shown = k.shown();
  k.world.machines.local!.push(live("helper", under("room-thread")));
  assert.equal(await k.cleanup.clear(shown), "changed");
  assert.deepEqual(k.world.sent, []);
  assert.notEqual(k.shown(), shown);
  assert.match(k.cleanup.checks()[0]!.message, /1 helper conversation/, "what there is now is offered");
  k.world.meanwhile = () => {
    if (k.world.machines.local!.length === 2) k.world.machines.local!.push(live("late", under("helper")));
  };
  assert.equal(await k.cleanup.clear(k.shown()), "failed");
  assert.equal(/late|thread\.delete/.test(k.world.sent.join()), false);
});

test("a word written while the runs end is seen before the deletion", async () => {
  const k = await setup();
  k.world.meanwhile = () => (k.world.projections["room-thread"] = { messages: [said, typed("2026-12-24T12:00:02Z")] });
  await k.cleanup.pass();
  assert.deepEqual(k.world.sent, ["run.interrupt room-thread on local"]);
  assert.equal(k.settled(), "kept");
});

test("a room that still has it, rooms that can't be read and a routine that stays leave it whole, to be tried again", async () => {
  const k = await setup();
  k.world.rooms.add("room-thread");
  await k.cleanup.pass();
  k.world.rooms.clear();
  k.world.down.add("rooms");
  await k.cleanup.pass();
  assert.deepEqual(k.world.sent, []);
  k.world.down.clear();
  k.world.machines.local!.push(live("helper", under("room-thread")));
  k.world.bound.add("helper");
  k.world.stuckRoutines = true;
  await k.cleanup.pass();
  assert.equal(k.world.sent.join().includes(DELETE), false);
  assert.equal(k.settled(), undefined);
  k.world.stuckRoutines = false;
  await k.cleanup.pass();
  assert.equal(k.settled(), "deleted");
});

test("each is deleted on its own machine, and only that machine's word says it is gone", async () => {
  const k = await setup({ entry: { ...ROOM, machine: "nas" } });
  k.world.machines = { local: [], nas: [live("room-thread")] };
  k.world.down.add("nas");
  await k.cleanup.pass();
  assert.deepEqual([k.world.sent, k.settled()], [[], undefined], "away: nobody said it is gone");
  k.world.down.clear();
  await k.cleanup.pass();
  assert.equal(k.world.sent.at(-1), "thread.delete room-thread on nas");
  assert.equal(k.settled(), "deleted");
  const moved = await setup();
  moved.world.machines = { local: [], nas: [live("room-thread")], pi: [] };
  moved.world.down.add("nas");
  await moved.cleanup.pass();
  assert.equal(moved.settled(), undefined, "one that may have it is away");
  moved.world.down.clear();
  await moved.cleanup.pass();
  assert.equal(moved.world.sent.at(-1), "thread.delete room-thread on nas", "its bot changed machines");
  const gone = await setup();
  gone.world.machines = { local: [], nas: [] };
  await gone.cleanup.pass();
  assert.equal(gone.settled(), "deleted", "every machine said it has none");
  const lost = await setup({ entry: { threadId: "room-thread", slug: "ops" } });
  lost.world.machines = { local: [], nas: [] };
  await lost.cleanup.pass();
  assert.equal(lost.settled(), undefined, "with no machine on record, none can say so");
});

test("a private chat's code is never shown, and an older version still reads the file", async () => {
  const k = await setup({ old: true });
  k.world.machines.local![0]!.title = "#a-sos-0123456789ab";
  await k.cleanup.pass();
  const [row] = k.cleanup.checks();
  assert.match(row!.message, /deleted: a private chat\./);
  assert.doesNotMatch(JSON.stringify(row), /a-sos/);
  await k.cleanup.clear(k.shown());
  assert.deepEqual(JSON.parse(readFileSync(k.file, "utf8")).threads, { "room-thread": "ops" });
});
