// (#306) While two organizations or more can't be told apart, the Vault and the shared memory fail closed: the store isn't
// open yet (the start, a placing that keeps failing) or this machine of a cluster doesn't hold another machine's
// organizations. With one organization nothing changes. And an item is in its organization before anyone can see it.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isAllowedSyncPath } from "./node-sync.mts";
import {
  createOrganizationsGuard,
  organizationsMarkerReader,
  writeOrganizationsMarker,
} from "./organizations-guard.mts";
import { openOrganizationsStore, peekOrganizations, type OrganizationsStore } from "./organizations-store.mts";
import { createVaultRoutes } from "./routes/vault.mts";
import { createSharedMemoryPlaces } from "./shared-memory-places.mts";
import { createVaultAccess } from "./vault-access.mts";
import { createBotTools, type ToolResult } from "./vault-mcp.mts";
import { createVaultOrganizations, scopedVaultAccess } from "./vault-organizations.mts";
import { createVault, type VaultInput } from "./vault.mts";
import { later } from "./test-cleanup.mts";

function setup(t: TestContext, { second = true }: { second?: boolean } = {}) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-org-guard-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  const appDir = path.join(dir, "bots", ".botapp");
  mkdirSync(appDir, { recursive: true });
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
  /** Whether the store is open (organizations-live.mts places before it hands it out). */
  let open: OrganizationsStore | null = null;
  const view = createOrganizationsGuard({
    store: () => open,
    peek: () => peekOrganizations(dir),
    marker: organizationsMarkerReader(appDir),
  });
  const organizations = createVaultOrganizations({
    store: () => open,
    view,
    itemIds: async () => (await vault.list()).map((item) => item.id),
  });
  const places = createSharedMemoryPlaces({ appDir, store: () => open, view });
  return {
    dir,
    appDir,
    store,
    vault,
    view,
    organizations,
    places,
    personal,
    work,
    opens: () => {
      open = store;
    },
  };
}

const login = (site: string, username = "me"): VaultInput => ({
  type: "login",
  website: site,
  username,
  password: `pw-${site}`,
});

test("two organizations and the store not open yet: no bot reaches the Vault, only a first-organization bot keeps its shared memory", async (t) => {
  const { appDir, vault, view, organizations, places, opens } = setup(t);
  const old = await vault.create(login("bank.com"));
  assert.equal(view().kind, "closed", "organizations.db is read directly, before the bots are placed");

  assert.deepEqual(await organizations.scopeGrant("atlas", "all"), []);
  assert.deepEqual(await organizations.scopeGrant("dev", "all"), [], "a Work bot doesn't see Personal's items");
  assert.deepEqual(await organizations.scopeGrant("dev", [old.id]), []);
  assert.throws(() => organizations.placeForBot("dev", "new-item"), { status: 503 }, "nor saves one");
  assert.equal(organizations.holds("dev", old.id), false);
  assert.throws(() => organizations.ownerScope(null), { status: 503 }, "the owner's Vault tab waits too");

  assert.equal(places.separate(), true, "no session finds the first file in `.botapp`");
  assert.equal(places.pathFor("atlas"), path.join(appDir, "shared-memory.md"), "a bot known to be in the first");
  assert.equal(places.pathFor("dev"), null, "a Work bot gets none, never the first's");
  assert.equal(places.pathFor("stray"), null);
  assert.equal(await places.fileFor("dev"), null);

  opens();
  assert.equal(view().kind, "ready");
  assert.deepEqual(await organizations.scopeGrant("atlas", "all"), [old.id]);
  assert.deepEqual(await organizations.scopeGrant("dev", "all"), []);
});

test("one organization and the store not open: nothing is checked, as before organizations", async (t) => {
  const { vault, view, organizations, places, appDir } = setup(t, { second: false });
  const item = await vault.create(login("bank.com"));
  assert.equal(view().kind, "one");
  assert.equal(await organizations.scopeGrant("atlas", "all"), "all");
  assert.deepEqual(await organizations.scopeGrant("atlas", [item.id]), [item.id]);
  assert.equal(organizations.ownerScope(null), null);
  assert.equal(places.separate(), false);
  assert.equal(places.pathFor("someone-new"), path.join(appDir, "shared-memory.md"));
});

test("no organizations.db yet: nothing is checked", () => {
  const dir = "/nonexistent/kinbot-keys";
  const view = createOrganizationsGuard({ store: () => null, peek: () => peekOrganizations(dir) });
  assert.equal(view().kind, "one");
});

test("a read of organizations.db that fails keeps the last one it had", () => {
  let fails = false;
  let at = 0;
  const view = createOrganizationsGuard({
    store: () => null,
    peek: () => {
      if (fails) throw new Error("busy");
      return { ids: ["org_000000000001", "org_000000000002"], bots: new Map() };
    },
    now: () => (at += 10_000),
  });
  assert.equal(view().kind, "closed");
  fails = true;
  assert.equal(view().kind, "closed", "still two organizations, not 'nothing to check'");
});

test("a cluster machine without the other machine's organizations fails closed; the one that made them doesn't", async (t) => {
  const { appDir, store, view, organizations, places, opens } = setup(t, { second: false });
  opens();
  assert.equal(view().kind, "one");
  // The marker another machine wrote, synced here before its Vault items.
  writeFileSync(
    path.join(appDir, "organizations.json"),
    JSON.stringify({ version: 1, organizations: ["org_aaaaaaaaaaaa", "org_bbbbbbbbbbbb"] }),
  );
  assert.equal(view().kind, "closed");
  assert.deepEqual(await organizations.scopeGrant("atlas", "all"), [], "its Vault items aren't any bot's here");
  assert.equal(places.pathFor("atlas"), null, "no machine here knows which organization a bot is in");
  assert.equal(places.separate(), true);

  // That machine goes back to one organization: the marker it writes lifts it.
  await writeOrganizationsMarker(appDir, ["org_aaaaaaaaaaaa"]);
  utimesSync(path.join(appDir, "organizations.json"), new Date(), new Date(Date.now() + 5_000));
  assert.equal(view().kind, "one");

  // The machine that made two: its own marker names its own, and nothing closes, not even while a marker it wrote before a
  // change (an organization deleted a moment ago) is still there.
  const work = store.create("Work");
  const ids = store.list().map((organization) => organization.id);
  await writeOrganizationsMarker(appDir, [...ids, "org_dddddddddddd"]);
  utimesSync(path.join(appDir, "organizations.json"), new Date(), new Date(Date.now() + 10_000));
  assert.equal(view().kind, "ready");
  assert.ok(work.id);
  assert.equal(await writeOrganizationsMarker(appDir, ["org_cccccccccccc"], { onlyIfMissing: true }), false);
  assert.equal(isAllowedSyncPath(".botapp/organizations.json"), true, "the marker is synced");
  assert.equal(isAllowedSyncPath(".botapp/orgs/org_aaaaaaaaaaaa/shared-memory.md"), false);
});

const text = (result: ToolResult) => result.content.map((part) => part.text).join("\n");

test("a login a Work bot saves is in Work before any bot can see it, even while its list is still being written", async (t) => {
  const { dir, store, vault, organizations, work, opens } = setup(t);
  opens();
  const access = createVaultAccess({ file: path.join(dir, "vault-access.json"), existingBots: async () => [] });
  await access.set("atlas", "all");
  await access.set("dev", "all");
  // The bot's own list is written slowly: the window the item used to sit in the first organization.
  const gate: { open?: () => void } = {};
  const slow = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  const scoped = scopedVaultAccess(
    {
      itemsFor: access.itemsFor,
      add: async (slug, id) => {
        await slow;
        await access.add(slug, id);
      },
    },
    organizations,
  );
  const secretsDir = path.join(dir, "t3-secrets");
  mkdirSync(secretsDir, { recursive: true });
  const tools = createBotTools({
    vault,
    access: scoped,
    findBotByThread: async (id) => (id === "thread-dev" ? { slug: "dev", name: "Dev", mainThreadId: id } : null),
    listTabs: async () => [],
    typeIntoTab: async () => {},
    secretsDir,
    tokenDir: path.join(dir, "bot-secrets"),
  });
  later(t, async () => {
    await tools.ready;
  });
  const secretFile = path.join(secretsDir, "work-pw");
  writeFileSync(secretFile, "s3cret");
  const saving = tools.callTool(
    "vault_save_login",
    { threadId: "thread-dev", website: "https://work.com", username: "me", secretFile },
    { botSlug: "dev" },
  );
  // While the dev bot's list is being written, the item is in the Vault: it must already be Work's.
  for (let i = 0; i < 2000 && (await vault.list()).length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const [item] = await vault.list();
  assert.ok(item, "the login is in the Vault");
  assert.equal(store.vaultItemOrganization(item.id), work!.id, "placed before it was saved");
  assert.deepEqual(await organizations.scopeGrant("atlas", "all"), [], "a Personal bot with 'all' never sees it");
  assert.equal(organizations.holds("atlas", item.id), false, "nor saves over it");
  gate.open?.();
  const result = text(await saving);
  assert.match(result, /"saved":true/u);
});

test("a Personal bot can't save a login over a Work one, whatever its list says", async (t) => {
  const { vault, store, organizations, work, opens } = setup(t);
  opens();
  const theirs = await vault.create(login("work.com"), {
    place: (ids) => ids.forEach((id) => store.placeVaultItem(id, work!.id)),
  });
  await assert.rejects(vault.saveLogin(login("work.com"), { mayUpdate: (id) => organizations.holds("atlas", id) }), {
    status: 403,
  });
  assert.equal((await vault.get(theirs.id, { reveal: true }))?.password, "pw-work.com");
});

type Answer = { status: number; body: any };
test("Settings › Vault: an item made or imported in Work is there before it is saved; while closed, it waits", async (t) => {
  const { vault, store, organizations, work, opens } = setup(t);
  const pending: Answer[] = [];
  let body: unknown = null;
  const routes = createVaultRoutes({
    vault,
    send: (_res, status, sent) => void pending.push({ status, body: sent }),
    readBody: async () => body as VaultInput,
    requireJson: () => {},
    organizations,
  });
  const call = async (method: string, url: string): Promise<Answer> => {
    try {
      await routes.handle({ method } as IncomingMessage, {} as ServerResponse, new URL(url, "http://kinbot.local"));
    } catch (error) {
      return { status: (error as { status?: number }).status ?? 500, body: null };
    }
    return pending.shift()!;
  };

  body = login("work.com");
  assert.equal((await call("POST", `/api/vault?org=${work!.id}`)).status, 503, "closed: nothing lands in the first");
  assert.deepEqual(await vault.list(), []);

  opens();
  const made = (await call("POST", `/api/vault?org=${work!.id}`)).body;
  assert.equal(store.vaultItemOrganization(made.id), work!.id);
  body = { items: [login("other.com")] };
  assert.equal((await call("POST", `/api/vault/import?org=${work!.id}`)).body.added, 1);
  const imported = (await vault.list()).find((item) => item.website?.includes("other.com"));
  assert.equal(store.vaultItemOrganization(imported!.id), work!.id);
});
