// People, roles and invites (organizations stage 2): each route is classified with the action the gatekeeper will ask of a
// role, and the pure rules say the same as the table. The routes' own behaviour is in people.test.mts.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ROLES } from "../shared/people.mts";
import { openAccountStore } from "./account-store.mts";
import { PEOPLE_ROUTES, peopleAction } from "./people-route-classes.mts";
import { atLeast, mayAct, mayChangeRole, mayInviteAs, mayManage, PEOPLE_ACTIONS } from "./people-rules.mts";
import { requestClass, routeKey, ROUTE_CLASSES } from "./route-classes.mts";
import { testDir } from "./testdirs.mts";
import { ORG_A, ORG_B, gateFor, membership, person } from "./fake-gate.mts";
import { shareBlockers, subscriptionWarning } from "./invite-reach.mts";

const one = (type: string | null, label: string | null, email: string | null = "me@example.com") => [
  { signedIn: true, account: { type, label, email } },
];

const ORG = "org_0123456789ab";
const ID = "0123abcd-0123-4abc-8abc-0123456789ab";

test("every route of the people is in the table, with its class and an action for each method it answers", () => {
  const classes = new Map(ROUTE_CLASSES.map(([pattern, kind]) => [routeKey(pattern), kind]));
  for (const route of PEOPLE_ROUTES)
    assert.equal(classes.get(routeKey(route.pattern)), route.class, routeKey(route.pattern));
  const sample = (pattern: string | RegExp) =>
    typeof pattern === "string"
      ? pattern
      : String(pattern.source)
          .replace(/^\^/, "")
          .replace(/\$$/, "")
          .replaceAll("\\/", "/")
          .replace("(org_[a-f0-9]{12})", ORG)
          .replaceAll("([0-9a-f-]{36})", ID);
  for (const route of PEOPLE_ROUTES) {
    const path = sample(route.pattern);
    assert.equal(requestClass(path), route.class, path);
    if (route.class === "org") {
      assert.ok(Object.keys(route.actions ?? {}).length > 0, `${path} has an action`);
      for (const [method, action] of Object.entries(route.actions!))
        assert.equal(peopleAction(method, path), action, `${method} ${path}`);
      // a method it doesn't answer asks for nothing
      const unanswered = ["PUT", "PATCH", "DELETE", "POST", "GET"].find((method) => !(method in route.actions!))!;
      assert.equal(peopleAction(unanswered, path), null);
    } else assert.equal(route.actions, undefined, "a public route has no role to ask for");
  }
  assert.equal(peopleAction("GET", "/api/rooms"), null);
  assert.equal(requestClass(`/api/organizations/${ORG}/people`), "org");
  // What was the owner's stays the owner's.
  for (const path of [
    `/api/organizations/${ORG}`,
    `/api/organizations/${ORG}/connections`,
    `/api/organizations/current`,
  ])
    assert.equal(requestClass(path), "owner", path);
});

test("the account routes a person may use are their own session's (`self`); the keys stay the owner's", () => {
  for (const path of [
    "/api/account/me",
    "/api/account/password",
    "/api/account/sign-out",
    "/api/account/two-steps",
    `/api/account/devices/${ID}`,
    "/api/account",
  ])
    assert.equal(requestClass(path), "self", path);
  for (const path of ["/api/account/keys", "/api/account/keys/0123456789ab"])
    assert.equal(requestClass(path), "owner", path);
});

test("the rules say what the proposal's table says", () => {
  assert.deepEqual(
    ROLES.map((role) => mayManage(role)),
    [false, false, true, true],
  );
  assert.equal(mayManage(null), false);
  assert.deepEqual(
    ROLES.map((role) => mayInviteAs(role, "member")),
    [false, false, true, true],
  );
  assert.equal(mayInviteAs("admin", "admin"), false);
  assert.equal(mayInviteAs("owner", "admin"), true);
  // Roles: an owner anything, an admin only visitor <-> member.
  for (const [target, next, admin, owner] of [
    ["visitor", "member", true, true],
    ["member", "visitor", true, true],
    ["member", "admin", false, true],
    ["admin", "member", false, true],
    ["admin", "owner", false, true],
    ["owner", "member", false, true],
  ] as const) {
    assert.equal(mayChangeRole("admin", target, next), admin, `admin: ${target} -> ${next}`);
    assert.equal(mayChangeRole("owner", target, next), owner, `owner: ${target} -> ${next}`);
    assert.equal(mayChangeRole("member", target, next), false);
  }
  assert.deepEqual(
    ROLES.map((role) => mayAct("admin", role)),
    [true, true, false, false],
  );
  assert.deepEqual(
    ROLES.map((role) => mayAct("owner", role)),
    [true, true, true, true],
  );
  assert.equal(mayAct("visitor", "visitor"), false);
  // The gatekeeper's table agrees with them.
  for (const [action, least] of Object.entries(PEOPLE_ACTIONS))
    assert.equal(atLeast("member", least), least === "visitor", action);
  assert.equal(PEOPLE_ACTIONS["organization.leave"], "visitor");
});

test("an account file from before people opens, gains the tables, and keeps its first account as the owner", () => {
  const keys = testDir("people-old-");
  const first = openAccountStore(keys);
  first.close();
  const db = new DatabaseSync(`${keys}/account.db`);
  for (const table of ["kinbot_membership", "kinbot_invite", "kinbot_invite_use", "kinbot_reset"])
    db.exec(`DROP TABLE ${table}`);
  db.close();
  const again = openAccountStore(keys);
  const names = (
    again.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
  ).map((row) => row.name);
  for (const table of ["kinbot_membership", "kinbot_invite", "kinbot_invite_use", "kinbot_reset"])
    assert.ok(names.includes(table), table);
  // No version step: a Kinbot from before people opens the same file.
  assert.equal(Number((again.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version), 1);
  again.close();
});

test("a bot that can't be shared: Codex, Windows, macOS, no isolation, an adopted project, another machine", () => {
  const bot = { slug: "x", name: "X" };
  const linux = { platform: "linux", isolated: true };
  assert.deepEqual(shareBlockers({ ...bot, instanceId: "claudeAgent" }, linux), []);
  assert.deepEqual(shareBlockers({ ...bot, instanceId: "claudeAgent_kinbot-ana" }, linux), []); // a second Claude account
  assert.deepEqual(shareBlockers(bot, linux), []); // the default instance
  assert.deepEqual(shareBlockers({ ...bot, instanceId: "codex" }, linux), ["codex"]);
  assert.deepEqual(shareBlockers({ ...bot, instanceId: "gemini" }, linux), ["gemini"]);
  assert.deepEqual(shareBlockers(bot, { platform: "win32", isolated: true }), ["windows"]);
  assert.deepEqual(shareBlockers(bot, { platform: "darwin", isolated: true }), ["macos"]);
  assert.deepEqual(shareBlockers(bot, { platform: "linux", isolated: false }), ["not-isolated"]);
  assert.deepEqual(shareBlockers({ ...bot, adopted: true }, linux), ["adopted-project"]);
  assert.deepEqual(shareBlockers({ ...bot, environmentId: "cloud" }, linux), ["other-machine"]);
  assert.deepEqual(shareBlockers({ ...bot, environmentId: "local" }, linux), []);
});

test("the AI account is a personal subscription when someone's own account is signed in, and not for an API key", () => {
  assert.equal(subscriptionWarning([]), false);
  assert.equal(subscriptionWarning(one("claudeai", "Claude Max")), true);
  assert.equal(subscriptionWarning(one("chatgpt", "ChatGPT Plus")), true);
  assert.equal(subscriptionWarning(one("apiKey", "API key", null)), false);
  assert.equal(subscriptionWarning(one("api_key", null, null)), false);
  assert.equal(subscriptionWarning([{ signedIn: false, account: null }]), false);
  assert.equal(subscriptionWarning([{ signedIn: true, account: null }]), false);
  assert.equal(subscriptionWarning([...one("apiKey", "API key", null), ...one("claudeai", "Pro")]), true);
});

/** Whether the gate lets a person with this role in organization A make the request. */
const allowedTo = async (role: "visitor" | "member" | "admin" | "owner", method: string, path: string) =>
  (await gateFor(person(membership(ORG_A, role))).ask(method, path)).allow;

test("the gatekeeper asks each people route's action of the person's role in the organization the path names", async () => {
  const PERSON = "0123abcd-0123-4abc-8abc-0123456789ab";
  const a = `/api/organizations/${ORG_A}`;
  for (const [method, path, least] of [
    ["GET", `${a}/people`, "admin"],
    ["PATCH", `${a}/people/${PERSON}`, "admin"],
    ["DELETE", `${a}/people/${PERSON}`, "admin"],
    ["POST", `${a}/people/${PERSON}/password-link`, "admin"],
    ["GET", `${a}/invites`, "admin"],
    ["POST", `${a}/invites`, "admin"],
    ["DELETE", `${a}/invites/${PERSON}`, "admin"],
    ["POST", `${a}/invites/${PERSON}/renew`, "admin"],
    ["GET", `${a}/invite-reach`, "admin"],
    ["GET", `${a}/usage`, "admin"],
    ["PUT", `${a}/usage/limits`, "admin"],
    ["POST", `${a}/leave`, "visitor"],
  ] as const)
    for (const role of ROLES)
      assert.equal(await allowedTo(role, method, path), atLeast(role, least), `${role} ${method} ${path}`);
  // A method the route doesn't answer, and another organization's people, are not there for anyone but the server's owner.
  assert.equal(await allowedTo("owner", "PUT", `${a}/people`), false);
  assert.equal(await allowedTo("owner", "GET", `/api/organizations/${ORG_B}/people`), false);
  assert.equal(await allowedTo("owner", "POST", `/api/organizations/${ORG_B}/leave`), false);
  // (stage 3) Usage: read it, not write it; set limits, not read them there; and another organization's is not there.
  assert.equal(await allowedTo("owner", "PUT", `${a}/usage`), false);
  assert.equal(await allowedTo("owner", "GET", `${a}/usage/limits`), false);
  assert.equal(await allowedTo("owner", "GET", `/api/organizations/${ORG_B}/usage`), false);
  assert.equal(await allowedTo("owner", "PUT", `/api/organizations/${ORG_B}/usage/limits`), false);
});

test("(stage 3) a person's own usage is theirs from any role, and a visitor reads it too", async () => {
  for (const role of ROLES) assert.equal(await allowedTo(role, "GET", "/api/account/usage"), true, role);
});
