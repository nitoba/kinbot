// (organizations stage 3) The usage routes: an admin reads their own organization's month and sets its limits; a member reads
// only their own use; nobody reads another organization's; and nothing of what was said, or of a private chat, is ever in an answer.
import { privateChatAttributions } from "./room-author.mts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageEntry } from "./bot-usage.mts";
import { BRUNO, CARLA, DANI, peopleSetup, type Kit } from "./fake-people.mts";
import { noPermissions } from "../shared/permissions.mts";

const FIN = "r-fin";
const today = () => new Date().toISOString().slice(0, 10);
let counter = 0;
const turn = (dollars: number, over: Partial<UsageEntry> = {}): UsageEntry => ({
  key: `k${++counter}`,
  day: today(),
  bot: "fin",
  source: "you",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  thread: "th-r-fin-fin",
  ...over,
});
const room = (personId: string, name: string, runId: string) => ({
  author: { personId, name, serverOwner: false, role: "member" },
  runs: [{ runId, replyRunId: null }],
});

/** The first organization has Bruno (admin) and Dani (member); Empresa has Carla (admin). Rooms have turns by each. */
async function setup(t: Parameters<typeof peopleSetup>[0]) {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "admin");
  const dani = await kit.person(owner, kit.first.id, DANI, "member", [FIN]);
  const carla = await kit.person(owner, kit.company.id, CARLA, "admin");
  kit.roomTurns[FIN] = [room(dani.id, "Dani", "run-dani"), room(bruno.id, "Bruno", "run-bruno")];
  return { kit, owner, bruno, dani, carla };
}
const limits = (kit: Kit) => `/api/organizations/${kit.first.id}/usage/limits`;

test("an admin reads their organization's month by room and person, and the owner reads it too", async (t) => {
  const { kit, owner, bruno, dani } = await setup(t);
  kit.ledger.push(
    turn(3, { run: "run-dani" }),
    turn(2, { run: "run-bruno" }),
    turn(1, { bot: "ops", thread: "th-r-ops-ops" }), // another room of the organization
    turn(50, { bot: "emp", thread: "th-r-emp1-emp" }), // Empresa's
  );
  for (const page of [bruno.page, owner]) {
    const answer = await page.get(`/api/organizations/${kit.first.id}/usage`);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const view = answer.body;
    assert.equal(view.org.usd, 6, "the organization's, never Empresa's");
    assert.deepEqual(
      view.rooms.map((one: any) => [one.name, one.usd]),
      [
        ["Financeiro", 5],
        ["Operações", 1],
      ],
    );
    assert.deepEqual(
      view.people.map((one: any) => [one.name, one.usd]),
      [
        ["Dani", 3],
        ["Bruno", 2],
      ],
    );
    assert.equal(view.org.limitUsd, null);
  }
  assert.ok(dani.id);
});

test("what the server owner's plan costs reaches only them: an admin and an organization's owner read money, never the plan", async (t) => {
  const { kit, owner, bruno } = await setup(t);
  const boss = await kit.person(
    owner,
    kit.first.id,
    { name: "Olga", email: "olga@example.com", password: "olga has a password" },
    "admin",
  );
  const promoted = await owner.patch(`/api/organizations/${kit.first.id}/people/${boss.id}`, { role: "owner" });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
  const usage = `/api/organizations/${kit.first.id}/usage`;
  for (const [usdBrl, unit] of [
    [5.5, "brl"],
    [0, "usd"],
  ] as const) {
    kit.spendDisplay.value = { unit: "percent", usdBrl, planUsd: 200 };
    for (const [who, page] of [
      ["admin", bruno.page],
      ["organization owner", boss.page],
    ] as const) {
      const read = (await page.get(usage)).body;
      assert.deepEqual(read.display, { unit, usdBrl, planUsd: null }, `${who} reads the owner's plan`);
      const saved = (await page.put(limits(kit), { scope: "org", limitUsd: 10 })).body;
      assert.deepEqual(saved.display, { unit, usdBrl, planUsd: null }, `${who}'s save answers the owner's plan`);
    }
    assert.deepEqual((await owner.get(usage)).body.display, { unit: "percent", usdBrl, planUsd: 200 });
  }
  kit.spendDisplay.value = { unit: "brl", usdBrl: 5, planUsd: 120 };
  assert.deepEqual((await bruno.page.get(usage)).body.display, { unit: "brl", usdBrl: 5, planUsd: null });
});

test("a member reads no organization's usage, and nobody reads another organization's", async (t) => {
  const { kit, dani, carla, bruno } = await setup(t);
  assert.equal((await dani.page.get(`/api/organizations/${kit.first.id}/usage`)).status, 403);
  assert.equal((await dani.page.put(limits(kit), { scope: "org", limitUsd: 1 })).status, 403);
  // Carla is an admin of Empresa: the other organization is one she has no role in, so it isn't there (404).
  assert.equal((await carla.page.get(`/api/organizations/${kit.first.id}/usage`)).status, 404);
  assert.equal((await carla.page.put(limits(kit), { scope: "org", limitUsd: 1 })).status, 404);
  // And Bruno has none in Empresa's.
  assert.equal((await bruno.page.get(`/api/organizations/${kit.company.id}/usage`)).status, 404);
  assert.equal((await kit.visit().get(`/api/organizations/${kit.first.id}/usage`)).status, 401);
});

test("an admin sets and removes limits for the organization, a room and a person, and only for what is theirs", async (t) => {
  const { kit, bruno, dani, carla } = await setup(t);
  kit.ledger.push(turn(3, { run: "run-dani" }));
  const set = (body: unknown) => bruno.page.put(limits(kit), body);
  let view = (await set({ scope: "org", limitUsd: 10 })).body;
  assert.equal(view.org.limitUsd, 10);
  view = (await set({ scope: "room", id: FIN, limitUsd: 4 })).body;
  assert.equal(view.rooms.find((one: any) => one.roomId === FIN).limitUsd, 4);
  assert.equal(view.rooms.find((one: any) => one.roomId === FIN).state, "ok"); // 3 of 4: under 80%? it is 75%
  view = (await set({ scope: "person", id: dani.id, limitUsd: 3 })).body;
  const row = view.people.find((one: any) => one.personId === dani.id);
  assert.deepEqual([row.limitUsd, row.state], [3, "limit"]);
  // The gate sees them: Dani is stopped by her own limit, in that room.
  const decision = await kit.spend.gate.check({
    orgId: kit.first.id,
    roomId: FIN,
    personId: dani.id,
    privateChat: false,
  });
  assert.equal(decision.ok, false);
  // Removing it lets her in.
  view = (await set({ scope: "person", id: dani.id, limitUsd: null })).body;
  assert.equal(view.people.find((one: any) => one.personId === dani.id).limitUsd, null);
  // What is refused: nothing outside the organization, nothing but dollars above zero, no limit on the server's owner.
  const refused = async (body: unknown) => (await set(body)).body.code;
  assert.equal(await refused({ scope: "room", id: "r-emp1", limitUsd: 5 }), "bad-limit");
  assert.equal(await refused({ scope: "person", id: carla.id, limitUsd: 5 }), "bad-limit");
  assert.equal(await refused({ scope: "person", id: kit.account.store.owner()!.id, limitUsd: 5 }), "bad-limit");
  assert.equal(await refused({ scope: "org", limitUsd: 0 }), "bad-limit");
  assert.equal(await refused({ scope: "org", limitUsd: "10" }), "bad-limit");
  assert.equal(await refused({ scope: "org", id: FIN, limitUsd: 10 }), "bad-limit");
  assert.equal(await refused({ scope: "galaxy", limitUsd: 10 }), "bad-limit");
});

test("a person reads their own use and limit, and nothing of anyone else's, the room's or the organization's", async (t) => {
  const { kit, dani, bruno, carla } = await setup(t);
  kit.ledger.push(turn(3, { run: "run-dani" }), turn(2, { run: "run-bruno" }));
  await kit.spend.setLimit(kit.first.id, { scope: "person", id: dani.id, limitUsd: 5 });
  const own = await dani.page.get("/api/account/usage");
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal(own.body.orgs.length, 1);
  const mine = own.body.orgs[0];
  assert.deepEqual([mine.usd, mine.limitUsd, mine.blockedBy], [3, 5, null]);
  // Past the organization's limit (5 spent of 4): the organization holds her, and she is told which kind of limit.
  await kit.spend.setLimit(kit.first.id, { scope: "org", limitUsd: 4 });
  assert.equal((await dani.page.get("/api/account/usage")).body.orgs[0].blockedBy, "org-limit");
  const text = JSON.stringify(own.body);
  for (const secret of ["Bruno", bruno.id, "Financeiro", "run-", "th-"]) assert.ok(!text.includes(secret), secret);
  assert.ok(!("people" in own.body) && !("rooms" in own.body));
  // Bruno's own: his two dollars, and no limit.
  const his = (await bruno.page.get("/api/account/usage")).body.orgs[0];
  assert.deepEqual([his.usd, his.limitUsd], [2, null]);
  // Carla is in Empresa only: that is the one organization she sees.
  const hers = (await carla.page.get("/api/account/usage")).body.orgs;
  assert.deepEqual(
    hers.map((one: any) => [one.name, one.usd]),
    [["Empresa", 0]],
  );
  // Signed out: 401. The server's owner has no organization limit: an empty list, not an error.
  assert.equal((await kit.visit().get("/api/account/usage")).status, 401);
});

test("the server owner's use is not a person's: their own list is empty, and they are not in the people rows", async (t) => {
  const { kit, owner, dani } = await setup(t);
  kit.roomTurns[FIN]!.push({
    author: { personId: kit.account.store.owner()!.id, name: "Ana", serverOwner: true, role: null },
    runs: [{ runId: "run-owner", replyRunId: null }],
  });
  kit.ledger.push(turn(7, { run: "run-owner" }));
  const own = await owner.get("/api/account/usage");
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.orgs, []);
  const view = (await owner.get(`/api/organizations/${kit.first.id}/usage`)).body;
  assert.equal(view.org.usd, 7);
  assert.equal(view.other.usd, 7, "the owner's turns are in the organization, with no person");
  assert.ok(!view.people.some((one: any) => one.usd === 7));
  // And no limit stops them: only a person's attribution is asked of the gate.
  await kit.spend.setLimit(kit.first.id, { scope: "org", limitUsd: 1 });
  assert.deepEqual(
    await kit.spend.gate.check({ orgId: kit.first.id, roomId: FIN, personId: null, privateChat: false }),
    { ok: true },
  );
  assert.ok(dani.id);
});

test("private-chat spend reaches the admin only as part of the person's total, never as a chat", async (t) => {
  const { kit, bruno, dani } = await setup(t);
  // The private chats' own source says a turn of Dani's chat is hers, in no room.
  kit.extraSources.push(
    privateChatAttributions([
      {
        privateChat: { orgId: kit.first.id, personId: dani.id },
        members: [{ threadId: "dm-secret-thread" }],
        formerMembers: [],
        turns: [{ runs: [{ runId: "dm-run-1" }] }],
      },
    ]),
  );
  kit.ledger.push(turn(4, { run: "dm-run-1", thread: "dm-secret-thread" }), turn(1, { run: "run-dani" }));
  const answer = await bruno.page.get(`/api/organizations/${kit.first.id}/usage`);
  const view = answer.body;
  assert.equal(view.people.find((one: any) => one.personId === dani.id).usd, 5, "the chat's dollars are Dani's");
  assert.equal(view.rooms.find((one: any) => one.roomId === FIN).usd, 1, "and in no room");
  assert.equal(view.org.usd, 5);
  const text = JSON.stringify(answer.body);
  for (const secret of ["dm-secret-thread", "dm-run-1", "privateChat", "private"])
    assert.ok(!text.includes(secret), secret);
  // Her own view carries the total too, with no chat in it.
  const own = JSON.stringify((await dani.page.get("/api/account/usage")).body);
  assert.ok(own.includes('"usd":5'));
  assert.ok(!own.includes("dm-secret-thread"));
  // And the limit of the person holds a private chat: the gate asks with `privateChat: true`.
  await kit.spend.setLimit(kit.first.id, { scope: "person", id: dani.id, limitUsd: 5 });
  const stopped = await kit.spend.gate.check({
    orgId: kit.first.id,
    roomId: null,
    personId: dani.id,
    privateChat: true,
  });
  assert.equal(!stopped.ok && stopped.reason, "person-limit");
});

const EVA = { name: "Eva", email: "eva@example.com", password: "eva has a password" };

test("a role that reads one room sees the rest as one unnamed line, and sets limits only where it reaches", async (t) => {
  const { kit, owner, bruno, dani } = await setup(t);
  const org = kit.first.id;
  kit.ledger.push(
    turn(3, { run: "run-dani" }),
    turn(2, { run: "run-bruno" }),
    turn(1.5, { bot: "ops", thread: "th-r-ops-ops" }), // Operações: a room the role doesn't read
  );
  const made = await owner.post(`/api/organizations/${org}/roles`, {
    name: "Uso do Financeiro",
    color: "teal",
    permissions: { rooms: { read: { only: [FIN] } }, org: { usage: true, usageLimits: true, people: true } },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(
    (await owner.patch(`/api/organizations/${org}/people/${dani.id}`, { roleId: made.body.role.id })).status,
    200,
  );
  const eva = await kit.person(owner, org, EVA, "visitor", [FIN]);
  // Limits on Operações and on the organization were set by the owner: Dani sees neither by room.
  assert.equal((await owner.put(limits(kit), { scope: "room", id: "r-ops", limitUsd: 40 })).status, 200);

  const answer = await dani.page.get(`/api/organizations/${org}/usage`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const view = answer.body;
  assert.deepEqual(
    view.rooms.map((one: any) => [one.roomId, one.name, one.usd]),
    [[FIN, "Financeiro", 5]],
  );
  assert.deepEqual(view.otherRooms, { usd: 1.5, tokens: 1_500_000, unpricedTokens: 0, estimate: false });
  assert.equal(view.org.usd, 6.5, "the total is still the organization's");
  const said = JSON.stringify(view);
  for (const hidden of ["r-ops", "Operações", '"limitUsd":40']) assert.ok(!said.includes(hidden), hidden);
  assert.deepEqual(view.limitable, { org: false, rooms: [FIN], people: [dani.id, eva.id].toSorted() });

  // Limits: only rooms it reads, people it could give their role to, and never the whole organization.
  const set = (body: unknown) => dani.page.put(limits(kit), body);
  const code = async (body: unknown) => {
    const done = await set(body);
    return [done.status, done.body.code];
  };
  assert.deepEqual(await code({ scope: "room", id: "r-ops", limitUsd: 5 }), [400, "bad-limit"]);
  assert.deepEqual(await code({ scope: "org", limitUsd: 50 }), [403, "forbidden"]);
  assert.deepEqual(await code({ scope: "person", id: bruno.id, limitUsd: 5 }), [403, "above-role"]);
  const roomLimit = await set({ scope: "room", id: FIN, limitUsd: 8 });
  assert.equal(roomLimit.status, 200, JSON.stringify(roomLimit.body));
  assert.ok(!JSON.stringify(roomLimit.body).includes("Operações"), "the answer is scoped too");
  assert.equal((await set({ scope: "person", id: eva.id, limitUsd: 2 })).status, 200);
  assert.deepEqual(await kit.spend.limits(org), { rooms: { "r-ops": 40, [FIN]: 8 }, people: { [eva.id]: 2 } });

  // An admin reads and sets as before.
  const admin = (await bruno.page.get(`/api/organizations/${org}/usage`)).body;
  assert.deepEqual([admin.rooms.length, admin.otherRooms, admin.limitable], [2, undefined, undefined]);
  assert.equal((await bruno.page.put(limits(kit), { scope: "org", limitUsd: 99 })).status, 200);
});

test("a limit's warning about a room reaches only who reads that room", async () => {
  const { limitAudience } = await import("./org-spend.mts");
  const narrow = noPermissions();
  narrow.rooms.read = { only: [FIN] };
  narrow.org.usage = true;
  const roster = [
    { personId: "adm", orgId: "o", role: "admin" as const, rooms: [] },
    { personId: "fin", orgId: "o", role: "visitor" as const, rooms: [], custom: narrow },
    { personId: "mem", orgId: "o", role: "member" as const, rooms: [FIN] },
  ];
  assert.deepEqual(limitAudience(roster, { scope: "room", id: "r-ops" }), ["adm"]);
  assert.deepEqual(limitAudience(roster, { scope: "room", id: FIN }), ["adm", "fin"]);
  assert.deepEqual(limitAudience(roster, { scope: "org" }), ["adm", "fin"]);
});
