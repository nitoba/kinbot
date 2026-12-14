// Organizations, stage 1 part 2 (#306): the Vault the app shows is the tab's organization's, Settings › Organization no
// longer says it is the first one's, and All chats has search's "<organization> | All". Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  OrganizationSection: unknown;
  AllChatsPage: unknown;
  vaultApi: { list: (org?: string | null) => Promise<unknown>; create: (item: object) => Promise<unknown> };
  exportCsv: (type: "login" | "contact") => Promise<void>;
  useOrganizations: Store;
  botsState: (bots: object[]) => object;
  useApp: Store;
}>(
  "organizations-data",
  (path) => `export { OrganizationSection } from ${path("components/kinbot/OrganizationSettings.tsx")};
             export { AllChatsPage } from ${path("components/kinbot/AllChats.tsx")};
             export { vaultApi, exportCsv } from ${path("lib/vault.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { botsState } from ${path("store/context.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod, window } = env;
after(() => env.close());

const org = (id: string, name: string, personal: boolean) => ({
  id,
  name,
  personal,
  renamed: !personal,
  createdAt: "2026-12-14T10:00:00Z",
  color: "teal",
  logo: null,
  bots: 1,
  rooms: 0,
});
const PERSONAL = org("org_000000000001", "Personal", true);
const COMPANY = org("org_000000000002", "Company", false);
const bot = (slug: string, name: string) => ({
  slug,
  name,
  label: "",
  shape: "blob",
  color: "teal",
  projectId: `project-${slug}`,
  mainThreadId: `main-${slug}`,
  workspaceRoot: `/bots/${slug}`,
});

let requests: string[] = [];
globalThis.fetch = (async (url: string) => {
  requests.push(url);
  return url.startsWith("/api/vault/export.csv") ? new Response("a,b\n") : Response.json({ items: [] });
}) as typeof fetch;
window.URL.createObjectURL = () => "blob:x";
window.URL.revokeObjectURL = () => {};

function seed(current: string, orgs = [PERSONAL, COMPANY]) {
  mod.useOrganizations.setState({
    list: orgs,
    current,
    placement: { bots: { atlas: PERSONAL.id, invoices: COMPANY.id }, rooms: {} },
    switching: false,
    deletedNotice: null,
    creating: false,
  });
  mod.useApp.setState(mod.botsState([bot("atlas", "Atlas"), bot("invoices", "Invoices")]));
}

afterEach(async () => {
  await env.unmount();
  requests = [];
  mod.useOrganizations.setState({ list: null, current: null, placement: { bots: {}, rooms: {} } });
  mod.useApp.setState({ ...mod.botsState([]), vault: null });
});

const text = () => document.body.textContent ?? "";

test("the Vault the app reads, makes and exports is the tab's organization's; with one organization nothing is named", async () => {
  seed(COMPANY.id);
  await mod.vaultApi.list();
  await mod.vaultApi.list(PERSONAL.id);
  await mod.vaultApi.create({ type: "contact", name: "Ada" });
  await mod.exportCsv("contact");
  await mod.exportCsv("login");
  assert.deepEqual(requests, [
    `/api/vault?org=${COMPANY.id}`,
    `/api/vault?org=${PERSONAL.id}`,
    `/api/vault?org=${COMPANY.id}`,
    `/api/vault/export.csv?type=contact&org=${COMPANY.id}`,
    `/api/vault/export.csv?org=${COMPANY.id}`,
  ]);

  requests = [];
  seed(PERSONAL.id, [PERSONAL]);
  await mod.vaultApi.list();
  assert.deepEqual(requests, ["/api/vault"]);
});

test("Settings › Organization counts the organization's own Vault, never 'the same vault as' the first", async () => {
  seed(COMPANY.id);
  mod.useApp.setState({ vault: [{ id: "a", type: "login", title: "Bank", domain: "bank.com" }] });
  await env.mount(h(mod.OrganizationSection));
  assert.match(text(), /1 password or card/);
  assert.doesNotMatch(text(), /same vault/i);
});

test("All chats shows the current organization's bots, and every organization's after 'All'", async () => {
  seed(PERSONAL.id);
  await env.mount(h(mod.AllChatsPage, { narrow: false, onBack: () => {} }));
  const scope = document.querySelector("[role=group].org-scope");
  assert.ok(scope, "the organization's name and All, beside the search");
  // The Bot filter counts the bots whose chats are listed.
  assert.match(text(), /BotAll 1/);
  await env.click(env.buttonNamed("All", scope!));
  assert.match(text(), /BotAll 2/, "Invoices, of the Company, too");
  await env.click(env.buttonNamed("Personal", scope!));
  assert.match(text(), /BotAll 1/);

  await env.unmount();
  seed(PERSONAL.id, [PERSONAL]);
  await env.mount(h(mod.AllChatsPage, { narrow: false, onBack: () => {} }));
  assert.equal(document.querySelector(".org-scope"), null, "nothing to choose with one organization");
});
