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
