// (#306, stage 2.1) Every route the table calls the server owner's is refused to a person, whatever their role, whatever the
// method; every `org` route has an action; and an organization's rule never asks less than the role table says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, anonymous, bot, gateFor, membership, person, serverOwner } from "./fake-gate.mts";
import {
  ACTION_ROLE,
  ORG_ROUTES,
  REQUEST_REFINEMENTS,
  ROUTE_CLASSES,
  matchRequest,
  orgRuleFor,
  routeKey,
  ruleOf,
  SELF_AUTHENTICATED,
} from "./route-classes.mts";

const ID = "0123456789ab";
const UUID = "01234567-89ab-cdef-0123-456789abcdef";
/**
 * A path for each pattern row of the owner's routes: a row that matches none of these fails the test below, so a new owner
 * route with a pattern gets its path here (the strings are tried as they are).
 */
const SAMPLES = [
  "/api/access/tunnel",
  `/api/account/keys/${ID}`,
  "/api/bots/alpha/containers",
  "/api/bots/alpha/failover",
  "/api/bots/alpha/home",
  "/api/bots/alpha/release",
  "/api/bots/alpha/snapshot",
  "/api/rooms/r1/work/b1/stop",
  "/api/health/report",
  "/api/health/checks/disk",
  "/api/health/actions/restart",
  "/api/machines/m1/auto-pair",
  "/api/machines/m1/pair",
  "/api/machines/m1/threads/t1",
  "/api/machines/m1/threads/t1/messages",
  "/api/machines/m1/threads/t1/stream",
  "/api/mcp/gateway/start",
  "/api/mcp/machines/m1",
  "/api/mcp/sign-in/start",
  "/api/mcp/projects/p1/effective",
  "/api/mcp/projects/p1/servers/github",
  "/api/mcp/servers/github",
  "/api/own-memory-hints/r1",
  "/api/own-memory/alpha/sides",
  "/api/own-memory/alpha/split",
  "/api/own-memory/alpha/start",
  "/api/plan-usage",
  "/api/reserve",
  "/api/cut-answers/t1",
  "/api/cut-answers/t1/go-on",
  "/api/cut-answers/t1/take-back",
  "/api/reserve/threads/t1/back",
  "/api/reserve/routines/r1/ready",
  "/api/profiles/work/restart",
  "/api/providers/events",
  "/api/providers/codex/sign-in",
  "/t3/api/assets/a.png/file",
  "/t3/environments/e1/api/anything",
  `/api/organizations/org_${ID}`,
  `/api/organizations/org_${ID}/logo`,
  `/api/organizations/org_${ID}/connections`,
  "/api/profile-moves",
  "/api/profile-moves/work",
  "/api/profile-moves/work/undo",
  `/api/skill-offers/${UUID}/accept`,
  "/api/skills/install",
  "/api/skills/jobs/j1/cancel",
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const ROLES = ["visitor", "member", "admin", "owner"] as const;

/** Every path the owner's rows stand for. */
const ownerPaths = () => {
  const rows = ROUTE_CLASSES.filter(([, kind]) => kind === "owner");
  const strings = rows.flatMap(([pattern]) =>
    typeof pattern === "string" ? [pattern, pattern.replace(/\/$/, "/x")] : [],
  );
  return { rows, paths: [...new Set([...strings, ...SAMPLES])] };
};

test("every pattern row of the owner's routes has a sample path, and the sample is the owner's", () => {
  const { rows, paths } = ownerPaths();
  const unsampled = rows
    .flatMap(([pattern]) => (typeof pattern === "string" ? [] : [pattern]))
    // (A row an exact path shadows, such as /api/access/tunnel, still counts when a sample matches it.)
    .filter((pattern) => !paths.some((path) => (pattern instanceof RegExp ? pattern : pattern.pattern).test(path)))
    .map(routeKey);
  assert.deepEqual(unsampled, [], "Add a path for each of these to SAMPLES in gate-owner-routes.test.mts");
  for (const path of paths) assert.equal(matchRequest(path).kind, "owner", path);
  for (const [pattern] of REQUEST_REFINEMENTS)
    assert.ok(
      paths.some((path) => pattern.test(path)),
      `a path for the refinement ${pattern}`,
    );
});

test("a person, whatever their role, is refused every route of the owner's, with every method", async () => {
  const { paths } = ownerPaths();
  assert.ok(paths.length > 100, `${paths.length} paths`);
  for (const role of ROLES) {
    const who = gateFor(person(membership(ORG_A, role)));
    for (const path of paths)
      for (const method of METHODS) {
        const verdict = await who.ask(method, path, { "x-kinbot-organization": ORG_A });
        assert.ok(!verdict.allow && verdict.status === 404, `${role} ${method} ${path}`);
      }
  }
});

test("a person with an admin role in an organization is refused every owner route (the brief's own words)", async () => {
  const admin = gateFor(person(membership(ORG_A, "admin")));
  for (const path of ownerPaths().paths) assert.equal((await admin.ask("GET", path)).allow, false, path);
});

test("nobody signed in, and a bot's bearer, are refused the owner's routes with 401 (the account's own sign-in excepted)", async () => {
  const { paths } = ownerPaths();
  for (const principal of [anonymous, bot]) {
    const who = gateFor(principal);
    for (const path of paths)
      for (const method of ["GET", "POST"]) {
        const verdict = await who.ask(method, path);
        if (principal.kind === "anonymous" && SELF_AUTHENTICATED.test(path)) assert.ok(verdict.allow, path);
        else assert.ok(!verdict.allow && verdict.status === 401, `${principal.kind} ${method} ${path}`);
      }
  }
});

test("an account's own session is anyone's signed in, for themselves; a bot's bearer never reaches it", async () => {
  const self = ROUTE_CLASSES.filter(([, kind]) => kind === "self").map(([pattern]) =>
    typeof pattern === "string" ? pattern : `/api/account/devices/${UUID}`,
  );
  assert.deepEqual(
    self.toSorted(),
    [
      "/api/account",
      "/api/account/me",
      "/api/account/password",
      "/api/account/sign-out",
      "/api/account/sign-out-others",
      "/api/account/two-steps",
      "/api/account/two-steps/codes",
      "/api/account/two-steps/confirm",
      "/api/account/usage",
      `/api/account/devices/${UUID}`,
    ].toSorted(),
  );
  for (const principal of [person(membership(ORG_A, "visitor")), person(), serverOwner, anonymous])
    for (const path of self)
      for (const method of METHODS) {
        const verdict = await gateFor(principal).ask(method, path);
        assert.ok(verdict.allow, `${principal.kind} ${method} ${path}`);
      }
  for (const path of self) {
    const verdict = await gateFor(bot).ask("GET", path);
    assert.ok(!verdict.allow && verdict.status === 401, path);
  }
  // The access keys are for the owner's own programs: still the owner's.
  for (const path of ["/api/account/keys", `/api/account/keys/${ID}`, "/api/account/whatever"]) {
    assert.equal(matchRequest(path).kind, "owner", path);
    assert.equal((await gateFor(person(membership(ORG_A, "owner"))).ask("GET", path)).allow, false, path);
  }
});

test("the server's owner keeps every owner route", async () => {
  const who = gateFor(serverOwner);
  for (const path of ownerPaths().paths) assert.ok((await who.ask("GET", path)).allow, path);
});

test("every `org` route has an action, and the actions are the table's", () => {
  const orgRows = ROUTE_CLASSES.filter(([, kind]) => kind === "org").map(([pattern]) => pattern);
  assert.deepEqual(
    orgRows.filter((pattern) => !ORG_ROUTES.some(([row]) => row === pattern)).map(routeKey),
    [],
    "An org route needs an action in ORG_ROUTES (server/route-classes.mts)",
  );
  assert.equal(new Set(ORG_ROUTES.map(([pattern]) => pattern)).size, ORG_ROUTES.length);
  assert.equal(orgRows.length, ORG_ROUTES.length);
  for (const [pattern, route] of ORG_ROUTES)
    for (const write of [false, true]) {
      const rule = ruleOf(route, { write, pathname: "/api/rooms/r1/messages" });
      assert.ok(rule.action in ACTION_ROLE, `${routeKey(pattern)} ${write ? "writes" : "reads"}: ${rule.action}`);
      assert.ok(rule.about.of, routeKey(pattern));
    }
});

const rule = (method: string, pathname: string) =>
  orgRuleFor(matchRequest(pathname), { write: method !== "GET", pathname });

test("a rule never asks less than the proposal's role table", () => {
  assert.equal(ACTION_ROLE[rule("GET", "/api/rooms/r1").action], "visitor");
  assert.equal(ACTION_ROLE[rule("POST", "/api/rooms/r1/messages").action], "member");
  assert.equal(ACTION_ROLE[rule("PATCH", "/api/rooms/r1").action], "admin");
  assert.equal(ACTION_ROLE[rule("DELETE", "/api/rooms/r1").action], "admin");
  assert.equal(ACTION_ROLE[rule("GET", "/api/bots/alpha").action], "admin");
  assert.equal(ACTION_ROLE[rule("GET", "/api/vault/x").action], "admin");
  assert.equal(ACTION_ROLE[rule("GET", "/api/bots/alpha/avatar.png").action], "visitor");
  assert.equal(rule("POST", "/api/bots/alpha/avatar.png").about.of, "unscoped"); // reading an avatar is not changing it
  // No route a visitor or a member could use manages anything.
  for (const [, route] of ORG_ROUTES)
    for (const write of [false, true]) {
      const { action } = ruleOf(route, { write, pathname: "/api/rooms/r1" });
      if (["bot.manage", "vault.manage", "executor.manage", "connectors.manage", "room.manage"].includes(action))
        assert.equal(ACTION_ROLE[action], "admin", action);
    }
});
