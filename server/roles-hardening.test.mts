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

/** A password link's secret, spent as the page that opens it does. */
async function passwordLink(page: Page, org: string, id: string) {
  const made = await page.post(`${people(org)}/${id}/password-link`, {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return String(made.body.link).split("#password=")[1]!;
}
async function opens(kit: Kit, secret: string) {
  const looked = await kit.visit().post("/api/account/link", { kind: "password", token: secret });
  assert.equal(looked.status, 200, JSON.stringify(looked.body));
  return looked.body.valid as boolean;
}
const spend = (kit: Kit, secret: string) =>
  kit.visit().post("/api/account/password/reset", {
    token: secret,
    password: "taken over by link",
    password2: "taken over by link",
  });

test("a password link stands on what its maker may do now: a target raised, or a maker gone or weaker, ends it", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const manager = await makeRole(owner, org, "Gestora", {
    rooms: { read: { only: ["r-emp1"] } },
    org: { people: true },
  });
  const plain = await makeRole(owner, org, "Leitora", { rooms: { read: { only: ["r-emp1"] } } });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  const set = async (id: string, patch: object) => {
    const done = await owner.patch(`${people(org)}/${id}`, patch);
    assert.equal(done.status, 200, JSON.stringify(done.body));
  };
  const weak = async () => {
    await set(bruno.id, { roleId: manager.id });
    await set(carla.id, { roleId: plain.id });
  };
  const refused = async (secret: string, why: string) => {
    assert.equal(await opens(kit, secret), false, `${why}: looked at`);
    const used = await spend(kit, secret);
    assert.deepEqual([used.status, used.body.code], [400, "bad-link"], `${why}: used`);
  };

  // The target became an owner.
  await weak();
  let link = await passwordLink(bruno.page, org, carla.id);
  assert.equal(await opens(kit, link), true);
  await set(carla.id, { role: "owner" });
  await refused(link, "a target made owner");

  // The target's role was widened under them.
  await weak();
  link = await passwordLink(bruno.page, org, carla.id);
  const wide = { rooms: { read: { only: ["r-emp1", "r-emp2"] } } };
  const widened = await owner.patch(`${roles(org)}/${plain.id}`, { permissions: wide, version: plain.version });
  assert.equal(widened.status, 200, JSON.stringify(widened.body));
  await refused(link, "a target's role widened");
  const back = await owner.patch(`${roles(org)}/${plain.id}`, {
    permissions: { rooms: { read: { only: ["r-emp1"] } } },
    version: widened.body.role.version,
  });
  assert.equal(back.status, 200, JSON.stringify(back.body));

  // The target joined another organization, where the maker is nobody.
  link = await passwordLink(bruno.page, org, carla.id);
  const other = await kit.invite(owner, kit.first.id, { role: "visitor", rooms: ["r-fin"] });
  const joined = await carla.page.post("/api/invites/accept", { secret: other.secret, current: true });
  assert.ok(joined.status < 300, JSON.stringify(joined.body));
  await refused(link, "a target in another organization");
  assert.equal((await owner.delete(`${people(kit.first.id)}/${carla.id}`, {})).status, 200);

  // The maker lost the people, then the organization.
  assert.equal(await opens(kit, link), true, "it stands again while its maker may");
  await set(bruno.id, { roleId: plain.id });
  await refused(link, "a maker made weaker");
  await set(bruno.id, { roleId: manager.id });
  assert.equal(await opens(kit, link), true);
  assert.equal((await owner.delete(`${people(org)}/${bruno.id}`, {})).status, 200);
  await refused(link, "a maker removed");

  // A person in no organization any more is nobody's to give a password to.
  const dani = await kit.person(owner, org, DANI, "admin");
  link = await passwordLink(dani.page, org, carla.id);
  assert.equal(await opens(kit, link), true);
  assert.equal((await owner.delete(`${people(org)}/${carla.id}`, {})).status, 200);
  await refused(link, "a target in no organization");
});

test("a built-in admin's password link ends when the person becomes an admin; the server owner's and the terminal's stand", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const admin = await kit.person(owner, org, DANI, "admin");
  const carla = await kit.person(owner, org, CARLA, "member", ["r-emp1"]);
  const theirs = await passwordLink(admin.page, org, carla.id);
  assert.equal(await opens(kit, theirs), true);
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { role: "admin" })).status, 200);
  assert.equal(await opens(kit, theirs), false);
  assert.equal((await spend(kit, theirs)).body.code, "bad-link");

  const owners = await passwordLink(owner, org, carla.id);
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { role: "owner" })).status, 200);
  assert.equal(await opens(kit, owners), true, "the server owner's");
  const terminal = kit.store.createResetFor(carla.id)!.secret;
  assert.equal(await opens(kit, terminal), true, "the terminal's");
  assert.equal((await spend(kit, terminal)).status, 200);
});

test("a password link is read against the rooms and bots there are when it is opened, not when somebody last looked", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const scope = { only: ["r-fin"] };
  const manager = await makeRole(owner, org, "Gestora", {
    rooms: { read: scope, post: scope },
    bots: { private: { only: ["fin"] } },
    org: { people: true },
  });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-fin"]);
  const carla = await kit.person(owner, org, CARLA, "member", ["r-fin"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: manager.id })).status, 200);
  const link = await passwordLink(bruno.page, org, carla.id);
  assert.equal(await opens(kit, link), true);
  // A bot Bruno doesn't reach joins the room: Carla now talks alone with it.
  kit.addDiscussion("r-new", "r-fin", "Nova", "ops");
  assert.equal(await opens(kit, link), false);
  assert.equal((await spend(kit, link)).body.code, "bad-link");
});

test("whoever renews an invite answers for it: it goes with their role, and their removal ends it", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const manager = await makeRole(owner, org, "Gestora", {
    rooms: { read: { only: ["r-emp1"] } },
    org: { people: true },
  });
  const plain = await makeRole(owner, org, "Leitora", { rooms: { read: { only: ["r-emp1"] } } });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: manager.id })).status, 200);
  const invites = `/api/organizations/${org}/invites`;
  const renewed = async () => {
    const link = await owner.post(invites, { roleId: plain.id, validityMs: DAY, uses: 1 });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const again = await bruno.page.post(`${invites}/${link.body.invite.id}/renew`, {});
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.invite.createdBy, "Bruno");
    return String(again.body.link).split("#invite=")[1]!;
  };
  const accept = (secret: string) =>
    kit.visit().post("/api/invites/accept", { secret, ...CARLA, password2: CARLA.password });

  const first = await renewed();
  const second = await renewed();
  assert.equal((await owner.delete(`${people(org)}/${bruno.id}`, {})).status, 200);
  assert.equal((await accept(first)).body.code, "invite-cancelled", "the one who renewed it is gone");
  const widened = await owner.patch(`${roles(org)}/${plain.id}`, {
    permissions: { rooms: { read: { all: true } } },
    version: plain.version,
  });
  assert.equal(widened.status, 200, JSON.stringify(widened.body));
  assert.equal((await accept(second)).body.code, "invite-cancelled", "and the role is wider than theirs was");
});

test("a Member of a room that lets Members approve counts as approving there: only who approves gives that", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const scope = { only: ["r-emp1"] };
  const rooms = { read: scope, post: scope };
  const bots = { private: { all: true } };
  const manager = await makeRole(owner, org, "Gestora", { rooms, bots, org: { people: true } });
  const approver = await makeRole(owner, org, "Aprova", {
    rooms: { ...rooms, approve: scope },
    bots,
    org: { people: true },
  });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: manager.id })).status, 200);
  const promote = () => bruno.page.patch(`${people(org)}/${carla.id}`, { role: "member", rooms: ["r-emp1"] });
  const invite = () =>
    bruno.page.post(`/api/organizations/${org}/invites`, {
      role: "member",
      rooms: ["r-emp1"],
      validityMs: DAY,
      uses: 1,
    });

  kit.membersApprove.add("r-emp1");
  for (const refused of [await promote(), await invite()])
    assert.deepEqual([refused.status, refused.body.code], [403, "above-role"]);
  // With the switch off, or a role that approves there, as before.
  kit.membersApprove.clear();
  assert.equal((await invite()).status, 201);
  kit.membersApprove.add("r-emp1");
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: approver.id })).status, 200);
  assert.equal((await promote()).status, 200);
});

test("the log names to a custom role only the rooms it reads: any other is a room, with no id, name or limit", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const auditor = await makeRole(owner, org, "Auditora", {
    rooms: { read: { only: ["r-emp1"] } },
    org: { log: true },
  });
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  const carla = await kit.person(owner, org, CARLA, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: auditor.id })).status, 200);
  assert.equal((await owner.patch(`${people(org)}/${carla.id}`, { rooms: ["r-emp1", "r-emp2"] })).status, 200);
  const limits = `/api/organizations/${org}/usage/limits`;
  assert.equal((await owner.put(limits, { scope: "room", id: "r-emp1", limitUsd: 11 })).status, 200);
  assert.equal((await owner.put(limits, { scope: "room", id: "r-emp2", limitUsd: 7331 })).status, 200);
  const actor = { personId: null, serverOwner: true };
  for (const room of ["Geral", "Projetos"])
    kit.actionLog.record({
      orgId: org,
      actor,
      kind: "approval.approved",
      details: { what: "command", bot: "Emp", room },
    });
  for (const kind of ["privacy.room", "privacy.members-approve"] as const)
    kit.actionLog.record({
      orgId: org,
      actor,
      kind,
      subject: { id: "r-emp2", name: "Projetos" },
      details: { on: true },
    });
  for (const kind of ["room.created", "room.changed", "room.deleted"] as const)
    kit.actionLog.record({ orgId: org, actor, kind, subject: { id: "r-emp2", name: "Projetos" }, details: {} });

  type Entry = { kind: string; subject: unknown; details: Record<string, unknown> };
  const log = async (page: Page, query = "") => {
    const read = await page.get(`/api/organizations/${org}/log${query}`);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    return read.body.entries as Entry[];
  };
  const seen = await log(bruno.page);
  assert.doesNotMatch(JSON.stringify(seen), /r-emp2|Projetos|7331/);
  const of = (kind: string) => seen.filter((entry) => entry.kind === kind);
  assert.deepEqual(
    of("limit.set").map((entry) => [entry.subject, entry.details]),
    [
      [null, { scope: "room" }],
      [
        { id: "r-emp1", name: "Geral" },
        { scope: "room", from: null, to: 11 },
      ],
    ],
  );
  assert.deepEqual(
    of("approval.approved").map((entry) => entry.details.room),
    ["", "Geral"],
  );
  assert.deepEqual(of("person.rooms")[0]!.details.rooms, ["Geral", ""]);
  for (const kind of ["privacy.room", "privacy.members-approve"])
    assert.deepEqual([of(kind)[0]!.subject, of(kind)[0]!.details], [null, { on: true }], kind);
  for (const kind of ["room.created", "room.changed", "room.deleted"]) assert.equal(of(kind)[0]!.subject, null, kind);
  // No filter tells more.
  for (const query of ["?kind=limits", "?kind=privacy", "?kind=approvals", "?kind=people", "?room=r-emp2"])
    assert.doesNotMatch(JSON.stringify(await log(bruno.page, query)), /r-emp2|Projetos|7331/, query);
  // The owner reads it whole.
  const whole = JSON.stringify(await log(owner));
  for (const word of ["r-emp2", "Projetos", "7331"]) assert.ok(whole.includes(word), word);
});

test("the log names to a custom role only the bots it reaches, and nothing of the Vault it doesn't open", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const { bots } = (await owner.get(roles(org))).body as { bots: { slug: string; name: string }[] };
  const [mine] = bots;
  assert.ok(mine, "a bot of the company");
  const HIDDEN = /Segredo|Banco do Brasil|hidden-slug|item-1/;
  const permissions = (more: object = {}) => ({
    rooms: { read: { all: true } },
    bots: { private: { only: [mine.slug] } },
    org: { log: true, ...more },
  });
  const auditor = await makeRole(owner, org, "Auditora", permissions());
  const bruno = await kit.person(owner, org, BRUNO, "visitor", ["r-emp1"]);
  assert.equal((await owner.patch(`${people(org)}/${bruno.id}`, { roleId: auditor.id })).status, 200);
  const actor = { personId: null, serverOwner: true };
  const add = (event: object) => assert.ok(kit.actionLog.record({ orgId: org, actor, ...event } as never));
  for (const [id, name] of [
    [mine.slug, mine.name],
    ["hidden-slug", "Segredo"],
  ] as const) {
    add({ kind: "routine.created", details: { bot: name } });
    add({ kind: "approval.approved", details: { what: "command", bot: name } });
    add({ kind: "approval.private", details: { what: "command", bot: name } });
    for (const kind of ["privacy.bot", "privacy.chat-opened", "vault.granted"]) add({ kind, subject: { id, name } });
  }
  for (const kind of ["vault.added", "vault.changed", "vault.removed"])
    add({ kind, subject: { id: "item-1", name: "Banco do Brasil" } });
  // The bot itself, as who did it, called by a name that isn't one of theirs.
  add({
    kind: "routine.deleted",
    actor: { personId: null, serverOwner: false, bot: "hidden-slug" },
    details: { bot: "Segredo" },
  });

  const read = async (page: Page, query = "") => {
    const seen = await page.get(`/api/organizations/${org}/log${query}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    return seen.body as {
      entries: { kind: string; actor: { bot: boolean; name: string }; subject: unknown; details: { bot?: string } }[];
    };
  };
  const { entries } = await read(bruno.page);
  assert.doesNotMatch(JSON.stringify(entries), HIDDEN);
  const of = (kind: string) => entries.filter((entry) => entry.kind === kind);
  assert.deepEqual(
    of("routine.created").map((entry) => entry.details.bot),
    ["", mine.name],
  );
  assert.deepEqual(
    of("privacy.bot").map((entry) => entry.subject),
    [null, { id: mine.slug, name: mine.name }],
  );
  assert.deepEqual([of("routine.deleted")[0]!.actor.bot, of("routine.deleted")[0]!.actor.name], [true, ""]);
  assert.equal(of("vault.added")[0]!.subject, null);
  for (const query of ["?kind=vault", "?kind=routines", "?kind=approvals", "?kind=privacy", "?person=server-owner"])
    assert.doesNotMatch(JSON.stringify(await read(bruno.page, query)), HIDDEN, query);
  assert.equal((await bruno.page.get(`/api/organizations/${org}/log?person=bot:hidden-slug`)).status, 400);

  // Each permission shows its own: the Vault's names, and every bot's.
  const wider = await owner.patch(`${roles(org)}/${auditor.id}`, {
    permissions: permissions({ vault: true }),
    version: 1,
  });
  assert.equal(wider.status, 200, JSON.stringify(wider.body));
  const vault = JSON.stringify(await read(bruno.page));
  assert.match(vault, /Banco do Brasil/);
  assert.doesNotMatch(vault, /Segredo|hidden-slug/);
  const whole = JSON.stringify(await read(owner));
  for (const word of ["Segredo", "Banco do Brasil", "hidden-slug"]) assert.ok(whole.includes(word), word);
});
