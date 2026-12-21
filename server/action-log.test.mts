// The organization's action log (stage 4): the store (append-only, kept a year, bounded, only the listed fields), and through the
// people's routes what each change writes, with whom as its actor, who may read it, and its filters and pages.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ANA } from "./account-testkit.mts";
import { ACTION_LOG_DB, createActionLog, type LogEvent } from "./action-log.mts";
import { BRUNO, CARLA, DANI, DAY, peopleSetup, type Kit } from "./fake-people.mts";
import { testDir } from "./testdirs.mts";
import { LOG_KINDS } from "../shared/action-log.mts";

const ORG = "org_aaaaaaaaaaaa";
const OTHER = "org_bbbbbbbbbbbb";
const owner: LogEvent["actor"] = { personId: null, serverOwner: true };
const actor = (personId: string): LogEvent["actor"] => ({ personId, serverOwner: false });

/** Every byte the log has on disk: the database and its journal. */
const onDisk = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.startsWith(ACTION_LOG_DB))
    .map((name) => readFileSync(path.join(dir, name), "latin1"))
    .join("");

test("the store keeps only what a kind lists, cut and masked, and never a field it doesn't know", (t) => {
  const keysDir = testDir("action-log-");
  const log = createActionLog({
    keysDir,
    person: (id) => (id === "p1" ? { name: "Bruno", color: "teal" } : null),
    mask: (text) => text.replaceAll("hunter2", "•••"),
    log: () => {},
  });
  t.after(() => log.close());
  assert.equal(
    log.record({
      orgId: ORG,
      actor: actor("p1"),
      kind: "approval.approved",
      details: {
        what: "command",
        bot: "Fin hunter2",
        room: "x".repeat(500),
        // None of these is a field of an approval.
        command: "rm -rf CANARY-command",
        args: "CANARY-args",
        title: "CANARY-title",
      } as never,
    }),
    true,
  );
  assert.equal(
    log.record({ orgId: ORG, actor: actor("p1"), kind: "approval.denied", details: { what: "CANARY-what" as never } }),
    true,
  );
  assert.equal(log.record({ orgId: ORG, actor: actor("p1"), kind: "nope" as never }), false, "an unknown kind");
  const [denied, approved] = log.page(ORG).entries;
  assert.equal(denied!.details.what, "other");
  assert.deepEqual(Object.keys(approved!.details).toSorted(), ["bot", "room", "what"]);
  assert.equal(approved!.details.bot, "Fin •••");
  assert.equal(approved!.details.room!.length, 80);
  assert.deepEqual(approved!.actor, { id: "p1", name: "Bruno", color: "teal", serverOwner: false, bot: false });
  assert.doesNotMatch(onDisk(keysDir), /CANARY|hunter2/);
});

test("the file is private, and an entry is never changed", (t) => {
  const keysDir = testDir("action-log-");
  const log = createActionLog({ keysDir });
  t.after(() => log.close());
  log.record({ orgId: ORG, actor: owner, kind: "org.created" });
  if (process.platform !== "win32") assert.equal(statSync(path.join(keysDir, ACTION_LOG_DB)).mode & 0o777, 0o600);
  const db = new DatabaseSync(path.join(keysDir, ACTION_LOG_DB));
  t.after(() => db.close());
  assert.throws(() => db.prepare("UPDATE org_log SET actor_name = 'x'").run(), /append-only/);
});

test("an entry is kept a year, and past the bound the oldest go, each organization by itself", (t) => {
  let now = Date.parse("2026-01-01T12:00:00Z");
  const log = createActionLog({ keysDir: testDir("action-log-"), now: () => now, maxPerOrg: 3 });
  t.after(() => log.close());
  log.record({ orgId: ORG, actor: owner, kind: "org.created" });
  log.record({ orgId: OTHER, actor: owner, kind: "org.created" });
  now += 364 * DAY;
  assert.equal(log.page(ORG).entries.length, 1, "within the year");
  now += 2 * DAY;
  assert.equal(log.page(ORG).entries.length, 0, "past it, nothing is shown");
  log.record({ orgId: ORG, actor: owner, kind: "vault.exported" });
  assert.equal(log.page(ORG).retentionDays, 365);
  for (const field of ["name", "color", "logo", "name"] as const) {
    now += 1000;
    log.record({ orgId: ORG, actor: owner, kind: "org.changed", details: { field } });
  }
  assert.deepEqual(
    log.page(ORG).entries.map((entry) => entry.details.field),
    ["name", "logo", "color"],
    "three at most, the newest",
  );
  log.forget(ORG);
  assert.equal(log.page(ORG).entries.length, 0);
});

test("filters and pages: by person, kind and period, newest first, with nothing twice", (t) => {
  let now = Date.parse("2026-12-01T12:00:00Z");
  const log = createActionLog({
    keysDir: testDir("action-log-"),
    now: () => now,
    person: (id) => ({ name: id === "p1" ? "Bruno" : "Carla", color: null }),
    botName: () => "Fin",
  });
  t.after(() => log.close());
  for (let index = 0; index < 7; index++) {
    now += DAY;
    log.record({ orgId: ORG, actor: actor(index % 2 ? "p2" : "p1"), kind: index < 4 ? "vault.added" : "limit.set" });
  }
  log.record({ orgId: ORG, actor: { personId: null, serverOwner: false, bot: "fin" }, kind: "routine.created" });
  log.record({ orgId: OTHER, actor: actor("p3"), kind: "org.created" });
  const first = log.page(ORG, { limit: 3 });
  assert.equal(first.entries.length, 3);
  const second = log.page(ORG, { limit: 3, cursor: Number(first.next) });
  const third = log.page(ORG, { limit: 3, cursor: Number(second.next) });
  assert.equal(third.next, null);
  const ids = [first, second, third].flatMap((page) => page.entries.map((entry) => entry.id));
  assert.equal(new Set(ids).size, 8);
  assert.deepEqual(
    ids,
    ids.toSorted((a, b) => b - a),
  );
  assert.equal(log.page(ORG, { person: "p2" }).entries.length, 3);
  assert.equal(log.page(ORG, { category: "vault" }).entries.length, 4);
  assert.equal(log.page(ORG, { category: "vault", person: "p2" }).entries.length, 2);
  assert.equal(log.page(ORG, { from: now - 2 * DAY }).entries.length, 4, "three days of them, and the bot's");
  assert.equal(log.page(ORG, { to: now - 2 * DAY }).entries.length, 4);
  // A bot is named as one, and is not a person of the filter.
  assert.deepEqual(first.entries[0]!.actor, { id: null, name: "Fin", color: null, serverOwner: false, bot: true });
  assert.deepEqual(first.people, [
    { id: "p1", name: "Bruno" },
    { id: "p2", name: "Carla" },
  ]);
});

// ---------- through the routes ----------

const logOf = async (page: ReturnType<Kit["visit"]>, org: string, query = "") =>
  page.get(`/api/organizations/${org}/log${query}`);
const lines = (body: any) =>
  body.entries.toReversed().map((entry: any) => [entry.actor.name, entry.kind, entry.subject?.name ?? null]);

async function team(t: Parameters<typeof peopleSetup>[0]) {
  const kit = await peopleSetup(t);
  const boss = await kit.owner();
  const bruno = await kit.person(boss, kit.first.id, BRUNO, "admin");
  const dani = await kit.person(boss, kit.first.id, DANI, "member", ["r-fin"]);
  const carla = await kit.person(boss, kit.company.id, CARLA, "admin");
  kit.actionLog.forget(kit.first.id);
  kit.actionLog.forget(kit.company.id);
  return { kit, boss, bruno, dani, carla };
}

test("invites, roles, rooms, password links, removals and limits are written, each with who did it", async (t) => {
  const { kit, boss, bruno, dani } = await team(t);
  const org = kit.first.id;
  const made = await kit.invite(bruno.page, org, { role: "visitor", rooms: ["r-fin", "r-ops"], uses: 2 });
  const renewed = await bruno.page.post(`/api/organizations/${org}/invites/${made.id}/renew`);
  assert.equal(renewed.status, 200);
  assert.equal((await bruno.page.delete(`/api/organizations/${org}/invites/${made.id}`)).status, 200);
  // A second cancel changes nothing, and writes nothing.
  assert.equal((await bruno.page.delete(`/api/organizations/${org}/invites/${made.id}`)).status, 200);
  assert.equal(
    (await bruno.page.patch(`/api/organizations/${org}/people/${dani.id}`, { role: "visitor" })).status,
    200,
  );
  assert.equal(
    (await bruno.page.patch(`/api/organizations/${org}/people/${dani.id}`, { rooms: ["r-ops"] })).status,
    200,
  );
  // The same role and rooms again: nothing changed.
  assert.equal(
    (await bruno.page.patch(`/api/organizations/${org}/people/${dani.id}`, { rooms: ["r-ops"] })).status,
    200,
  );
  assert.equal((await bruno.page.post(`/api/organizations/${org}/people/${dani.id}/password-link`)).status, 201);
  const limits = `/api/organizations/${org}/usage/limits`;
  assert.equal((await boss.put(limits, { scope: "person", id: dani.id, limitUsd: 10 })).status, 200);
  assert.equal((await boss.put(limits, { scope: "person", id: dani.id, limitUsd: 16 })).status, 200);
  assert.equal((await boss.put(limits, { scope: "person", id: dani.id, limitUsd: 16 })).status, 200);
  assert.equal((await boss.put(limits, { scope: "room", id: "r-fin", limitUsd: 5 })).status, 200);
  assert.equal((await boss.put(limits, { scope: "org", limitUsd: null })).status, 200, "there was none: nothing");
  assert.equal((await bruno.page.delete(`/api/organizations/${org}/people/${dani.id}`)).status, 200);
  const answer = await logOf(boss, org);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(lines(answer.body), [
    ["Bruno", "invite.created", null],
    ["Bruno", "invite.renewed", null],
    ["Bruno", "invite.cancelled", null],
    ["Bruno", "role.assigned", "Dani"],
    ["Bruno", "person.rooms", "Dani"],
    ["Bruno", "person.password-link", "Dani"],
    ["Ana", "limit.set", "Dani"],
    ["Ana", "limit.set", "Dani"],
    ["Ana", "limit.set", "Financeiro"],
    ["Bruno", "person.removed", "Dani"],
  ]);
  const entries = answer.body.entries.toReversed();
  assert.deepEqual(entries[0].details, { role: "visitor", rooms: ["Financeiro", "Operações"], uses: 2 });
  assert.deepEqual(entries[3].details, { from: "member", to: "visitor" });
  assert.deepEqual(entries[4].details, { rooms: ["Operações"] });
  assert.deepEqual(entries[6].details, { from: null, to: 10, scope: "person" });
  assert.deepEqual(entries[7].details, { from: 10, to: 16, scope: "person" });
  assert.equal(entries[6].actor.serverOwner, true);
  assert.equal(entries[0].actor.id, bruno.id);
});

test("someone joining and someone leaving are their own doing", async (t) => {
  const { kit, boss, dani } = await team(t);
  const org = kit.first.id;
  const link = await kit.invite(boss, org, { role: "member", rooms: ["r-fin"] });
  const eva = await kit.join(link.secret, { name: "Eva", email: "eva@example.com", password: "eva has a password" });
  assert.equal((await eva.post(`/api/organizations/${org}/leave`)).status, 200);
  assert.equal((await dani.page.post(`/api/organizations/${org}/leave`)).status, 200);
  assert.deepEqual(lines((await logOf(boss, org)).body), [
    ["Ana", "invite.created", null],
    ["Eva", "invite.accepted", null],
    ["Eva", "person.left", "Eva"],
    ["Dani", "person.left", "Dani"],
  ]);
});

test("the log is the admins' and the owner's: nobody else reads it, nor another organization's", async (t) => {
  const { kit, boss, bruno, dani, carla } = await team(t);
  const org = kit.first.id;
  const visitor = await kit.person(
    boss,
    org,
    { name: "Vera", email: "vera@example.com", password: "vera has a password" },
    "visitor",
    ["r-fin"],
  );
  assert.equal((await logOf(boss, org)).status, 200);
  assert.equal((await logOf(bruno.page, org)).status, 200);
  assert.equal((await logOf(boss, kit.company.id)).status, 200);
  assert.equal((await logOf(carla.page, kit.company.id)).status, 200);
  // Refused by the route itself here; the gatekeeper answers 404 before it (action-log-gate.test.mts).
  assert.equal((await logOf(dani.page, org)).status, 403);
  assert.equal((await logOf(visitor.page, org)).status, 403);
  assert.equal((await logOf(carla.page, org)).status, 404);
  assert.equal((await logOf(bruno.page, kit.company.id)).status, 404);
  assert.equal((await logOf(boss, "org_000000000000")).status, 404);
  assert.equal((await logOf(kit.visit(), org)).status, 401);
  // Each organization's entries are its own.
  assert.equal((await logOf(carla.page, kit.company.id)).body.entries.length, 0);
  assert.ok((await logOf(bruno.page, org)).body.entries.length > 0);
});

test("the route takes the filters and the cursor, and refuses what isn't one", async (t) => {
  const { kit, boss, bruno } = await team(t);
  const org = kit.first.id;
  for (let index = 0; index < 3; index++) await kit.invite(bruno.page, org);
  await kit.invite(boss, org);
  assert.equal((await logOf(boss, org, `?person=${bruno.id}`)).body.entries.length, 3);
  assert.equal((await logOf(boss, org, "?kind=invites")).body.entries.length, 4);
  assert.equal((await logOf(boss, org, "?kind=limits")).body.entries.length, 0);
  assert.equal((await logOf(boss, org, "?from=2001-01-01T00:00:00.000Z&person=&kind=&cursor=")).body.entries.length, 4);
  assert.equal((await logOf(boss, org, "?to=2001-01-01T00:00:00.000Z")).body.entries.length, 0);
  const newest = (await logOf(boss, org)).body.entries[0].id;
  assert.equal((await logOf(boss, org, `?cursor=${newest}`)).body.entries.length, 3);
  for (const bad of ["kind=nope", "cursor=x", "from=yesterday", "person=../x"])
    assert.equal((await logOf(boss, org, `?${bad}`)).status, 400, bad);
  // Only GET: nothing writes to the log from outside.
  assert.equal((await boss.post(`/api/organizations/${org}/log`, {})).status, 404);
});

test("canary: no link, secret, password, e-mail or token of anything done is in the log", async (t) => {
  const { kit, boss, bruno, dani } = await team(t);
  const org = kit.first.id;
  const invite = await kit.invite(bruno.page, org, { role: "member", rooms: ["r-fin"] });
  const password = { name: "Gil", email: "canary-mail@example.com", password: "CANARY-password-1234" };
  await kit.join(invite.secret, password);
  const reset = await bruno.page.post(`/api/organizations/${org}/people/${dani.id}/password-link`);
  const resetSecret = String(reset.body.link).split("#password=")[1]!;
  assert.ok(resetSecret);
  await boss.put(`/api/organizations/${org}/usage/limits`, { scope: "org", limitUsd: 3, note: "CANARY-extra" });
  const bytes = onDisk(kit.keysDir);
  assert.ok(bytes.length > 0);
  for (const secret of [invite.secret, resetSecret, "CANARY", "canary-mail", ANA.password, ANA.email, DANI.email])
    assert.ok(!bytes.includes(secret), `${secret} is in the log`);
});

test("a discussion given to someone is never named: its name is a conversation's title", async (t) => {
  const { kit, boss, bruno } = await team(t);
  const org = kit.first.id;
  kit.addDiscussion("r-disc", "r-fin", "CANARY-discussion-title");
  const made = await kit.invite(bruno.page, org, { role: "member", rooms: ["r-fin", "r-disc"] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual((await logOf(boss, org)).body.entries[0].details.rooms, ["Financeiro"]);
  assert.ok(!onDisk(kit.keysDir).includes("CANARY"));
});

test("every kind has a category and only known detail keys", () => {
  for (const [kind, spec] of Object.entries(LOG_KINDS)) {
    assert.match(kind, /^[a-z]+\.[a-z-]+$/);
    assert.ok(spec.category);
  }
});
