// (#306 stage 1.4) The Vault per organization: the store's rows, what a bot of each organization sees and saves, the owner's
// Settings › Vault, and an install with one organization that doesn't change at all.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { OrganizationError, openOrganizationsStore } from "./organizations-store.mts";
import { createVaultRoutes } from "./routes/vault.mts";
import { createVaultAccess } from "./vault-access.mts";
import { createBotTools, type McpAuth, type ToolResult } from "./vault-mcp.mts";
import { createVaultOrganizations, scopedVaultAccess } from "./vault-organizations.mts";
import { createVault, type VaultInput } from "./vault.mts";
import { later } from "./test-cleanup.mts";

function folder(t: TestContext, prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t: TestContext, { second = true }: { second?: boolean } = {}) {
  const dir = folder(t, "kinbot-vault-orgs-");
  let n = 0;
  let clock = Date.parse("2026-12-14T10:00:00Z");
  const store = openOrganizationsStore(dir, {
    newId: () => `org_${String(++n).padStart(12, "0")}`,
    now: () => new Date((clock += 1000)).toISOString(),
  });
  later(t, () => store.close());
  const personal = store.placeUnowned({ bots: [{ slug: "atlas" }], rooms: [] }).organization;
  const work = second ? store.create("Work") : null;
  if (work) store.placeBot("dev", work.id, { fresh: true });
  const vault = createVault({ file: path.join(dir, "vault.enc"), keyFile: path.join(dir, ".vault-key") });
  const organizations = createVaultOrganizations({
    store: () => store,
    itemIds: async () => (await vault.list()).map((item) => item.id),
  });
  return { dir, store, vault, organizations, personal, work };
}

const login = (site: string, username = "me"): VaultInput => ({
  type: "login",
  website: site,
  username,
  password: `pw-${site}`,
});

test("an item is in the first organization until it is placed; the first keeps no rows", (t) => {
  const { store, personal, work } = setup(t);
  assert.equal(store.vaultItemOrganization("old-item"), personal.id, "everything from before is in the first");
  store.placeVaultItem("new-item", work!.id);
  assert.equal(store.vaultItemOrganization("new-item"), work!.id);
  store.placeVaultItem("new-item", personal.id);
  assert.equal(store.vaultItemOrganization("new-item"), personal.id, "moved back to the first");
  const db = new DatabaseSync(store.file);
  later(t, () => db.close());
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM vault_item_organization").get() as { n: number }).n, 0);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 1, "schema 1");
  assert.throws(() => store.placeVaultItem("x", "org_999999999999"), OrganizationError);
  store.placeVaultItem("gone", work!.id);
  store.forgetVaultItem("gone");
  assert.equal(store.vaultItemOrganization("gone"), personal.id);
});

test("a file from before the table gets it when opened, and keeps everything it had", (t) => {
  const dir = folder(t, "kinbot-vault-orgs-old-");
  const first = openOrganizationsStore(dir);
  const { organization } = first.placeUnowned({ bots: [{ slug: "atlas" }], rooms: [] });
  first.close();
  const db = new DatabaseSync(path.join(dir, "organizations.db"));
  db.exec("DROP TABLE vault_item_organization");
  db.close();
  const again = openOrganizationsStore(dir);
  later(t, () => again.close());
  assert.equal(again.botOrganization("atlas"), organization.id);
  assert.equal(again.vaultItemOrganization("any"), organization.id);
});

test("an organization with Vault items can't be deleted, even when the Vault can't be read", (t) => {
  const { store, work } = setup(t);
  store.placeVaultItem("item-1", work!.id);
  assert.throws(
    () => store.remove(work!.id, { bots: 0, rooms: 0, vaultItems: 1 }),
    /Delete this organization's Vault items first/,
  );
  assert.throws(() => store.remove(work!.id, { bots: 0, rooms: 0 }), /Vault items first/, "its rows count instead");
  store.forgetVaultItem("item-1");
  store.forgetBot("dev");
  store.remove(work!.id, { bots: 0, rooms: 0, vaultItems: 0 });
  assert.equal(store.find(work!.id), null);
});

test("with one organization nothing changes: a bot's list is what it was", async (t) => {
  const { vault, organizations } = setup(t, { second: false });
  const a = await vault.create(login("a.com"));
  assert.equal(await organizations.scopeGrant("atlas", "all"), "all");
  assert.deepEqual(await organizations.scopeGrant("atlas", [a.id, "other"]), [a.id, "other"]);
  organizations.placeForBot("atlas", "whatever"); // nothing to place
  assert.equal(organizations.ownerScope("org_000000000001"), null, "every item is shown");
  assert.equal(organizations.inScope(null)("anything"), true);
});

test("without the organizations' store nothing is checked", async () => {
  const organizations = createVaultOrganizations({ store: () => null, itemIds: async () => ["x"] });
  assert.equal(await organizations.scopeGrant("dev", "all"), "all");
  assert.equal(organizations.ownerScope("org_000000000002"), null);
});

test("a bot sees only its organization's items, whatever its own list says", async (t) => {
  const { store, vault, organizations, work } = setup(t);
  const mine = await vault.create(login("personal.com"));
  const theirs = await vault.create(login("work.com"));
  store.placeVaultItem(theirs.id, work!.id);
  assert.deepEqual(await organizations.scopeGrant("atlas", "all"), [mine.id]);
  assert.deepEqual(await organizations.scopeGrant("dev", "all"), [theirs.id]);
  assert.deepEqual(await organizations.scopeGrant("dev", [mine.id, theirs.id]), [theirs.id], "on top of its list");
  assert.deepEqual(await organizations.scopeGrant("stray", "all"), [], "a bot in no organization sees nothing");
});

const AUTH_DEV: McpAuth = { botSlug: "dev" };
const AUTH_ATLAS: McpAuth = { botSlug: "atlas" };
const text = (result: ToolResult) => result.content.map((part) => part.text).join("\n");

test("bot tools: a bot of one organization can't list, fill or overwrite another's item; what it saves stays in its own", async (t) => {
  const { dir, store, vault, organizations, personal, work } = setup(t);
  const access = createVaultAccess({ file: path.join(dir, "vault-access.json"), existingBots: async () => [] });
  await access.set("atlas", "all");
  await access.set("dev", "all");
  const personalLogin = await vault.create(login("bank.com", "owner"));
  const bots: Record<string, { slug: string; name: string; mainThreadId: string }> = {
    "thread-dev": { slug: "dev", name: "Dev", mainThreadId: "thread-dev" },
    "thread-atlas": { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas" },
  };
  const tools = createBotTools({
    vault,
    access: scopedVaultAccess(access, organizations),
    findBotByThread: async (id) => bots[id] ?? null,
    listTabs: async () => [{ tabId: "t1", url: "https://bank.com/login", title: "Bank" }],
    typeIntoTab: async () => {},
    secretsDir: path.join(dir, "t3-secrets"),
    tokenDir: path.join(dir, "bot-secrets"),
  });
  later(t, async () => {
    await tools.ready;
  });

  const listed = text(await tools.callTool("vault_list", {}, AUTH_DEV));
  assert.ok(!listed.includes(personalLogin.id), "the Personal login isn't listed to a Work bot");
  const fill = await tools.callTool(
    "vault_fill_password",
    { loginId: personalLogin.id, threadId: "thread-dev" },
    AUTH_DEV,
  );
  assert.match(text(fill), /isn't one you may use/, "nor filled");

  const saved = await tools.callTool(
    "vault_save_contact",
    { threadId: "thread-dev", name: "Client", email: "client@work.com" },
    AUTH_DEV,
  );
  const contactId = JSON.parse(text(saved)).contactId as string;
  assert.equal(store.vaultItemOrganization(contactId), work!.id, "saved in the bot's organization");
  assert.ok(text(await tools.callTool("vault_list", {}, AUTH_DEV)).includes(contactId));
  assert.ok(!text(await tools.callTool("vault_list", {}, AUTH_ATLAS)).includes(contactId), "not the Personal bot's");
  assert.equal(store.vaultItemOrganization(personalLogin.id), personal.id);
});

test("a bot in no organization can't save: the item is never kept", async (t) => {
  const { dir, vault, organizations } = setup(t);
  const access = createVaultAccess({ file: path.join(dir, "vault-access.json"), existingBots: async () => [] });
  const scoped = scopedVaultAccess(access, organizations);
  await assert.rejects(
    vault.create(
      { type: "contact", name: "Someone" },
      { place: (ids) => ids.forEach((id) => scoped.place("stray", id)) },
    ),
    /isn't in an organization/,
  );
  assert.deepEqual(await vault.list(), []);
});

type Answer = { status: number; body: any };
/** What the routes sent, in order. */
const pending: Answer[] = [];
async function call(routes: ReturnType<typeof createVaultRoutes>, method: string, url: string): Promise<Answer> {
  const handled = await routes.handle(
    { method } as IncomingMessage,
    {} as ServerResponse,
    new URL(url, "http://kinbot.local"),
  );
  assert.ok(handled);
  return pending.shift()!;
}

test("Settings › Vault shows, makes, imports and exports one organization's items", async (t) => {
  const { store, vault, organizations, personal, work } = setup(t);
  let body: unknown = null;
  const routes = createVaultRoutes({
    vault,
    send: (_res, status, sent) => void pending.push({ status, body: sent }),
    readBody: async () => body as VaultInput,
    requireJson: () => {},
    organizations,
  });
  const old = await vault.create(login("old.com"));

  body = login("work.com");
  const made = (await call(routes, "POST", `/api/vault?org=${work!.id}`)).body;
  assert.equal(store.vaultItemOrganization(made.id), work!.id);

  const workList = (await call(routes, "GET", `/api/vault?org=${work!.id}`)).body.items.map((i: any) => i.id);
  assert.deepEqual(workList, [made.id]);
  const personalList = (await call(routes, "GET", `/api/vault?org=${personal.id}`)).body.items.map((i: any) => i.id);
  assert.deepEqual(personalList, [old.id]);
  store.switchTo(work!.id);
  assert.deepEqual(
    (await call(routes, "GET", "/api/vault")).body.items.map((i: any) => i.id),
    [made.id],
    "without ?org, the current one",
  );

  // An import into Work never updates a Personal login with the same site and user: it adds Work's own.
  body = { items: [{ ...login("old.com"), password: "changed" }] };
  const imported = (await call(routes, "POST", `/api/vault/import?org=${work!.id}`)).body;
  assert.deepEqual(imported, { added: 1, updated: 0, skipped: 0 });
  assert.equal((await vault.get(old.id, { reveal: true }))?.password, "pw-old.com");
  assert.equal(
    (await call(routes, "GET", `/api/vault?org=${work!.id}`)).body.items.length,
    2,
    "the imported one is Work's",
  );

  const csv = (await call(routes, "GET", `/api/vault/export.csv?org=${personal.id}`)).body as string;
  assert.ok(csv.includes("old.com") && !csv.includes("work.com"), "the export is the organization's");

  await call(routes, "DELETE", `/api/vault/${made.id}`);
  assert.equal(store.vaultItemOrganization(made.id), personal.id, "a deleted item's row goes");
});

test("with one organization Settings › Vault lists every item, as before", async (t) => {
  const { vault, organizations } = setup(t, { second: false });
  const routes = createVaultRoutes({
    vault,
    send: (_res, status, sent) => void pending.push({ status, body: sent }),
    readBody: async () => ({}) as VaultInput,
    requireJson: () => {},
    organizations,
  });
  await vault.create(login("a.com"));
  await vault.create(login("b.com"));
  assert.equal((await call(routes, "GET", "/api/vault?org=org_000000000009")).body.items.length, 2);
});
