// What the security review of the people's PR found (#364), each as the safe behaviour: a password link takes over nobody
// outside the maker's power, the server's owner is never decided by a date, a link dies with its maker's role, an admin
// can't reset the sign-in's tries, and invites neither test e-mails at will nor lock the owner out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANA } from "./account-testkit.mts";
import { openAccountStore } from "./account-store.mts";
import { BRUNO, CARLA, DANI, DAY, peopleSetup } from "./people-testkit.mts";
import { testDir } from "./testdirs.mts";

test("a password link needs power over the person in every organization they are in", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  // Bruno: admin of the first organization. Carla: owner of Empresa, and a visitor of Bruno's by his link.
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "admin");
  const carla = await kit.person(owner, kit.company.id, CARLA, "admin");
  assert.equal(
    (await owner.patch(`/api/organizations/${kit.company.id}/people/${carla.id}`, { role: "owner" })).status,
    200,
  );
  const link = await kit.invite(bruno.page, kit.first.id, { role: "visitor", rooms: ["r-fin"] });
  assert.equal((await carla.page.post("/api/invites/accept", { secret: link.secret, current: true })).status, 200);

  const made = await bruno.page.post(`/api/organizations/${kit.first.id}/people/${carla.id}/password-link`, {});
  assert.deepEqual([made.status, made.body.code], [403, "forbidden"]);
  // The server's owner, owner of both, still can.
  assert.equal(
    (await owner.post(`/api/organizations/${kit.first.id}/people/${carla.id}/password-link`, {})).status,
    201,
  );
  // And Bruno still can for someone who is only in his organization.
  const dani = await kit.person(owner, kit.first.id, DANI, "member");
  assert.equal(
    (await bruno.page.post(`/api/organizations/${kit.first.id}/people/${dani.id}/password-link`, {})).status,
    201,
  );
});

test("the server's owner is the account written down when it was made, whatever the clock says", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id, { role: "member", rooms: ["r-fin"], validityMs: 30 * DAY });
  kit.later(-2 * DAY); // a computer that starts before its clock is set: Bruno's account looks older than Ana's
  const bruno = await kit.join(link.secret, BRUNO);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  assert.equal((await bruno.get("/who")).body.kind, "person");
  assert.equal((await owner.get("/who")).body.kind, "server-owner");
});

test("an install from before the owner was pinned pins its one account; several and none pinned is nobody", (t) => {
  const dir = testDir("owner-pin-");
  const hash = "not a real hash";
  const first = openAccountStore(dir);
  assert.equal(first.createOwner({ name: "Ana", email: ANA.email, color: null, passwordHash: hash }), "created");
  const ana = first.owner()!.id;
  // As an older Kinbot left it: one account, nothing written down.
  first.db.exec("DELETE FROM kinbot_meta WHERE key = 'server-owner'");
  first.close();
  const again = openAccountStore(dir);
  t.after(() => again.close());
  assert.equal(again.meta("server-owner"), ana);
  assert.equal(again.owner()!.id, ana);
  // A second account with nothing pinned (it can't happen through Kinbot): the owner is not guessed.
  again.internals.change(() => {
    again.internals.insertUser({ name: "Bruno", email: BRUNO.email, color: null, passwordHash: hash });
    again.internals.run("DELETE FROM kinbot_meta WHERE key = 'server-owner'");
  });
  assert.equal(again.owner(), null);
  assert.equal(
    again.internals.change(() => again.internals.pinOwner()),
    false,
  );
});

test("a link dies with its maker's role: removed, demoted, or a row changed behind the store's back", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const info = async (secret: string) =>
    (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": secret })).body.code ?? "pending";

  // Removed: Bruno's link no longer brings anyone in, under any account.
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "admin");
  const removed = await kit.invite(bruno.page, kit.first.id, { role: "member", rooms: ["r-fin"], uses: 50 });
  assert.equal((await owner.delete(`/api/organizations/${kit.first.id}/people/${bruno.id}`)).status, 200);
  assert.equal(await info(removed.secret), "invite-cancelled");
  const back = await kit
    .visit()
    .post("/api/invites/accept", { secret: removed.secret, ...DANI, name: "Bruno 2", password2: DANI.password });
  assert.deepEqual([back.status, back.body.code], [410, "invite-cancelled"]);
  // …and renewing it doesn't bring it back.
  const renewed = await owner.post(`/api/organizations/${kit.first.id}/invites/${removed.id}/renew`);
  assert.deepEqual([renewed.status, renewed.body.code], [410, "invite-cancelled"]);

  // Demoted: an owner made admin keeps the links an admin hands out, and loses the admin ones.
  const carla = await kit.person(owner, kit.company.id, CARLA, "admin");
  assert.equal(
    (await owner.patch(`/api/organizations/${kit.company.id}/people/${carla.id}`, { role: "owner" })).status,
    200,
  );
  const asAdmin = await kit.invite(carla.page, kit.company.id, { role: "admin" });
  const asMember = await kit.invite(carla.page, kit.company.id, { role: "member" });
  assert.equal(
    (await owner.patch(`/api/organizations/${kit.company.id}/people/${carla.id}`, { role: "admin" })).status,
    200,
  );
  assert.equal(await info(asAdmin.secret), "invite-cancelled");
  assert.equal(await info(asMember.secret), "pending");
  // Down to member: none left. The row says cancelled, so a later promotion doesn't bring them back either.
  assert.equal(
    (
      await owner.patch(`/api/organizations/${kit.company.id}/people/${carla.id}`, {
        role: "member",
        rooms: ["r-emp1"],
      })
    ).status,
    200,
  );
  assert.equal(await info(asMember.secret), "invite-cancelled");
  assert.equal(
    (await owner.patch(`/api/organizations/${kit.company.id}/people/${carla.id}`, { role: "owner" })).status,
    200,
  );
  assert.equal(await info(asMember.secret), "invite-cancelled");

  // A role written some other way: accepting asks the maker's role again.
  const dani = await kit.person(owner, kit.first.id, DANI, "admin");
  const stale = await kit.invite(dani.page, kit.first.id, { role: "member", rooms: ["r-fin"] });
  kit.account.store.db
    .prepare("UPDATE kinbot_membership SET role = 'visitor' WHERE person_id = ? AND org_id = ?")
    .run(dani.id, kit.first.id);
  const late = await kit.visit().post("/api/invites/accept", {
    secret: stale.secret,
    name: "Eva",
    email: "eva@example.com",
    password: "eva has a password",
    password2: "eva has a password",
  });
  assert.deepEqual([late.status, late.body.code], [410, "invite-cancelled"]);
});

test("a person's password link changes nobody's sign-in tries; the owner's own link frees their browser", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "admin");
  const sock = await kit.person(owner, kit.first.id, CARLA, "member");
  const guess = kit.visit();
  for (let i = 0; i < 5; i++)
    assert.equal((await guess.post("/api/account/sign-in", { email: ANA.email, password: `guess-${i}` })).status, 401);
  assert.equal((await guess.post("/api/account/sign-in", { email: ANA.email, password: "x".repeat(9) })).status, 429);
  const made = await bruno.page.post(`/api/organizations/${kit.first.id}/people/${sock.id}/password-link`, {});
  const token = made.body.link.split("#password=")[1];
  assert.equal((await guess.post("/api/account/password/reset", { token, password: "a new password" })).status, 200);
  assert.equal((await guess.post("/api/account/sign-in", { email: ANA.email, password: "x".repeat(9) })).status, 429);
  // The owner's `kinbot password` link, used in this browser: it may sign in again.
  const own = kit.account.store.mintLink("password");
  assert.equal(
    (await guess.post("/api/account/password/reset", { token: own, password: "ana's new password" })).status,
    200,
  );
  assert.equal(
    (await guess.post("/api/account/sign-in", { email: ANA.email, password: "ana's new password" })).status,
    200,
  );
});

test("an e-mail that has an account counts as a try, before any hashing, and the answer is the same for all", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  await kit.person(owner, kit.first.id, BRUNO, "member");
  const link = await kit.invite(owner, kit.first.id, { role: "visitor", rooms: ["r-fin"], uses: 5 });
  const tryEmail = (email: string) =>
    kit.visit().post("/api/invites/accept", {
      secret: link.secret,
      name: "X",
      email,
      password: "whatever123",
      password2: "whatever123",
    });
  const answers = [];
  for (const email of [ANA.email, BRUNO.email, ANA.email, BRUNO.email, ANA.email]) answers.push(await tryEmail(email));
  for (const answer of answers) assert.deepEqual([answer.status, answer.body.code], [409, "email-taken"]);
  assert.equal(new Set(answers.map((answer) => answer.body.error)).size, 1);
  assert.match(answers[0]!.body.error, /can't be used/);
  // Five and that address waits, for any e-mail.
  assert.equal((await tryEmail("new@example.com")).status, 429);
  // Nothing was spent.
  const other = kit.visit({ "x-forwarded-for": "192.168.1.20" });
  assert.equal((await other.get("/api/invites/info", { "x-kinbot-invite": link.secret })).body.usesLeft, 5);
});

test("wrong invite secrets count per address and never toward the sign-in's shared cap", async (t) => {
  const kit = await peopleSetup(t);
  await kit.owner();
  for (let i = 0; i < 30; i++)
    await kit.visit({ "x-forwarded-for": `10.0.0.${i}` }).get("/api/invites/info", { "x-kinbot-invite": `nope-${i}` });
  const fresh = kit.visit({ "x-forwarded-for": "192.168.1.9" });
  assert.equal((await fresh.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 200);
  // One address guessing secrets waits on invites, and still signs in.
  const one = kit.visit({ "x-forwarded-for": "10.0.1.1" });
  for (let i = 0; i < 5; i++)
    assert.equal((await one.get("/api/invites/info", { "x-kinbot-invite": `nope-${i}` })).status, 404);
  assert.equal((await one.get("/api/invites/info", { "x-kinbot-invite": "nope" })).status, 429);
  assert.equal((await one.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 200);
});

test("nobody else takes the server owner's name; lists and links show who is the owner", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "admin");
  const renamed = await bruno.page.patch("/api/account/me", { name: "ana" });
  assert.deepEqual([renamed.status, renamed.body.code], [409, "name-reserved"]);
  assert.equal((await bruno.page.patch("/api/account/me", { name: "Ana Paula" })).status, 200);
  // Not by a new account either.
  const link = await kit.invite(owner, kit.first.id, { role: "visitor", rooms: ["r-fin"] });
  const joined = await kit.visit().post("/api/invites/accept", {
    secret: link.secret,
    name: " ANA ",
    email: "x@example.com",
    password: "whatever123",
    password2: "whatever123",
  });
  assert.deepEqual([joined.status, joined.body.code], [409, "name-reserved"]);
  // The owner may rename themselves as they like.
  assert.equal((await owner.patch("/api/account/me", { name: "ANA" })).status, 200);
  // Bruno's own link names him with his e-mail, and not as the server's owner.
  const his = await kit.invite(bruno.page, kit.first.id, { role: "visitor", rooms: ["r-fin"] });
  const seen = (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": his.secret })).body;
  assert.deepEqual(seen.invitedBy, { name: "Ana Paula", email: BRUNO.email, serverOwner: false });
  const people = (await owner.get(`/api/organizations/${kit.first.id}/people`)).body.people;
  assert.deepEqual(
    people.map((person: { email: string; serverOwner: boolean }) => [person.email, person.serverOwner]),
    [
      [ANA.email, true],
      [BRUNO.email, false],
    ],
  );
});
