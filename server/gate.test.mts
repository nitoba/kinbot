// (#306, stage 2.1) The gatekeeper against hostile people: whoever asks is a fake principal, and what is where is a fake registry
// of two organizations. The real route table decides what each path is; the gate must refuse whatever the role doesn't allow, with a
// 404 (never a 403, which would say the thing exists) and a 401 for nobody.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, anonymous, bot, gateFor, membership, person, serverOwner, world } from "./fake-gate.mts";
import { createGate } from "./gate.mts";
import { request } from "./fake-gate.mts";
import { gatePrincipalOf, gateScopeOf } from "./gate.mts";

/** The status a request gets, or "allow". */
async function outcome(who: ReturnType<typeof gateFor>, method: string, address: string, headers = {}) {
  const verdict = await who.ask(method, address, headers);
  return verdict.allow ? "allow" : verdict.status;
}

const member = () => gateFor(person(membership(ORG_A, "member", ["roomA1"])));
const visitor = () => gateFor(person(membership(ORG_A, "visitor", ["roomA1"])));
const admin = () => gateFor(person(membership(ORG_A, "admin")));

test("a member of org A talks in the rooms they were given, and only those", async () => {
  const who = member();
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA1"), "allow");
  assert.equal(await outcome(who, "POST", "/api/rooms/roomA1/messages"), "allow");
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA2"), 404); // their organization's, not given
  assert.equal(await outcome(who, "POST", "/api/rooms/roomA2/messages"), 404);
  assert.equal(await outcome(who, "GET", "/api/rooms/roomB1"), 404); // another organization's
  assert.equal(await outcome(who, "POST", "/api/rooms/roomB1/messages"), 404);
  assert.equal(await outcome(who, "GET", "/api/rooms/nowhere"), 404); // what is nowhere looks like what is hidden
});

test("a member can't change or delete a room, even their own", async () => {
  const who = member();
  assert.equal(await outcome(who, "PATCH", "/api/rooms/roomA1"), 404);
  assert.equal(await outcome(who, "DELETE", "/api/rooms/roomA1"), 404);
  assert.equal(await outcome(who, "POST", "/api/rooms"), 404); // making one is the admins'
});

test("a visitor reads the rooms they were given and can't post", async () => {
  const who = visitor();
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA1"), "allow");
  assert.equal(await outcome(who, "POST", "/api/rooms/roomA1/messages"), 404);
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA2"), 404);
  assert.equal(await outcome(who, "GET", "/api/events"), "allow");
});

const listed = async (who: ReturnType<typeof gateFor>) => {
  const verdict = await who.ask("GET", "/api/rooms");
  assert.ok(verdict.allow && verdict.scope);
  return Promise.all(["roomA1", "roomA2", "roomB1"].map((id) => verdict.scope!.mayOpenRoom({ id })));
};

test("a person's room list keeps to their rooms, and an admin sees every room of the organization", async () => {
  assert.deepEqual(await listed(member()), [true, false, false]);
  assert.deepEqual(await listed(admin()), [true, true, false]);
});

test("a member can't read the bots, the vault, the connectors, the settings, T3 or the admin routes of their own organization", async () => {
  const who = member();
  for (const [method, address] of [
    ["GET", "/api/bots"],
    ["POST", "/api/bots"],
    ["GET", "/api/bots/alpha"],
    ["PATCH", "/api/bots/alpha"],
    ["DELETE", "/api/bots/alpha"],
    ["GET", "/api/bots/alpha/access"],
    ["GET", "/api/bots/alpha/memory/search"],
    ["GET", "/api/bots/alpha/skills"],
    ["GET", "/api/bots/alpha/vault"],
    ["GET", "/api/bots/alpha/export"],
    ["POST", "/api/bots/alpha/mcp-token/revoke"],
    ["GET", "/api/vault?org=" + ORG_A],
    ["GET", "/api/vault/vaultA?reveal=1"],
    ["POST", "/api/vault/import?org=" + ORG_A],
    ["GET", "/api/vault/export.csv?org=" + ORG_A],
    ["GET", "/api/connectors/bots"],
    ["GET", "/api/executor"],
    ["GET", "/api/settings"],
    ["PUT", "/api/settings"],
    ["GET", "/api/system"],
    ["POST", "/api/system/update"],
    ["GET", "/api/access"],
    ["GET", "/api/machines"],
    ["GET", "/api/isolation"],
    ["GET", "/api/organizations"],
    ["GET", `/api/organizations/${ORG_A}`],
    ["DELETE", `/api/organizations/${ORG_A}`],
    ["GET", "/api/account/keys"],
    ["GET", "/t3/"],
    ["GET", "/t3/ws"],
    ["POST", "/t3/api/auth/pairing-token"],
    ["GET", "/api/watchdog"],
  ] as const)
    assert.equal(await outcome(who, method, address, { "x-kinbot-organization": ORG_A }), 404, `${method} ${address}`);
});

test("a person is told 404, never 403, for what they can't see", async () => {
  for (const who of [member(), visitor(), admin()])
    for (const address of ["/api/rooms/roomB1", "/api/bots/bravo", "/api/vault/vaultB", `/api/vault?org=${ORG_B}`]) {
      const verdict = await who.ask("GET", address, { "x-kinbot-organization": ORG_B });
      assert.ok(!verdict.allow && verdict.status === 404, address);
    }
});

test("an admin manages their organization's bots, rooms, vault and executor, and no one else's", async () => {
  const who = admin();
  for (const [method, address] of [
    ["GET", "/api/bots/alpha"],
    ["PATCH", "/api/bots/alpha2"],
    ["GET", "/api/bots/alpha/access"],
    ["GET", "/api/bots/alpha/vault"],
    ["GET", "/api/bots/alpha/avatar.png"],
    ["PATCH", "/api/rooms/roomA2"],
    ["POST", "/api/rooms/roomA2/messages"],
    ["GET", `/api/vault?org=${ORG_A}`],
    ["POST", `/api/vault/import?org=${ORG_A}`],
    ["PUT", "/api/vault/vaultA"],
  ] as const)
    assert.equal(await outcome(who, method, address), "allow", `${method} ${address}`);
  assert.equal(await outcome(who, "GET", "/api/executor", { "x-kinbot-organization": ORG_A }), "allow");
  for (const [method, address] of [
    ["GET", "/api/bots/bravo"],
    ["DELETE", "/api/bots/bravo"],
    ["GET", "/api/bots/bravo/vault"],
    ["GET", "/api/bots/bravo/avatar.png"],
    ["PATCH", "/api/rooms/roomB1"],
    ["POST", "/api/rooms/roomB1/messages"],
    ["GET", `/api/vault?org=${ORG_B}`],
    ["GET", "/api/vault/vaultB"],
    ["DELETE", "/api/vault/vaultB"],
    ["GET", "/api/audit?bot=bravo"],
    ["GET", "/api/access/threads/thread%3Ab/ensure"],
    ["GET", "/api/audit"], // names no bot
    ["GET", "/api/vault"], // names no organization: the handler would take the server's current one
  ] as const)
    assert.equal(await outcome(who, method, address), 404, `${method} ${address}`);
  // The executor is the tab's, named by its header, which must be theirs.
  assert.equal(await outcome(who, "GET", "/api/executor", { "x-kinbot-organization": ORG_B }), 404);
  assert.equal(await outcome(who, "GET", "/api/executor"), 404);
  assert.equal(await outcome(who, "GET", "/api/executor", { "x-kinbot-organization": "org_nope" }), 404);
});

test("what the handler reads decides: the vault's organization is the query's, whatever the tab's header says", async () => {
  const who = admin();
  // Allowed by the header alone would let this through to org B's items: the vault handler reads `?org=`.
  assert.equal(await outcome(who, "GET", `/api/vault?org=${ORG_B}`, { "x-kinbot-organization": ORG_A }), 404);
  assert.equal(await outcome(who, "GET", `/api/vault?org=${ORG_A}`, { "x-kinbot-organization": ORG_B }), "allow");
});

test("routes whose handler doesn't keep to an organization yet are refused to every role, the owner's included", async () => {
  const owner = gateFor(person(membership(ORG_A, "owner")));
  for (const [method, address] of [
    ["GET", "/api/bots"], // lists every organization's bots
    ["GET", "/api/dashboard"],
    ["GET", "/api/memory"],
    ["POST", "/api/approval-decisions"],
    ["GET", "/api/skills/search"],
    ["POST", "/api/bot-talk"],
  ] as const)
    assert.equal(await outcome(owner, method, address), 404, `${method} ${address}`);
});

test("a name that changes when decoded names nothing", async () => {
  const who = admin();
  assert.equal(await outcome(who, "GET", "/api/bots/%61lpha"), 404); // the handler would read alpha
  assert.equal(await outcome(who, "GET", "/api/rooms/room%41"), 404);
  assert.equal(await outcome(who, "GET", "/api/bots/alpha%2f..%2fbravo"), 404);
  assert.equal(await outcome(who, "GET", "/api/bots/alpha/../bravo"), 404); // the address is already read as /api/bots/bravo
});

test("a person with no role in an organization, or one that is gone, gets nothing there", async () => {
  assert.equal(await outcome(gateFor(person()), "GET", "/api/rooms"), 404);
  assert.equal(await outcome(gateFor(person()), "GET", "/api/rooms/roomA1"), 404);
  const gone = gateFor(person(membership(ORG_A, "admin")), {
    world: { ...world, orgExists: () => false },
  });
  assert.equal(await outcome(gone, "GET", "/api/bots/alpha"), 404);
  const goneList = await gone.ask("GET", "/api/rooms"); // a list answers only what is left: the handler's filter finds nothing
  assert.ok(goneList.allow && !(await goneList.scope!.mayOpenRoom({ id: "roomA1" })));
});

test("a person holding an organization twice gets the lower role", async () => {
  const who = gateFor(person(membership(ORG_A, "admin"), membership(ORG_A, "visitor", ["roomA1"])));
  assert.equal(await outcome(who, "GET", "/api/bots/alpha"), 404);
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA1"), "allow");
});

test("a person with roles in two organizations is let in each for that one's resources only", async () => {
  const who = gateFor(person(membership(ORG_A, "admin"), membership(ORG_B, "visitor", ["roomB1"])));
  assert.equal(await outcome(who, "GET", "/api/bots/alpha"), "allow");
  assert.equal(await outcome(who, "GET", "/api/bots/bravo"), 404); // only a visitor there
  assert.equal(await outcome(who, "GET", "/api/rooms/roomB1"), "allow");
  assert.equal(await outcome(who, "POST", "/api/rooms/roomB1/messages"), 404);
});

test("a person can't open /t3 or mint a pairing token, whatever their role", async () => {
  for (const role of ["visitor", "member", "admin", "owner"] as const) {
    const who = gateFor(person(membership(ORG_A, role)));
    for (const [method, address] of [
      ["GET", "/t3/"],
      ["GET", "/t3"],
      ["GET", "/t3/ws"], // a WebSocket upgrade is asked the same way
      ["GET", "/t3/environments/e1/ws"],
      ["GET", "/t3/api/preview-stream/ws"],
      ["POST", "/t3/api/auth/pairing-token"],
      ["POST", "/t3/environments/e1/api/auth/pairing-token"],
      ["GET", "/T3/ws"],
    ] as const)
      assert.equal(await outcome(who, method, address), 404, `${role} ${method} ${address}`);
  }
  const owner = gateFor(serverOwner);
  assert.equal(await outcome(owner, "POST", "/t3/api/auth/pairing-token"), "allow");
  assert.equal(await outcome(owner, "GET", "/t3/ws"), "allow");
});

test("a bot's bearer can't use the owner's routes or an organization's", async () => {
  const who = gateFor(bot);
  for (const [method, address] of [
    ["GET", "/api/system"],
    ["POST", "/api/system/update"],
    ["GET", "/api/settings"],
    ["GET", "/api/access"],
    ["GET", "/api/machines"],
    ["POST", "/api/bots/import"],
    ["GET", "/api/rooms"],
    ["GET", "/api/rooms/roomA1"],
    ["GET", "/api/bots/alpha"],
    ["GET", "/api/vault"],
    ["GET", "/t3/ws"],
    ["POST", "/t3/api/auth/pairing-token"],
    ["GET", "/api/account/keys"],
  ] as const)
    assert.equal(await outcome(who, method, address), 401, `${method} ${address}`);
  assert.equal(await outcome(who, "POST", "/mcp/bot"), "allow"); // its own tool server
  assert.equal(await outcome(who, "POST", "/mcp/executor"), "allow");
  assert.equal(await outcome(who, "POST", "/mcp/t3/session"), "allow");
  assert.equal(await outcome(who, "POST", "/mcp/t3/whose"), "allow");
});

test("nobody signed in is told 401 on everything but the public routes, which answer as before", async () => {
  const who = gateFor(anonymous);
  for (const address of [
    "/api/rooms",
    "/api/bots/alpha",
    "/api/system",
    "/t3/",
    "/api/not-a-thing",
    "/api/rooms/roomA1",
  ])
    assert.equal(await outcome(who, "GET", address), 401, address);
  for (const [method, address] of [
    ["GET", "/api/health"],
    ["GET", "/api/session"],
    ["POST", "/api/login"],
    ["POST", "/api/account/sign-in"],
    ["POST", "/api/webhooks/abc"],
    ["GET", "/oauth/callback?code=x"],
    ["GET", "/go/abcdefghijklmnop"],
    ["GET", "/"],
    ["GET", "/assets/index-abc.js"],
    ["POST", "/mcp/bot"], // its bearer is checked by the tool server
    ["GET", "/api/account"], // the account module answers its own sign-in and says 401 itself
    ["GET", "/api/account/me"],
  ] as const)
    assert.equal(await outcome(who, method, address), "allow", `${method} ${address}`);
});

test("the server's owner is let in everywhere, as before", async () => {
  const who = gateFor(serverOwner);
  for (const [method, address] of [
    ["GET", "/api/system"],
    ["GET", "/api/bots"],
    ["GET", "/api/bots/anything"],
    ["GET", "/api/rooms/roomB1"],
    ["POST", "/api/vault/import"],
    ["GET", "/t3/ws"],
    ["POST", "/t3/api/auth/pairing-token"],
    ["GET", "/api/account/keys"],
    ["GET", "/api/not-a-thing"], // the handler says 404, as today
  ] as const) {
    const verdict = await who.ask(method, address);
    assert.ok(verdict.allow, `${method} ${address}`);
    assert.equal(gateScopeOf(request(method, address).req), null);
  }
  assert.deepEqual(who.lines, []);
});

test("a person hits a tool server and gets 404: the bots' own routes aren't theirs", async () => {
  const who = member();
  for (const address of ["/mcp/bot", "/mcp/executor", "/mcp/t3/session", "/mcp/t3/whose"])
    assert.equal(await outcome(who, "POST", address), 404, address);
});

test("a person reaches the public routes as anyone", async () => {
  const who = visitor();
  for (const address of ["/api/health", "/api/session", "/", "/welcome/", "/assets/a.js"])
    assert.equal(await outcome(who, "GET", address), "allow", address);
});

test("a room's long work and its cut turns are the server owner's, whatever a person may do in the room", async () => {
  const who = gateFor(person(membership(ORG_A, "owner")));
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA1/work/b1"), 404);
  assert.equal(await outcome(who, "POST", "/api/rooms/roomA1/work/b1/stop"), 404);
  assert.equal(await outcome(who, "POST", "/api/rooms/roomA1/turns/t1/resume"), 404);
});

test("deny by default: a path no row names is refused to everyone but the server's owner, and logged without its query", async () => {
  const who = gateFor(person(membership(ORG_A, "owner")));
  assert.equal(await outcome(who, "GET", "/api/not-a-thing/secret-abc123def456/x?token=hunter2"), 404);
  assert.equal(await outcome(who, "GET", "/api/rooms/roomA1/stop"), 404); // a room route nobody classified
  assert.equal(await outcome(gateFor(anonymous), "GET", "/api/not-a-thing"), 401);
  assert.deepEqual(who.lines, ["gate: refused GET /api/not-a-thing/:id/:id", "gate: refused GET /api/rooms/:id/:id"]);
  assert.ok(!who.lines.join().includes("hunter2"));
  assert.equal(await outcome(gateFor(serverOwner), "GET", "/api/not-a-thing"), "allow");
});

test("the same refusal is logged once a minute", async () => {
  let at = 1_000_000;
  const who = gateFor(person(membership(ORG_A, "owner")), { now: () => at });
  for (let n = 0; n < 5; n++) await who.ask("GET", "/api/zzz");
  assert.equal(who.lines.length, 1);
  at += 61_000;
  await who.ask("GET", "/api/zzz");
  assert.equal(who.lines.length, 2);
});

test("a request nobody can tell the sender of is nobody's", async () => {
  const gate = createGate({
    resolve: async () => {
      throw new Error("the session store is down");
    },
    world,
    log: () => {},
  });
  const { req, url } = request("GET", "/api/rooms/roomA1");
  const verdict = await gate.check(req, url);
  assert.ok(!verdict.allow && verdict.status === 401);
});

test("a registry that can't answer refuses the person and not the owner", async () => {
  const broken = {
    ...world,
    botOrg: () => {
      throw new Error("organizations.db is busy");
    },
  };
  assert.equal(
    await outcome(gateFor(person(membership(ORG_A, "admin")), { world: broken }), "GET", "/api/bots/alpha"),
    404,
  );
  assert.equal(await outcome(gateFor(serverOwner, { world: broken }), "GET", "/api/bots/alpha"), "allow");
});

test("the gate remembers who asked, and what a person may list", async () => {
  const who = member();
  const { req, url } = request("GET", "/api/rooms");
  const gate = createGate({
    resolve: async () => person(membership(ORG_A, "member", ["roomA1"])),
    world,
    log: () => {},
  });
  await gate.check(req, url);
  assert.equal(gatePrincipalOf(req)?.kind, "person");
  assert.ok(gateScopeOf(req));
  void who;
});
