// (organizations stage 4) Custom roles through the people's routes: making, changing and deleting them, giving them by the
// list and by invite, the ceiling, what moves when one is deleted, what changes at once, and what the log is told.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openAccountStore } from "./account-store.mts";
import { BRUNO, CARLA, DANI, DAY, peopleSetup, type Kit } from "./fake-people.mts";
import { testDir } from "./testdirs.mts";

type Page = Awaited<ReturnType<Kit["owner"]>>;
const roles = (org: string) => `/api/organizations/${org}/roles`;
const people = (org: string) => `/api/organizations/${org}/people`;

const reads = (rooms: string[], extra: object = {}) => ({
  rooms: { read: { only: rooms }, post: { only: rooms } },
  ...extra,
});

async function makeRole(page: Page, org: string, name: string, permissions: object) {
  const made = await page.post(roles(org), { name, color: "teal", permissions });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.role as { id: string; version: number };
}

async function byRole(kit: Kit, owner: Page, org: string, who: typeof BRUNO, roleId: string) {
  const made = await owner.post(`/api/organizations/${org}/invites`, { roleId, validityMs: DAY, uses: 1 });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const page = await kit.join(String(made.body.link).split("#invite=")[1]!, who);
  return { page, id: (await page.get("/api/account/me")).body.person.id as string };
}

const personOf = async (page: Page, org: string, name: string) =>
  (await page.get(people(org))).body.people.find((one: { name: string }) => one.name === name);
const membershipOf = (kit: Kit, id: string, org: string) => kit.store.membership(id, org);

test("the roles page lists the custom ones and the four built-in ones, with who has each", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const junior = await makeRole(owner, org, "Financeiro júnior", {
    ...reads(["r-emp1"]),
    bots: { private: { only: ["emp"] } },
    org: { usage: true },
  });
  await byRole(kit, owner, org, BRUNO, junior.id);
  await kit.person(owner, org, CARLA, "member", ["r-emp2"]);
  const view = await owner.get(roles(org));
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.deepEqual(
    view.body.roles.map((r: any) => [r.name, r.builtIn, r.people, r.editable, r.assignable]),
    [
      ["Financeiro júnior", null, 1, true, true],
      ["visitor", "visitor", 0, false, true],
      ["member", "member", 1, false, true],
      ["admin", "admin", 0, false, true],
      ["owner", "owner", 1, false, true],
    ],
  );
  assert.deepEqual(view.body.rooms.map((r: any) => r.name).toSorted(), ["Geral", "Projetos"]);
  assert.deepEqual(
    view.body.bots.map((b: any) => b.slug),
    ["emp"],
  );
  const bruno = await personOf(owner, org, "Bruno");
  assert.deepEqual([bruno.role, bruno.roleId, bruno.rooms, bruno.everyRoom], ["visitor", junior.id, ["r-emp1"], false]);
});

test("nobody is let into a room that works in a folder of the server owner's computer, by any way in", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const invite = (body: object) =>
    owner.post(`/api/organizations/${org}/invites`, { validityMs: DAY, uses: 1, ...body });
  const early = await invite({ role: "member", rooms: ["r-emp1"] });
  const scoped = await makeRole(owner, org, "Um", reads(["r-emp1"]));
  const other = await makeRole(owner, org, "Dois", reads(["r-emp2"]));
  const { id } = await byRole(kit, owner, org, BRUNO, other.id);
  const change = (body: object) => owner.patch(`${people(org)}/${id}`, body);

  kit.roomList.find((room) => room.id === "r-emp1")!.folder = "/home/x/site";
  const accept = async () => {
    const secret = String(early.body.link).split("#invite=")[1]!;
    return kit.visit().post("/api/invites/accept", { secret, ...CARLA, password2: CARLA.password });
  };
  for (const [what, refused] of [
    ["an invite", await invite({ role: "member", rooms: ["r-emp1"] })],
    ["an admin's invite, who reads every room", await invite({ role: "admin" })],
    ["a role that opens it", await change({ roleId: scoped.id })],
    ["another built-in role", await change({ role: "admin" })],
    [
      "the role they have",
      await owner.patch(`${roles(org)}/${other.id}`, {
        version: other.version,
        permissions: reads(["r-emp1", "r-emp2"]),
      }),
    ],
  ] as const)
    assert.deepEqual([refused.status, refused.body.code], [409, "room-folder"], what);
  // Who opens a link made before is nobody here: they aren't told of a folder.
  const closed = await accept();
  assert.deepEqual([closed.status, closed.body.code], [409, "invite-closed"]);
  assert.doesNotMatch(JSON.stringify(closed.body), /folder|site/);
  assert.equal(kit.store.roster(org).length, 1, "Carla isn't in, and has no account left behind");
  assert.equal((await change({ role: "member", rooms: ["r-emp2"] })).status, 200, "the other rooms are as they were");

  delete kit.roomList.find((room) => room.id === "r-emp1")!.folder;
  assert.equal((await accept()).status, 201);
});

test("a role's name, colour and permissions are checked, and a scope names only the organization's own", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const bad: [object, number, string][] = [
    [{ name: "  " }, 400, "role-name"],
    [{ name: "x".repeat(41) }, 400, "role-name"],
    [{ name: "Admin" }, 409, "role-taken"],
    [{ name: "Dono do servidor" }, 409, "role-taken"],
    [{ color: "javascript:alert(1)" }, 400, "role-color"],
    [{ permissions: { org: { fullAccess: true } } }, 403, "never-grantable"],
    [{ permissions: { t3: true } }, 403, "never-grantable"],
    [{ permissions: reads(["r-fin"]) }, 400, "bad-rooms"], // another organization's room
    [{ permissions: { bots: { manage: { only: ["fin"] } } } }, 400, "bad-permissions"],
    [{ permissions: { rooms: { post: { all: true } } } }, 400, "bad-permissions"],
  ];
  for (const [change, status, code] of bad) {
    const made = await owner.post(roles(org), { name: "A", color: "teal", permissions: {}, ...change });
    assert.deepEqual([made.status, made.body.code], [status, code], JSON.stringify(change));
  }
  await makeRole(owner, org, "Contador", {});
  const again = await owner.post(roles(org), { name: "CONTADOR", color: "teal", permissions: {} });
  assert.deepEqual([again.status, again.body.code], [409, "role-taken"]);
  // The same name in another organization is another role.
  await makeRole(owner, kit.first.id, "Contador", {});
  // Built-in roles are not changed or deleted: there is no such route.
  for (const id of ["admin", "member"]) {
    assert.equal((await owner.patch(`${roles(org)}/${id}`, { name: "X", version: 0 })).status, 404, id);
    assert.equal((await owner.delete(`${roles(org)}/${id}`, {})).status, 404, id);
  }
});

test("who manages people gives nobody more than they have, and only who changes admins makes or touches one", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const admin = await kit.person(owner, org, BRUNO, "admin");
  // An admin: every permission but changing admins and deleting the organization.
  const nearly = await makeRole(admin.page, org, "Quase admin", { org: { people: true, vault: true, settings: true } });
  const over = await admin.page.post(roles(org), {
    name: "Chefe",
    color: "teal",
    permissions: { org: { manageAdmins: true } },
  });
  assert.deepEqual([over.status, over.body.code], [403, "forbidden"]);
  const chief = await makeRole(owner, org, "Chefe", { org: { manageAdmins: true } });
  // And can't give, change or delete the owner's higher one.
  const carla = await kit.person(owner, org, CARLA, "member", ["r-emp1"]);
  for (const refused of [
    await admin.page.patch(`${people(org)}/${carla.id}`, { roleId: chief.id }),
    await admin.page.patch(`${people(org)}/${carla.id}`, { role: "admin" }),
    await admin.page.patch(`${roles(org)}/${chief.id}`, { name: "Y", version: 1 }),
    await admin.page.delete(`${roles(org)}/${chief.id}`, {}),
  ])
    assert.deepEqual([refused.status, refused.body.code], [403, "forbidden"]);
  assert.equal((await admin.page.patch(`${people(org)}/${carla.id}`, { roleId: nearly.id })).status, 200);

  // A custom people manager: their own rooms and bots are the ceiling.
  const gestora = await makeRole(owner, org, "Gestora", {
    ...reads(["r-emp1"]),
    bots: { private: { only: ["emp"] } },
    org: { people: true },
  });
  const dani = await byRole(kit, owner, org, DANI, gestora.id);
  const refusals: [object, string][] = [
    [{ org: { vault: true } }, "above-role"],
    [reads(["r-emp2"]), "above-role"],
    [{ rooms: { read: { all: true } } }, "above-role"],
    [{ bots: { manage: { only: ["emp"] } } }, "above-role"],
  ];
  for (const [permissions, code] of refusals) {
    const made = await dani.page.post(roles(org), { name: "Teste", color: "teal", permissions });
    assert.deepEqual([made.status, made.body.code], [403, code], JSON.stringify(permissions));
  }
  await makeRole(dani.page, org, "Leitor", { rooms: { read: { only: ["r-emp1"] } } });
  const invite = (body: object) =>
    dani.page.post(`/api/organizations/${org}/invites`, { validityMs: DAY, uses: 1, ...body });
  assert.equal((await invite({ role: "member", rooms: ["r-emp1"] })).status, 201);
  assert.deepEqual((await invite({ role: "member", rooms: ["r-emp2"] })).body.code, "above-role");
  assert.deepEqual((await invite({ role: "admin" })).body.code, "forbidden");
  assert.deepEqual((await invite({ roleId: nearly.id })).body.code, "above-role");
  // The list says what they can't touch.
  const view = await dani.page.get(roles(org));
  const flags = Object.fromEntries(view.body.roles.map((r: any) => [r.name, [r.editable, r.assignable]]));
  assert.deepEqual(flags.Gestora, [true, true]);
  assert.deepEqual(flags["Quase admin"], [false, false]);
  assert.deepEqual(flags.admin, [false, false]);
  assert.deepEqual(
    view.body.rooms.map((r: any) => r.id),
    ["r-emp1"],
  );
  // Nobody changes their own, and the usage routes want their own permission.
  assert.equal((await dani.page.patch(`${people(org)}/${dani.id}`, { roleId: nearly.id })).body.code, "self");
  assert.equal((await dani.page.get(`/api/organizations/${org}/usage`)).status, 403);
});

test("a save from an older copy says who saved first and what the role is now", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const admin = await kit.person(owner, org, BRUNO, "admin");
  const role = await makeRole(owner, org, "Contador", {});
  const first = await admin.page.patch(`${roles(org)}/${role.id}`, {
    permissions: { org: { usage: true } },
    version: 1,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.role.version, 2);
  const late = await owner.patch(`${roles(org)}/${role.id}`, { name: "Contadora", version: 1 });
  assert.deepEqual([late.status, late.body.code, late.body.by], [409, "role-changed", "Bruno"]);
  assert.deepEqual(
    [late.body.role.name, late.body.role.version, late.body.role.permissions.org.usage],
    ["Contador", 2, true],
  );
});

test("deleting a role in use moves its people and its pending invites to another, all at once", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const role = await makeRole(owner, org, "Financeiro júnior", reads(["r-emp2"]));
  const bruno = await byRole(kit, owner, org, BRUNO, role.id);
  const pending = await owner.post(`/api/organizations/${org}/invites`, { roleId: role.id, validityMs: DAY, uses: 1 });
  const unused = await owner.delete(`${roles(org)}/${role.id}`, {});
  assert.deepEqual(
    [unused.status, unused.body.code, unused.body.people, unused.body.invites],
    [409, "role-in-use", 1, 1],
  );
  // Nothing moved, and a replacement that doesn't exist changes nothing either.
  assert.equal((await owner.delete(`${roles(org)}/${role.id}`, { replacement: role.id })).body.code, "bad-replacement");
  assert.equal((await owner.delete(`${roles(org)}/${role.id}`, { replacement: "owner" })).body.code, "bad-replacement");
  assert.equal(membershipOf(kit, bruno.id, org)!.roleId, role.id);
  const gone = await owner.delete(`${roles(org)}/${role.id}`, { replacement: "member" });
  assert.deepEqual([gone.status, gone.body.moved, gone.body.invites], [200, 1, 1], JSON.stringify(gone.body));
  assert.deepEqual(membershipOf(kit, bruno.id, org), { orgId: org, role: "member", rooms: ["r-emp2"] });
  const carla = await kit.join(String(pending.body.link).split("#invite=")[1]!, CARLA);
  const carlaId = (await carla.get("/api/account/me")).body.person.id;
  assert.deepEqual(membershipOf(kit, carlaId, org), { orgId: org, role: "member", rooms: ["r-emp2"] });
  assert.equal((await owner.get(roles(org))).body.roles.length, 4);
});

test("from a custom role back to a member, the rooms it read are kept; a custom role takes none", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const role = await makeRole(owner, org, "Leitor", { rooms: { read: { all: true } } });
  const bruno = await kit.person(owner, org, BRUNO, "member", ["r-emp1"]);
  assert.equal(
    (await owner.patch(`${people(org)}/${bruno.id}`, { roleId: role.id, rooms: ["r-emp1"] })).body.code,
    "bad-rooms",
  );
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: role.id })).status, 200);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { rooms: ["r-emp1"] })).body.code, "bad-rooms");
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { role: "visitor" })).status, 200);
  assert.deepEqual(membershipOf(kit, bruno.id, org)!.rooms, ["r-emp1", "r-emp2"]);
});

/** An open stream of the person's page, and whether the server ended it. */
async function stream(base: string, page: { cookie(): string; key(): string | null }) {
  const req = http.get(`${base}/stream`, { headers: { cookie: page.cookie(), "x-kinbot-key": page.key() ?? "" } });
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  res.resume();
  const ended = new Promise<void>((resolve) => res.once("close", resolve));
  return {
    ended: Promise.race([ended.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]),
  };
}

test("a change to a role, or to a person's role, is felt at once by what they have open", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const role = await makeRole(owner, org, "Leitor", reads(["r-emp1"]));
  const bruno = await byRole(kit, owner, org, BRUNO, role.id);
  const open = await stream(kit.base, bruno.page);
  const saved = await owner.patch(`${roles(org)}/${role.id}`, { permissions: reads(["r-emp2"]), version: 1 });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await open.ended, true, "the open stream starts over");
  const session = (await bruno.page.get("/who")).body;
  assert.deepEqual(session.memberships[0].custom.rooms.read, { only: ["r-emp2"] });
  // A room deleted leaves the scope, so one made later is not given by accident.
  kit.people.forgetScoped({ room: "r-emp2" });
  assert.equal(kit.store.membership(bruno.id, org)!.custom!.rooms.read, null);
});

test("the organization's log says roles made, changed, deleted and given, a custom one by its name", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const role = await makeRole(owner, org, "Leitor", {});
  const other = await makeRole(owner, org, "Contador", {});
  const bruno = await kit.person(owner, org, BRUNO, "member", ["r-emp1"]);
  await owner.patch(`${people(org)}/${bruno.id}`, { roleId: role.id });
  await owner.patch(`${roles(org)}/${role.id}`, { name: "Leitora", version: 1 });
  await byRole(kit, owner, org, CARLA, role.id);
  await owner.delete(`${roles(org)}/${role.id}`, { replacement: other.id });
  await owner.delete(`${roles(org)}/${other.id}`, { replacement: "visitor" });
  const entries = kit.actionLog.page(org).entries.toReversed();
  assert.deepEqual(
    entries
      .filter((entry) => entry.kind.startsWith("role."))
      .map((entry) => [entry.kind, entry.actor.name, entry.subject?.name, entry.details]),
    [
      ["role.created", "Ana", "Leitor", {}],
      ["role.created", "Ana", "Contador", {}],
      ["role.assigned", "Ana", "Bruno", { from: { builtIn: "member" }, to: { name: "Leitor" } }],
      ["role.changed", "Ana", "Leitora", {}],
      ["role.deleted", "Ana", "Leitora", { to: { name: "Contador" } }],
      ["role.deleted", "Ana", "Contador", { to: { builtIn: "visitor" } }],
    ],
  );
  // An invite of a custom role is told by its name, when made and when used.
  assert.deepEqual(
    entries
      .filter((entry) => entry.kind.startsWith("invite.") && entry.actor.name !== "Bruno")
      .slice(-2)
      .map((entry) => [entry.kind, entry.details.role]),
    [
      ["invite.created", { name: "Leitora" }],
      ["invite.accepted", { name: "Leitora" }],
    ],
  );
});

test("the log is read by a custom role with its own permission, and by no other", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const auditor = await makeRole(owner, org, "Auditor", { org: { log: true } });
  const gestora = await makeRole(owner, org, "Gestora", { org: { people: true } });
  const bruno = await byRole(kit, owner, org, BRUNO, auditor.id);
  const carla = await byRole(kit, owner, org, CARLA, gestora.id);
  const log = `/api/organizations/${org}/log`;
  assert.equal((await bruno.page.get(log)).status, 200);
  assert.equal((await carla.page.get(log)).status, 403);
});

test("an account file from before custom roles gains the columns, and its people keep their built-in roles", () => {
  const keys = testDir("roles-old-");
  openAccountStore(keys).close();
  const db = new DatabaseSync(`${keys}/account.db`);
  db.exec("ALTER TABLE kinbot_membership DROP COLUMN role_id");
  db.exec("ALTER TABLE kinbot_invite DROP COLUMN role_id");
  db.exec("DROP TABLE kinbot_role");
  db.exec(
    `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u1', 'Old', 'o@x', 0, '2026-01-01', '2026-01-01')`,
  );
  db.exec(
    "INSERT INTO kinbot_membership (person_id, org_id, role, rooms, created_at) VALUES ('u1', 'org_a', 'member', '[\"r1\"]', 1)",
  );
  db.close();
  const again = openAccountStore(keys);
  const row = again.db.prepare("SELECT role, role_id, rooms FROM kinbot_membership").get();
  assert.deepEqual({ ...row }, { role: "member", role_id: null, rooms: '["r1"]' });
  again.close();
});
