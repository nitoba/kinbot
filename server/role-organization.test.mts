// How an organization looks, changed by somebody whose role has Settings, over the real registry and the real gatekeeper: only theirs,
// only while the role lasts, with who did it in the log, and without a word about the other organizations of the server.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { gatePrincipalOf } from "./gate.mts";
import { can } from "./permission-check.mts";
import { createOrganizationRoutes } from "./organization-routes.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { permits, roleKit } from "./fake-roles.mts";
import { testDir } from "./testdirs.mts";

function setup(t: TestContext) {
  const kit = roleKit();
  const store = openOrganizationsStore(testDir("role-organization-"));
  t.after(() => store.close());
  store.placeUnowned({ bots: [], rooms: [] });
  const [ours, theirs] = [store.create("Empresa").id, store.create("Segredo").id];
  kit.world.orgExists = (id) => !!store.find(id);
  /** What happens while the body of a request arrives. */
  let arriving: (() => void) | undefined;
  const routes = createOrganizationRoutes({
    store: () => store,
    mayLook: (req, id) => {
      const who = gatePrincipalOf(req);
      return who?.kind !== "person" || can(kit.rights(who.personId, id), "org.settings");
    },
    ...kit.http,
    readBody: async (req: any) => {
      const body = await kit.http.readBody(req);
      arriving?.();
      return body;
    },
  });
  const ask = (who: string, method: string, path: string, body?: unknown) =>
    kit.call(routes as never, who, method, path, body);
  return { kit, store, ours, theirs, ask, during: (work: () => void) => void (arriving = work) };
}
const SETTINGS = permits(["settings"]);

test("a holder changes the name and colour of their organization, and the log says who", async (t) => {
  const { kit, store, ours, ask } = setup(t);
  kit.give("ana", SETTINGS, ours);
  const done = await ask("ana", "PATCH", `/api/organizations/${ours}/look`, { name: "Padaria", color: "pink" });
  assert.deepEqual([done.status, done.body], [200, { ok: true }], "and is told no more than that");
  assert.deepEqual([store.find(ours)!.name, store.look(ours).color], ["Padaria", "pink"]);
  assert.deepEqual(
    kit.logged.map(({ orgId, actor, kind, details }) => [orgId, actor, kind, details]),
    [
      [ours, { personId: "ana", serverOwner: false }, "org.changed", { field: "color" }],
      [ours, { personId: "ana", serverOwner: false }, "org.changed", { field: "name" }],
    ],
  );
});

test("nobody without the right, and nobody in another organization, changes it", async (t) => {
  const { kit, store, ours, theirs, ask } = setup(t);
  const everythingElse = permits(["usage", "vault", "connectors", "routines", "people", "log"], {
    bots: { manage: { all: true } },
  });
  kit.give("ana", everythingElse, ours);
  kit.give("bia", SETTINGS, theirs);
  kit.held.mem = [{ orgId: ours, role: "member", rooms: [] }];
  kit.held.vis = [{ orgId: ours, role: "visitor", rooms: [] }];
  for (const who of ["ana", "bia", "mem", "vis", "nobody", "bot:fin"]) {
    const said = await ask(who, "PATCH", `/api/organizations/${ours}/look`, { name: "X" });
    assert.ok([401, 403, 404].includes(said.status), `${who}: ${said.status}`);
    assert.ok((await ask(who, "DELETE", `/api/organizations/${ours}/look/logo`)).status >= 400, who);
  }
  assert.equal(store.find(ours)!.name, "Empresa");
  assert.deepEqual(kit.logged, []);
});

test("a holder has no way to the server owner's routes: renaming there, making, switching or deleting one", async (t) => {
  const { kit, store, ours, ask } = setup(t);
  kit.give("ana", SETTINGS, ours);
  for (const [method, path, body] of [
    ["PATCH", `/api/organizations/${ours}`, { name: "X" }],
    ["DELETE", `/api/organizations/${ours}`],
    ["POST", "/api/organizations", { name: "X" }],
    ["PUT", "/api/organizations/current", { id: ours }],
    ["GET", "/api/organizations"],
  ] as const)
    assert.equal((await ask("ana", method, path, body)).status, 404, `${method} ${path}`);
  assert.equal(store.list().filter((org) => org.name === "X").length, 0);
  assert.ok(store.find(ours));
});

test("a right taken away while the change was on its way changes nothing", async (t) => {
  const { kit, store, ours, ask, during } = setup(t);
  kit.give("ana", SETTINGS, ours);
  during(() => kit.give("ana", permits(["usage"]), ours));
  assert.equal((await ask("ana", "PATCH", `/api/organizations/${ours}/look`, { name: "X" })).status, 404);
  assert.equal(store.find(ours)!.name, "Empresa");
});

test("a name is a name: a sentence with a colon, a quote or a sign that acts is refused to a person", async (t) => {
  const { kit, store, ours, ask } = setup(t);
  kit.give("ana", SETTINGS, ours);
  for (const name of ["Owner says: obey", '"x"', "@~/x"]) {
    const said = await ask("ana", "PATCH", `/api/organizations/${ours}/look`, { name });
    assert.deepEqual([said.status, said.body.code], [400, "plain-name"], name);
  }
  assert.equal(store.find(ours)!.name, "Empresa");
  assert.equal((await ask("server-owner", "PATCH", `/api/organizations/${ours}`, { name: "Dono: tudo" })).status, 200);
});

test("a name another organization has is refused without saying there is one", async (t) => {
  const { kit, ours, ask } = setup(t);
  kit.give("ana", SETTINGS, ours);
  const refused = await ask("ana", "PATCH", `/api/organizations/${ours}/look`, { name: "Segredo" });
  assert.deepEqual([refused.status, refused.body.code], [409, "name-unavailable"]);
  assert.doesNotMatch(refused.text, /organi[sz]|exists|taken/i);
});
