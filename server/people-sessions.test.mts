// People, roles and invites (organizations stage 2): what ends when access does (removal, leaving, a deleted organization),
// the password link an admin gives, who a request is for the gatekeeper, and what a person can reach of their own account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANA } from "./account-testkit.mts";
import { BRUNO, CARLA, DANI, DAY, HOUR, peopleSetup, type Kit } from "./fake-people.mts";

const FIN = "r-fin";

const nobody = (page: ReturnType<Kit["visit"]>, headers?: Record<string, string>) => page.get("/who", headers);

/** A stream the page keeps open, which the server closes when the person's access goes. */
async function stream(kit: Kit, page: ReturnType<Kit["visit"]>) {
  const res = await fetch(`${kit.base}/stream`, { headers: { cookie: page.cookie(), "x-kinbot-key": page.key()! } });
  const reader = res.body!.getReader();
  await reader.read();
  const state = { open: true };
  const closed = reader.read().then(
    () => (state.open = false),
    () => (state.open = false),
  );
  return { state, closed };
}

test("removing someone from their only organization ends every session of theirs and what they have open, at once", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const bruno = await kit.person(owner, org, BRUNO, "member", [FIN]);
  const phone = kit.visit();
  await phone.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  const mine = await stream(kit, bruno.page);
  const theirs = await stream(kit, phone);
  const ownersStream = await stream(kit, owner);
  const copied = kit.visit();
  for (const [name, value] of bruno.page.jar) copied.jar.set(name, value);
  copied.setKey(bruno.page.key());
  assert.equal((await copied.get("/api/account/me")).status, 200);

  const removed = await owner.delete(`/api/organizations/${org}/people/${bruno.id}`);
  assert.deepEqual([removed.status, removed.body.left], [200, true]);
  await Promise.all([mine.closed, theirs.closed]);
  assert.deepEqual([mine.state.open, theirs.state.open, ownersStream.state.open], [false, false, true]);
  // Every browser of theirs, a copied cookie included, is out; they sign in again to nothing.
  for (const page of [bruno.page, phone, copied]) assert.equal((await page.get("/api/account/me")).status, 401);
  assert.equal(
    kit.account.store.devices(bruno.id).every((device) => !device.live),
    true,
  );
  assert.equal(kit.ended.length >= 2, true);
  assert.deepEqual(kit.forgotten, [bruno.id]); // (stage 2.8) their push devices go with their last organization
  assert.deepEqual(kit.store.membershipsOf(bruno.id), []);
  const again = await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  assert.equal(again.status, 200); // the account is theirs still
  assert.deepEqual((await kit.visit().get("/who")).body, { kind: "anonymous" });
  // They are in no list any more, and the owner's own session is untouched.
  assert.deepEqual(
    (await owner.get(`/api/organizations/${org}/people`)).body.people.map((p: any) => p.name),
    ["Ana"],
  );
  assert.equal((await owner.get("/api/account/me")).status, 200);
});

test("removed from one of two organizations: what they had open starts over, the session stays, the access is the other's", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const joined = await kit.invite(owner, kit.company.id, { role: "visitor", rooms: ["r-emp1"] });
  assert.equal((await bruno.page.post("/api/invites/accept", { secret: joined.secret, current: true })).status, 200);
  const open = await stream(kit, bruno.page);
  assert.equal((await owner.delete(`/api/organizations/${kit.first.id}/people/${bruno.id}`)).body.left, false);
  assert.deepEqual(kit.forgotten, []); // they still have the other organization: their devices stay
  await open.closed;
  assert.equal(open.state.open, false);
  assert.equal((await bruno.page.get("/api/account/me")).status, 200);
  // The next request is checked against what they have now: only the other organization.
  assert.deepEqual((await bruno.page.get("/who")).body.memberships, [
    { orgId: kit.company.id, role: "visitor", rooms: ["r-emp1"] },
  ]);
  assert.equal((await bruno.page.get(`/api/organizations/${kit.first.id}/people`)).status, 404);
});

test("leaving is for oneself, from any role: the access ends, the messages stay", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const visitor = await kit.person(owner, org, BRUNO, "visitor", [FIN]);
  const admin = await kit.person(owner, org, CARLA, "admin", []);
  const open = await stream(kit, visitor.page);
  const left = await visitor.page.post(`/api/organizations/${org}/leave`);
  assert.deepEqual([left.status, left.body.left], [200, true]);
  await open.closed;
  assert.equal((await visitor.page.get("/api/account/me")).status, 401);
  assert.equal((await admin.page.post(`/api/organizations/${org}/leave`)).status, 200);
  assert.deepEqual(kit.store.membershipsOf(admin.id), []);
  // Nothing of the rooms is in the people's tables: leaving takes the person, never what they wrote.
  const tables = kit.account.store.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'kinbot_%'")
    .all() as { name: string }[];
  assert.equal(
    tables.some(({ name }) => /message|turn|room/.test(name)),
    false,
  );
  assert.equal((await owner.post(`/api/organizations/${org}/leave`)).body.code, "protected");
});

test("a new role or new rooms close what the person has open, and count from their next request", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const bruno = await kit.person(owner, org, BRUNO, "member", [FIN]);
  const open = await stream(kit, bruno.page);
  assert.equal(
    (await owner.patch(`/api/organizations/${org}/people/${bruno.id}`, { role: "visitor", rooms: ["r-ops"] })).status,
    200,
  );
  await open.closed;
  assert.deepEqual((await bruno.page.get("/who")).body.memberships, [
    { orgId: org, role: "visitor", rooms: ["r-ops"] },
  ]);
  assert.equal((await bruno.page.get("/api/account/me")).status, 200); // still signed in
});

test("deleting an organization takes its people and links; those with nowhere else are signed out", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const alone = await kit.person(owner, kit.company.id, BRUNO, "member", ["r-emp1"]);
  const both = await kit.person(owner, kit.first.id, CARLA, "member", [FIN]);
  const link = await kit.invite(owner, kit.company.id, { uses: 3 });
  const second = await kit.invite(owner, kit.company.id, { uses: 3 });
  assert.equal((await both.page.post("/api/invites/accept", { secret: second.secret, current: true })).status, 200);
  kit.people.forgetOrganization(kit.company.id);
  assert.equal((await alone.page.get("/api/account/me")).status, 401);
  assert.equal((await both.page.get("/api/account/me")).status, 200);
  assert.deepEqual(
    (await both.page.get("/who")).body.memberships.map((m: any) => m.orgId),
    [kit.first.id],
  );
  assert.equal(
    (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": link.secret })).body.code,
    "invite-not-found",
  );
});

test("a password link: an admin makes it for a person of the organization, once, for a day, shown once, no e-mail", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const bruno = await kit.person(owner, org, BRUNO, "member", [FIN]);
  const phone = kit.visit();
  await phone.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  const made = await owner.post(`/api/organizations/${org}/people/${bruno.id}/password-link`);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.link, /#password=[\w-]{40,}$/);
  assert.equal(Math.round((Date.parse(made.body.expiresAt) - Date.now()) / HOUR), 24);
  const secret = made.body.link.split("#password=")[1];
  // Hash only, like an invite's.
  const rows = kit.account.store.db.prepare("SELECT * FROM kinbot_reset").all() as any[];
  assert.equal(JSON.stringify(rows).includes(secret), false);
  // The page's own check, then the new password.
  const page = kit.visit();
  assert.equal((await page.post("/api/account/link", { kind: "password", token: secret })).body.valid, true);
  assert.equal((await page.post("/api/account/password/reset", { token: secret, password: "short" })).status, 400);
  assert.equal(
    (await page.post("/api/account/password/reset", { token: secret, password: "a brand new password" })).status,
    200,
  );
  // One use, and every device of theirs is out; the old password is dead and the new one works.
  assert.equal(
    (await page.post("/api/account/password/reset", { token: secret, password: "another one again" })).body.code,
    "bad-link",
  );
  assert.equal((await page.post("/api/account/link", { kind: "password", token: secret })).body.valid, false);
  for (const each of [bruno.page, phone]) assert.equal((await each.get("/api/account/me")).status, 401);
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
    401,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: "a brand new password" })).status,
    200,
  );
  // The owner's own password is untouched, and their session too.
  assert.equal((await owner.get("/api/account/me")).status, 200);
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status,
    200,
  );
});

test("a password link expires after a day, and a new one replaces the one before", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const bruno = await kit.person(owner, org, BRUNO, "member", [FIN]);
  const make = async () =>
    (await owner.post(`/api/organizations/${org}/people/${bruno.id}/password-link`)).body.link.split(
      "#password=",
    )[1] as string;
  const first = await make();
  const second = await make();
  const reset = (token: string) =>
    kit.visit().post("/api/account/password/reset", { token, password: "a brand new password" });
  assert.equal((await reset(first)).body.code, "bad-link"); // replaced
  const third = await make();
  kit.later(DAY + 1000);
  assert.equal((await reset(third)).body.code, "bad-link");
  assert.equal((await reset(second)).body.code, "bad-link");
  const fresh = await make();
  kit.later(DAY - 60_000);
  assert.equal((await reset(fresh)).status, 200);
});

test("who can give a password link: admins for visitors and members, owners for anyone, nobody for the server's owner or a stranger", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const admin = await kit.person(owner, org, BRUNO, "admin", []);
  const other = await kit.person(owner, org, CARLA, "admin", []);
  const member = await kit.person(owner, org, DANI, "member", [FIN]);
  const elsewhere = await kit.person(
    owner,
    kit.company.id,
    { name: "Eva", email: "eva@example.com", password: "eva has a password" },
    "member",
    ["r-emp1"],
  );
  const link = (page: ReturnType<Kit["visit"]>, id: string, where = org) =>
    page.post(`/api/organizations/${where}/people/${id}/password-link`);
  assert.equal((await link(admin.page, member.id)).status, 201);
  assert.equal((await link(admin.page, other.id)).body.code, "forbidden");
  assert.equal((await link(member.page, admin.id)).body.code, "forbidden");
  assert.equal((await link(owner, other.id)).status, 201);
  // A person of another organization isn't theirs to reset: 404, as for someone who isn't there.
  assert.equal((await link(admin.page, elsewhere.id)).body.code, "not-found");
  assert.equal((await link(owner, "00000000-0000-4000-8000-000000000000")).body.code, "not-found");
  const ana = (await owner.get(`/api/organizations/${org}/people`)).body.people.find((p: any) => p.serverOwner);
  assert.equal((await link(owner, ana.id)).body.code, "protected");
  // The owner's own way is the terminal: `kinbot password`, and for a person `--person`.
  const terminal = kit.store.createResetFor(member.id)!;
  assert.equal(
    (
      await kit
        .visit()
        .post("/api/account/password/reset", { token: terminal.secret, password: "typed at the terminal" })
    ).status,
    200,
  );
  assert.equal(kit.store.createResetFor(ana.id), null);
});

test("the password link of the terminal and the owner's stay apart from a person's", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const theirs = (
    await owner.post(`/api/organizations/${kit.first.id}/people/${bruno.id}/password-link`)
  ).body.link.split("#password=")[1];
  const ours = kit.account.store.mintLink("password");
  // The owner's link resets the owner, a person's the person; neither does the other's.
  assert.equal(
    (await kit.visit().post("/api/account/password/reset", { token: ours, password: "the owner's new one" })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: "the owner's new one" })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/password/reset", { token: theirs, password: "their new password" })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: "the owner's new one" })).status,
    200,
  );
});

test("who a request is: the server's owner, a person with what they have now, a bot, or nobody", async (t) => {
  const kit = await peopleSetup(t);
  assert.deepEqual((await nobody(kit.visit())).body, { kind: "anonymous" });
  const owner = await kit.owner();
  const ownerId = (await owner.get("/api/account/me")).body.person.id;
  assert.deepEqual((await nobody(owner)).body, { kind: "server-owner", personId: ownerId });
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  assert.deepEqual((await nobody(bruno.page)).body, {
    kind: "person",
    personId: bruno.id,
    memberships: [{ orgId: kit.first.id, role: "member", rooms: [FIN] }],
  });
  // A role changed counts at the next request, nothing kept.
  await owner.patch(`/api/organizations/${kit.first.id}/people/${bruno.id}`, { role: "admin" });
  assert.deepEqual((await nobody(bruno.page)).body.memberships, [{ orgId: kit.first.id, role: "admin", rooms: [] }]);
  // A bot's bearer, and a cookie that is no session, and the same browser signed out.
  assert.deepEqual((await nobody(kit.visit(), { authorization: "Bearer fin-key" })).body, { kind: "bot", slug: "fin" });
  assert.deepEqual((await nobody(kit.visit(), { authorization: "Bearer other" })).body, { kind: "anonymous" });
  assert.deepEqual((await nobody(kit.visit(), { cookie: "kinbot-people-.session=made-up" })).body, {
    kind: "anonymous",
  });
  await bruno.page.post("/api/account/sign-out");
  assert.deepEqual((await nobody(bruno.page)).body, { kind: "anonymous" });
});

test("a person's own account: their password, two steps and devices; never another's, never the owner's keys", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const carla = await kit.person(owner, kit.first.id, CARLA, "member", [FIN]);
  // Their devices are theirs: the owner's and Carla's aren't listed, and can't be ended.
  const mine = (await bruno.page.get("/api/account/me")).body.devices;
  assert.equal(mine.length, 1);
  const ownersDevice = (await owner.get("/api/account/me")).body.devices[0].id;
  const carlasDevice = (await carla.page.get("/api/account/me")).body.devices[0].id;
  assert.equal((await bruno.page.delete(`/api/account/devices/${ownersDevice}`)).status, 404);
  assert.equal((await bruno.page.delete(`/api/account/devices/${carlasDevice}`)).status, 404);
  assert.equal((await carla.page.get("/api/account/me")).status, 200);
  assert.equal((await owner.get("/api/account/me")).status, 200);
  // Their password changes theirs only, and signs out their other devices, not anyone else's.
  const phone = kit.visit();
  await phone.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  const changed = await bruno.page.put("/api/account/password", {
    password: BRUNO.password,
    next: "bruno has another",
    signOutOthers: true,
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal((await phone.get("/api/account/me")).status, 401);
  for (const page of [owner, carla.page]) assert.equal((await page.get("/api/account/me")).status, 200);
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: CARLA.email, password: CARLA.password })).status,
    200,
  );
  // Their e-mail can't be one that is taken.
  const taken = await bruno.page.patch("/api/account/me", { email: CARLA.email, password: "bruno has another" });
  assert.equal(taken.body.code, "email-taken");
  // The keys for the owner's own programs are the owner's.
  for (const act of [
    () => bruno.page.get("/api/account/keys"),
    () => bruno.page.post("/api/account/keys", { name: "x", rooms: "all", password: "bruno has another" }),
  ])
    assert.equal((await act()).body.code, "forbidden");
  assert.equal((await owner.get("/api/account/keys")).status, 200);
  // Signing out signs out one device; the account state says who is in.
  assert.equal((await bruno.page.get("/api/account")).body.person.name, "Bruno");
  await bruno.page.post("/api/account/sign-out");
  assert.equal((await bruno.page.get("/api/account")).body.signedIn, false);
});

test("a person's two steps turn on and off without touching anyone else's", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const { totp } = await import("./account-testkit.mts");
  const begun = await bruno.page.post("/api/account/two-steps", { password: BRUNO.password });
  assert.equal(
    (await bruno.page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) })).status,
    200,
  );
  assert.equal((await bruno.page.get("/api/account/me")).body.twoSteps.on, true);
  assert.equal((await owner.get("/api/account/me")).body.twoSteps.on, false);
  // The owner signs in with the password alone, Bruno with a code.
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).body.needs,
    null,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).body.needs,
    "code",
  );
  const off = await bruno.page.delete("/api/account/two-steps", { password: BRUNO.password });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).body.needs,
    null,
  );
});

test("the single-owner install behaves as before: nobody else, the owner everything", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  assert.deepEqual((await owner.get("/api/account")).body.person.role, "owner");
  assert.equal(
    kit.account.who({ headers: { cookie: owner.cookie(), "x-kinbot-key": owner.key()! } } as never)?.role,
    "owner",
  );
  assert.equal(kit.account.store.users().length, 1);
  assert.equal(kit.store.membershipsOf(kit.account.store.owner()!.id).length, 0); // no rows needed
  assert.equal((await owner.get(`/api/organizations/${kit.first.id}/people`)).body.people.length, 1);
  assert.equal((await owner.get(`/api/organizations/${kit.company.id}/invites`)).body.invites.length, 0);
  // The old password link of the owner still works as it did.
  const link = kit.account.store.mintLink("password");
  assert.equal(
    (await kit.visit().post("/api/account/password/reset", { token: link, password: "the same owner" })).status,
    200,
  );
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: ANA.email, password: "the same owner" })).status,
    200,
  );
});

test("a person made by an invite never becomes the server's owner, whatever order they came in", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  await kit.person(owner, kit.first.id, BRUNO, "owner".replace("owner", "admin"), []);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  kit.later(DAY);
  await kit.person(owner, kit.first.id, CARLA, "member", [FIN]);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  assert.equal(kit.account.store.users().length, 3);
});

test("signing in as someone else on a browser that knew another person: the new person is who they are, the other is out", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const carla = await kit.person(owner, kit.first.id, CARLA, "visitor", [FIN]);
  // One browser (one cookie jar) that Bruno signed in from, then Carla ("Not you? Sign in as someone else").
  const browser = kit.visit();
  for (const [name, value] of bruno.page.jar) browser.jar.set(name, value);
  browser.setKey(bruno.page.key());
  assert.equal((await browser.get("/api/account/me")).body.person.name, BRUNO.name);
  const entered = await browser.post("/api/account/sign-in", { email: CARLA.email, password: CARLA.password });
  assert.equal(entered.status, 200, JSON.stringify(entered.body));
  const me = await browser.get("/api/account/me");
  assert.equal(me.body.person.name, CARLA.name, "the browser is Carla's now, not Bruno's");
  assert.deepEqual((await browser.get("/who")).body.memberships, [
    { orgId: kit.first.id, role: "visitor", rooms: [FIN] },
  ]);
  // Bruno's own session on this browser ended with it; his other browsers are his still.
  assert.equal(kit.account.store.devices(bruno.id).filter((device) => device.live).length, 0);
  assert.equal((await carla.page.get("/api/account/me")).body.person.name, CARLA.name);
  // The same on a browser that was the server's owner's: whoever signs in there is who they are, never the owner.
  const shared = kit.visit();
  for (const [name, value] of owner.jar) shared.jar.set(name, value);
  shared.setKey(owner.key());
  await shared.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  assert.equal((await shared.get("/who")).body.kind, "person");
  assert.equal((await shared.get("/api/account/me")).body.person.name, BRUNO.name);
});

test("signing in as someone else on the owner's browser signs the owner's device out: push dropped, ended", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const ownerId = kit.account.store.owner()!.id;
  const device = kit.account.store.devices(ownerId).find((each) => each.live)!;
  kit.account.store.notePush(device.id, "https://push.example/owner-endpoint");
  const shared = kit.visit();
  for (const [name, value] of owner.jar) shared.jar.set(name, value);
  shared.setKey(owner.key());
  const before = kit.ended.length;
  assert.equal(
    (await shared.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
    200,
  );
  assert.deepEqual(kit.ended.slice(before), [device.id], "the owner's device was ended, so its push is unsubscribed");
  assert.equal(kit.account.store.devices(ownerId).find((each) => each.id === device.id)!.live, false);
  const row = kit.account.store.internals.get<{ push_endpoint: string | null }>(
    "SELECT push_endpoint FROM kinbot_device WHERE id = ?",
    device.id,
  );
  assert.equal(row?.push_endpoint, null, "the owner's subscription is gone from this browser");
  // The owner's other pages on this browser can't use their keys any more.
  assert.equal((await owner.get("/api/account/me")).status, 401);
});
