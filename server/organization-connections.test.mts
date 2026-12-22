// (#306) What each organization connects: its AI accounts, Executor and MCP servers. A bot of one organization never uses
// another's; an install with one organization runs as before.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { holdMcpServersToOrg } from "./bot-mcp-t3.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createModelGuard, createPinStore } from "./model-guard.mts";
import {
  allowedIds,
  choiceView,
  CONNECTIONS_FILE,
  ConnectionsError,
  createConnectionsStore,
  executorSource,
  parseConnections,
  withChoice,
  type ConnectionsState,
} from "./organization-connections.mts";
import { linkConnections } from "./organization-connections-live.mts";
import { createConnectionsRoutes } from "./organization-connections-routes.mts";
import { createOAuthRoutes } from "./oauth-routes.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { createMcpRoutes, type McpOrgScope } from "./routes/mcp.mts";
import { later } from "./test-cleanup.mts";

const A = "org_aaaaaaaaaaaa";
const B = "org_bbbbbbbbbbbb";
const C = "org_cccccccccccc";
const empty: ConnectionsState = { organizations: {} };
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
};

function tempDir(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-org-connections-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A real registry with the first organization (Personal: ana, its bot) and a second one (Company: bia). */
function twoOrganizations(t: TestContext, dir = tempDir(t)) {
  const store = openOrganizationsStore(dir);
  later(t, () => store.close());
  store.placeUnowned({ bots: [{ slug: "ana" }], rooms: [] });
  const company = store.create("Company");
  store.placeBot("bia", company.id, { fresh: true });
  return { store, dir, first: store.list()[0]!.id, company: company.id };
}

test("with one organization nothing is limited: an install that never made a second runs as before", () => {
  assert.equal(allowedIds(empty, { ids: [A] }, A, "ai", ["claudeAgent"]), null);
  assert.equal(allowedIds(empty, { ids: [] }, null, "mcp", ["github"]), null);
  assert.equal(executorSource(empty, { ids: [A] }, A), "main");
  assert.deepEqual(choiceView(empty, { ids: [A] }, A, "ai", ["claudeAgent"]), {
    kind: "everything",
    ids: ["claudeAgent"],
  });
});

test("the first organization keeps everything but what another took; a new one starts with nothing", () => {
  const layout = { ids: [A, B, C] };
  const all = ["claudeAgent", "claudeAgent_kinbot-company", "codex"];
  assert.deepEqual([...allowedIds(empty, layout, A, "ai", all)!], all);
  assert.deepEqual([...allowedIds(empty, layout, B, "ai", all)!], [], "a new organization has no account");
  const state = withChoice(empty, layout, B, "ai", { ids: ["claudeAgent_kinbot-company"] });
  assert.deepEqual([...allowedIds(state, layout, A, "ai", all)!], ["claudeAgent", "codex"]);
  assert.deepEqual([...allowedIds(state, layout, B, "ai", all)!], ["claudeAgent_kinbot-company"]);
  assert.deepEqual(
    [...allowedIds(state, layout, null, "ai", all)!],
    ["claudeAgent", "codex"],
    "a bot with no organization counts in the first",
  );
  const shared = withChoice(state, layout, C, "ai", { shared: true });
  assert.deepEqual([...allowedIds(shared, layout, C, "ai", all)!], ["claudeAgent", "codex"]);
  assert.equal(choiceView(shared, layout, C, "ai", all).kind, "shared");
  assert.equal(choiceView(shared, layout, B, "ai", all).kind, "own");
  assert.equal(choiceView(empty, layout, B, "ai", all).kind, "none");
});

test("an account or a server is in one organization's list at most, and the first never shares another's", () => {
  const layout = { ids: [A, B, C] };
  const state = withChoice(empty, layout, B, "mcp", { ids: ["github"] });
  assert.throws(
    () => withChoice(state, layout, C, "mcp", { ids: ["github", "slack"] }),
    (error: unknown) => error instanceof ConnectionsError && error.status === 409,
  );
  assert.throws(() => withChoice(state, layout, A, "mcp", { ids: ["github"] }), ConnectionsError);
  assert.throws(() => withChoice(state, layout, A, "ai", { shared: true }), ConnectionsError);
  assert.throws(() => withChoice(state, { ids: [A, B] }, C, "ai", null), ConnectionsError, "an unknown organization");
  assert.deepEqual(withChoice(state, layout, B, "mcp", null).organizations[B], {}, "null goes back to nothing");
});

test("a file edited by hand is read only where it is well formed", () => {
  const parsed = parseConnections({
    organizations: {
      [B]: { ai: { ids: ["x", "x", "bad id!"] }, mcp: { shared: true }, executor: { shared: true } },
      [C]: { ai: { ids: ["claudeAgent"] }, mcp: { ids: "github" } },
      "../escape": { ai: { shared: true } },
    },
  });
  assert.deepEqual(parsed.organizations, {
    [B]: { mcp: { shared: true }, executor: { shared: true } },
    [C]: { ai: { ids: ["claudeAgent"] } },
  });
});

const modes = { skip: process.platform === "win32" && "POSIX modes" };
test(
  "the file is private, and one that isn't keeps the last choice read (never more for another organization)",
  modes,
  async (t) => {
    const dir = tempDir(t);
    const file = path.join(dir, CONNECTIONS_FILE);
    const warnings: string[] = [];
    const store = createConnectionsStore(file, { warn: (line) => void warnings.push(line) });
    await store.setChoice({ ids: [A, B] }, B, "ai", { ids: ["claudeAgent_kinbot-b"] });
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(store.read().organizations[B], { ai: { ids: ["claudeAgent_kinbot-b"] } });
    writeFileSync(file, JSON.stringify({ organizations: { [B]: { ai: { shared: true } } } }));
    chmodSync(file, 0o644);
    assert.deepEqual(store.read().organizations[B], { ai: { ids: ["claudeAgent_kinbot-b"] } }, "the last one read");
    assert.equal(warnings.length, 1);
    const fresh = createConnectionsStore(file, { warn: () => {} });
    assert.deepEqual(fresh.read(), { organizations: {} }, "none read yet: the second organization has nothing");
  },
);

test("a bot of the second organization never runs on the first's account: moved to its own, or stopped", async (t) => {
  const { store, first, company } = twoOrganizations(t);
  const connections = createConnectionsStore(path.join(tempDir(t), CONNECTIONS_FILE));
  const link = linkConnections({
    organizations: () => store,
    connections,
    keysDir: tempDir(t),
    mainExecutor: () => executorConfiguration({}),
    t3Settings: { read: async () => null, update: async () => null },
    log: () => {},
  });
  const providers = [
    { instanceId: "claudeAgent", enabled: true, models: [{ slug: "opus" }] },
    { instanceId: "claudeAgent_kinbot-company", enabled: true, models: [{ slug: "sonnet", isDefault: true }] },
  ];
  const dispatched: any[] = [];
  const guard = createModelGuard({
    pins: createPinStore({ file: path.join(tempDir(t), "routine-models.json") }),
    ownsProject: async (projectId) =>
      projectId === "p-ana" ? { slug: "ana" } : projectId === "p-bia" ? { slug: "bia" } : null,
    catalog: async () => ({ providers, preferences: {} }),
    dispatch: async (command) => void dispatched.push(command),
    upsert: async () => {},
    projection: async () => null,
    orgInstances: (slug, all) => link.instancesFor(slug, all),
    orgsLimited: () => link.layout().ids.length >= 2,
  });
  const PERSONAL = { instanceId: "claudeAgent", model: "opus" };
  const shell = (threads: object[]) =>
    guard.noticeShell({
      kind: "snapshot",
      snapshot: {
        projects: [
          { id: "p-ana", defaultModelSelection: PERSONAL },
          { id: "p-bia", defaultModelSelection: PERSONAL },
        ],
        threads: threads as never,
      },
    });

  // The second organization has no account yet: its bot's run on the first's account stops.
  shell([{ id: "t-bia", projectId: "p-bia", modelSelection: PERSONAL, activeRunId: "run-1" }]);
  await settle();
  assert.deepEqual(dispatched, [{ type: "run.interrupt", threadId: "t-bia", runId: "run-1" }]);
  assert.deepEqual(await guard.verdict(PERSONAL), { ok: true }, "the plain verdict doesn't know bots");
  await assert.rejects(
    guard.chatModel("p-bia", PERSONAL),
    (error: { code?: string; status?: number }) => error.code === "org-no-account" && error.status === 409,
    "no chat of its bot starts on the first's account: it is refused",
  );

  // Connected: the run goes to its own account, and the first organization's bot keeps its own.
  await connections.setChoice(link.layout(), company, "ai", { ids: ["claudeAgent_kinbot-company"] });
  dispatched.length = 0;
  shell([
    { id: "t-bia-2", projectId: "p-bia", modelSelection: PERSONAL },
    { id: "t-ana", projectId: "p-ana", modelSelection: PERSONAL },
  ]);
  await settle();
  assert.deepEqual(dispatched, [
    {
      type: "thread.model-selection.set",
      threadId: "t-bia-2",
      modelSelection: { instanceId: "claudeAgent_kinbot-company", model: "sonnet" },
    },
  ]);
  assert.deepEqual(await guard.chatModel("p-bia", PERSONAL), {
    instanceId: "claudeAgent_kinbot-company",
    model: "sonnet",
  });
  assert.deepEqual(await guard.chatModel("p-ana", null), PERSONAL);
  assert.ok(first);
});

test("with one organization the guard changes nothing it didn't change before", async (t) => {
  const dir = tempDir(t);
  const store = openOrganizationsStore(dir);
  later(t, () => store.close());
  store.placeUnowned({ bots: [{ slug: "ana" }], rooms: [] });
  const link = linkConnections({
    organizations: () => store,
    connections: createConnectionsStore(path.join(dir, CONNECTIONS_FILE)),
    keysDir: dir,
    mainExecutor: () => executorConfiguration({}),
    t3Settings: {
      read: async () => assert.fail("T3 isn't asked with one organization"),
      update: async () => assert.fail("T3 isn't changed with one organization"),
    },
    log: () => {},
  });
  assert.equal(link.instancesFor("ana", ["claudeAgent", "codex"]), null);
  assert.equal(link.serversFor("ana", ["github"]), null);
  await link.syncFallback();
});

test("each organization has its own Executor: the second never gets the first's token", async (t) => {
  const { store, company } = twoOrganizations(t);
  const keysDir = tempDir(t);
  const connections = createConnectionsStore(path.join(keysDir, CONNECTIONS_FILE));
  const main = executorConfiguration({ EXECUTOR_URL: "https://executor.example", EXECUTOR_TOKEN: "main-token" });
  const link = linkConnections({
    organizations: () => store,
    connections,
    keysDir,
    mainExecutor: () => main,
    t3Settings: { read: async () => null, update: async () => null },
    log: () => {},
  });
  assert.equal(link.executorFor("ana"), main);
  assert.equal(link.executorFor("bia").profile, null, "nothing connected: no Executor, not the first's");
  assert.equal(link.ownsExecutor(company), true);
  await link.savedExecutor(company).save({
    backend: "self-hosted",
    organization: "company",
    url: "https://company-executor.example",
    token: "company-token-0123456789",
  });
  if (process.platform !== "win32")
    assert.equal(statSync(path.join(keysDir, `executor-${company}.json`)).mode & 0o777, 0o600);
  const own = link.executorFor("bia").profile!;
  assert.equal(own.apiUrl, "https://company-executor.example");
  assert.deepEqual(own.credential, { source: "environment", value: "company-token-0123456789" });
  assert.equal(link.executorFor("ana"), main, "the first keeps its own");
  await connections.setExecutorShared(link.layout(), company, true);
  assert.equal(link.executorFor("bia"), main, "shared on purpose");
  assert.equal(link.view(company, { instances: [], servers: [] }).executor.kind, "shared");
});

test("T3's fallback model is off while there are two organizations, and comes back as it was with one", async (t) => {
  const dir = tempDir(t);
  const store = openOrganizationsStore(dir);
  later(t, () => store.close());
  store.placeUnowned({ bots: [], rooms: [] });
  let settings: { fallbackModelSelection: unknown } = {
    fallbackModelSelection: { instanceId: "claudeAgent", model: "haiku" },
  };
  const connections = createConnectionsStore(path.join(dir, CONNECTIONS_FILE));
  const link = linkConnections({
    organizations: () => store,
    connections,
    keysDir: dir,
    mainExecutor: () => executorConfiguration({}),
    t3Settings: {
      read: async () => settings,
      update: async (patch) => (settings = { ...settings, ...(patch as typeof settings) }),
    },
    log: () => {},
  });
  await link.syncFallback();
  assert.deepEqual(settings.fallbackModelSelection, { instanceId: "claudeAgent", model: "haiku" });
  const company = store.create("Company");
  await link.syncFallback();
  assert.equal(settings.fallbackModelSelection, null);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, CONNECTIONS_FILE), "utf8")).fallbackBefore, {
    instanceId: "claudeAgent",
    model: "haiku",
  });
  settings.fallbackModelSelection = { instanceId: "claudeAgent", model: "opus" };
  await link.syncFallback();
  assert.equal(settings.fallbackModelSelection, null, "turned on again: off again");
  store.remove(company.id, { bots: 0, rooms: 0 });
  await link.syncFallback();
  assert.deepEqual(
    settings.fallbackModelSelection,
    { instanceId: "claudeAgent", model: "opus" },
    "the owner's last choice comes back, not the first one kept",
  );
  assert.equal(connections.read().fallbackBefore, undefined);
});

test("a bot's project has no MCP server of another organization on", async () => {
  let settings: any = {
    mcpServers: { github: { enabled: true }, slack: { enabled: true }, linear: { enabled: false }, bot: {} },
    projectSettingsOverrides: { "p-bia": { mcpServers: { slack: { enabled: true }, linear: { enabled: true } } } },
  };
  const calls: any[] = [];
  const pool = {
    call: async (_env: string | null | undefined, tag: string, payload: any) => {
      if (tag === "server.getSettings") return settings;
      calls.push(payload);
      settings = {
        ...settings,
        projectSettingsOverrides: { ...settings.projectSettingsOverrides, ...payload.patch.projectSettingsOverrides },
      };
      return settings;
    },
  };
  const off = await holdMcpServersToOrg({
    pool: pool as never,
    environmentId: "local",
    projectId: "p-bia",
    allowed: () => new Set(["slack"]),
  });
  assert.equal(off, 2);
  assert.deepEqual(settings.projectSettingsOverrides["p-bia"].mcpServers, {
    slack: { enabled: true },
    linear: { enabled: false },
    github: { enabled: false },
  });
  assert.equal(
    await holdMcpServersToOrg({ pool: pool as never, environmentId: "local", projectId: "p-bia", allowed: () => null }),
    0,
    "no limit: nothing touched",
  );
  assert.equal(calls.length, 1);
});

async function serve(
  t: TestContext,
  handle: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<unknown>,
) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (!(await handle(req, res, url))) res.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method: string, pathname: string, body?: unknown, org?: string) => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "content-type": "application/json", ...(org ? { "x-kinbot-organization": org } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
}
const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const readBody = async (req: IncomingMessage) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
};

test("the MCP page shows an organization only its servers, and none of another's is turned on or signed in to", async (t) => {
  const servers: Record<string, { enabled: boolean }> = { github: { enabled: true }, slack: { enabled: true } };
  const saved: string[] = [];
  const mcp = {
    list: async () => ({ supported: true, servers: { ...servers }, projects: { "p-bia": { ...servers } } }),
    save: async (name: string, input: unknown) => {
      saved.push(`save ${name}`);
      if (input) servers[name] = { enabled: true };
      return { ok: true };
    },
    saveProject: async (project: string, name: string) => (saved.push(`project ${project} ${name}`), { ok: true }),
    signIn: async () => ({ ok: true }),
  };
  const claimed: string[] = [];
  const scopes: Record<string, McpOrgScope> = {
    company: {
      allows: (name) => name === "slack" || !(name in servers),
      claim: async (name) => void claimed.push(name),
      holdAll: async () => true,
      changed: () => {},
    },
  };
  const routes = createMcpRoutes({
    mcp: mcp as never,
    events: { emit: () => {} } as never,
    send,
    readBody,
    requireJson: () => {},
    scope: async (req) => scopes[String(req.headers["x-kinbot-organization"])] ?? null,
  });
  const ask = await serve(t, routes.handle);
  const listed = await ask("GET", "/api/mcp", undefined, "company");
  assert.deepEqual(Object.keys(listed.body.servers), ["slack"]);
  assert.deepEqual(Object.keys(listed.body.projects["p-bia"]), ["slack"]);
  assert.deepEqual(Object.keys((await ask("GET", "/api/mcp")).body.servers), ["github", "slack"], "one org: all");
  assert.equal((await ask("PUT", "/api/mcp/projects/p-bia/servers/github", { enabled: true }, "company")).status, 409);
  assert.equal((await ask("DELETE", "/api/mcp/projects/p-bia/servers/github", undefined, "company")).status, 409);
  assert.equal((await ask("PUT", "/api/mcp/projects/p-bia/servers/github", { enabled: false }, "company")).status, 200);
  assert.equal((await ask("PUT", "/api/mcp/servers/github", { url: "https://x" }, "company")).status, 409);
  assert.equal((await ask("DELETE", "/api/mcp/servers/github", undefined, "company")).status, 409);
  assert.equal((await ask("POST", "/api/mcp/sign-in/start", { server: "github" }, "company")).status, 409);
  assert.equal((await ask("PUT", "/api/mcp/servers/notion", { url: "https://notion" }, "company")).status, 200);
  assert.deepEqual(claimed, ["notion"], "a server the organization adds is its own");
  assert.deepEqual(saved, ["project p-bia github", "save notion", "save notion"], "saved off, then on");

  const oauth = createOAuthRoutes({
    signin: { start: async () => ({ id: "flow" }) } as never,
    returnAddress: async () =>
      ({ kind: "remote", origin: "https://kinbot.example", host: "kinbot.example", via: "tailscale" }) as never,
    send,
    readBody,
    requireJson: () => {},
    allowsServer: async (req, server) => scopes[String(req.headers["x-kinbot-organization"])]?.allows(server) ?? true,
  });
  const signIn = await serve(t, oauth.handle);
  const refused = await signIn("POST", "/api/oauth/start", { server: "github" }, "company");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "other-organization");
  assert.equal((await signIn("POST", "/api/oauth/start", { server: "slack" }, "company")).status, 200);
});

test("Settings › Organization reads and changes what an organization connects", async (t) => {
  const { store, first, company } = twoOrganizations(t);
  const keysDir = tempDir(t);
  const connections = createConnectionsStore(path.join(keysDir, CONNECTIONS_FILE));
  const link = linkConnections({
    organizations: () => store,
    connections,
    keysDir,
    mainExecutor: () => executorConfiguration({}),
    t3Settings: { read: async () => null, update: async () => null },
    log: () => {},
  });
  let changed = 0;
  const routes = createConnectionsRoutes({
    organizations: () => store,
    connections,
    link,
    known: async () => ({ instances: ["claudeAgent", "claudeAgent_kinbot-company"], servers: ["github"] }),
    changed: () => void changed++,
    send,
    readBody,
    requireJson: () => {},
  });
  const ask = await serve(t, routes.handle);
  const before = await ask("GET", `/api/organizations/${company}/connections`);
  assert.deepEqual(before.body.ai, {
    kind: "none",
    ids: [],
    available: ["claudeAgent", "claudeAgent_kinbot-company"],
  });
  assert.equal(before.body.first, false);
  assert.deepEqual((await ask("GET", `/api/organizations/${first}/connections`)).body.ai, {
    kind: "everything",
    ids: ["claudeAgent", "claudeAgent_kinbot-company"],
    available: ["claudeAgent", "claudeAgent_kinbot-company"],
  });
  const connected = await ask("PUT", `/api/organizations/${company}/connections`, {
    ai: { ids: ["claudeAgent_kinbot-company"] },
  });
  assert.equal(connected.status, 200);
  assert.deepEqual(connected.body.ai, {
    kind: "own",
    ids: ["claudeAgent_kinbot-company"],
    available: ["claudeAgent", "claudeAgent_kinbot-company"],
  });
  assert.equal(changed, 1);
  const firstNow = (await ask("GET", `/api/organizations/${first}/connections`)).body.ai;
  assert.deepEqual(firstNow.ids, ["claudeAgent"]);
  assert.deepEqual(firstNow.available, ["claudeAgent"], "the first can't take the second's account");
  assert.equal((await ask("PUT", `/api/organizations/${first}/connections`, { ai: { shared: true } })).status, 400);
  assert.equal((await ask("PUT", `/api/organizations/${company}/connections`, { ai: "everything" })).status, 400);
  assert.equal((await ask("GET", "/api/organizations/org_000000000000/connections")).status, 404);
  const shared = await ask("PUT", `/api/organizations/${company}/connections`, {
    mcp: { shared: true },
    executorShared: true,
  });
  assert.equal(shared.body.mcp.kind, "shared");
  assert.equal(shared.body.executor.kind, "shared");
});
