// The apps a role manages: what it is told of them, whose accounts it can put to use, and what stays the server owner's.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorApp } from "./executor-client.mts";
import { ORG_A, ORG_B, permits, roleKit } from "./fake-roles.mts";
import { accountRefusal, appForPeople, createRoleConnectors } from "./role-connectors.mts";

const account = (id: string, linked: boolean, signIn: "saved" | "reconnect" = "saved") => ({
  id,
  name: `${id}@empresa.test`,
  linked,
  signIn,
});
const gmail: ExecutorApp = {
  id: "gmail",
  slug: "gmail",
  name: "Gmail",
  status: "connected",
  requirements: [
    {
      id: "google",
      scope: "app",
      name: "Google",
      cardinality: "one",
      accounts: [account("financeiro", true), account("owner-private", false)],
    },
  ],
};

function setup() {
  const kit = roleKit();
  const facts = { own: true, apps: [gmail] as ExecutorApp[] | null, away: false, off: new Set<string>() };
  const routes = createRoleConnectors({
    reach: kit.reach,
    own: (org) => org === ORG_A && facts.own,
    apps: async () => {
      if (facts.away) throw new Error("Executor is away at https://executor.internal");
      return facts.apps;
    },
    uses: (slug) => !facts.off.has(slug),
    mask: (value) => value,
    ...kit.http,
  });
  const get = (who: string, org = ORG_A) => kit.call(routes, who, "GET", `/api/organizations/${org}/connectors`);
  return { kit, facts, routes, get };
}
const CONNECTORS = permits(["connectors"], { rooms: { read: { only: ["r-fin"] } } });

test("only who has Connectors sees the apps: the accounts in use, the bots in reach, and a number for the rest", async () => {
  const { kit, facts, get } = setup();
  kit.give("ana", CONNECTORS);
  kit.give("bia", permits(["vault", "routines", "settings"], { bots: { manage: { all: true } } }));
  for (const who of ["bia", "mem", "vis", "carl", "server-owner"]) assert.equal((await get(who)).status, 404, who);
  assert.equal((await get("nobody")).status, 401);
  facts.off.add("ops");
  const { body, text } = await get("ana");
  assert.deepEqual(body.apps, [
    { id: "gmail", name: "Gmail", status: "connected", accounts: ["financeiro@empresa.test"], again: false },
  ]);
  assert.deepEqual([body.bots.map((bot: any) => bot.slug), body.moreBots], [["fin"], 1]);
  assert.doesNotMatch(text, /owner-private|Far/);
});

test("the server owner's own apps are never told, nor why Executor didn't answer", async () => {
  const { kit, facts, get } = setup();
  kit.give("ana", CONNECTORS);
  facts.own = false;
  assert.deepEqual((await get("ana")).body, { state: "shared", apps: [], bots: [], moreBots: 0 });
  facts.own = true;
  facts.apps = null;
  assert.equal((await get("ana")).body.state, "off");
  facts.away = true;
  const silent = await get("ana");
  assert.equal(silent.body.state, "silent");
  assert.doesNotMatch(silent.text, /internal/);
  assert.equal((await get("carl", ORG_B)).body.state, "shared");
});

test("an account not in use isn't told, nor put to use; one in use is taken away or signed in to again", () => {
  assert.doesNotMatch(JSON.stringify(appForPeople(gmail)), /owner-private/);
  const about = { requirement: "google", scope: "app" };
  const refused = (input: object, connecting = false) =>
    accountRefusal(gmail, { ...about, ...input }, connecting)?.status ?? null;
  assert.equal(refused({ account: "owner-private", linked: true }), 404);
  assert.equal(refused({ account: "owner-private" }, true), 404);
  assert.equal(refused({ account: "financeiro", linked: true }), 403);
  assert.equal(refused({ account: "financeiro", linked: false }), null);
  assert.equal(refused({ account: "financeiro" }, true), null);
  assert.equal(refused({}, true), null, "signing in to a new one");
  assert.equal(accountRefusal(gmail, null, false)?.status, 404);
});

test("the bots a new app would limit are named to a person only when they reach them", async () => {
  const { kit, routes } = setup();
  kit.give("ana", CONNECTORS);
  let named: string[] = [];
  const probe = {
    handle: async (req: any, res: any) => {
      named = await routes.named(req, ORG_A, ["Fin", "Far Secret"]);
      res.writeHead(200);
      res.end("{}");
      return true;
    },
  };
  await kit.call(probe, "ana", "GET", `/api/organizations/${ORG_A}/connectors`);
  assert.deepEqual(named, ["Fin"]);
});
