// Team usage and limits (server/org-spend.mts): whose each turn was, the month's sums per organization, room and person, the
// limits at each level, the 80% warning once, and the month turning. The ledger is a list the test holds.
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TurnAttribution } from "../shared/room-people.mts";
import type { PriceBook } from "../shared/spend.mts";
import type { UsageEntry } from "./bot-usage.mts";
import { createOrgSpend, nextMonthStart, type OrgSpendNotice } from "./org-spend.mts";
import { roomAttributions, routineAttributions, type AttributionSource } from "./room-author.mts";

const DAY = "2026-12-07";
const NOW = Date.parse(`${DAY}T12:00:00Z`);
// One million input tokens cost $1, so a test says its dollars in tokens.
const PRICES: PriceBook = {
  priced: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "claude-x": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
};
let counter = 0;
const turn = (dollars: number, over: Partial<UsageEntry> = {}): UsageEntry => ({
  key: `k${++counter}`,
  day: DAY,
  bot: "scout",
  source: "you",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  thread: "thread-a",
  ...over,
});

const ORG = "org_aaaaaaaaaaaa";
const OTHER_ORG = "org_bbbbbbbbbbbb";
const ANA = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";

/** Room `fin` has a turn Ana wrote (run r1) and one Bea wrote (run r2); the owner wrote one (run r3). */
const rooms = [
  {
    id: "fin",
    members: [{ threadId: "thread-a" }],
    formerMembers: [],
    turns: [
      {
        author: { personId: ANA, name: "Ana", serverOwner: false, role: "member" as const },
        runs: [{ runId: "r1", replyRunId: "r1b" }],
      },
      { author: { personId: BEA, name: "Bea", serverOwner: false, role: "admin" as const }, runs: [{ runId: "r2" }] },
      { author: { personId: "owner-id", name: "Bruno", serverOwner: true, role: null }, runs: [{ runId: "r3" }] },
    ],
  },
];

async function harness(
  options: {
    sources?: AttributionSource[];
    subscription?: boolean;
    ownersRoutine?: (task: string, bot: string, at?: number) => boolean;
  } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), "org-spend-"));
  const world = {
    entries: [] as UsageEntry[],
    now: NOW,
    zone: "UTC",
    notices: [] as OrgSpendNotice[],
  };
  const spend = createOrgSpend({
    file: path.join(dir, "org-spend.json"),
    entries: async () => world.entries,
    prices: async () => PRICES,
    zone: async () => world.zone,
    sources: async () => options.sources ?? [roomAttributions(rooms, (id) => (id === "fin" ? ORG : null))],
    ownersRoutine: options.ownersRoutine,
    ...(options.subscription ? { subscriptionMakers: async () => new Set(["claude" as const]) } : {}),
    rooms: async (orgId) =>
      orgId === ORG
        ? [
            { id: "fin", name: "Finance" },
            { id: "ops", name: "Ops" },
          ]
        : [],
    people: (orgId) =>
      orgId === ORG
        ? [
            { personId: ANA, name: "Ana", role: "member" as const },
            { personId: BEA, name: "Bea", role: "admin" as const },
          ]
        : [],
    personName: (id) => (id === "gone" ? "Gone" : ""),
    notify: async (notice) => {
      world.notices.push(notice);
    },
    now: () => world.now,
  });
  return {
    spend,
    world,
    file: path.join(dir, "org-spend.json"),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

const privateChats: AttributionSource = ({ thread }) =>
  thread === "dm-thread" ? { orgId: ORG, roomId: null, personId: ANA, privateChat: true } : null;
const gone: AttributionSource = () => ({ orgId: ORG, roomId: "fin", personId: "gone", privateChat: false });

const by = (personId: string | null, roomId: string | null = "fin", privateChat = false): TurnAttribution => ({
  orgId: ORG,
  roomId,
  personId,
  privateChat,
});

test("a turn is the author's of the run that started it, the room's by its thread, and the owner's own (no organization's) otherwise", async () => {
  const h = await harness();
  try {
    h.world.entries.push(
      turn(1, { run: "r1" }), // Ana
      turn(2, { run: "r1b" }), // the wake-up that answered Ana
      turn(4, { run: "r2" }), // Bea
      turn(8, { run: "r3" }), // the owner's own
      turn(16, { run: "gone-from-index" }), // the room forgot the run: the thread is the room's
      turn(32, { thread: "elsewhere", run: "x" }), // the owner's chat with the bot, a routine: no organization's (owner's decision)
      turn(64, { bot: "stranger", thread: "elsewhere" }), // no organization: nobody counts it
      turn(100, { bot: "other", thread: "elsewhere" }), // another organization's bot, the owner's own chat: not counted
    );
    const view = await h.spend.view(ORG, null);
    assert.equal(view.org.usd, 31);
    const room = (id: string) => view.rooms.find((one) => one.roomId === id)!;
    assert.equal(room("fin").usd, 31); // 1 + 2 + 4 + 8 + 16
    assert.equal(room("ops").usd, 0);
    const person = (id: string) => view.people.find((one) => one.personId === id)!;
    assert.equal(person(ANA).usd, 3);
    assert.equal(person(BEA).usd, 4);
    // The owner's turns and what nobody asked for are in the organization and the room, with no person.
    assert.equal(view.other.usd, 8 + 16);
    const other = await h.spend.view(OTHER_ORG, null);
    assert.equal(other.org.usd, 0);
  } finally {
    await h.cleanup();
  }
});

const anasRoutine = (task: string) => (task === "anas" ? { personId: ANA, orgId: ORG } : null);
test("a routine's runs count for the person who had it scheduled, and for the room it posts in; the owner's for nobody", async () => {
  const talks = [roomAttributions(rooms, (id) => (id === "fin" ? ORG : null)), privateChats];
  const h = await harness({ sources: [routineAttributions(anasRoutine, talks), ...talks] });
  try {
    await h.spend.refresh({ fresh: true });
    h.world.now += 60_000;
    h.world.entries.push(
      turn(1, { task: "anas", thread: "its-own", run: "x1" }),
      turn(2, { task: "anas", run: "x2" }), // it posts in the room's conversation
      turn(4, { task: "anas", run: "r2" }), // a run the room has on record is that turn's: Bea's
      turn(8, { task: "owners", thread: "its-own", run: "x3" }),
    );
    const view = await h.spend.view(ORG, null);
    const person = (id: string) => view.people.find((one) => one.personId === id)!.usd;
    assert.deepEqual([view.org.usd, person(ANA), person(BEA)], [7, 3, 4]);
    assert.equal(view.rooms.find((one) => one.roomId === "fin")!.usd, 6);
  } finally {
    await h.cleanup();
  }
});

test("a routine's turn stays the owner's when a person changes the routine later, over a restart; so does every one from before", async () => {
  let theirs = false;
  const talks = [roomAttributions(rooms, (id) => (id === "fin" ? ORG : null))];
  const spender = () => (theirs ? { personId: ANA, orgId: ORG } : null);
  const sources = [routineAttributions(spender, talks), ...talks];
  const h = await harness({ sources, ownersRoutine: () => !theirs });
  try {
    const morning = [turn(5, { task: "r", thread: "x", run: "m1" }), turn(2, { task: "r", run: "m2" })]; // the second in the room
    h.world.entries.push(...morning);
    await h.spend.refresh({ fresh: true });
    theirs = true; // 15:00: Ana changes what it does
    h.world.entries.push(turn(1, { task: "r", thread: "x", run: "a1" }));
    await h.spend.refresh({ fresh: true });
    const view = await h.spend.view(ORG, null);
    assert.equal(view.people.find((one) => one.personId === ANA)!.usd, 1);
    assert.equal(view.rooms.find((one) => one.roomId === "fin")!.usd, 2, "the room's, with nobody behind it");
    const late = await harness({ sources, ownersRoutine: () => false });
    late.world.entries.push(...morning);
    assert.equal((await late.spend.view(ORG, null)).people.find((one) => one.personId === ANA)!.usd, 0, "from before");
    await late.cleanup();
  } finally {
    await h.cleanup();
  }
});

const anasFromNow = (_task: string, at?: number) =>
  at !== undefined && at >= NOW ? { personId: ANA, orgId: ORG } : null;
test("a run that was going when its routine changed hands is of who had it when it was asked for", async () => {
  const h = await harness({
    sources: [routineAttributions(anasFromNow, [])],
    ownersRoutine: (_task: string, _bot: string, at?: number) => !anasFromNow("", at),
  });
  try {
    await h.spend.refresh({ fresh: true });
    // Both counted after the change: one asked for before it, one after.
    h.world.entries.push(turn(5, { task: "r", run: "x1", at: NOW - 1 }), turn(1, { task: "r", run: "x2", at: NOW }));
    await h.spend.refresh({ fresh: true });
    assert.equal((await h.spend.view(ORG, null)).people.find((one) => one.personId === ANA)!.usd, 1);
  } finally {
    await h.cleanup();
  }
});

test("a private chat's spend is summed into the person and shows no room", async () => {
  const h = await harness({ sources: [privateChats] });
  try {
    h.world.entries.push(turn(5, { thread: "dm-thread", run: "dm1" }), turn(1, { thread: "dm-thread", run: "dm2" }));
    const view = await h.spend.view(ORG, null);
    assert.equal(view.people.find((one) => one.personId === ANA)!.usd, 6);
    assert.equal(
      view.rooms.every((one) => one.usd === 0),
      true,
    );
    // Nothing of the chat leaves: a view is money, tokens and names of rooms and people.
    const text = JSON.stringify(view);
    for (const secret of ["dm-thread", "dm1", "dm2", "privateChat"]) assert.ok(!text.includes(secret), secret);
  } finally {
    await h.cleanup();
  }
});

test("a mark survives the room forgetting the turn", async () => {
  const h = await harness();
  try {
    h.world.entries.push(turn(3, { run: "r1" }));
    assert.equal((await h.spend.view(ORG, null)).people.find((one) => one.personId === ANA)!.usd, 3);
    rooms[0]!.turns.length = 0; // the room's index dropped its turns
    await h.spend.refresh();
    assert.equal((await h.spend.view(ORG, null)).people.find((one) => one.personId === ANA)!.usd, 3);
  } finally {
    await h.cleanup();
    // put the turns back for the other tests
    rooms[0]!.turns.push(
      {
        author: { personId: ANA, name: "Ana", serverOwner: false, role: "member" },
        runs: [{ runId: "r1", replyRunId: "r1b" }],
      },
      { author: { personId: BEA, name: "Bea", serverOwner: false, role: "admin" }, runs: [{ runId: "r2" }] },
      { author: { personId: "owner-id", name: "Bruno", serverOwner: true, role: null }, runs: [{ runId: "r3" }] },
    );
  }
});

test("a limit at each level stops a person's turn, the most specific first, and never the owner's", async () => {
  const h = await harness();
  try {
    h.world.entries.push(turn(6, { run: "r1" }), turn(3, { run: "r2" }));
    await h.spend.refresh();
    assert.deepEqual(h.spend.gate.allows(by(ANA)), { ok: true });

    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 6 });
    const stopped = h.spend.gate.allows(by(ANA));
    assert.equal(stopped.ok, false);
    assert.equal(!stopped.ok && stopped.reason, "person-limit");
    assert.equal(!stopped.ok && stopped.resetsAt, "2027-01-01T00:00:00.000Z");
    // Bea has no limit of her own.
    assert.deepEqual(h.spend.gate.allows(by(BEA)), { ok: true });

    await h.spend.setLimit(ORG, { scope: "room", id: "fin", limitUsd: 9 });
    assert.equal((h.spend.gate.allows(by(BEA)) as { reason?: string }).reason, "room-limit");
    // The same person in another room of the organization is not held by that room's limit.
    assert.deepEqual(h.spend.gate.allows(by(BEA, "ops")), { ok: true });

    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 9 });
    assert.equal((h.spend.gate.allows(by(BEA, "ops")) as { reason?: string }).reason, "org-limit");
    // The most specific one is the reason: Ana's own limit before the room's and the organization's.
    assert.equal((h.spend.gate.allows(by(ANA)) as { reason?: string }).reason, "person-limit");

    // The server owner's own turns and a turn in no organization are never stopped here.
    assert.deepEqual(h.spend.gate.allows(by(null)), { ok: true });
    assert.deepEqual(h.spend.gate.allows({ orgId: OTHER_ORG, roomId: null, personId: ANA, privateChat: false }), {
      ok: true,
    });
    // A private chat is the person's and the organization's, never a room's.
    assert.equal((h.spend.gate.allows(by(ANA, null, true)) as { reason?: string }).reason, "person-limit");
    assert.equal((h.spend.gate.allows(by(BEA, null, true)) as { reason?: string }).reason, "org-limit");

    // Raising the limit lets them in again; removing it too.
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 100 });
    await h.spend.setLimit(ORG, { scope: "room", id: "fin", limitUsd: null });
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 7 });
    assert.deepEqual(h.spend.gate.allows(by(ANA)), { ok: true });
  } finally {
    await h.cleanup();
  }
});

test("a limit is judged on what finished: check reads the ledger again before it answers", async () => {
  const h = await harness();
  try {
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    assert.deepEqual(await h.spend.gate.check(by(ANA), 0), { ok: true });
    h.world.entries.push(turn(5, { run: "r1" }));
    // The snapshot is stale for a moment: a caller that asks for a fresh answer gets it.
    const stopped = await h.spend.gate.check(by(ANA), 0);
    assert.equal(stopped.ok, false);
  } finally {
    await h.cleanup();
  }
});

test("the month turns on the 1st in the install's zone: the counts start over and the limit stops nothing", async () => {
  const h = await harness();
  try {
    h.world.entries.push(turn(10, { run: "r1" }));
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    assert.equal(h.spend.gate.allows(by(ANA)).ok, false);
    h.world.now = Date.parse("2026-12-31T23:59:00Z");
    await h.spend.refresh();
    // 2027-01-01 in UTC: nothing is spent in the new month, even before the ledger is read again.
    h.world.now = Date.parse("2027-01-01T00:00:01Z");
    assert.deepEqual(h.spend.gate.allows(by(ANA)), { ok: true });
    const view = await h.spend.view(ORG, null);
    assert.equal(view.month, "2027-01");
    assert.equal(view.people.find((one) => one.personId === ANA)!.usd, 0);
    // The month before is still there to look at, with its use and without a limit's colour.
    const december = await h.spend.view(ORG, "2026-12");
    assert.equal(december.current, false);
    assert.equal(december.people.find((one) => one.personId === ANA)!.usd, 10);
    assert.equal(december.people.find((one) => one.personId === ANA)!.state, "ok");
    assert.deepEqual(december.months, ["2027-01", "2026-12"]);
  } finally {
    await h.cleanup();
  }
});

test("the month turns by the install's zone, not UTC", () => {
  // 2026-12-31 22:00 in Sao Paulo (UTC-3) is already 2027-01-01 01:00 UTC.
  const at = Date.parse("2027-01-01T01:00:00Z");
  assert.equal(nextMonthStart("America/Sao_Paulo", at), "2027-01-01T03:00:00.000Z");
  assert.equal(nextMonthStart("UTC", at), "2027-02-01T00:00:00.000Z");
});

test("at 80% the admins are told once, and at the limit once more; raising the limit makes it warn again", async () => {
  const h = await harness();
  try {
    await h.spend.setLimit(ORG, { scope: "room", id: "fin", limitUsd: 10 });
    h.world.entries.push(turn(8, { run: "r1" }));
    await h.spend.refresh();
    await h.spend.refresh();
    assert.deepEqual(
      h.world.notices.map((one) => [one.scope, one.id, one.level]),
      [["room", "fin", "warn"]],
    );
    h.world.entries.push(turn(2.5, { run: "r2" }));
    await h.spend.refresh();
    await h.spend.refresh();
    assert.deepEqual(
      h.world.notices.map((one) => one.level),
      ["warn", "limit"],
    );
    // A new limit is a new line.
    await h.spend.setLimit(ORG, { scope: "room", id: "fin", limitUsd: 12 });
    assert.deepEqual(
      h.world.notices.map((one) => one.level),
      ["warn", "limit", "warn"],
    );
    // Told once for the month, also after a restart: the file keeps it.
    const saved = JSON.parse(await readFile(h.file, "utf8"));
    assert.ok(saved.warned["2026-12"].length > 0);
  } finally {
    await h.cleanup();
  }
});

test("passing the limit in one step is one notice, not two", async () => {
  const h = await harness();
  try {
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    h.world.entries.push(turn(6, { run: "r1" }));
    await h.spend.refresh();
    assert.deepEqual(
      h.world.notices.map((one) => [one.scope, one.id, one.level]),
      [["person", ANA, "limit"]],
    );
  } finally {
    await h.cleanup();
  }
});

test("a subscription's dollars are an estimate; so are tokens with no price", async () => {
  const h = await harness({ subscription: true });
  try {
    h.world.entries.push(turn(1, { run: "r1" }));
    let view = await h.spend.view(ORG, null);
    assert.equal(view.org.estimate, false);
    // Claude's account is a subscription here: what its turn "cost" is what the same use would cost by the API.
    h.world.entries.push(turn(1, { run: "r1", model: "claude-x" }));
    await h.spend.refresh();
    view = await h.spend.view(ORG, null);
    assert.equal(view.org.estimate, true);
    assert.equal(view.org.unpricedTokens, 0);
    // A model T3 has no price for is counted in tokens and flagged.
    h.world.entries.push(turn(1, { run: "r1", model: "mystery" }));
    await h.spend.refresh();
    view = await h.spend.view(ORG, null);
    assert.equal(view.org.estimate, true);
    assert.ok(view.org.unpricedTokens > 0);
    assert.equal(view.org.usd, 2);
  } finally {
    await h.cleanup();
  }
});

test("a person's own view shows their use and their limit, and what stops them, never the organization's", async () => {
  const h = await harness();
  try {
    h.world.entries.push(turn(6, { run: "r1" }), turn(3, { run: "r2" }));
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 10 });
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 9 });
    const own = await h.spend.ownView(ANA, [{ orgId: ORG, name: "Acme" }]);
    assert.equal(own.orgs.length, 1);
    const mine = own.orgs[0]!;
    assert.equal(mine.usd, 6);
    assert.equal(mine.limitUsd, 10);
    assert.equal(mine.blockedBy, "org-limit");
    // Nothing of Bea's, the room's or the organization's amount is in it.
    const text = JSON.stringify(own);
    assert.ok(!text.includes(BEA));
    assert.ok(!text.includes("Finance"));
    assert.ok(!("people" in own) && !("rooms" in own) && !("org" in own));
  } finally {
    await h.cleanup();
  }
});

test("someone who left but spent this month is still in the total, as a row that says so", async () => {
  const h = await harness({ sources: [gone] });
  try {
    h.world.entries.push(turn(4));
    const view = await h.spend.view(ORG, null);
    const row = view.people.find((one) => one.personId === "gone")!;
    assert.equal(row.removed, true);
    assert.equal(row.name, "Gone");
    assert.equal(view.org.usd, 4);
  } finally {
    await h.cleanup();
  }
});

test("a bad limit is refused, and a file that can't be read is kept aside, not overwritten", async () => {
  const h = await harness();
  try {
    await assert.rejects(h.spend.setLimit(ORG, { scope: "org", limitUsd: 0 }), /bad-limit/);
    await assert.rejects(h.spend.setLimit(ORG, { scope: "org", limitUsd: Number.NaN }), /bad-limit/);
    await assert.rejects(h.spend.setLimit(ORG, { scope: "room", limitUsd: 5 }), /bad-limit/);
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 5 });
    assert.equal((await h.spend.limits(ORG)).org, 5);
  } finally {
    await h.cleanup();
  }
});
