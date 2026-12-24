// The Vault of somebody whose role has it, over the real Vault, its bots' lists and the real gatekeeper: which logins they are told of,
// whose password they may see, and how an old password never goes to a new place.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { ORG_A, ORG_B, permits, roleKit } from "./fake-roles.mts";
import { createRoleVault } from "./role-vault.mts";
import { createVaultRoutes } from "./routes/vault.mts";
import { testDir } from "./testdirs.mts";
import { createVault, decrypt, loadOrCreateKey } from "./vault.mts";
import { createVaultAccess } from "./vault-access.mts";

const OLD = "the owner typed this";
const HERS = "ana typed this";

async function setup() {
  const kit = roleKit();
  const dir = testDir("role-vault-");
  const vault = createVault({ file: path.join(dir, "vault.enc"), keyFile: path.join(dir, "key") });
  const access = createVaultAccess({
    file: path.join(dir, "access.json"),
    existingBots: async () => [],
    everyItem: async () => (await vault.list()).map((one) => one.id),
  });
  await access.seed();
  const itemOrg = new Map<string, string>();
  kit.world.vaultItemOrg = (id: string) => itemOrg.get(id) ?? null;
  const granted: [string, number | "all"][] = [];
  const role = createRoleVault({
    reach: kit.reach,
    items: () => vault.list(),
    typedBy: (id) => vault.typedBy(id),
    madeBy: (id) => vault.madeBy(id),
    holdsOthers: async (id, personId) => {
      const kept = (await vault.earlier()).get(id);
      return kept !== undefined && kept.whose !== personId;
    },
    itemOrg: (id) => itemOrg.get(id) ?? null,
    grant: (slug) => access.itemsFor(slug),
    setGrant: async (slug, id, on) => void (await (on ? access.add(slug, id) : access.take(slug, [id]))),
    granted: (_req, slug, grant) => void granted.push([slug, grant === "all" ? "all" : grant.length]),
    ...kit.http,
  });
  const noted: string[] = [];
  const routes = createVaultRoutes({
    vault,
    organizations: {
      ownerScope: (org) => org ?? ORG_A,
      inScope: (org) => (id) => itemOrg.get(id) === org,
      placeOwned: (org, id) => void itemOrg.set(id, org!),
      forget: () => {},
    },
    note: (kind) => void noted.push(kind),
    people: (req) => role.forRequest(req),
    nameOf: (id) => `Name of ${id}`,
    ownersAlone: () => role.ownersAlone(),
    ...kit.http,
  });
  /** The Vault's own routes, with a refusal answered as the gateway does. */
  const own = {
    async handle(req: any, res: any, url: URL) {
      try {
        return await routes.handle(req, res, url);
      } catch (error) {
        const { status = 500, code, message } = error as { status?: number; code?: string; message: string };
        kit.http.send(res, status, { error: message, code });
        return true;
      }
    },
  };
  const make = async (title: string, org: string, bots: string[], extra: object = {}) => {
    const item = await vault.create({
      type: "login",
      title,
      website: `https://${title}.test`,
      username: "u",
      password: OLD,
      ...extra,
    });
    itemOrg.set(item.id, org);
    for (const slug of bots) await access.add(slug, item.id);
    return item.id;
  };
  const call = (who: string, method: string, at: string, body?: unknown) =>
    kit.call(at.startsWith("/api/vault") ? own : role, who, method, at, body);
  const V = `/api/organizations/${ORG_A}/vault`;
  const ids = {
    bank: await make("bank", ORG_A, ["fin"]),
    far: await make("far-secret", ORG_A, ["far"]),
    nobody: await make("unused", ORG_A, []),
    bee: await make("bee-secret", ORG_B, ["bee"]),
  };
  const contact = await vault.create({ type: "contact", name: "Bruno", street: "Rua Secreta" });
  itemOrg.set(contact.id, ORG_A);
  return { kit, vault, access, call, V, ids, contact: contact.id, granted, noted, role };
}
const VAULT = permits(["vault"], { rooms: { read: { only: ["r-fin"] } } });

test("only who has the Vault gets in, and is told of the logins the bots in reach use; the rest is a number", async () => {
  const { kit, call, V, ids, contact } = await setup();
  kit.give("ana", VAULT);
  kit.give("bia", permits(["connectors", "routines", "settings"], { bots: { manage: { all: true } } }));
  for (const who of ["bia", "mem", "vis", "carl", "server-owner"])
    assert.equal((await call(who, "GET", V)).status, 404, who);
  assert.equal((await call("nobody", "GET", V)).status, 401);
  const { body, text } = await call("ana", "GET", V);
  assert.deepEqual(
    body.items.map((one: any) => [one.title, one.mine, one.bots, one.others]),
    [["bank", false, ["fin"], false]],
  );
  assert.equal(body.hidden, 3);
  for (const word of ["far-secret", "unused", "bee-secret", "Rua Secreta", OLD, "typed"])
    assert.ok(!text.replace(/"mine"/g, "").includes(word), word);
  assert.deepEqual(
    (await call("ana", "GET", `/api/vault?org=${ORG_A}`)).body.items.map((one: any) => one.id),
    [ids.bank],
  );
  // An item by its id: the same as one that isn't there, for every method.
  for (const id of [ids.far, ids.nobody, ids.bee, contact, "nope"])
    for (const [method, body_] of [["GET"], ["PUT", { title: "x" }], ["DELETE"]] as const)
      assert.equal((await call("ana", method, `/api/vault/${id}`, body_)).status, 404, `${method} ${id}`);
  assert.deepEqual(
    (await call("adm", "GET", V)).body.items.length,
    3,
    "a ready-made admin has every login, and no contact",
  );
});

test("a password is shown only to who typed it: not to a holder, nor to an admin", async () => {
  const { kit, vault, call, ids } = await setup();
  kit.give("ana", VAULT);
  kit.give("bia", VAULT);
  for (const who of ["ana", "adm", "own"]) {
    const answer = await call(who, "GET", `/api/vault/${ids.bank}?reveal=1`);
    assert.deepEqual([answer.status, answer.body.code], [403, "not-typed"], who);
    assert.doesNotMatch(answer.text, new RegExp(OLD));
  }
  assert.equal((await call("ana", "PUT", `/api/vault/${ids.bank}`, { password: HERS })).status, 200);
  assert.equal((await call("ana", "GET", `/api/vault/${ids.bank}?reveal=1`)).body.password, HERS);
  assert.equal((await call("bia", "GET", `/api/vault/${ids.bank}?reveal=1`)).status, 403);
  assert.equal((await call("server-owner", "GET", `/api/vault/${ids.bank}?reveal=1`)).body.password, HERS);
  // Whoever changes it next takes it from her, however it is changed.
  await vault.saveLogin({ website: "https://bank.test", username: "u", password: "a bot saved it again" });
  assert.equal((await call("ana", "GET", `/api/vault/${ids.bank}?reveal=1`)).status, 403);
});

test("a password somebody else typed never follows a new site, nor becomes readable, without a new one", async () => {
  const { kit, vault, call, ids } = await setup();
  kit.give("ana", VAULT);
  const put = (body: object, who = "ana") => call(who, "PUT", `/api/vault/${ids.bank}`, body);
  for (const patch of [
    { website: "https://evil.test" },
    { websites: ["https://bank.test", "https://evil.test"] },
    { websites: ["http://bank.test"] },
    { website: "evil.test", title: "bank" },
  ]) {
    assert.equal((await put(patch)).body.code, "site-needs-password", JSON.stringify(patch));
    assert.equal((await put(patch, "adm")).body.code, "site-needs-password");
  }
  assert.equal((await put({ botCanRead: true })).body.code, "read-needs-password");
  assert.equal((await put({ password: "" })).body.code, "empty-password");
  assert.equal((await put({ title: "Banco", hints: "conta 1", websites: ["https://bank.test"] })).status, 200);
  const kept = (await vault.get(ids.bank, { reveal: true }))!;
  assert.deepEqual([kept.title, kept.password, kept.website], ["Banco", OLD, "https://bank.test"]);
  assert.equal((await put({ website: "https://new.test", password: HERS })).status, 200);
  assert.equal((await put({ website: "https://newer.test" })).status, 200, "hers now");
});

test("the password changing between the look and the change stops a change that counted on it", async () => {
  const { vault, ids } = await setup();
  await vault.update(ids.bank, { password: HERS }, { by: "ana" });
  await vault.update(ids.bank, { password: "the owner again" });
  await assert.rejects(
    vault.update(ids.bank, { website: "https://evil.test" }, { by: "ana", onlyTypedBy: "ana" }),
    /Somebody changed this login/,
  );
});

test("a login typed is theirs to give to a bot in reach and to delete; one of somebody else's is only taken away", async () => {
  const { kit, vault, access, call, V, ids, granted } = await setup();
  kit.give("ana", VAULT);
  const made = await call("ana", "POST", `/api/vault?org=${ORG_A}`, {
    type: "login",
    title: "nova",
    website: "https://nova.test",
    password: HERS,
    typed: { by: "bia", of: "x" },
  });
  assert.equal(made.status, 200, made.text);
  assert.equal(made.body.typed, undefined);
  const { id } = made.body;
  assert.deepEqual(
    (await call("ana", "GET", V)).body.items.map((one: any) => [one.title, one.mine, one.mayDelete]),
    [
      ["bank", false, false],
      ["nova", true, true],
    ],
  );
  const give = (item: string, bots: unknown) => call("ana", "PUT", `${V}/${item}/bots`, { bots });
  assert.equal((await give(id, ["fin"])).status, 200);
  assert.ok((await access.itemsFor("fin")).includes(id));
  for (const bots of [["far"], ["fin", "bee"], ["nope"]])
    assert.equal((await give(id, bots)).status, 404, String(bots));
  assert.equal((await give(id, "all")).status, 400);
  assert.equal((await give(ids.far, ["fin"])).status, 404);
  kit.give("ana", permits(["vault"], { rooms: { read: { only: ["r-fin", "r-ops"] } } }));
  assert.equal((await give(ids.bank, ["fin", "ops"])).body.code, "give-not-yours");
  assert.equal((await give(ids.bank, [])).status, 200);
  assert.ok(!(await access.itemsFor("fin")).includes(ids.bank));
  assert.deepEqual(granted, [
    ["fin", 2],
    ["fin", 1],
  ]);
  assert.equal(
    (await call("ana", "DELETE", `/api/vault/${ids.bank}`)).status,
    404,
    "out of reach once no bot of hers uses it",
  );
  await access.add("fin", ids.bank);
  assert.equal((await call("ana", "DELETE", `/api/vault/${ids.bank}`)).body.code, "delete-not-yours");
  assert.equal((await call("ana", "DELETE", `/api/vault/${id}`)).status, 200);
  assert.equal(await vault.get(id), null);
  assert.equal((await call("adm", "DELETE", `/api/vault/${ids.bank}`)).body.code, "delete-not-yours", "nor an admin");
});

test("exporting, importing and contacts are the server owner's; a right taken on the way stops the change", async () => {
  const { kit, vault, call, V, ids, noted } = await setup();
  kit.give("ana", VAULT);
  for (const who of ["ana", "adm", "own"]) {
    const exported = await call(who, "GET", `/api/vault/export.csv?org=${ORG_A}`).catch((error) => error);
    assert.equal(exported.status, 403, who);
    assert.equal((await call(who, "POST", `/api/vault/import?org=${ORG_A}`, { items: [] })).status, 403);
    assert.equal((await call(who, "POST", `/api/vault?org=${ORG_A}`, { type: "contact", name: "x" })).status, 403);
  }
  assert.deepEqual(noted, []);
  // The gate let it in; then the role changed, before the change was made.
  const items = kit.bots.slice();
  Object.defineProperty(kit.bots, "filter", {
    configurable: true,
    value: (...args: [any]) => {
      kit.give("ana", permits(["usage"]));
      return items.filter(...args);
    },
  });
  assert.equal((await call("ana", "PUT", `/api/vault/${ids.bank}`, { password: HERS })).status, 404);
  assert.equal((await vault.get(ids.bank, { reveal: true }))!.password, OLD);
  assert.equal((await call("ana", "GET", V)).status, 404);
});

test("what somebody writes over the owner's login is kept for the owner, whatever is changed after, and never told to others", async () => {
  const { kit, vault, call, V, ids } = await setup();
  for (const who of ["ana", "bia"]) kit.give(who, VAULT);
  const at = `/api/vault/${ids.bank}`;
  const before = await vault.get(ids.bank, { reveal: true });
  assert.equal(
    (await call("ana", "PUT", at, { password: HERS, username: "ana", website: "https://ana.test" })).status,
    200,
  );
  assert.equal((await call("ana", "DELETE", at)).body.code, "delete-not-yours", "hers to use, not to destroy");
  for (const password of ["two", "three", "four"]) await call("bia", "PUT", at, { password });
  await vault.saveLogin({ website: "https://ana.test", username: "ana", password: "five" }, { by: "bia" });
  assert.ok((await vault.secretValues()).includes(OLD), "masked wherever it shows");
  for (const said of [
    await call("ana", "GET", V),
    await call("bia", "GET", at),
    await call("adm", "GET", V),
    { text: JSON.stringify(await vault.list()) },
    { text: JSON.stringify(await vault.get(ids.bank, { reveal: true })) },
  ])
    assert.doesNotMatch(said.text, /earlier|sealed|"made"|"last"|the owner typed/);
  for (const who of ["ana", "adm"])
    assert.ok([403, 404].includes((await call(who, "POST", `${at}/earlier`, { back: true })).status), who);
  const { items } = (await call("server-owner", "GET", `/api/vault?org=${ORG_A}`)).body;
  assert.equal(items.find((one: any) => one.id === ids.bank).earlier.by, "Name of ana");
  assert.equal((await call("server-owner", "POST", `${at}/earlier`, { back: true })).status, 200);
  const { updatedAt: _a, ...now } = (await vault.get(ids.bank, { reveal: true }))!;
  const { updatedAt: _b, ...was } = before!;
  assert.deepEqual(now, was);
  assert.equal((await call("ana", "GET", `${at}?reveal=1`)).status, 403);
  assert.equal((await call("server-owner", "POST", `${at}/earlier`, { back: true })).status, 404, "settled");
});

test("a Kinbot from before these fields, which hands on what it doesn't know, finds no password in them", async () => {
  const { vault, ids } = await setup();
  await vault.update(ids.bank, { password: HERS }, { by: "ana" });
  const { items } = decrypt(await loadOrCreateKey(vault.keyFile), JSON.parse(await readFile(vault.file, "utf8")));
  const [{ password, typed, ...rest }] = items as any[];
  assert.equal(password, HERS);
  assert.ok(rest.earlier && !JSON.stringify(rest).includes(OLD));
  assert.notEqual(
    typed.of,
    createHash("sha256").update(`${ids.bank}\n${HERS}`).digest("base64"),
    "a guess can't be tried on it",
  );
});

test("a login she made and the owner typed again is the owner's to lose; the owner's own new password settles the earlier one", async () => {
  const { kit, vault, call } = await setup();
  kit.give("ana", VAULT);
  const made = await call("ana", "POST", `/api/vault?org=${ORG_A}`, { type: "login", title: "nova", password: HERS });
  const at = `/api/vault/${made.body.id}`;
  assert.equal((await vault.earlier()).size, 0);
  await call("ana", "PUT", at, { password: "hers again" });
  assert.equal((await vault.earlier()).size, 0, "her own words over her own");
  await call("server-owner", "PUT", at, { password: OLD });
  assert.equal((await call("ana", "DELETE", at)).status, 404, "no bot of hers uses it, and she didn't type it");
  await vault.update(made.body.id, { password: HERS }, { by: "ana" });
  assert.equal((await vault.earlier()).size, 1);
  await call("server-owner", "PUT", at, { title: "Nova" });
  assert.equal((await vault.earlier()).size, 1, "another name isn't an answer");
  await call("server-owner", "PUT", at, { password: "settled" });
  assert.equal((await vault.earlier()).size, 0);
});

test("a new password from a bot of the owner's, or an import, is what there is to bring back from then on", async () => {
  const { vault, ids } = await setup();
  const put = (password: string) => vault.update(ids.bank, { password }, { by: "ana" });
  const back = async () => {
    await vault.settleEarlier(ids.bank, true);
    return (await vault.get(ids.bank, { reveal: true }))!.password;
  };
  const same = { website: "https://bank.test", username: "u" };
  await put(HERS);
  await vault.saveLogin({ ...same, password: "a bot of the owner's" });
  assert.equal((await vault.earlier()).size, 0);
  await put("four");
  assert.equal(await back(), "a bot of the owner's");
  await put(HERS);
  await vault.importItems([{ type: "login", ...same, password: "imported" }]);
  assert.equal((await vault.earlier()).size, 0);
  await put("four");
  assert.equal(await back(), "imported");
});

test("a login she made isn't deleted with a version of the owner's kept in it", async () => {
  const { kit, access, call, V } = await setup();
  kit.give("ana", VAULT);
  const made = await call("ana", "POST", `/api/vault?org=${ORG_A}`, { type: "login", title: "nova", password: HERS });
  const at = `/api/vault/${made.body.id}`;
  await access.add("fin", made.body.id);
  await call("server-owner", "PUT", at, { password: OLD });
  await call("ana", "PUT", at, { password: "hers again" });
  const mayDelete = async () =>
    (await call("ana", "GET", V)).body.items.find((one: any) => one.title === "nova").mayDelete;
  assert.equal(await mayDelete(), false);
  assert.equal((await call("ana", "DELETE", at)).body.code, "delete-not-yours");
  assert.equal((await call("server-owner", "POST", `${at}/earlier`, { back: false })).status, 200);
  assert.equal(await mayDelete(), true, "once the owner let it go");
  assert.equal((await call("ana", "DELETE", at)).status, 200);
});

test("an import with the password there already is keeps the owner's version", async () => {
  const { vault, ids } = await setup();
  await vault.update(ids.bank, { password: HERS }, { by: "ana" });
  await vault.importItems([
    { type: "login", website: "https://bank.test", username: "u", password: HERS, hints: "conta 2" },
  ]);
  assert.equal((await vault.get(ids.bank))!.hints, "conta 2");
  await vault.settleEarlier(ids.bank, true);
  assert.equal((await vault.get(ids.bank, { reveal: true }))!.password, OLD);
});

test("who made a login deletes it when the version kept in it is their own", async () => {
  const { kit, access, call } = await setup();
  for (const who of ["ana", "bia"]) kit.give(who, VAULT);
  const made = await call("ana", "POST", `/api/vault?org=${ORG_A}`, { type: "login", title: "nova", password: HERS });
  const at = `/api/vault/${made.body.id}`;
  await access.add("fin", made.body.id);
  assert.equal((await call("bia", "PUT", at, { password: "bia's" })).status, 200);
  assert.equal((await call("ana", "PUT", at, { password: HERS })).status, 200);
  assert.equal((await call("ana", "DELETE", at)).status, 200);
});

test("the owner's list of a bot that uses all but one says the new ones are in, and saving it keeps them in", async () => {
  const { vault, access, ids } = await setup();
  const itemIds = async () => (await vault.list()).map((one) => one.id);
  await access.set("fin", "all");
  assert.equal(await access.takesLater("fin"), false);
  await access.take("fin", [ids.bank]);
  assert.equal(await access.takesLater("fin"), true);
  const shown = await itemIds();
  await access.set(
    "fin",
    shown.filter((id) => ![ids.bank, ids.far].includes(id)),
    { shown, itemIds, later: true },
  );
  const later = await vault.create({ type: "login", title: "later" });
  const has = await access.itemsFor("fin");
  assert.ok(has.includes(later.id) && !has.includes(ids.bank) && !has.includes(ids.far));
  await access.set("fin", [ids.bank], { shown: [...shown, later.id], itemIds });
  assert.deepEqual([await access.itemsFor("fin"), await access.takesLater("fin")], [[ids.bank], false]);
});

test("a login taken from a bot that uses them all is the only one it goes without, the ones saved later included", async () => {
  const { kit, vault, access, call, V, ids } = await setup();
  kit.give("ana", VAULT);
  await access.set("fin", "all");
  assert.equal((await call("ana", "PUT", `${V}/${ids.bank}/bots`, { bots: [] })).status, 200);
  const later = await vault.create({ type: "login", title: "later" });
  const has = async () => (await access.itemsFor("fin")) as string[];
  assert.ok((await has()).includes(later.id));
  assert.ok(!(await has()).includes(ids.bank));
  await access.take("fin", [later.id]);
  assert.ok(!(await has()).includes(later.id) && !(await has()).includes(ids.bank) && (await has()).includes(ids.far));
  await access.add("fin", ids.bank);
  assert.ok((await has()).includes(ids.bank) && !(await has()).includes(later.id));
  await access.set("fin", [ids.bank]);
  assert.deepEqual(await has(), [ids.bank], "the owner's list is the list");
});
