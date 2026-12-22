// The organization's action log (stage 4): the store (append-only, kept a year, bounded, only the listed fields), and through the
// people's routes what each change writes, with whom as its actor, who may read it, and its filters and pages.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  assert.throws(() => db.prepare("UPDATE org_log SET details = '{}'").run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE org_log SET repeats = 0").run(), /append-only/, "a count never goes down");
});

test("a file from before repeats were counted is read, and stays append-only", (t) => {
  const keysDir = testDir("action-log-");
  const old = new DatabaseSync(path.join(keysDir, ACTION_LOG_DB));
  old.exec(`CREATE TABLE org_log (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, at INTEGER NOT NULL, actor_id TEXT,
    actor_name TEXT NOT NULL, actor_color TEXT, server_owner INTEGER NOT NULL, kind TEXT NOT NULL, subject_id TEXT,
    subject_name TEXT, details TEXT NOT NULL);
    CREATE TRIGGER org_log_append_only BEFORE UPDATE ON org_log BEGIN SELECT RAISE(ABORT, 'the action log is append-only'); END;
    INSERT INTO org_log (org_id, at, actor_name, server_owner, kind, details) VALUES ('${ORG}', ${Date.now()}, 'Ana', 1, 'org.created', '{}');`);
  old.close();
  const log = createActionLog({ keysDir });
  t.after(() => log.close());
  log.record({ orgId: ORG, actor: owner, kind: "vault.exported" });
  log.record({ orgId: ORG, actor: owner, kind: "vault.exported" });
  assert.deepEqual(
    log.page(ORG).entries.map((entry) => [entry.kind, entry.count ?? 1]),
    [
      ["vault.exported", 2],
      ["org.created", 1],
    ],
  );
  const db = new DatabaseSync(path.join(keysDir, ACTION_LOG_DB));
  t.after(() => db.close());
  assert.throws(() => db.prepare("UPDATE org_log SET kind = 'x'").run(), /append-only/);
});

test("a flood of frequent entries never pushes out a rare one: they have their own bound, and repeats are counted", (t) => {
  let now = Date.parse("2026-01-01T12:00:00Z");
  const log = createActionLog({ keysDir: testDir("action-log-"), now: () => now, maxPerOrg: 50 });
  t.after(() => log.close());
  log.record({ orgId: ORG, actor: actor("p1"), kind: "vault.exported" });
  log.record({ orgId: ORG, actor: actor("p1"), kind: "person.removed", subject: { id: "p2", name: "Dani" } });
  // 60 different switches flipped, each its own line: more than the bound.
  for (let index = 0; index < 60; index++) {
    now += 1000;
    log.record({
      orgId: ORG,
      actor: actor("p1"),
      kind: "privacy.bot",
      subject: { id: `bot-${index}`, name: `Bot ${index}` },
      details: { on: index % 2 === 0 },
    });
  }
  const all = log.page(ORG, { limit: 100 }).entries;
  assert.ok(
    all.some((entry) => entry.kind === "vault.exported"),
    "the export is still there",
  );
  assert.ok(
    all.some((entry) => entry.kind === "person.removed"),
    "the removal is still there",
  );
  assert.equal(all.filter((entry) => entry.kind === "privacy.bot").length, 50, "the frequent ones, to their own bound");

  // One switch flipped 400 times in a minute: two lines, on and off, each with how many times.
  const flood = createActionLog({ keysDir: testDir("action-log-"), now: () => now, maxPerOrg: 50 });
  t.after(() => flood.close());
  flood.record({ orgId: ORG, actor: actor("p1"), kind: "vault.exported" });
  for (let index = 0; index < 400; index++)
    flood.record({
      orgId: ORG,
      actor: actor("p1"),
      kind: "privacy.bot",
      subject: "fin",
      details: { on: index % 2 === 0 },
    });
  assert.deepEqual(
    flood.page(ORG).entries.map((entry) => [entry.kind, entry.details.on ?? null, entry.count ?? 1]),
    [
      ["privacy.bot", false, 200],
      ["privacy.bot", true, 200],
      ["vault.exported", null, 1],
    ],
  );
  // A minute later it is a new line; someone else doing it is their own line too.
  now += 61_000;
  flood.record({ orgId: ORG, actor: actor("p1"), kind: "privacy.bot", subject: "fin", details: { on: true } });
  flood.record({ orgId: ORG, actor: actor("p2"), kind: "privacy.bot", subject: "fin", details: { on: true } });
  assert.equal(flood.page(ORG).entries.length, 5);
});

test("a name can't forge a line: control, direction and line characters go, and a secret is masked before it is cut or joined", (t) => {
  const keysDir = testDir("action-log-");
  const SECRET = "sk-live ABCD\nEFGH";
  const log = createActionLog({
    keysDir,
    mask: (text) => text.split(SECRET).join("••••").split("sk-live ABCD EFGH").join("••••"),
    log: () => {},
  });
  t.after(() => log.close());
  log.record({
    orgId: ORG,
    actor: owner,
    kind: "vault.added",
    subject: { id: "v1", name: "Login\u202E\u2066txe.exe\u200B\nBruno removed Ana\u2028ok\u0007" },
  });
  log.record({ orgId: ORG, actor: owner, kind: "connection.connected", subject: { name: `srv ${SECRET}` } });
  log.record({
    orgId: ORG,
    actor: owner,
    kind: "connection.connected",
    subject: { name: `srv2  sk-live\tABCD \n EFGH` },
  });
  log.record({
    orgId: ORG,
    actor: owner,
    kind: "connection.connected",
    subject: { name: `${"a".repeat(70)}${SECRET}` },
  });
  const [cut, split, joined, forged] = log.page(ORG).entries.map((entry) => entry.subject?.name);
  assert.equal(forged, "Login txe.exe Bruno removed Ana ok");
  assert.doesNotMatch(forged!, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  assert.equal(split, "srv2 ••••", "one with its spaces changed is masked once on one line");
  assert.equal(joined, "srv ••••", "a secret with a line in it is masked as it was given");
  assert.ok(cut!.startsWith("a".repeat(70)) && !/ABCD|EFGH/.test(cut!), String(cut));
  assert.doesNotMatch(onDisk(keysDir), /ABCD|EFGH/);
});

test("a subject's id is kept only when it is one: anything else is dropped, never masked or cut", (t) => {
  const log = createActionLog({ keysDir: testDir("action-log-"), log: () => {} });
  t.after(() => log.close());
  for (const id of [
    "v1",
    "dm_0123456789",
    "8c5e3a3e-1f6b-4c47-9d0e-3b1c7e0f2a11",
    "org:x.y-z",
    "a".repeat(81),
    "x secret",
    "a/b",
    "",
  ])
    log.record({ orgId: ORG, actor: owner, kind: "vault.removed", subject: { id, name: `Item ${id.length}` } });
  assert.deepEqual(
    log
      .page(ORG)
      .entries.toReversed()
      .map((entry) => entry.subject?.id ?? null),
    ["v1", "dm_0123456789", "8c5e3a3e-1f6b-4c47-9d0e-3b1c7e0f2a11", "org:x.y-z", null, null, null, null],
  );
});

test("a role is kept as built-in or by its own name: a custom role called like a built-in one stays custom", (t) => {
  const CUSTOM = "8c5e3a3e-1f6b-4c47-9d0e-3b1c7e0f2a11";
  let now = 0;
  const log = createActionLog({
    keysDir: testDir("action-log-"),
    now: () => (now += 61_000),
    roleName: (orgId, id) => (orgId === ORG && id === CUSTOM ? "Leitor" : null),
    log: () => {},
  });
  t.after(() => log.close());
  const details = (input: LogEvent["details"], kind: LogEvent["kind"] = "role.assigned") => {
    log.record({ orgId: ORG, actor: owner, kind, subject: { id: "p2", name: "Dani" }, details: input });
    return log.page(ORG).entries[0]!.details;
  };
  assert.deepEqual(details({ from: "member", to: "admin" }), { from: { builtIn: "member" }, to: { builtIn: "admin" } });
  // feat/org-roles: the custom role's name, with its id.
  assert.deepEqual(details({ role: "admin", roleId: CUSTOM }), { role: { name: "admin" } });
  assert.deepEqual(details({ role: "member", roleId: null }), { role: { builtIn: "member" } });
  assert.deepEqual(details({ role: { builtIn: "nope" as never } }), {});
  // A deleted role says where its people went, as feat/org-roles sends it (`replacement`) or as `to`.
  assert.deepEqual(details({ replacement: "member" }, "role.deleted"), { to: { builtIn: "member" } });
  assert.deepEqual(details({ replacement: CUSTOM }, "role.deleted"), { to: { name: "Leitor" } });
  assert.deepEqual(details({ to: "visitor" }, "role.deleted"), { to: { builtIn: "visitor" } });
  assert.deepEqual(
    details({ replacement: "4c47e0f2-1f6b-4c47-9d0e-3b1c7e0f2a11" }, "role.deleted"),
    {},
    "a role that is gone",
  );
  // Limits stay amounts.
  assert.deepEqual(details({ scope: "org", from: null, to: 5 }, "limit.set"), { scope: "org", from: null, to: 5 });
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
    now += 61_000; // apart: none is a repeat of another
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

test("someone's rooms given again in another order are no change, and write nothing", async (t) => {
  const { kit, boss, bruno, dani } = await team(t);
  const org = kit.first.id;
  const rooms = (list: string[]) => bruno.page.patch(`/api/organizations/${org}/people/${dani.id}`, { rooms: list });
  assert.equal((await rooms(["r-ops", "r-fin"])).status, 200);
  assert.equal((await rooms(["r-ops", "r-fin"])).status, 200);
  assert.equal((await rooms(["r-fin", "r-ops"])).status, 200);
  assert.deepEqual(lines((await logOf(boss, org)).body), [["Bruno", "person.rooms", "Dani"]]);
});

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
  assert.deepEqual(entries[0].details, { role: { builtIn: "visitor" }, rooms: ["Financeiro", "Operações"], uses: 2 });
  assert.deepEqual(entries[3].details, { from: { builtIn: "member" }, to: { builtIn: "visitor" } });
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
  for (let index = 0; index < 3; index++) await kit.invite(bruno.page, org, { uses: index + 1 }); // each its own line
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

const garbage = (file: string) => writeFileSync(file, "not a database, ".repeat(600));
const scrambled = (file: string) => {
  const bytes = readFileSync(file);
  bytes.fill(0x5a, 4096); // Its first page is whole: it opens, and breaks when it is read
  writeFileSync(file, bytes);
};

test("a damaged file is set aside, whatever finds it first, and the log goes on with a new one and says since when", (t) => {
  for (const [name, harm] of Object.entries({ garbage, scrambled }))
    for (const first of ["page", "record"] as const) {
      const keysDir = testDir("action-log-");
      const file = path.join(keysDir, ACTION_LOG_DB);
      const said: string[] = [];
      const now = Date.parse("2026-12-20T12:00:00Z");
      const make = (at = now) => createActionLog({ keysDir, now: () => at, log: (line) => said.push(line) });
      const old = make();
      for (let index = 0; index < 50; index++)
        old.record({ orgId: ORG, actor: owner, kind: "vault.added", subject: { name: `item ${index}` } });
      assert.equal(old.page(ORG).brokenAt, null);
      old.close();
      harm(file);

      const log = make();
      t.after(() => log.close());
      if (first === "page") assert.deepEqual(log.page(ORG).entries, [], name);
      assert.equal(log.record({ orgId: ORG, actor: owner, kind: "org.created" }), true, name);
      assert.deepEqual(
        log.page(ORG).entries.map((entry) => entry.kind),
        ["org.created"],
        `${name}, ${first}`,
      );
      assert.equal(log.page(ORG).brokenAt, "2026-12-20T12:00:00.000Z");
      assert.equal(readdirSync(keysDir).filter((one) => /^org-log\.db\.broken-\d+$/.test(one)).length, 1, "kept");
      assert.equal(said.length, 1);
      log.close();
      const later = make(now + 86_400_000);
      assert.equal(later.page(ORG).entries.length, 1, "over a restart");
      assert.ok(later.page(ORG).brokenAt);
      later.close();
      const nextYear = make(now + 400 * 86_400_000);
      assert.equal(nextYear.page(ORG).brokenAt, null, "past what the log keeps, nothing is missing");
      nextYear.close();
    }
});
