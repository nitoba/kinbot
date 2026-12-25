// (#306) A bot of one organization never runs on another's AI account, MCP servers or Executor. The four ways the review of
// #349 found a bot of the second organization still running on the first's account are kept here as tests: each failed
// before the fix and passes after it. An install with one organization runs as before.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { holdMcpServersToOrg, holdProviderInstancesToOrg } from "./bot-mcp-t3.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createModelGuard, createPinStore } from "./model-guard.mts";
import { CONNECTIONS_FILE, createConnectionsStore, heldKey, parseConnections } from "./organization-connections.mts";
import { adoptedMayJoin, linkConnections, serverScope } from "./organization-connections-live.mts";
import { createConnectionsRoutes } from "./organization-connections-routes.mts";
import { createOrganizationRoutes } from "./organization-routes.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { createMcpRoutes, type McpOrgScope } from "./routes/mcp.mts";
import { later } from "./test-cleanup.mts";

const PERSONAL = { instanceId: "claudeAgent", model: "opus" };
const COMPANY = { instanceId: "claudeAgent_kinbot-company", model: "sonnet" };
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
};

function tempDir(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-org-accounts-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Personal (ana's) and Company (bia's), the guard over both bots' projects, and what it sent T3. */
function setup(t: TestContext, { organizations = 2 }: { organizations?: 1 | 2 } = {}) {
  const dir = tempDir(t);
  const store = openOrganizationsStore(dir);
  later(t, () => store.close());
  store.placeUnowned({ bots: [{ slug: "ana" }], rooms: [] });
  const company = organizations === 2 ? store.create("Company").id : null;
  if (company) store.placeBot("bia", company, { fresh: true });
  const connections = createConnectionsStore(path.join(dir, CONNECTIONS_FILE));
  const link = linkConnections({
    organizations: () => store,
    connections,
    keysDir: dir,
    mainExecutor: () => executorConfiguration({}),
    t3Settings: { read: async () => null, update: async () => null },
    log: () => {},
  });
  const providers = [
    { instanceId: PERSONAL.instanceId, enabled: true, models: [{ slug: PERSONAL.model }] },
    { instanceId: COMPANY.instanceId, enabled: true, models: [{ slug: COMPANY.model, isDefault: true }] },
  ];
  const catalog = { fails: false };
  const dispatched: any[] = [];
  const upserted: any[] = [];
  const guard = createModelGuard({
    pins: createPinStore({ file: path.join(dir, "routine-models.json") }),
    ownsProject: async (projectId) =>
      projectId === "p-ana" ? { slug: "ana" } : projectId === "p-bia" ? { slug: "bia" } : null,
    catalog: async () => {
      if (catalog.fails) throw new Error("Kinbot's engine didn't answer");
      return { providers, preferences: {} };
    },
    dispatch: async (command) => void dispatched.push(command),
    upsert: async (input) => void upserted.push(input),
    projection: async () => null,
    catalogMs: 0,
    orgInstances: (slug, all) => link.instancesFor(slug, all),
    orgsLimited: () => link.layout().ids.length >= 2,
  });
  const projects = [
    { id: "p-ana", defaultModelSelection: PERSONAL },
    { id: "p-bia", defaultModelSelection: PERSONAL },
  ];
  const snapshot = (threads: object[]) =>
    guard.noticeShell({ kind: "snapshot", snapshot: { projects, threads: threads as never } });
  const update = (thread: object) => guard.noticeShell({ kind: "thread.updated", thread: thread as never });
  const own = () => connections.setChoice(link.layout(), company!, "ai", { ids: [COMPANY.instanceId] });
  return { store, company, connections, link, guard, dispatched, upserted, snapshot, update, own, catalog };
}
const interrupts = (dispatched: any[]) => dispatched.filter((command) => command.type === "run.interrupt");
const moves = (dispatched: any[]) => dispatched.filter((command) => command.type === "thread.model-selection.set");

test("REPRO 1: a turn that starts later on the first's account, in a thread whose model didn't change, is stopped", async (t) => {
  const { dispatched, snapshot, update } = setup(t);
  // A bot made in the Company before it has an account: its conversation is on the project's default, the first's.
  snapshot([{ id: "t-bia", projectId: "p-bia", modelSelection: PERSONAL }]);
  await settle();
  assert.deepEqual(interrupts(dispatched), [], "nothing runs yet");
  // The owner sends a message: the same model, a turn now running.
  update({ id: "t-bia", projectId: "p-bia", modelSelection: PERSONAL, activeRunId: "run-1" });
  await settle();
  assert.deepEqual(interrupts(dispatched), [{ type: "run.interrupt", threadId: "t-bia", runId: "run-1" }]);
});

test("REPRO 2: what an organization connects changes, and the threads already there are checked again", async (t) => {
  const { company, connections, link, dispatched, guard, snapshot } = setup(t);
  await connections.setChoice(link.layout(), company!, "ai", { shared: true });
  snapshot([{ id: "t-bia", projectId: "p-bia", modelSelection: PERSONAL, activeRunId: "run-1" }]);
  await settle();
  assert.deepEqual(dispatched, [], "shared on purpose: the first's account is fine");
  // The Company gets its own account: the shared one is another organization's now.
  await connections.setChoice(link.layout(), company!, "ai", { ids: [COMPANY.instanceId] });
  await guard.recheckAll();
  assert.deepEqual(interrupts(dispatched), [{ type: "run.interrupt", threadId: "t-bia", runId: "run-1" }]);
  assert.deepEqual(moves(dispatched), [
    { type: "thread.model-selection.set", threadId: "t-bia", modelSelection: COMPANY },
  ]);
});

test("REPRO 3: a switch to the first's account mid-thread stops that turn too, and is corrected every time", async (t) => {
  const { dispatched, snapshot, update, own } = setup(t);
  await own();
  snapshot([{ id: "t-bia", projectId: "p-bia", modelSelection: COMPANY }]);
  await settle();
  assert.deepEqual(dispatched, []);
  // The owner picks the Personal model in the Company bot's composer and sends: that turn must not run there.
  for (let turn = 1; turn <= 6; turn++) {
    update({ id: "t-bia", projectId: "p-bia", modelSelection: PERSONAL, activeRunId: `run-${turn}` });
    await settle();
    update({ id: "t-bia", projectId: "p-bia", modelSelection: COMPANY, activeRunId: null });
    await settle();
  }
  assert.equal(interrupts(dispatched).length, 6, "every turn on the first's account stops");
  assert.equal(moves(dispatched).length, 6, "and is moved back every time: no cap for another organization's account");
});

test("REPRO 4: a new chat of a bot whose organization has no account is refused, never opened on the page's model", async (t) => {
  const { guard, own, catalog } = setup(t);
  await assert.rejects(
    guard.chatModel("p-bia", PERSONAL),
    (error: { code?: string; status?: number; message?: string }) =>
      error.code === "org-no-account" && error.status === 409 && /Organization/.test(error.message ?? ""),
  );
  await own();
  assert.deepEqual(await guard.chatModel("p-bia", PERSONAL), COMPANY, "connected: one of its own");
  catalog.fails = true;
  await assert.rejects(guard.chatModel("p-bia", PERSONAL), { code: "org-no-account" }, "unchecked: refused too");
  assert.equal(await guard.chatModel("p-ana", null).catch(() => "refused"), "refused", "and for the first's bots");
});

test("routines and launches start on the bot's organization's account, or not at all", async (t) => {
  const { guard, upserted, own } = setup(t);
  await assert.rejects(guard.launchModelOf("bia", PERSONAL), { code: "org-no-account" });
  assert.deepEqual(await guard.launchModelOf("ana", PERSONAL), PERSONAL);
  // A routine saved before the Company had an account, on the first's: put on the Company's before its next run.
  await own();
  assert.deepEqual(await guard.launchModelOf("bia", PERSONAL), COMPANY);
  assert.deepEqual(await guard.launchModel("p-bia", PERSONAL), COMPANY);
  await guard.noticeTasks([
    { id: "task-1", projectId: "p-bia", threadId: null, modelSelection: PERSONAL, title: "Daily", prompt: "go" },
  ]);
  assert.equal(upserted.length, 1);
  assert.deepEqual(upserted[0].modelSelection, COMPANY);
  // A routine not seen yet has no known bot: its pin is refused while accounts are limited.
  assert.deepEqual(await guard.routineVerdict("task-unseen", PERSONAL), { ok: false, reason: "provider-other-org" });
  assert.deepEqual(await guard.routineVerdict("task-1", PERSONAL), { ok: false, reason: "provider-other-org" });
  assert.deepEqual(await guard.routineVerdict("task-1", COMPANY), { ok: true });
});

test("with one organization the guard and launches are as before", async (t) => {
  const { guard, dispatched, snapshot, update, upserted } = setup(t, { organizations: 1 });
  snapshot([{ id: "t-ana", projectId: "p-ana", modelSelection: PERSONAL }]);
  update({ id: "t-ana", projectId: "p-ana", modelSelection: COMPANY, activeRunId: "run-1" });
  await settle();
  assert.deepEqual(dispatched, []);
  assert.deepEqual(await guard.launchModelOf("ana", PERSONAL), PERSONAL);
  assert.deepEqual(await guard.chatModel("p-ana", COMPANY), PERSONAL, "the project's default, as before");
  assert.deepEqual(await guard.routineVerdict("task-unseen", COMPANY), { ok: true });
  await guard.noticeTasks([{ id: "task-1", projectId: "p-ana", threadId: null, modelSelection: COMPANY }]);
  assert.deepEqual(upserted, []);
});

/** A T3 whose settings live in memory, as `server.getSettings` / `server.updateSettings` see them. */
function fakeT3(initial: any, { drops = false }: { drops?: boolean } = {}) {
  let settings = structuredClone(initial);
  const writes: any[] = [];
  const pool = {
    call: async (_env: unknown, tag: string, payload: any) => {
      if (tag === "server.getSettings") return structuredClone(settings);
      if (tag !== "server.updateSettings") throw new Error(`unexpected ${tag}`);
      writes.push(structuredClone(payload));
      const overrides = { ...settings.projectSettingsOverrides };
      for (const [id, entry] of Object.entries<any>(payload.patch.projectSettingsOverrides)) {
        const { providerInstances: _dropped, ...rest } = entry;
        overrides[id] = drops ? rest : entry;
      }
      settings = { ...settings, projectSettingsOverrides: overrides };
      return structuredClone(settings);
    },
  };
  return { pool, writes, now: () => settings };
}

test("a bot's Project has the other organizations' accounts switched off, so T3 refuses them before a turn starts", async () => {
  const t3 = fakeT3({
    providerInstances: { claudeAgent: {}, "claudeAgent_kinbot-company": {}, codex: {} },
    textGenerationModelSelection: { instanceId: "codex", model: "gpt" },
    projectSettingsOverrides: { "p-bia": { providerInstances: { codex: { enabled: false } }, mcpServers: {} } },
  });
  const company = new Set([COMPANY.instanceId]);
  const held = await holdProviderInstancesToOrg({
    pool: t3.pool,
    environmentId: "local",
    projectId: "p-bia",
    instances: ["claudeAgent"],
    allowed: () => company,
    held: null,
    textModel: COMPANY,
  });
  const project = t3.now().projectSettingsOverrides["p-bia"];
  assert.deepEqual(project.providerInstances, { codex: { enabled: false }, claudeAgent: { enabled: false } });
  assert.deepEqual(project.mcpServers, {}, "the rest of the project's entry is kept");
  assert.deepEqual(project.textGenerationModelSelection, COMPANY, "titles are written on its own account");
  assert.deepEqual(held, { instances: ["claudeAgent"], text: COMPANY }, "the owner's own switch is not Kinbot's");
  // Nothing changed: T3 isn't written again.
  const again = await holdProviderInstancesToOrg({
    pool: t3.pool,
    environmentId: "local",
    projectId: "p-bia",
    instances: [],
    allowed: () => company,
    held,
    textModel: COMPANY,
  });
  assert.deepEqual(again, held);
  assert.equal(t3.writes.length, 1);
  // Back to one organization: only what Kinbot set is undone.
  const released = await holdProviderInstancesToOrg({
    pool: t3.pool,
    environmentId: "local",
    projectId: "p-bia",
    instances: [],
    allowed: () => null,
    held,
  });
  assert.deepEqual(released, { instances: [] });
  const after = t3.now().projectSettingsOverrides["p-bia"];
  assert.deepEqual(after.providerInstances, { codex: { enabled: false } });
  assert.equal(after.textGenerationModelSelection, undefined);
});

test("an older T3 without per-project accounts is left to the guard; one that drops the switch is not counted on", async () => {
  const older = fakeT3({ projectSettingsOverrides: {} });
  assert.equal(
    await holdProviderInstancesToOrg({
      pool: older.pool,
      environmentId: "local",
      projectId: "p-bia",
      instances: ["claudeAgent"],
      allowed: () => new Set(),
      held: null,
    }),
    false,
  );
  const dropping = fakeT3({ providerInstances: { claudeAgent: {} }, projectSettingsOverrides: {} }, { drops: true });
  await assert.rejects(
    holdProviderInstancesToOrg({
      pool: dropping.pool,
      environmentId: "local",
      projectId: "p-bia",
      instances: [],
      allowed: () => new Set(),
      held: null,
    }),
    { status: 502 },
  );
});

test("what Kinbot holds in each project is kept in the private file, well formed only", async (t) => {
  const store = createConnectionsStore(path.join(tempDir(t), CONNECTIONS_FILE));
  const key = heldKey(null, "p-bia");
  assert.equal(key, "local:p-bia");
  await store.setHeld(key, { instances: ["claudeAgent"], text: COMPANY });
  await store.setFallbackBefore({ instanceId: "claudeAgent", model: "haiku" });
  assert.deepEqual(store.read().held, { [key]: { instances: ["claudeAgent"], text: COMPANY } }, "kept by other writes");
  await store.setHeld(key, null);
  assert.equal(store.read().held, undefined);
  assert.deepEqual(
    parseConnections({ held: { "local:p": { instances: ["ok", "bad id!"] }, "../x": { instances: ["a"] } } }).held,
    undefined,
    "a bad id spoils the list",
  );
});

test("a new MCP server is never on in another organization's bot project, even for a moment", async () => {
  const t3 = fakeT3({
    mcpServers: { github: { enabled: false } },
    projectSettingsOverrides: { "p-bia": { mcpServers: {} } },
  });
  // Saved off for everyone first: the project still gets its own switch, so turning it on later doesn't reach it.
  assert.equal(
    await holdMcpServersToOrg({
      pool: t3.pool,
      environmentId: "local",
      projectId: "p-bia",
      allowed: () => new Set(),
    }),
    1,
  );
  assert.deepEqual(t3.now().projectSettingsOverrides["p-bia"].mcpServers, { github: { enabled: false } });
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

test("MCP: a project's servers follow the organization of its bot, not the tab's; a new one stays off if T3 can't hold it", async (t) => {
  const servers: Record<string, { enabled: boolean }> = { github: { enabled: true }, slack: { enabled: true } };
  const saved: string[] = [];
  const mcp = {
    list: async () => ({ supported: true, servers: { ...servers }, projects: {} }),
    save: async (name: string, input: { enabled?: boolean } | null) => {
      saved.push(`save ${name} ${input?.enabled === false ? "off" : "on"}`);
      if (input) servers[name] = { enabled: input.enabled !== false };
      return { supported: true };
    },
    saveProject: async (project: string, name: string) => (saved.push(`project ${project} ${name}`), { ok: true }),
    verify: async () => ({ ok: true }),
  };
  const changed: (string | undefined)[] = [];
  let holds = true;
  const scope = (allowed: string[]): McpOrgScope => ({
    allows: (name) => allowed.includes(name) || !(name in servers),
    claim: async () => {},
    holdAll: async () => holds,
    changed: (projectId) => void changed.push(projectId),
  });
  const routes = createMcpRoutes({
    mcp: mcp as never,
    events: { emit: () => {} } as never,
    send,
    readBody,
    requireJson: () => {},
    // p-bia is the Company bot's project, whatever tab asks; the tab's organization otherwise.
    scope: async (req, _env, projectId) =>
      projectId === "p-bia"
        ? scope(["slack"])
        : req.headers["x-kinbot-organization"] === "company"
          ? scope(["slack"])
          : scope(["github", "slack"]),
  });
  const ask = await serve(t, routes.handle);
  // From the Personal tab, the Company bot's project still can't have Personal's server on.
  assert.equal((await ask("PUT", "/api/mcp/projects/p-bia/servers/github", { enabled: true }, "personal")).status, 409);
  assert.equal((await ask("PUT", "/api/mcp/projects/p-ana/servers/github", { enabled: true }, "personal")).status, 200);
  assert.deepEqual(changed, ["p-ana"], "a project's switch is held to its bot's organization again after it changes");
  // Checking another organization's server (and its saved secrets) is refused.
  assert.equal(
    (await ask("POST", "/api/mcp/verify", { name: "github", input: { enabled: true } }, "company")).status,
    409,
  );
  assert.equal(
    (await ask("POST", "/api/mcp/verify", { name: "slack", input: { enabled: true } }, "company")).status,
    200,
  );
  // A new server: saved off, held off in the other organizations' projects, then on. One T3 couldn't hold stays off.
  saved.length = 0;
  assert.equal((await ask("PUT", "/api/mcp/servers/notion", { url: "https://notion" }, "company")).status, 200);
  assert.deepEqual(saved, ["save notion off", "save notion on"]);
  holds = false;
  saved.length = 0;
  const kept = await ask("PUT", "/api/mcp/servers/linear", { url: "https://linear" }, "company");
  assert.equal(kept.body.keptOff, true);
  assert.deepEqual(saved, ["save linear off"]);
  assert.equal(servers.linear!.enabled, false);
});

const slackOnly = (names: string[]) => new Set(names.filter((name) => name === "slack"));
test("MCP: a machine's servers are scoped by that machine's list, and an unreadable list allows none", () => {
  const company = slackOnly;
  const remote = serverScope({ servers: { slack: {}, "only-there": {} } }, company)!;
  assert.equal(remote("only-there"), false, "a server only another machine has is limited too");
  assert.equal(remote("slack"), true);
  assert.equal(remote("project-own"), true, "a project's own server is its bot's");
  assert.equal(serverScope(null, company)!("slack"), false);
  assert.equal(
    serverScope({ servers: { slack: {} } }, () => null),
    null,
  );
});

test("a bot made from a project can only join the first organization", () => {
  assert.equal(adoptedMayJoin({ ids: ["org_aaaaaaaaaaaa"] }, "org_aaaaaaaaaaaa"), true);
  assert.equal(adoptedMayJoin({ ids: ["org_aaaaaaaaaaaa", "org_bbbbbbbbbbbb"] }, "org_aaaaaaaaaaaa"), true);
  assert.equal(adoptedMayJoin({ ids: ["org_aaaaaaaaaaaa", "org_bbbbbbbbbbbb"] }, "org_bbbbbbbbbbbb"), false);
});

test("a deleted organization's connections and Executor file go with it; a partly refused change still applies", async (t) => {
  const { store, company, connections, link } = setup(t);
  const deleted: string[] = [];
  const routes = createOrganizationRoutes({
    store: () => store,
    send,
    readBody,
    requireJson: () => {},
    contents: async () => ({ bots: [], rooms: [] }),
    onDelete: async (id) => void deleted.push(id),
  });
  let changes = 0;
  const connectionRoutes = createConnectionsRoutes({
    organizations: () => store,
    connections,
    link,
    known: async () => ({ instances: [PERSONAL.instanceId, COMPANY.instanceId], servers: ["github"] }),
    changed: () => void changes++,
    send,
    readBody,
    requireJson: () => {},
  });
  const ask = await serve(t, async (req, res, url) =>
    (await connectionRoutes.handle(req, res, url)) ? true : routes.handle(req, res, url),
  );
  const first = link.layout().ids[0]!;
  await connections.setChoice(link.layout(), first, "mcp", { ids: ["github"] });
  // The AI account is saved, the server is the first's: 409, but the bots' switches follow what was saved.
  const partly = await ask("PUT", `/api/organizations/${company}/connections`, {
    ai: { ids: [COMPANY.instanceId] },
    mcp: { ids: ["github"] },
  });
  assert.equal(partly.status, 409);
  assert.equal(changes, 1);
  assert.deepEqual(connections.read().organizations[company!]?.ai, { ids: [COMPANY.instanceId] });
  store.forgetBot("bia");
  assert.equal((await ask("DELETE", `/api/organizations/${company}`)).status, 200);
  assert.deepEqual(deleted, [company]);
});
