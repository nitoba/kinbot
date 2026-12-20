// (organizations stage 3, security review) Each finding of the review of team usage and limits, held by a test that failed
// before its fix: a person's spend that escaped their limit, a discussion outside its channel's limit, a stale read, the owner's
// own chats in an organization's totals, a gate that failed open, the file's handling, what a person's usage answer carries.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { SpendDecision, TurnAttribution } from "../shared/room-people.mts";
import type { UsageEntry } from "./bot-usage.mts";
import { bots, fakeRuntime, roomWith, waitFor } from "./fake-room-runtime.mts";
import { createGuestToolGuard } from "./guest-turn-tools.mts";
import { createOrgSpend, type OrgSpendDeps } from "./org-spend.mts";
import { roomAttributions, type MessageAuthor } from "./room-author.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, validateMembers } from "./rooms.mts";
import { roster } from "./fake-room-runtime.mts";
import { spendRefusal } from "./spend-refusal.mts";

const ORG = "org_aaaaaaaaaaaa";
const ANA = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-07T12:00:00Z");
const ana: MessageAuthor = { personId: ANA, name: "Ana", serverOwner: false, role: "member" };
let counter = 0;
const entry = (dollars: number, over: Partial<UsageEntry> = {}): UsageEntry => ({
  key: `rv${++counter}`,
  day: "2026-12-07",
  bot: "scout",
  source: "bot",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  thread: "thread-a",
  ...over,
});

async function harness(over: Partial<OrgSpendDeps> & { roomTurns?: any[]; parentId?: string } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "org-spend-review-"));
  const world = {
    entries: [] as UsageEntry[],
    now: NOW,
    turns: over.roomTurns ?? ([] as any[]),
    broken: [] as string[],
  };
  const deps: OrgSpendDeps = {
    file: path.join(dir, "org-spend.json"),
    entries: async () => world.entries,
    prices: async () => ({ priced: { input: 1, output: 5 } }),
    zone: async () => "America/Sao_Paulo",
    sources: async () => [
      roomAttributions(
        [
          {
            id: "fin",
            ...(over.parentId ? { parentId: over.parentId } : {}),
            members: [{ threadId: "thread-a" }],
            formerMembers: [],
            turns: world.turns,
          },
        ],
        (id) => (id === "fin" || id === "channel" ? ORG : null),
      ),
    ],
    rooms: async () => [{ id: "fin", name: "Finance" }],
    people: () => [{ personId: ANA, name: "Ana", role: "member" }],
    now: () => world.now,
    broken: (name) => world.broken.push(name),
    ...over,
  };
  const spend = createOrgSpend(deps);
  return {
    dir,
    spend,
    /** The same module over the same file, as after a restart. */
    restart: () => createOrgSpend(deps),
    world,
    file: path.join(dir, "org-spend.json"),
    done: () => rm(dir, { recursive: true, force: true }),
  };
}
const by = (roomId: string | null = "fin"): TurnAttribution => ({
  orgId: ORG,
  roomId,
  personId: ANA,
  privateChat: false,
});

// ---------- P1: a person's spend escapes their limit ----------

test("P1: a run read before the room recorded it is not the room's forever: once the room knows it, it is Ana's", async () => {
  const runs: { runId: string | null; replyRunId?: string }[] = [{ runId: "r1" }];
  const h = await harness({ roomTurns: [{ author: ana, runs }] });
  try {
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    h.world.entries.push(entry(10, { run: "r2" })); // the wake-up, before setTurnRun recorded it
    await h.spend.refresh();
    runs[0]!.replyRunId = "r2";
    await h.spend.refresh();
    assert.equal((await h.spend.gate.check(by(), 0)).ok, false, "Ana spent $10 against a $5 limit");
    const view = await h.spend.view(ORG);
    assert.equal(view.people[0]!.usd, 10);
    assert.equal(view.other.usd, 0);
  } finally {
    await h.done();
  }
});

test("P1: every run of a member's chain and every thread its delegations opened are the person's", async () => {
  const source = roomAttributions(
    [
      {
        id: "fin",
        members: [{ threadId: "thread-a" }],
        formerMembers: [],
        turns: [{ author: ana, runs: [{ runId: "r1", chainRunIds: ["w1", "w2"], childThreadIds: ["child-1"] }] }],
      },
    ],
    () => ORG,
  );
  for (const key of [{ run: "w1" }, { run: "w2" }, { thread: "child-1", run: "child-run" }])
    assert.equal(source(key)?.personId, ANA, JSON.stringify(key));
  // A member's thread alone is only a guess: not kept.
  assert.equal(source({ thread: "thread-a", run: "unknown" })?.provisional, true);
});

test("P1: the room records the chain's wake-up runs and the delegated thread as the turn runs", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const rooms = createRooms({ file });
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: { check: async () => ({ ok: true }), orgOf: () => ORG },
  });
  try {
    await engine.send(room.id, { text: "hi @Alpha", mentions: ["alpha"], author: ana });
    await waitFor(() => runtime.dispatched.length === 1, "alpha");
    runtime.delegate("thread-alpha", "child-1");
    runtime.complete("thread-alpha", "On it");
    await waitFor(
      async () => ((await rooms.get(room.id))!.turns[0]!.runs[0]!.childThreadIds ?? []).includes("child-1"),
      "the delegated thread is recorded while the chain runs",
    );
    runtime.wake("thread-alpha", "Done", "child-1");
    await waitFor(async () => (await rooms.get(room.id))!.turns[0]!.status === "done", "the turn");
    const part = (await rooms.get(room.id))!.turns[0]!.runs[0]!;
    assert.deepEqual(part.chainRunIds, ["wake-1"]);
  } finally {
    await engine.stop(room.id);
    await done();
  }
});

test("P1: a person's turn can't have a bot delegate or message another thread past a limit", async () => {
  const asked: TurnAttribution[] = [];
  const guard = createGuestToolGuard(
    async () => [
      { id: "disc", parentId: "channel", members: [{ slug: "alpha" }], turns: [{ status: "running", author: ana }] },
    ],
    {
      check: async (attribution) => {
        asked.push(attribution);
        return { ok: false, reason: "room-limit", resetsAt: "2027-01-01T03:00:00.000Z" };
      },
      orgOf: () => ORG,
    },
  );
  for (const tool of ["delegate_task", "t3_thread_send", "t3_thread_launch"])
    assert.match((await guard("alpha", undefined, tool)) ?? "allowed", /limit/, tool);
  // P2: a discussion's turn is weighed against its channel.
  assert.equal(asked[0]!.roomId, "channel");
});

// ---------- P2.2: discussions ----------

test("P2: a discussion's spend counts for its channel, and the channel's limit holds a turn in it", async () => {
  const h = await harness({ parentId: "channel", roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }] });
  try {
    h.world.entries.push(entry(3, { run: "r1" }));
    await h.spend.setLimit(ORG, { scope: "room", id: "channel", limitUsd: 2 });
    const decision = await h.spend.gate.check(by("channel"), 0);
    assert.equal(decision.ok ? null : decision.reason, "room-limit");
  } finally {
    await h.done();
  }
  // The room engine asks about the channel, never the discussion.
  const { room: channel, file, done } = await roomWith();
  const rooms = createRooms({ file });
  const discussion = await rooms.create({
    name: "Topic",
    members: validateMembers(["alpha", "beta"], roster),
    parentId: channel.id,
  });
  await rooms.setMember(discussion.id, "alpha", { threadId: "thread-alpha", status: "ready", runtimeMode: "auto" });
  await rooms.setMember(discussion.id, "beta", { threadId: "thread-beta", status: "ready", runtimeMode: "auto" });
  const asked: TurnAttribution[] = [];
  const engine = createRoomEngine({
    rooms,
    rpc: fakeRuntime(),
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: {
      check: async (attribution) => (asked.push(attribution), { ok: false, reason: "room-limit", resetsAt: "" }),
      orgOf: () => ORG,
    },
  });
  try {
    await engine.send(discussion.id, { text: "hi @Alpha", mentions: ["alpha"], author: ana });
    await waitFor(() => asked.length > 0, "asked");
    assert.equal(asked[0]!.roomId, channel.id);
  } finally {
    await engine.stop(discussion.id);
    await done();
  }
});

// ---------- P2.3: the soft limit ----------

test("P2: a read the ledger takes after new turns is never an older one already under way", async () => {
  let release!: () => void;
  let slow = false;
  const h = await harness({ roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }] });
  const entries = h.world.entries;
  const gated = await harness({
    roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }],
    entries: async () => {
      const snapshot = [...entries];
      if (slow) await new Promise<void>((resolve) => (release = resolve));
      return snapshot;
    },
  });
  try {
    await gated.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    slow = true;
    const old = gated.spend.refresh(); // reads the ledger before the turn below
    await new Promise((resolve) => setTimeout(resolve, 5));
    slow = false;
    entries.push(entry(10, { run: "r1" }));
    const fresh = gated.spend.refresh({ fresh: true });
    release();
    await Promise.all([old, fresh]);
    assert.equal(gated.spend.gate.allows(by()).ok, false);
  } finally {
    await h.done();
    await gated.done();
  }
});

test("P2: what a running turn used so far counts: past the limit it is refused while it runs", async () => {
  const h = await harness();
  try {
    h.world.entries.push(entry(4, { run: "r0", thread: "elsewhere-ana" }));
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    const running = [
      { key: "thread-a:live-1", model: "priced", tokens: { input: 2_000_000, cached: 0, cacheWrite: 0, output: 0 } },
    ];
    assert.equal((await h.spend.gate.live(by(), [])).ok, true);
    const decision = await h.spend.gate.live(by(), running);
    assert.equal(decision.ok, true, "$4 finished is Ana's only once the room knows it; nothing is hers yet");
  } finally {
    await h.done();
  }
  const g = await harness({ roomTurns: [{ author: ana, runs: [{ runId: "r0" }] }] });
  try {
    g.world.entries.push(entry(4, { run: "r0" }));
    await g.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    const running = [
      { key: "thread-a:live-1", model: "priced", tokens: { input: 2_000_000, cached: 0, cacheWrite: 0, output: 0 } },
    ];
    const decision = await g.spend.gate.live(by(), running);
    assert.equal(decision.ok ? null : decision.reason, "person-limit", "$4 finished + $2 running > $5");
  } finally {
    await g.done();
  }
});

test("P2: the room stops a person's run that crosses a limit while it runs, and the rest of the turn", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const call = runtime.call.bind(runtime);
  // T3's live figures: one provider turn running, with tokens so far.
  (runtime as any).call = async (tag: string, payload: any) => {
    const projection = await call(tag, payload);
    if (tag !== "orchestration.getThreadProjection" || !projection.runs?.[0]) return projection;
    const runId = projection.runs[0].id;
    return {
      ...projection,
      thread: { id: payload.threadId },
      attempts: [{ id: "attempt-1", runId }],
      providerTurns: [
        {
          id: "pt-1",
          runAttemptId: "attempt-1",
          status: "running",
          model: "priced",
          tokenUsage: { inputTokens: 9_000_000, outputTokens: 0 },
        },
      ],
    };
  };
  const rooms = createRooms({ file });
  const seen: number[] = [];
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: {
      check: async () => ({ ok: true }),
      orgOf: () => ORG,
      live: async (_attribution, running) => {
        seen.push(running.length);
        return { ok: false, reason: "person-limit", resetsAt: "" };
      },
    },
  });
  try {
    await engine.send(room.id, { text: "hi @Alpha @Beta", mentions: ["alpha", "beta"], author: ana });
    await waitFor(async () => (await rooms.get(room.id))!.turns[0]!.status !== "running", "the turn ends");
    assert.ok(seen[0]! > 0, "it was asked with the running turn's figures");
    assert.ok(
      runtime.dispatched.some((command: any) => command.type === "thread.stop" && command.threadId === "thread-alpha"),
      "the run was stopped",
    );
    const turn = (await rooms.get(room.id))!.turns[0]!;
    assert.ok(turn.skipped?.some((one) => one.slug === "alpha" && one.reasons.includes("person-limit")));
    assert.ok(turn.skipped?.some((one) => one.slug === "beta" && one.reasons.includes("person-limit")));
  } finally {
    await engine.stop(room.id);
    await done();
  }
});

// ---------- P2.4: the owner's own chats ----------

test("P2: the server owner's own chats with their bots count for no organization", async () => {
  // Before the owner's decision a turn no source knew was its bot's organization's (`botOrg`): it is gone.
  const h = await harness({ botOrg: () => ORG } as Partial<OrgSpendDeps>);
  try {
    h.world.entries.push(entry(7, { thread: "owner-chat", run: "x" }));
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 5 });
    const view = await h.spend.view(ORG);
    assert.equal(view.org.usd, 0);
    assert.equal(view.other.usd, 0);
    assert.equal((await h.spend.gate.check(by(), 0)).ok, true);
  } finally {
    await h.done();
  }
});

// ---------- P2.5: the gate fails closed ----------

test("P2: a limit that applies but can't be checked refuses; with no limit, nothing is asked", async () => {
  let failing = false;
  const h = await harness({
    entries: async () => {
      if (failing) throw new Error("ledger unreadable");
      return [];
    },
  });
  try {
    assert.deepEqual(await h.spend.gate.check(by(), 0), { ok: true }, "no limit anywhere");
    await h.spend.setLimit(ORG, { scope: "room", id: "fin", limitUsd: 5 });
    failing = true;
    h.world.now += 6 * 60_000;
    const refused = await h.spend.gate.check(by(), 0);
    assert.equal(refused.ok ? null : refused.reason, "not-checked");
    assert.equal(h.spend.gate.allows(by()).ok, false);
    // Another room of the same organization has no limit: it runs.
    assert.deepEqual(await h.spend.gate.check(by("ops"), 0), { ok: true });
    const body = spendRefusal(refused as Extract<SpendDecision, { ok: false }>);
    assert.equal(body.reason, "not-checked");
    assert.match(body.error, /couldn't check/);
  } finally {
    await h.done();
  }
});

test("P2: a gate that throws stops a person's bot and tool instead of letting it run", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const rooms = createRooms({ file });
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    spend: { check: async () => Promise.reject(new Error("boom")), orgOf: () => ORG },
  });
  try {
    await engine.send(room.id, { text: "hi @Alpha", mentions: ["alpha"], author: ana });
    await waitFor(async () => (await rooms.get(room.id))!.turns[0]!.status !== "running", "the turn ends");
    assert.equal(runtime.dispatched.length, 0);
    assert.deepEqual((await rooms.get(room.id))!.turns[0]!.skipped, [{ slug: "alpha", reasons: ["not-checked"] }]);
  } finally {
    await engine.stop(room.id);
    await done();
  }
  const guard = createGuestToolGuard(
    async () => [{ id: "fin", members: [{ slug: "alpha" }], turns: [{ status: "running", author: ana }] }],
    { check: async () => Promise.reject(new Error("boom")), orgOf: () => ORG },
  );
  assert.match((await guard("alpha", undefined, "run_scheduled_task_now")) ?? "allowed", /couldn't check/);
});

// ---------- P3.6: the file ----------

test("P3: a file that isn't limits is kept aside under a new name each time and the owner is told; an I/O error refuses", async () => {
  const h = await harness();
  try {
    await writeFile(path.join(h.dir, "org-spend.json.broken"), "an older one");
    await writeFile(h.file, "{not json");
    await h.spend.refresh();
    const names = (await readdir(h.dir)).filter((name) => name.startsWith("org-spend.json.broken"));
    assert.equal(names.length, 2, names.join());
    assert.equal(await readFile(path.join(h.dir, "org-spend.json.broken"), "utf8"), "an older one");
    assert.equal(h.world.broken.length, 1);
    assert.match(h.world.broken[0]!, /^org-spend\.json\.broken-/);
  } finally {
    await h.done();
  }
  const io = await harness();
  try {
    await mkdir(io.file); // readFile fails with EISDIR: not a parse failure
    const decision = await io.spend.gate.check(by(), 0);
    assert.equal(
      decision.ok ? null : decision.reason,
      "not-checked",
      "limits that couldn't be read can't be said to allow",
    );
    assert.deepEqual((await readdir(io.dir)).toSorted(), ["org-spend.json"], "nothing renamed");
    assert.deepEqual(io.world.broken, []);
  } finally {
    await io.done();
  }
});

// ---------- Final review P3-2: an unreadable file never fails open ----------

const OTHER = "org_bbbbbbbbbbbb";
const owners = (orgId: string, roomId: string | null = null): TurnAttribution => ({
  orgId,
  roomId,
  personId: null,
  privateChat: false,
});
const reason = (decision: SpendDecision) => (decision.ok ? "ok" : decision.reason);

test("final P3-2: with the file unreadable, every person's turn is not-checked (the owner's never), across a restart", async () => {
  const h = await harness();
  try {
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 500 });
    await writeFile(h.file, "{ not json");
    let spend = h.restart();
    assert.equal(reason(await spend.gate.check(by(), 0)), "not-checked", "a person in a room");
    assert.equal(
      reason(await spend.gate.check({ ...by(null), privateChat: true }, 0)),
      "not-checked",
      "a private chat",
    );
    assert.equal(
      reason(await spend.gate.check({ orgId: OTHER, roomId: null, personId: ANA, privateChat: false }, 0)),
      "not-checked",
      "an organization the file never named: what it held is unknown",
    );
    assert.equal(reason(spend.gate.allows(by())), "not-checked");
    assert.equal(reason(await spend.gate.live(by(), [])), "not-checked", "a running turn stops too");
    assert.equal(reason(await spend.gate.check(owners(ORG, "fin"), 0)), "ok", "the server owner still talks");
    assert.equal((await spend.view(ORG)).limitsUnknown, true, "the admin's screen says so");
    assert.equal(
      (await spend.ownView(ANA, [{ orgId: ORG, name: "Acme" }])).orgs[0]!.blockedBy,
      "not-checked",
      "and the person's own",
    );
    const kept = (await readdir(h.dir)).filter((name) => name.startsWith("org-spend.json.broken-"));
    assert.equal(kept.length, 1);
    assert.equal(
      await readFile(path.join(h.dir, kept[0]!), "utf8"),
      "{ not json",
      "the damaged bytes are kept as they were",
    );
    assert.equal(h.world.broken.length, 1, "the owner is told");

    // A restart keeps it: it was written down, and nothing new is set aside or told.
    spend = h.restart();
    assert.equal(reason(await spend.gate.check(by(), 0)), "not-checked");
    assert.equal((await readdir(h.dir)).filter((name) => name.startsWith("org-spend.json.broken-")).length, 1);
    assert.equal(h.world.broken.length, 1);
  } finally {
    await h.done();
  }
});

test("final P3-2: an admin's saved limit clears the unknown state for that organization only, and it lasts", async () => {
  const h = await harness();
  try {
    await writeFile(h.file, "not an org-spend file at all");
    let spend = h.restart();
    const other = { orgId: OTHER, roomId: null, personId: ANA, privateChat: false };
    // Removing a limit that isn't there is a save too: "this organization has no limits" is a statement.
    await spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: null });
    assert.equal(reason(await spend.gate.check(by(), 0)), "ok", "ORG's limits are known again (none)");
    assert.equal((await spend.view(ORG)).limitsUnknown, false);
    assert.equal(
      reason(await spend.gate.check(other, 0)),
      "not-checked",
      "another organization still waits for its admin",
    );
    assert.equal((await spend.view(OTHER)).limitsUnknown, true);
    spend = h.restart();
    assert.equal(reason(await spend.gate.check(by(), 0)), "ok", "after a restart too");
    assert.equal(reason(await spend.gate.check(other, 0)), "not-checked");
    // The other organization's admin saves its limits: its people talk again.
    await spend.setLimit(OTHER, { scope: "org", limitUsd: 1000 });
    assert.equal(reason(await spend.gate.check(other, 0)), "ok");
  } finally {
    await h.done();
  }
});

test("final P3-2: only the organizations there were are held; once each is saved again (or gone), the file is whole", async () => {
  const LATER = "org_cccccccccccc";
  const there = { value: [ORG, OTHER] as string[] | null };
  const h = await harness({ organizations: () => there.value });
  try {
    await writeFile(h.file, "{ not json");
    let spend = h.restart();
    const at = (orgId: string) => ({ orgId, roomId: null, personId: ANA, privateChat: false });
    assert.equal(reason(await spend.gate.check(at(ORG), 0)), "not-checked");
    assert.equal(
      reason(await spend.gate.check(at(LATER), 0)),
      "ok",
      "an organization made after it had no limits in it",
    );
    await spend.setLimit(ORG, { scope: "org", limitUsd: null });
    assert.ok(JSON.parse(await readFile(h.file, "utf8")).unknown, "OTHER is still unknown");
    await spend.forgetOrganization(OTHER);
    assert.equal(
      JSON.parse(await readFile(h.file, "utf8")).unknown,
      undefined,
      "every one is known or gone: whole again",
    );
    spend = h.restart();
    assert.equal(reason(await spend.gate.check(at(ORG), 0)), "ok");
    // Organizations that can't be told: every one is held.
    there.value = null;
    await writeFile(h.file, "{ not json");
    spend = h.restart();
    assert.equal(reason(await spend.gate.check(at(LATER), 0)), "not-checked");
  } finally {
    await h.done();
  }
});

test("final P3-2: the owner putting a good file back (Kinbot stopped) ends the unknown state", async () => {
  const h = await harness();
  try {
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 500 });
    const good = await readFile(h.file, "utf8");
    await writeFile(h.file, "{ not json");
    assert.equal(reason(await h.restart().gate.check(by(), 0)), "not-checked");
    await writeFile(h.file, good);
    const spend = h.restart();
    assert.equal(reason(await spend.gate.check(by(), 0)), "ok");
    assert.equal((await spend.limits(ORG)).org, 500, "the limits it held are back");
    assert.equal((await spend.view(ORG)).limitsUnknown, false);
  } finally {
    await h.done();
  }
});

// ---------- P3.7: writes ----------

test("P3: new marks are written once for a burst of turns, not on every read", async () => {
  const h = await harness({ roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }] });
  try {
    h.world.entries.push(entry(1, { run: "r1" }));
    await h.spend.refresh();
    await assert.rejects(readFile(h.file, "utf8"), /ENOENT/, "not written on the read");
    await h.spend.setLimit(ORG, { scope: "org", limitUsd: 50 }); // a limit is written at once, marks with it
    const saved = JSON.parse(await readFile(h.file, "utf8"));
    assert.equal(saved.attributed[h.world.entries[0]!.key].personId, ANA);
  } finally {
    await h.done();
  }
});

// ---------- P3.8: a person's own usage ----------

test("P3: a person's own usage carries the unit, never the owner's plan; % of the plan becomes money", async () => {
  const h = await harness({ display: async () => ({ unit: "percent", usdBrl: 5.5, planUsd: 200 }) });
  try {
    const own = await h.spend.ownView(ANA, [{ orgId: ORG, name: "Acme" }]);
    assert.deepEqual(own.display, { unit: "brl", usdBrl: 5.5, planUsd: null });
  } finally {
    await h.done();
  }
});

// ---------- P3.9: the zone of the reset ----------

test("P3: a refusal says the zone the month turns in", async () => {
  const h = await harness({ roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }] });
  try {
    h.world.entries.push(entry(10, { run: "r1" }));
    await h.spend.setLimit(ORG, { scope: "person", id: ANA, limitUsd: 5 });
    const decision = await h.spend.gate.check(by(), 0);
    assert.ok(!decision.ok);
    assert.equal(decision.zone, "America/Sao_Paulo");
    assert.equal(spendRefusal(decision).zone, "America/Sao_Paulo");
  } finally {
    await h.done();
  }
});

// ---------- P3.12: warnings ----------

test("P3: deleting an organization forgets its warnings; months long past are pruned and saved", async () => {
  const notices: unknown[] = [];
  const h = await harness({
    roomTurns: [{ author: ana, runs: [{ runId: "r1" }] }],
    notify: async (notice) => void notices.push(notice),
  });
  try {
    await writeFile(
      h.file,
      JSON.stringify({
        version: 1,
        limits: { [ORG]: { org: 5, rooms: {}, people: {} } },
        attributed: {},
        warned: { "2026-01": ["org:x"], "2026-02": ["org:x"], "2026-03": ["org:x"], "2026-04": ["org:x"] },
      }),
    );
    h.world.entries.push(entry(10, { run: "r1" }));
    await h.spend.refresh();
    let saved = JSON.parse(await readFile(h.file, "utf8"));
    assert.deepEqual(Object.keys(saved.warned).toSorted(), ["2026-03", "2026-04", "2026-12"]);
    assert.ok(saved.warned["2026-12"].includes(`org:${ORG}:limit`));
    await h.spend.forgetOrganization(ORG);
    saved = JSON.parse(await readFile(h.file, "utf8"));
    assert.ok(!JSON.stringify(saved.warned).includes(ORG), JSON.stringify(saved.warned));
  } finally {
    await h.done();
  }
});
