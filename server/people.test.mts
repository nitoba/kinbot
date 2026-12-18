// People, roles and invites (organizations stage 2): the rules of who may do what to whom, through the routes. The
// gateway around them is in people-gateway.test.mts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANA } from "./account-testkit.mts";
import { BRUNO, CARLA, DANI, DAY, HOUR, peopleSetup } from "./people-testkit.mts";

const FIN = "r-fin";

const bots = (body: any) =>
  Object.fromEntries(
    body.rooms.flatMap((room: any) => room.bots.map((bot: any) => [bot.slug, [bot.shareable, bot.blockers]])),
  );

test("a new person comes by a link: an account, a role in the organization, and a session", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id, { role: "member", rooms: [FIN, "r-ops"] });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  assert.match(link.link, /^http:\/\/127\.0\.0\.1:\d+\/#invite=[\w-]{40,}$/);
  const bruno = await kit.join(link.secret, BRUNO);
  // They are in: their own account, signed in, not the server's owner.
  const me = (await bruno.get("/api/account/me")).body;
  assert.equal(me.person.name, "Bruno");
  assert.equal(me.person.role, "person");
  assert.equal((await bruno.get("/api/account")).body.signedIn, true);
  const principal = (await bruno.get("/who")).body;
  assert.deepEqual(principal, {
    kind: "person",
    personId: me.person.id,
    memberships: [{ orgId: kit.first.id, role: "member", rooms: [FIN, "r-ops"] }],
  });
  // And they sign in again by e-mail and password, like the owner.
  const again = kit.visit();
  assert.equal(
    (await again.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
    200,
  );
  const list = (await owner.get(`/api/organizations/${kit.first.id}/people`)).body.people;
  assert.deepEqual(
    list.map((one: any) => [one.name, one.role, one.serverOwner, one.rooms]),
    [
      ["Ana", "owner", true, []],
      ["Bruno", "member", false, [FIN, "r-ops"]],
    ],
  );
  assert.equal(
    list.every((one: any) => one.email && !("passwordHash" in one)),
    true,
  );
});

test("sign-up stays closed: no account without a link, and the owner's is the first one", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const stranger = kit.visit();
  const tried = await stranger.post("/api/invites/accept", { secret: "nothing", ...BRUNO, password2: BRUNO.password });
  assert.equal(tried.status, 404);
  assert.equal(tried.body.code, "invite-not-found");
  assert.equal(kit.account.store.users().length, 1);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  // The owner's own setup route is not one more way in.
  const second = await stranger.post("/api/account", { ...BRUNO, token: kit.account.store.mintLink("setup") });
  assert.equal(second.status, 409);
  assert.equal(kit.account.store.users().length, 1);
  assert.equal((await owner.get("/api/account")).body.person.role, "owner");
});

test("the invite: role, rooms of that organization, from an hour to 30 days, one to 50 uses, and never an owner", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const bad = async (input: object, code: string) => {
    const made = await kit.invite(owner, org, input);
    assert.equal(made.body.code, code, JSON.stringify([input, made.body]));
    assert.ok(made.status >= 400);
  };
  await bad({ role: "owner" }, "bad-role");
  await bad({ role: "boss" }, "bad-role");
  await bad({ rooms: ["r-emp1"] }, "bad-rooms"); // another organization's room
  await bad({ rooms: ["nowhere"] }, "bad-rooms");
  await bad({ rooms: [] }, "bad-rooms"); // a member who can open nothing
  await bad({ validityMs: HOUR - 1 }, "bad-validity");
  await bad({ validityMs: 30 * DAY + 1 }, "bad-validity");
  await bad({ validityMs: HOUR + 0.5 }, "bad-validity");
  await bad({ validityMs: "86400000" }, "bad-validity");
  await bad({ uses: 0 }, "bad-uses");
  await bad({ uses: 51 }, "bad-uses");
  await bad({ uses: "3" }, "bad-uses");
  assert.equal((await kit.invite(owner, org, { validityMs: HOUR, uses: 1 })).status, 201);
  assert.equal((await kit.invite(owner, org, { validityMs: 30 * DAY, uses: 50 })).status, 201);
  // The organization's own rooms, in the other one.
  assert.equal((await kit.invite(owner, kit.company.id, { rooms: ["r-emp1", "r-emp2"] })).status, 201);
  assert.equal((await kit.invite(owner, kit.company.id, { rooms: [FIN] })).body.code, "bad-rooms");
  // An admin's link opens every room, so it names none.
  const admin = await kit.invite(owner, org, { role: "admin", rooms: [] });
  assert.equal(admin.status, 201, JSON.stringify(admin.body));
});

test("only the hash of an invite's secret is kept, and the link is shown once", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id);
  const rows = kit.account.store.db.prepare("SELECT * FROM kinbot_invite").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(JSON.stringify(rows).includes(link.secret), false);
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
  // Not in the file either, nor in the list the admin gets back.
  kit.account.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const { readFileSync, readdirSync } = await import("node:fs");
  for (const name of readdirSync(kit.keysDir).filter((file) => file.startsWith("account.db")))
    assert.equal(readFileSync(`${kit.keysDir}/${name}`).includes(Buffer.from(link.secret)), false, name);
  const listed = await owner.get(`/api/organizations/${kit.first.id}/invites`);
  assert.equal(JSON.stringify(listed.body).includes(link.secret), false);
  assert.equal(listed.body.invites.length, 1);
  assert.deepEqual(
    [listed.body.invites[0].role, listed.body.invites[0].usesLeft, listed.body.invites[0].state],
    ["member", 1, "pending"],
  );
});

test("an invite says why it doesn't work: expired, used up, cancelled, and one that never was", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const info = (secret: string) => kit.visit().get("/api/invites/info", { "x-kinbot-invite": secret });
  const accept = (secret: string, who = BRUNO) =>
    kit.visit().post("/api/invites/accept", { secret, ...who, password2: who.password });

  const short = await kit.invite(owner, org, { validityMs: HOUR });
  assert.equal((await info(short.secret)).status, 200);
  kit.later(HOUR + 1000);
  for (const answer of [await info(short.secret), await accept(short.secret)]) {
    assert.equal(answer.status, 410);
    assert.equal(answer.body.code, "invite-expired");
    // Nothing of the organization to someone whose link doesn't work.
    assert.equal(JSON.stringify(answer.body).includes("Pessoal"), false);
  }

  const once = await kit.invite(owner, org, { uses: 1 });
  await kit.join(once.secret, BRUNO);
  for (const answer of [await info(once.secret), await accept(once.secret, CARLA)]) {
    assert.equal(answer.status, 410);
    assert.equal(answer.body.code, "invite-used-up");
  }

  const gone = await kit.invite(owner, org);
  assert.equal((await owner.delete(`/api/organizations/${org}/invites/${gone.id}`)).status, 200);
  for (const answer of [await info(gone.secret), await accept(gone.secret, CARLA)]) {
    assert.equal(answer.status, 410);
    assert.equal(answer.body.code, "invite-cancelled");
  }

  for (const answer of [await info("nothing"), await accept("nothing", CARLA)]) {
    assert.equal(answer.status, 404);
    assert.equal(answer.body.code, "invite-not-found");
  }
  assert.equal((await kit.visit().get("/api/invites/info")).body.code, "invite-not-found"); // no secret at all
  // The people it let in stay in, and those it refused are not.
  assert.equal(kit.account.store.users().length, 2);
});

test("an invite's page learns what it needs to decide, and nothing else", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.company.id, { role: "visitor", rooms: ["r-emp1", "r-emp2"], uses: 3 });
  const seen = (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": link.secret })).body;
  assert.equal(seen.organization.name, "Empresa");
  assert.match(seen.organization.color, /^[a-z]+$/);
  // The name comes with the e-mail and whether it is the server's owner: a name alone can be anybody's.
  assert.deepEqual(seen.invitedBy, { name: "Ana", email: "ana@example.com", serverOwner: true });
  assert.equal(seen.role, "visitor");
  assert.equal(seen.usesLeft, 3);
  assert.equal(seen.signedInAs, null);
  assert.deepEqual(
    seen.reach.rooms.map((room: any) => [
      room.id,
      room.name,
      room.bots.map((bot: any) => [bot.slug, bot.shareable, bot.apps, bot.vaultItems]),
    ]),
    [
      [
        "r-emp1",
        "Geral",
        [
          ["emp", true, 4, 7],
          ["adopted", false, 2, 1],
        ],
      ],
      ["r-emp2", "Projetos", [["emp", true, 4, 7]]],
    ],
  );
  // Only that: no ids of people, other e-mails than the inviter's, other organizations or the secret's hash.
  assert.deepEqual(Object.keys(seen).toSorted(), [
    "expiresAt",
    "invitedBy",
    "organization",
    "reach",
    "role",
    "signedInAs",
    "usesLeft",
  ]);
  const text = JSON.stringify(seen);
  for (const hidden of [kit.account.store.owner()!.id, kit.first.id, "Financeiro", "token_hash"])
    assert.equal(text.includes(hidden), false, hidden);
  // The secret never travels in a path or a query.
  assert.equal((await kit.visit().get(`/api/invites/info?secret=${link.secret}`)).status, 404);
  // Signed in as someone, it says as whom.
  assert.equal((await owner.get("/api/invites/info", { "x-kinbot-invite": link.secret })).body.signedInAs.name, "Ana");
});

test("two accepts at once can't use a link more often than it allows", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id, { uses: 2 });
  const names = ["Bruno", "Carla", "Dani", "Eva", "Fábio", "Gil"];
  const answers = await Promise.all(
    names.map((name, index) =>
      kit.visit().post("/api/invites/accept", {
        secret: link.secret,
        name,
        email: `${name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")}${index}@example.com`,
        password: "a long enough one",
        password2: "a long enough one",
      }),
    ),
  );
  assert.equal(answers.filter((answer) => answer.status === 201).length, 2, JSON.stringify(answers.map((a) => a.body)));
  assert.deepEqual([...new Set(answers.filter((a) => a.status !== 201).map((a) => a.body.code))], ["invite-used-up"]);
  assert.equal(kit.store.count(kit.first.id), 2);
  assert.equal(kit.account.store.users().length, 3); // the owner and two: the others' accounts were not made
  assert.equal(kit.store.invites({ kind: "server-owner" }, kit.first.id, { all: true })[0]!.used, 2);
});

test("the same e-mail twice at once makes one account, and the second use is not spent", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id, { uses: 3 });
  const answers = await Promise.all(
    [0, 1, 2].map(() =>
      kit.visit().post("/api/invites/accept", { secret: link.secret, ...BRUNO, password2: BRUNO.password }),
    ),
  );
  assert.deepEqual(answers.map((a) => a.status).toSorted(), [201, 409, 409]);
  assert.equal(kit.store.invites({ kind: "server-owner" }, kit.first.id, { all: true })[0]!.used, 1);
});

test("a new account asks for the name, an e-mail, and the password twice", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const link = await kit.invite(owner, kit.first.id, { uses: 5 });
  const accept = (body: object) => kit.visit().post("/api/invites/accept", { secret: link.secret, ...body });
  const ok = { ...BRUNO, password2: BRUNO.password };
  assert.equal((await accept({ ...ok, name: "  " })).body.code, "name");
  assert.equal((await accept({ ...ok, email: "not an e-mail" })).body.code, "email");
  assert.equal((await accept({ ...ok, password: "short", password2: "short" })).body.code, "password");
  assert.equal((await accept({ ...ok, password2: "another one entirely" })).body.code, "password-mismatch");
  assert.equal((await accept({ ...ok, password: "x".repeat(129), password2: "x".repeat(129) })).body.code, "password");
  assert.equal(kit.account.store.users().length, 1); // nothing was made, and no use was spent
  assert.equal(kit.store.invites({ kind: "server-owner" }, kit.first.id, { all: true })[0]!.used, 0);
  assert.equal((await accept(ok)).status, 201);
  // The e-mail is only a name to sign in with: nothing is sent, nothing verified.
  assert.equal(kit.account.store.userByEmail(BRUNO.email)!.name, "Bruno");
  assert.equal(kit.store.invites({ kind: "server-owner" }, kit.first.id, { all: true })[0]!.used, 1);
});

test("someone with an account accepts with it: signed in, or with their password; already in, or two steps, are told", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const second = await kit.invite(owner, kit.company.id, { rooms: ["r-emp1"], uses: 5 });
  // With the password, in a browser that isn't signed in.
  const fresh = kit.visit();
  const wrong = await fresh.post("/api/invites/accept", {
    secret: second.secret,
    email: BRUNO.email,
    password: "not it",
  });
  assert.deepEqual([wrong.status, wrong.body.code], [401, "wrong"]);
  const noOne = await kit
    .visit()
    .post("/api/invites/accept", { secret: second.secret, email: "nobody@example.com", password: "not it" });
  assert.deepEqual([noOne.status, noOne.body.code, noOne.body.error], [401, "wrong", wrong.body.error]); // never which half
  const done = await fresh.post("/api/invites/accept", {
    secret: second.secret,
    email: BRUNO.email,
    password: BRUNO.password,
  });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual([done.body.organization, done.body.role, done.body.created], [kit.company.id, "member", false]);
  assert.equal(kit.account.store.users().length, 2); // no second account
  assert.equal(((await fresh.get("/who")).body.memberships as any[]).length, 2);
  // Already in: told once they proved who they are.
  const again = await kit
    .visit()
    .post("/api/invites/accept", { secret: second.secret, email: BRUNO.email, password: BRUNO.password });
  assert.deepEqual([again.status, again.body.code], [409, "already-member"]);
  // Signed in: no password again.
  const third = await kit.invite(owner, kit.company.id, { rooms: ["r-emp2"], uses: 2 });
  const dani = await kit.person(owner, kit.first.id, DANI, "visitor", [FIN]);
  const here = await dani.page.post("/api/invites/accept", { secret: third.secret, current: true });
  assert.equal(here.status, 200, JSON.stringify(here.body));
  assert.deepEqual(
    (await dani.page.get("/who")).body.memberships.map((m: any) => m.orgId),
    [kit.first.id, kit.company.id],
  );
  // Already in is told to the one who is signed in, too.
  assert.equal(
    (await bruno.page.post("/api/invites/accept", { secret: third.secret, current: true })).body.code,
    "already-member",
  );
  // The server's owner already owns it.
  const mine = await kit.invite(owner, kit.company.id);
  assert.equal(
    (await owner.post("/api/invites/accept", { secret: mine.secret, current: true })).body.code,
    "already-member",
  );
  // Signed out and "current": nothing to go on.
  assert.equal(
    (await kit.visit().post("/api/invites/accept", { secret: mine.secret, current: true })).body.code,
    "signed-out",
  );
});

test("a browser signed in as someone else is told so, never switched", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const carla = await kit.invite(owner, kit.company.id);
  const asBruno = (body: object) => bruno.page.post("/api/invites/accept", { secret: carla.secret, ...body });
  assert.equal((await asBruno({ ...CARLA, password2: CARLA.password })).body.code, "signed-in-as-someone-else");
  assert.equal(
    (await asBruno({ email: CARLA.email, password: CARLA.password })).body.code,
    "signed-in-as-someone-else",
  );
  assert.equal(kit.account.store.userByEmail(CARLA.email), null);
  assert.equal((await bruno.page.get("/api/account/me")).body.person.name, "Bruno"); // still Bruno
});

test("an account with two steps on is sent to sign in the usual way first", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const { totp } = await import("./account-testkit.mts");
  const begun = await bruno.page.post("/api/account/two-steps", { password: BRUNO.password });
  assert.equal(begun.status, 200, JSON.stringify(begun.body));
  assert.equal(
    (await bruno.page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) })).status,
    200,
  );
  const link = await kit.invite(owner, kit.company.id);
  const fresh = kit.visit();
  const answer = await fresh.post("/api/invites/accept", {
    secret: link.secret,
    email: BRUNO.email,
    password: BRUNO.password,
  });
  assert.deepEqual([answer.status, answer.body.code], [409, "sign-in-first"]);
  assert.equal(fresh.cookie().includes("session"), false);
  // Signed in with the code, "current" accepts.
  const device = kit.visit();
  const step = await device.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  assert.equal(step.body.needs, "code");
  assert.equal(
    (await device.post("/api/account/code", { code: totp(begun.body.secret, Date.now() + 30_000) })).status,
    200,
  );
  assert.equal((await device.post("/api/invites/accept", { secret: link.secret, current: true })).status, 200);
});

test("too many wrong tries wait, and never say whether the e-mail or the password was wrong", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const bruno = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  void bruno;
  const link = await kit.invite(owner, kit.company.id, { uses: 9 });
  const guesser = kit.visit();
  const answers = [];
  for (let n = 0; n < 7; n++)
    answers.push(
      await guesser.post("/api/invites/accept", {
        secret: link.secret,
        email: n % 2 ? BRUNO.email : "nobody@example.com",
        password: `guess ${n}`,
      }),
    );
  assert.deepEqual(
    answers.map((a) => a.status),
    [401, 401, 401, 401, 401, 429, 429],
  );
  assert.equal(new Set(answers.slice(0, 5).map((a) => a.body.error)).size, 1);
  assert.ok(Number(answers[5]!.headers.get("retry-after")) > 0);
  // Even the right password waits.
  assert.equal(
    (await guesser.post("/api/invites/accept", { secret: link.secret, email: BRUNO.email, password: BRUNO.password }))
      .status,
    429,
  );
  // Guessing secrets counts too.
  const sniffer = kit.visit({ "x-forwarded-for": "10.9.9.9" });
  const guesses = [];
  for (let n = 0; n < 7; n++)
    guesses.push((await sniffer.get("/api/invites/info", { "x-kinbot-invite": `nope-${n}` })).status);
  assert.deepEqual(guesses, [404, 404, 404, 404, 404, 429, 429]);
  assert.equal((await sniffer.get("/api/invites/info", { "x-kinbot-invite": link.secret })).status, 429);
});

test("a link renewed has a new secret, the same settings, and the old one is dead", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const link = await kit.invite(owner, org, { role: "visitor", rooms: [FIN], uses: 2, validityMs: 2 * HOUR });
  await kit.join(link.secret, BRUNO);
  kit.later(3 * HOUR);
  assert.equal(
    (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": link.secret })).body.code,
    "invite-expired",
  );
  assert.equal((await owner.get(`/api/organizations/${org}/invites`)).body.invites.length, 0); // only those that work are listed
  const renewed = await owner.post(`/api/organizations/${org}/invites/${link.id}/renew`);
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  const secret = renewed.body.link.split("#invite=")[1];
  assert.notEqual(secret, link.secret);
  assert.deepEqual(
    [
      renewed.body.invite.role,
      renewed.body.invite.rooms,
      renewed.body.invite.uses,
      renewed.body.invite.usesLeft,
      renewed.body.invite.validityMs,
    ],
    ["visitor", [FIN], 2, 2, 2 * HOUR],
  );
  assert.equal(
    (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": link.secret })).body.code,
    "invite-not-found",
  );
  assert.equal((await kit.visit().get("/api/invites/info", { "x-kinbot-invite": secret })).status, 200);
  const [one] = (await owner.get(`/api/organizations/${org}/invites`)).body.invites;
  assert.deepEqual([one.usesLeft, one.createdBy, one.state], [2, "Ana", "pending"]);
  assert.ok(Date.parse(one.expiresAt) > Date.now() + HOUR);
  // A cancelled one stays cancelled: renewing never undoes a stop.
  await owner.delete(`/api/organizations/${org}/invites/${link.id}`);
  assert.equal((await owner.get(`/api/organizations/${org}/invites`)).body.invites.length, 0);
  const again = await owner.post(`/api/organizations/${org}/invites/${link.id}/renew`);
  assert.deepEqual([again.status, again.body.code], [410, "invite-cancelled"]);
  assert.equal(
    (await kit.visit().get("/api/invites/info", { "x-kinbot-invite": secret })).body.code,
    "invite-cancelled",
  );
});

test("the invite sheet's reach: what each bot of the rooms uses, and the bots left out, and why", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const reach = async () => (await owner.get(`/api/organizations/${org}/invite-reach?rooms=${FIN},r-ops`)).body;
  assert.deepEqual(bots(await reach()), { fin: [true, []], cdx: [false, ["codex"]], ops: [true, []] });
  kit.facts.isolated = false;
  assert.deepEqual(bots(await reach()), {
    fin: [false, ["not-isolated"]],
    cdx: [false, ["codex", "not-isolated"]],
    ops: [false, ["not-isolated"]],
  });
  // No other organization's rooms, and none that isn't a room.
  assert.equal((await owner.get(`/api/organizations/${org}/invite-reach?rooms=r-emp1`)).body.code, "bad-rooms");
  assert.equal((await owner.get(`/api/organizations/${org}/invite-reach?rooms=nowhere`)).body.code, "bad-rooms");
  // The AI account: a subscription of someone's own warns; an API key doesn't.
  assert.equal((await reach()).subscriptionWarning, false);
  kit.facts.aiAccounts = [
    { signedIn: true, account: { email: "me@example.com", label: "Claude Max", type: "claudeai" } },
  ];
  assert.equal((await reach()).subscriptionWarning, true);
  kit.facts.aiAccounts = [{ signedIn: true, account: { email: null, label: "API key", type: "apiKey" } }];
  assert.equal((await reach()).subscriptionWarning, false);
  kit.facts.aiAccounts = [{ signedIn: false, account: null }];
  assert.equal((await reach()).subscriptionWarning, false);
});

test("Windows and macOS share no bot", async (t) => {
  for (const [platform, blocker] of [
    ["win32", "windows"],
    ["darwin", "macos"],
  ] as const) {
    const kit = await peopleSetup(t, { platform });
    const owner = await kit.owner();
    const body = (await owner.get(`/api/organizations/${kit.first.id}/invite-reach?rooms=${FIN}`)).body;
    assert.deepEqual(
      body.rooms[0].bots.map((bot: any) => [bot.slug, bot.shareable, bot.blockers.includes(blocker)]),
      [
        ["fin", false, true],
        ["cdx", false, true],
      ],
    );
  }
});

test("an admin invites and moves visitors and members; only an owner touches an admin or makes an owner", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const admin = await kit.person(owner, org, BRUNO, "admin", []);
  const other = await kit.person(owner, org, CARLA, "admin", []);
  const member = await kit.person(owner, org, DANI, "member", [FIN]);
  const people = `/api/organizations/${org}/people`;

  // The admin invites visitors and members, not admins.
  assert.equal((await kit.invite(admin.page, org, { role: "member" })).status, 201);
  assert.equal((await kit.invite(admin.page, org, { role: "visitor" })).status, 201);
  const refused = await kit.invite(admin.page, org, { role: "admin", rooms: [] });
  assert.deepEqual([refused.status, refused.body.code], [403, "forbidden"]);
  // A member moves between visitor and member, and between rooms.
  assert.equal((await admin.page.patch(`${people}/${member.id}`, { role: "visitor" })).body.person.role, "visitor");
  assert.deepEqual(
    (await admin.page.patch(`${people}/${member.id}`, { role: "member", rooms: [FIN, "r-ops"] })).body.person.rooms,
    [FIN, "r-ops"],
  );
  assert.deepEqual((await admin.page.patch(`${people}/${member.id}`, { rooms: ["r-ops"] })).body.person.rooms, [
    "r-ops",
  ]);
  // Not to admin, and not another admin at all.
  assert.equal((await admin.page.patch(`${people}/${member.id}`, { role: "admin" })).status, 403);
  assert.equal((await admin.page.patch(`${people}/${member.id}`, { role: "owner" })).status, 403);
  for (const patch of [{ role: "member", rooms: [FIN] }, { role: "visitor" }, { rooms: [FIN] }])
    assert.equal((await admin.page.patch(`${people}/${other.id}`, patch)).status, 403, JSON.stringify(patch));
  assert.equal((await admin.page.delete(`${people}/${other.id}`)).status, 403);
  assert.equal((await admin.page.delete(`${people}/${member.id}`)).status, 200); // a member can be removed
  // Nobody changes their own role.
  assert.equal((await admin.page.patch(`${people}/${admin.id}`, { role: "owner" })).body.code, "self");
  assert.equal((await admin.page.patch(`${people}/${admin.id}`, { role: "member", rooms: [FIN] })).body.code, "self");
  // The owner does what the admin can't.
  assert.equal(
    (await owner.patch(`${people}/${other.id}`, { role: "member", rooms: [FIN] })).body.person.role,
    "member",
  );
  assert.equal((await owner.patch(`${people}/${other.id}`, { role: "admin" })).body.person.role, "admin");
  assert.equal((await kit.invite(owner, org, { role: "admin", rooms: [] })).status, 201);
  assert.equal((await owner.patch(`${people}/${other.id}`, { role: "owner" })).body.person.role, "owner");
  assert.deepEqual(kit.store.membership(other.id, org), { orgId: org, role: "owner", rooms: [] });
  // The admin's rooms went with the role: a member again has none until given.
  assert.deepEqual((await owner.patch(`${people}/${admin.id}`, { role: "member" })).body.person.rooms, []);
});

test("a visitor or a member manages nothing, and sees nothing of other people", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const member = await kit.person(owner, org, BRUNO, "member", [FIN]);
  const visitor = await kit.person(owner, org, CARLA, "visitor", [FIN]);
  const link = await kit.invite(owner, org, { uses: 2 });
  for (const page of [member.page, visitor.page]) {
    assert.equal((await page.get(`/api/organizations/${org}/people`)).status, 403);
    assert.equal((await page.get(`/api/organizations/${org}/invites`)).status, 403);
    assert.equal((await kit.invite(page, org)).status, 403);
    assert.equal((await page.patch(`/api/organizations/${org}/people/${member.id}`, { rooms: [FIN] })).status, 403);
    assert.equal(
      (await page.delete(`/api/organizations/${org}/people/${page === member.page ? visitor.id : member.id}`)).status,
      403,
    );
    assert.equal((await page.delete(`/api/organizations/${org}/invites/${link.id}`)).status, 403);
    assert.equal((await page.post(`/api/organizations/${org}/invites/${link.id}/renew`)).status, 403);
    assert.equal((await page.post(`/api/organizations/${org}/people/${member.id}/password-link`)).status, 403);
    assert.equal((await page.get(`/api/organizations/${org}/invite-reach?rooms=${FIN}`)).status, 403);
  }
  // An organization they aren't in is as good as none: 404, never "not yours".
  for (const page of [member.page, visitor.page])
    for (const [method, path] of [
      ["get", "people"],
      ["get", "invites"],
    ] as const)
      assert.equal((await page[method](`/api/organizations/${kit.company.id}/${path}`)).status, 404);
  assert.equal((await member.page.get(`/api/organizations/org_000000000000/people`)).status, 404);
  // And nobody who isn't signed in.
  assert.equal((await kit.visit().get(`/api/organizations/${org}/people`)).status, 401);
});

test("an organization keeps an owner: the last one can't be removed, demoted or leave", async (t) => {
  const kit = await peopleSetup(t, { implicitOwner: false });
  const owner = await kit.owner();
  const org = kit.company.id;
  const one = await kit.person(owner, org, BRUNO, "member", ["r-emp1"]);
  // Without the server's owner behind it, the first owner is the only one.
  kit.account.store.internals.run(
    "UPDATE kinbot_membership SET role = 'owner', rooms = '[]' WHERE person_id = ?",
    one.id,
  );
  assert.equal((await one.page.post(`/api/organizations/${org}/leave`)).body.code, "last-owner");
  // Nobody else can demote them but themselves: "self" first.
  assert.equal(
    (await one.page.patch(`/api/organizations/${org}/people/${one.id}`, { role: "member" })).body.code,
    "self",
  );
  assert.equal((await one.page.delete(`/api/organizations/${org}/people/${one.id}`)).body.code, "last-owner");
  const link = await kit.invite(one.page, org, { role: "admin", rooms: [] });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const admin = await kit.join(link.secret, CARLA);
  const adminId = (await admin.get("/api/account/me")).body.person.id;
  // Two owners: one may leave, and then the other is the last.
  assert.equal((await one.page.patch(`/api/organizations/${org}/people/${adminId}`, { role: "owner" })).status, 200);
  assert.equal(
    (await admin.patch(`/api/organizations/${org}/people/${one.id}`, { role: "member", rooms: ["r-emp1"] })).body.person
      .role,
    "member",
  );
  assert.equal(kit.store.membership(adminId, org)!.role, "owner");
  assert.equal((await admin.patch(`/api/organizations/${org}/people/${one.id}`, { role: "owner" })).status, 200);
  assert.equal((await one.page.post(`/api/organizations/${org}/leave`)).status, 200); // the other is an owner still
  assert.equal((await admin.post(`/api/organizations/${org}/leave`)).body.code, "last-owner");
  assert.equal((await admin.delete(`/api/organizations/${org}/people/${adminId}`)).body.code, "last-owner");
  assert.equal(kit.store.membership(adminId, org)!.role, "owner");
});

test("with the server's owner behind every organization, an owner may go: it is never left without one", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.company.id;
  const one = await kit.person(owner, org, BRUNO, "owner".replace("owner", "admin"), []);
  assert.equal((await owner.patch(`/api/organizations/${org}/people/${one.id}`, { role: "owner" })).status, 200);
  assert.equal(
    (await one.page.patch(`/api/organizations/${org}/people/${one.id}`, { role: "member" })).body.code,
    "self",
  );
  assert.equal((await one.page.post(`/api/organizations/${org}/leave`)).status, 200);
  // The server's owner is not a row, and nobody removes or changes them, or leaves for them.
  const ana = (await owner.get(`/api/organizations/${org}/people`)).body.people.find((p: any) => p.serverOwner);
  const second = await kit.person(owner, org, CARLA, "admin", []);
  await owner.patch(`/api/organizations/${org}/people/${second.id}`, { role: "owner" });
  for (const act of [
    () => second.page.delete(`/api/organizations/${org}/people/${ana.id}`),
    () => second.page.patch(`/api/organizations/${org}/people/${ana.id}`, { role: "member", rooms: [] }),
    () => second.page.post(`/api/organizations/${org}/people/${ana.id}/password-link`),
  ])
    assert.equal((await act()).body.code, "protected");
  assert.equal((await owner.post(`/api/organizations/${org}/leave`)).body.code, "protected");
});

test("what the body says of who, where and which role is ignored: the server decides", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const org = kit.first.id;
  const made = await owner.post(`/api/organizations/${org}/invites`, {
    role: "member",
    rooms: [FIN],
    validityMs: DAY,
    uses: 1,
    orgId: kit.company.id,
    createdBy: "someone else",
    used: -5,
    token_hash: "x".repeat(64),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.invite.createdBy, "Ana");
  const secret = made.body.link.split("#invite=")[1];
  const accepted = await kit.visit().post("/api/invites/accept", {
    secret,
    ...BRUNO,
    password2: BRUNO.password,
    role: "owner",
    orgId: kit.company.id,
    rooms: ["r-emp1"],
    serverOwner: true,
    personId: kit.account.store.owner()!.id,
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  const bruno = kit.account.store.userByEmail(BRUNO.email)!;
  assert.deepEqual(kit.store.membershipsOf(bruno.id), [{ orgId: org, role: "member", rooms: [FIN] }]);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  // A person's own routes ignore a body that names someone else.
  const page = kit.visit();
  await page.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
  const patched = await page.patch("/api/account/me", {
    name: "Bruno B",
    userId: kit.account.store.owner()!.id,
    id: kit.account.store.owner()!.id,
  });
  assert.equal(patched.status, 200);
  assert.deepEqual([kit.account.store.owner()!.name, kit.account.store.user(bruno.id)!.name], ["Ana", "Bruno B"]);
});

test("an organization that is gone or was never has no people and no links", async (t) => {
  const kit = await peopleSetup(t);
  const owner = await kit.owner();
  const ghost = "org_ffffffffffff";
  for (const path of [
    `/api/organizations/${ghost}/people`,
    `/api/organizations/${ghost}/invites`,
    `/api/organizations/${ghost}/invite-reach?rooms=${FIN}`,
  ])
    assert.equal((await owner.get(path)).status, 404, path);
  const made = await kit.invite(owner, ghost, { rooms: [FIN] });
  assert.equal(made.status, 404);
  assert.equal(kit.account.store.db.prepare("SELECT COUNT(*) AS n FROM kinbot_invite").get()!.n, 0);
});

test("no link is made before the owner has an account, nor from a plain-http network address", async (t) => {
  const kit = await peopleSetup(t);
  const body = { role: "member", rooms: [FIN], validityMs: DAY, uses: 1 };
  const path = `/api/organizations/${kit.first.id}/invites`;
  // Nobody signed in: nothing to act as.
  assert.equal((await kit.visit().post(path, body)).status, 401);
  // An install with no account lets its owner in, as before accounts, but a link needs an account to land on.
  kit.facts.open = true;
  const early = await kit.visit().post(path, body);
  assert.deepEqual([early.status, early.body.code], [409, "needs-account"]);
  kit.facts.open = false;
  const owner = await kit.owner();
  assert.equal((await kit.invite(owner, kit.first.id)).status, 201);
  // Over the network with no HTTPS the link would travel in the open: refused for each kind of link, on this machine fine.
  const link = await kit.invite(owner, kit.first.id);
  const person = await kit.person(owner, kit.first.id, BRUNO, "member", [FIN]);
  const plain = { "x-test-insecure": "1" };
  const post = (where: string, headers: Record<string, string>) => owner.post(where, undefined, headers);
  for (const answer of [
    await owner.post(path, body, plain),
    await post(`${path}/${link.id}/renew`, plain),
    await post(`/api/organizations/${kit.first.id}/people/${person.id}/password-link`, plain),
  ])
    assert.deepEqual([answer.status, answer.body.code], [409, "insecure"]);
  assert.equal((await post(`${path}/${link.id}/renew`, {})).status, 200);
});
