// Organizations, stage 1 part 2 (#306): a new organization has no AI account until the owner connects one (its first
// steps say so, and the account step opens the choice); "Same account as Personal" only when the owner chose to share;
// Settings › Organization says what apps it has; requests carry the tab's organization only when there are two or more.
// Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  OrgFirstSteps: unknown;
  OrganizationSection: unknown;
  useOrganizations: Store;
  useOrgConnections: Store;
  keepTabOrganization: (id: string | null) => void;
  withOrganization: (headers?: Record<string, string>) => Record<string, string> | undefined;
  useApp: Store;
}>(
  "organization-connections-ui",
  (path) => `export { OrgFirstSteps } from ${path("components/kinbot/Organizations.tsx")};
             export { OrganizationSection } from ${path("components/kinbot/OrganizationSettings.tsx")};
             export { useOrganizations, keepTabOrganization } from ${path("lib/kinbot/organizations.ts")};
             export { useOrgConnections } from ${path("lib/kinbot/orgConnections.ts")};
             export { withOrganization } from ${path("lib/kinbot/orgRequest.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());

const org = (id: string, name: string, personal: boolean) => ({
  id,
  name,
  personal,
  renamed: true,
  createdAt: "2026-12-14T10:00:00Z",
  color: "teal",
  logo: null,
  bots: 0,
  rooms: 0,
});
const PERSONAL = org("org_000000000001", "Personal", true);
const COMPANY = org("org_000000000002", "Company", false);
const providers = [
  { instanceId: "claudeAgent", displayName: "Claude", enabled: true, models: [] },
  { instanceId: "claudeAgent_kinbot-company", displayName: "Claude (Company)", enabled: true, models: [] },
];
const view = (ai: object, extra: object = {}) => ({
  ai: { ids: [], available: ["claudeAgent_kinbot-company"], ...ai },
  mcp: { kind: "none", ids: [], available: [] },
  executor: { kind: "none", configured: false },
  first: false,
  ...extra,
});

let requests: { method: string; url: string; body: any }[] = [];
let connections: Record<string, unknown> = view({ kind: "none" });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  requests.push({ method, url, body });
  if (url === `/api/organizations/${COMPANY.id}/connections`) {
    if (method === "PUT") connections = view({ kind: "own", ids: body.ai.ids });
    return Response.json(connections);
  }
  return Response.json({});
}) as typeof fetch;

function seed(orgs = [PERSONAL, COMPANY], current = COMPANY.id) {
  mod.useOrganizations.setState({
    list: orgs,
    current,
    placement: { bots: {}, rooms: {} },
    switching: false,
    deletedNotice: null,
    creating: false,
  });
  mod.useApp.setState({ providers });
}
const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
const text = () => document.body.textContent ?? "";

afterEach(async () => {
  await env.unmount();
  requests = [];
  connections = view({ kind: "none" });
  mod.useOrgConnections.setState({ byOrg: {} });
  mod.useOrganizations.setState({ list: null, current: null });
  mod.keepTabOrganization(null);
});

test("a new organization has no AI account until one is connected, and its bots wait for it", async () => {
  seed();
  await env.mount(h(mod.OrgFirstSteps));
  await settle();
  assert.match(text(), /Connect account/);
  assert.ok(env.buttonNamed("Create bot")?.disabled, "the bot step waits for the account");

  await env.click(env.buttonNamed("Connect account"));
  assert.match(text(), /AI account of Company/);
  assert.deepEqual(
    [...document.querySelectorAll("[role=dialog] .kin-cx-botrow-name")].map((name) => name.textContent),
    ["Use the same account as Personal", "Claude (Company)"],
    "only the accounts no other organization has",
  );
  const row = [...document.querySelectorAll("[role=dialog] li")].find((li) =>
    /Claude \(Company\)/.test(li.textContent ?? ""),
  );
  await env.click(row?.querySelector("[role=switch]"));
  await env.click(env.buttonNamed("Save"));
  await settle();
  const saved = requests.find((r) => r.method === "PUT");
  assert.deepEqual(saved?.body, { ai: { ids: ["claudeAgent_kinbot-company"] } });
  assert.match(text(), /Connected/);
  assert.ok(!env.buttonNamed("Create bot")?.disabled);
});

test("'Same account as Personal' only when the owner chose to share it", async () => {
  seed();
  connections = view({ kind: "shared", ids: ["claudeAgent"] });
  await env.mount(h(mod.OrgFirstSteps));
  await settle();
  assert.match(text(), /Same account as Personal/);
});

test("Settings › Organization says what apps an organization has", async () => {
  seed();
  connections = view(
    { kind: "own", ids: ["claudeAgent_kinbot-company"] },
    { mcp: { kind: "own", ids: ["github", "slack"], available: [] }, executor: { kind: "own", configured: true } },
  );
  await env.mount(h(mod.OrganizationSection));
  await settle();
  assert.match(text(), /Executor connected\s· 2 MCP servers/);
  assert.match(text(), /Claude \(Company\)/);
  await env.unmount();

  connections = view(
    { kind: "own", ids: ["claudeAgent_kinbot-company"] },
    { mcp: { kind: "shared", ids: [], available: [] }, executor: { kind: "shared", configured: true } },
  );
  mod.useOrgConnections.setState({ byOrg: {} });
  await env.mount(h(mod.OrganizationSection));
  await settle();
  assert.match(text(), /The same apps as Personal/);
});

test("requests carry the tab's organization only with two or more", () => {
  seed([PERSONAL], PERSONAL.id);
  mod.keepTabOrganization(PERSONAL.id);
  assert.equal(mod.withOrganization(), undefined, "one organization: requests as before");
  seed();
  mod.keepTabOrganization(COMPANY.id);
  assert.deepEqual(mod.withOrganization({ "content-type": "application/json" }), {
    "content-type": "application/json",
    "x-kinbot-organization": COMPANY.id,
  });
});
