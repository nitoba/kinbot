// The bots a role manages: which it is told of, what it may change of them and what stays the server owner's, through the real gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, permits, roleKit } from "./fake-roles.mts";
import { createRoleBots } from "./role-bots.mts";

function setup() {
  const kit = roleKit();
  const routes = createRoleBots({
    reach: kit.reach,
    facts: async (slug) => ({
      label: `Does ${slug}`,
      accessLevel: slug === "fin" ? "ask-first" : null,
      ownersLevel: null,
      primary: slug === "ops",
    }),
    defaultLevel: async () => "auto-review",
    mask: (value) => value,
    ...kit.http,
  });
  const list = (who: string, org = ORG_A, method = "GET") =>
    kit.call(routes, who, method, `/api/organizations/${org}/bots`);
  return { kit, routes, list };
}

test("only who manages bots has the list; the rest is a number, never a name, and no place on this machine is told", async () => {
  const { kit, list } = setup();
  kit.give("ana", permits([], { rooms: { read: { only: ["r-fin"] } }, bots: { manage: { only: ["fin"] } } }));
  kit.give("bia", permits(["routines", "vault", "connectors", "settings"], { bots: { private: { all: true } } }));
  for (const who of ["bia", "mem", "vis", "carl", "server-owner"]) assert.equal((await list(who)).status, 404, who);
  assert.equal((await list("nobody")).status, 401);
  const answer = await list("ana");
  assert.deepEqual(answer.body, {
    bots: [
      {
        slug: "fin",
        name: "Fin",
        color: "teal",
        shape: null,
        material: null,
        avatarImage: null,
        label: "Does fin",
        accessLevel: "ask-first",
        ownersLevel: "auto-review",
        primary: false,
        mayDelete: false,
        rooms: ["Financeiro"],
      },
    ],
    defaultLevel: "auto-review",
    hidden: 2,
  });
  assert.equal((await list("ana", ORG_A, "POST")).status, 405);
  assert.equal((await list("ana", ORG_B)).status, 404, "another organization's");
  assert.equal((await list("carl", ORG_B)).body.bots.length, 1);
});

test("a room the role doesn't read isn't named, and deleting is said only where the role deletes, never the Main Bot", async () => {
  const { kit, list } = setup();
  kit.give("ana", permits([], { bots: { manage: { all: true }, delete: { only: ["fin", "ops"] } } }));
  const { body, text } = await list("ana");
  assert.deepEqual(
    body.bots.map((bot: any) => [bot.slug, bot.mayDelete, bot.rooms]),
    [
      ["fin", true, []],
      ["ops", false, []],
      ["far", false, []],
    ],
  );
  assert.doesNotMatch(text, /Financeiro|main-|p-fin/);
});

test("managing is not deleting: the gate holds each to its own bots", async () => {
  const { kit } = setup();
  const reached: string[] = [];
  const bots = {
    async handle(req: any, res: any) {
      reached.push(`${req.method} ${req.url}`);
      res.writeHead(200);
      res.end("{}");
      return true;
    },
  };
  kit.give("ana", permits([], { bots: { manage: { only: ["fin", "ops"] }, delete: { only: ["fin"] } } }));
  const go = async (method: string, path: string) =>
    (await kit.call(bots, "ana", method, path, method === "GET" ? undefined : {})).status;
  assert.equal(await go("DELETE", "/api/bots/fin"), 200);
  assert.equal(await go("DELETE", "/api/bots/ops"), 404);
  assert.equal(await go("PUT", "/api/bots/ops/access"), 200);
  assert.equal(await go("PUT", "/api/bots/far/access"), 404);
  assert.equal(await go("PUT", "/api/bots/bee/tool-access"), 404);
  for (const [method, path] of [
    ["GET", "/api/bots"],
    ["POST", "/api/bots"],
    ["POST", "/api/tool-access/reset"],
    ["POST", "/api/bots/fin/release"],
    ["GET", "/api/instructions?slug=fin"],
    ["GET", "/api/approval-rules"],
    ["PUT", "/api/main-bot"],
  ] as const)
    assert.equal(await go(method, path), 404, `${method} ${path} is the owner's`);
  assert.equal(reached.length, 2);
});
