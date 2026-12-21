// (organizations stage 4) What a custom role must never reach, found by the security review of the custom roles: the ceiling
// for a role that may change admins, a row an older Kinbot changed, what a narrow people manager is shown, and team usage for
// a role that reads only some rooms. Through the store and the people's routes (fake-people.mts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { BRUNO, CARLA, DANI, DAY, peopleSetup, type Kit } from "./fake-people.mts";

type Page = Awaited<ReturnType<Kit["owner"]>>;
const roles = (org: string) => `/api/organizations/${org}/roles`;
const people = (org: string) => `/api/organizations/${org}/people`;

async function makeRole(page: Page, org: string, name: string, permissions: object) {
  const made = await page.post(roles(org), { name, color: "teal", permissions });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.role as { id: string; version: number };
}

/** Everything a role can be given, in every room and bot of the company. */
const everything = {
  rooms: { read: { all: true }, post: { all: true }, approve: { all: true } },
  bots: { private: { all: true }, manage: { all: true } },
  org: {
    usage: true,
    usageLimits: true,
    vault: true,
    connectors: true,
    people: true,
    routines: true,
    log: true,
    settings: true,
    manageAdmins: true,
  },
};

test("a role that may change admins still gives nothing beyond itself: no all-powerful role, no owner, no admin", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  // One room, the people, and "change admins": the review's chain.
  const narrow = await makeRole(owner, org, "Chefe de uma sala", {
    rooms: { read: { only: ["r-emp1"] } },
    org: { people: true, manageAdmins: true },
  });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: narrow.id })).status, 200);
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  const dani = await kit.person(owner, org, DANI, "admin");

  // Through the routes.
  const allPowerful = await bruno.page.post(roles(org), { name: "Tudo", color: "teal", permissions: everything });
  assert.deepEqual([allPowerful.status, allPowerful.body.code], [403, "above-role"]);
  for (const role of ["owner", "admin"]) {
    const made = await bruno.page.patch(`${people(org)}/${carla.id}`, { role });
    assert.deepEqual([made.status, made.body.code], [403, "above-role"], role);
  }
  // An admin's place is more than this role: not demoted, removed or given a password link.
  for (const refused of [
    await bruno.page.patch(`${people(org)}/${dani.id}`, { role: "visitor", rooms: ["r-emp1"] }),
    await bruno.page.delete(`${people(org)}/${dani.id}`, {}),
    await bruno.page.post(`${people(org)}/${dani.id}/password-link`, {}),
  ])
    assert.deepEqual([refused.status, refused.body.code], [403, "above-role"]);
  // Nor a role wider than its own, nor a role of theirs widened.
  const own = await bruno.page.post(roles(org), {
    name: "Chefe",
    color: "teal",
    permissions: { rooms: { read: { only: ["r-emp1"] } }, org: { people: true, manageAdmins: true } },
  });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  const widened = await bruno.page.patch(`${roles(org)}/${own.body.role.id}`, {
    permissions: { ...everything, org: { people: true, manageAdmins: true } },
    version: own.body.role.version,
  });
  assert.deepEqual([widened.status, widened.body.code], [403, "above-role"]);
  // An invite gives no admin, and deleting a role in use moves nobody up.
  const link = await bruno.page.post(`/api/organizations/${org}/invites`, { role: "admin", validityMs: DAY, uses: 1 });
  assert.deepEqual([link.status, link.body.code], [403, "above-role"]);
  const spare = await makeRole(owner, org, "Sobra", { rooms: { read: { only: ["r-emp1"] } } });
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { roleId: spare.id })).status, 200);
  const moved = await bruno.page.delete(`${roles(org)}/${spare.id}`, { replacement: "owner" });
  assert.deepEqual([moved.status, moved.body.code], [403, "above-role"]);
  assert.equal(kit.store.membership(carla.id, org)?.roleId, spare.id);

  // What it may give is what the web offers: no owner, no admin, no role above it.
  const view = (await bruno.page.get(roles(org))).body.roles as { id: string; assignable: boolean }[];
  assert.deepEqual(
    view
      .filter((role) => role.assignable)
      .map((role) => role.id)
      .toSorted(),
    [narrow.id, spare.id, own.body.role.id, "visitor", "member"].toSorted(),
  );
  assert.deepEqual(
    ((await bruno.page.get(people(org))).body.people as { id: string; manageable?: boolean }[])
      .filter((one) => one.manageable)
      .map((one) => one.id),
    [carla.id],
  );

  // The store asks the same, whoever calls it.
  const actor = { kind: "person" as const, personId: bruno.id };
  assert.throws(() => kit.store.createRole(actor, org, { name: "Tudo 2", color: "teal", permissions: everything }), {
    code: "above-role",
  });
  assert.throws(() => kit.store.changeMember(actor, org, carla.id, { role: "owner" }), { code: "above-role" });
  assert.equal(kit.store.membership(carla.id, org)?.role, "visitor");
  // The owner, the one with everything, is as before.
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { role: "owner" })).status, 200);
});

test("a custom role's row that an older Kinbot changed is that version's built-in role, never the custom one again", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const wide = await makeRole(owner, org, "Amplo", {
    rooms: { read: { all: true }, post: { all: true } },
    bots: { private: { all: true } },
    org: { usage: true },
  });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  for (const one of [bruno, carla])
    assert.equal((await owner.patch(`${people(org)}/${one.id}`, { roleId: wide.id })).status, 200);
  // An older Kinbot knows nothing of `role_id`: it made Bruno a member of one room, and gave Carla, still a visitor, one.
  const db = kit.account.store.db;
  db.prepare("UPDATE kinbot_membership SET role = 'member', rooms = ? WHERE person_id = ?").run('["r-emp2"]', bruno.id);
  db.prepare("UPDATE kinbot_membership SET rooms = ? WHERE person_id = ?").run('["r-emp2"]', carla.id);

  const brunoNow = kit.store.membership(bruno.id, org)!;
  assert.deepEqual(
    [brunoNow.role, brunoNow.rooms, brunoNow.roleId, brunoNow.custom],
    ["member", ["r-emp2"], undefined, undefined],
  );
  const carlaNow = kit.store.membership(carla.id, org)!;
  assert.deepEqual(
    [carlaNow.role, carlaNow.rooms, carlaNow.roleId, carlaNow.custom],
    ["visitor", ["r-emp2"], undefined, undefined],
  );
  // The lists say the same, nobody counts as having the custom role, and deleting it moves neither of them.
  const listed = (await owner.get(people(org))).body.people as { id: string; roleId: string; rooms: string[] }[];
  assert.deepEqual(
    listed.filter((one) => one.id === bruno.id || one.id === carla.id).map((one) => [one.roleId, one.rooms]),
    [
      ["member", ["r-emp2"]],
      ["visitor", ["r-emp2"]],
    ],
  );
  const view = (await owner.get(roles(org))).body.roles as { id: string; people: number }[];
  assert.equal(view.find((role) => role.id === wide.id)?.people, 0);
  const gone = await owner.delete(`${roles(org)}/${wide.id}`, {});
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.deepEqual(
    [kit.store.membership(bruno.id, org)?.role, kit.store.membership(bruno.id, org)?.rooms],
    ["member", ["r-emp2"]],
  );
});

test("a people manager of one room is shown no other room's or bot's id, and can't lose or widen the hidden ones", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const gestora = await makeRole(owner, org, "Gestora", {
    rooms: { read: { only: ["r-emp1"] } },
    org: { people: true },
  });
  const wide = await makeRole(owner, org, "Amplo", {
    rooms: { read: { only: ["r-emp1", "r-emp2"] }, post: { only: ["r-emp2"] } },
    bots: { private: { only: ["emp"] } },
  });
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { roleId: gestora.id })).status, 200);
  const bruno = await kit.person(owner, org, BRUNO, "member", ["r-emp1", "r-emp2"]);
  const dani = await kit.person(owner, org, DANI, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${dani.id}`, { roleId: wide.id })).status, 200);
  const link = await kit.invite(owner, org, { role: "visitor", rooms: ["r-emp1", "r-emp2"] });
  assert.equal(link.status, 201);

  // What she is shown.
  const listed = (await carla.page.get(people(org))).body.people as { id: string; rooms: string[] }[];
  assert.deepEqual(listed.find((one) => one.id === bruno.id)?.rooms, ["r-emp1"]);
  assert.deepEqual(listed.find((one) => one.id === dani.id)?.rooms, ["r-emp1"]);
  const invites = (await carla.page.get(`/api/organizations/${org}/invites`)).body.invites as {
    id: string;
    rooms: string[];
    manageable: boolean;
  }[];
  assert.deepEqual(
    invites.map((one) => [one.id, one.rooms, one.manageable]),
    [[link.id, ["r-emp1"], false]],
  );
  const shown = ((await carla.page.get(roles(org))).body.roles as any[]).find((one) => one.id === wide.id);
  assert.deepEqual(
    [shown.permissions.rooms, shown.permissions.bots, shown.partial, shown.editable],
    [
      { read: { only: ["r-emp1"] }, post: { only: [] }, approve: null },
      { private: { only: [] }, manage: null, delete: null },
      true,
      false,
    ],
  );
  // The owner sees it whole.
  const whole = ((await owner.get(roles(org))).body.roles as any[]).find((one) => one.id === wide.id);
  assert.deepEqual([whole.permissions.rooms.read, whole.partial], [{ only: ["r-emp1", "r-emp2"] }, undefined]);

  // Saving what she was shown is refused, and nothing she couldn't see is lost or widened.
  const saved = await carla.page.patch(`${roles(org)}/${wide.id}`, {
    permissions: shown.permissions,
    version: shown.version,
  });
  assert.deepEqual([saved.status, saved.body.code], [403, "above-role"]);
  for (const patch of [{ rooms: ["r-emp1"] }, { role: "visitor" }]) {
    const changed = await carla.page.patch(`${people(org)}/${bruno.id}`, patch);
    assert.deepEqual([changed.status, changed.body.code], [403, "above-role"], JSON.stringify(patch));
  }
  for (const refused of [
    await carla.page.delete(`/api/organizations/${org}/invites/${link.id}`, {}),
    await carla.page.post(`/api/organizations/${org}/invites/${link.id}/renew`, {}),
  ])
    assert.deepEqual([refused.status, refused.body.code], [403, "above-role"]);
  assert.deepEqual(kit.store.membership(bruno.id, org)?.rooms, ["r-emp1", "r-emp2"]);
  const kept = ((await owner.get(roles(org))).body.roles as any[]).find((one) => one.id === wide.id);
  assert.deepEqual([kept.version, kept.permissions], [whole.version, whole.permissions]);
});
