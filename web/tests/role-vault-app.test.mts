// Settings › Vault of somebody whose role has the Vault, through the whole app: the owner's page with nothing they may not see or do.
import assert from "node:assert/strict";
import { test } from "node:test";
import { button, changeRole, click, O, open, ORG, page, permits, text, type } from "./role-app.mts";

const face = (slug: string, name: string) => ({
  slug,
  name,
  color: "teal",
  shape: "sphere",
  material: null,
  avatarImage: null,
});
const login = (id: string, extra: object = {}) => ({
  id,
  type: "login",
  title: `Login ${id}`,
  website: `https://${id}.test`,
  websites: [`https://${id}.test`],
  username: "fin",
  hints: "",
  domain: `${id}.test`,
  hasPassword: true,
  botCanRead: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  mine: false,
  mayDelete: false,
  bots: ["fin"],
  others: false,
  ...extra,
});
let items: any[] = [];
const sent: { method: string; path: string; body: any }[] = [];
/** What the gateway answers of the Vault now. */
const view = () => Response.json({ items, bots: [face("fin", "Fin"), face("ops", "Ops")], hidden: 2 });
function serve(extra: (call: { method: string; path: string; body: any }) => Response | undefined = () => undefined) {
  sent.length = 0;
  page.answer = (call) => {
    if (call.method === "GET" && call.path === `${O}/vault`) return view();
    if (call.path === `/api/vault-asks?org=${ORG}`)
      return Response.json({ items: {}, unreadable: false, missing: false });
    if (call.path.startsWith("/api/site-icon")) return new Response(null, { status: 404 });
    if (call.path.includes("/vault")) {
      sent.push(call);
      return extra(call) ?? (call.path.startsWith(O) ? view() : Response.json({ id: call.body?.id ?? "new" }));
    }
    return undefined;
  };
}
const VAULT = permits(["vault"]);
const rowOf = (id: string) => document.querySelector(`[data-item="${id}"]`)!;

test("Settings has Vault only for a role with it", async () => {
  page.permissions = permits(["connectors"]);
  page.answer = ({ path }) =>
    path === `${O}/connectors` ? Response.json({ state: "off", apps: [], bots: [], moreBots: 0 }) : undefined;
  await open("?page=settings&section=vault");
  assert.ok(document.querySelector("[data-testid=not-found]"));
});

test("a password has a way to be seen only when they typed it; no contact, import or export", async () => {
  page.permissions = VAULT;
  items = [login("a"), login("b", { mine: true, mayDelete: true })];
  serve();
  await open("?page=settings&section=vault");
  assert.match(text(), /There are 2 more items your role doesn't reach/);
  assert.equal(rowOf("a").querySelector("[data-reveal]"), null);
  assert.ok(rowOf("b").querySelector("[data-reveal]"));
  for (const absent of ["Export", "Import", "Contact", "contact"]) assert.ok(!text().includes(absent), absent);
  await click(button("Login a"));
  assert.match(text(), /Someone else typed it, so it isn't shown to you/);
  assert.equal(button("Show password"), undefined);
  assert.equal(button("Remove"), undefined);
  assert.deepEqual(sent, [], "and none was asked for");
});

test("a new login goes to the organization in view, then to the bots chosen", async () => {
  page.permissions = VAULT;
  items = [];
  serve((call) => {
    if (call.method === "POST") items = [login("new", { mine: true, mayDelete: true, bots: [] })];
    return undefined;
  });
  await open("?page=settings&section=vault");
  await click(button("Add login"));
  await type(document.querySelector("[role=dialog] input[inputmode=url]"), "https://new.test");
  await type(document.querySelector("[role=dialog] input[type=password]"), "secret-1");
  await click(document.querySelector('[role=dialog] [role=switch][aria-label="Ops uses it"]'));
  await click(button("Save login"));
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    [`POST /api/vault?org=${ORG}`, `PUT ${O}/vault/new/bots`],
  );
  assert.equal(sent[0]!.body.password, "secret-1");
  assert.deepEqual(sent[1]!.body, { bots: ["ops"] });
});

test("somebody else's login is only taken away from a bot; a refusal is said in words", async () => {
  page.permissions = VAULT;
  items = [login("a")];
  serve((call) =>
    call.path === "/api/vault/a"
      ? Response.json({ error: "x", code: "site-needs-password" }, { status: 403 })
      : undefined,
  );
  await open("?page=settings&section=vault");
  await click(rowOf("a").querySelector(".kin-vault-ask-toggle"));
  const panel = document.querySelector("[data-login-bots=a]")!;
  assert.deepEqual(
    [...panel.querySelectorAll("[role=switch]")].map((one) => one.getAttribute("aria-label")),
    ["Fin uses it"],
    "no switch to give it to another",
  );
  await click(panel.querySelector("[role=switch]"));
  assert.deepEqual(sent[0]!.body, { bots: [] });
  await click(button("Login a"));
  await click(button("Edit"));
  assert.match(text(), /To change the site, type a new one too/);
  await type(document.querySelector("[role=dialog] input[inputmode=url]"), "https://other.test");
  await click(button("Save login"));
  assert.match(text(), /To use this login on another site, type its password again/);
});

test("the Vault taken from the role while a password is shown: nothing of it stays", async () => {
  page.permissions = VAULT;
  items = [login("b", { mine: true, mayDelete: true })];
  serve((call) =>
    call.path.endsWith("?reveal=1") ? Response.json({ ...items[0], password: "hers-typed" }) : undefined,
  );
  await open("?page=settings&section=vault");
  await click(rowOf("b").querySelector("[data-reveal]"));
  assert.match(text(), /hers-typed/);
  await changeRole(permits(["usage"]));
  assert.ok(document.querySelector("[data-testid=right-gone]"));
  assert.doesNotMatch(text(), /hers-typed|Login b/);
  assert.equal(page.app.useApp.getState().vault, null);
});
