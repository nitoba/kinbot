// What writes to the action log (stage 4) besides the organizations' own routes: the server owner's requests on T3's socket
// (through the real proxy), a bot's routines and Vault saves, the Vault's and the organizations' routes. Each entry's actor is
// who did it, and nothing of a prompt, a title, a command or a value is kept.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { ACTION_LOG_DB, createActionLog, installActionLog } from "./action-log.mts";
import { createActionLogWire, type ActionLogWireDeps } from "./action-log-wire.mts";
import { request } from "./fake-gate.mts";
import { createOrganizationRoutes } from "./organization-routes.mts";
import { createConnectionsRoutes } from "./organization-connections-routes.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { createVaultRoutes } from "./routes/vault.mts";
import { upgradeT3 } from "./t3-proxy.mts";
import { routineChange } from "./t3-tools-proxy.mts";
import type { Principal } from "./principal.mts";

const ORG = "org_aaaaaaaaaaaa";
const CANARY = "CANARY-91be";

function installed(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "action-log-wire-"));
  const log = createActionLog({
    keysDir: dir,
    owner: () => ({ id: "ana", name: "Ana" }),
    person: (id) => (id === "ana" ? { name: "Ana", color: null } : { name: "Bruno", color: null }),
    botName: (slug) => (slug === "fin" ? "Fin" : null),
  });
  installActionLog(log);
  t.after(() => {
    installActionLog(null);
    log.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    log,
    lines: (org = ORG) =>
      log
        .page(org)
        .entries.toReversed()
        .map((entry) => [entry.actor.name, entry.kind, entry.subject?.name ?? null, entry.details]),
    bytes: () =>
      readdirSync(dir)
        .filter((name) => name.startsWith(ACTION_LOG_DB))
        .map((name) => readFileSync(path.join(dir, name), "latin1"))
        .join(""),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

const wireDeps = (over: Partial<ActionLogWireDeps> = {}): ActionLogWireDeps => ({
  principal: () => null,
  botOrg: (slug) => (slug === "fin" ? ORG : null),
  roomOrg: (id) => (id === "r1" ? ORG : null),
  vaultItemOrg: () => ORG,
  currentOrg: () => ORG,
  bots: async () => [{ slug: "fin", name: "Fin", projectId: "p-fin" }],
  rooms: async () => [{ id: "r1", name: "Financeiro", members: [{ slug: "fin", threadId: "t-room" }] }],
  privateThread: async (threadId) => threadId === "t-private",
  threadBot: async (threadId) => (threadId === "t-main" || threadId === "t-private" ? "fin" : null),
  waitingKind: async (_env, _thread, requestId) => (requestId === "gone" ? null : "command"),
  routine: (id) => (id === "task-1" ? { projectId: "p-fin" } : undefined),
  ...over,
});

/** A T3 that answers each request with success, or with failure when its payload says `fail`. */
async function proxied(t: TestContext, wire: ReturnType<typeof createActionLogWire>) {
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => upstream.on("listening", resolve));
  upstream.on("connection", (socket) =>
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      const exit = message.payload?.fail ? { _tag: "Failure", cause: [] } : { _tag: "Success", value: {} };
      socket.send(JSON.stringify({ _tag: "Exit", requestId: message.id, exit }));
    }),
  );
  const t3Port = (upstream.address() as AddressInfo).port;
  const gateway = http.createServer();
  gateway.on(
    "upgrade",
    (req, socket, head) =>
      void upgradeT3(req, socket, head, new URL(req.url!, "http://x"), {
        authed: async () => true,
        resolveEnvironment: async () => ({ baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }),
        previewGate: (() => ({ ok: true })) as never,
        streams: {} as never,
        watch: wire.t3Watch,
      }),
  );
  const port = await new Promise<number>((resolve) =>
    gateway.listen(0, "127.0.0.1", () => resolve((gateway.address() as AddressInfo).port)),
  );
  const client = new WebSocket(`ws://127.0.0.1:${port}/t3/ws`);
  await new Promise((resolve) => client.on("open", resolve));
  t.after(() => {
    client.terminate();
    upstream.close();
    gateway.closeAllConnections();
    gateway.close();
  });
  let next = 0;
  return async (tag: string, payload: object) => {
    const answered = new Promise((resolve) => client.once("message", resolve));
    client.send(JSON.stringify({ _tag: "Request", id: String(++next), tag, payload, headers: [] }));
    await answered;
    await tick();
  };
}

test("the owner's routines and approvals on T3's socket are written when T3 does them, and never a private chat's", async (t) => {
  const { lines, bytes } = installed(t);
  const call = await proxied(t, createActionLogWire(wireDeps()));
  const words = { title: `${CANARY} title`, prompt: `${CANARY} prompt` };
  await call("scheduledTasks.upsert", { projectId: "p-fin", ...words });
  await call("scheduledTasks.upsert", { id: "task-1", requireExisting: true, projectId: "p-fin", ...words });
  await call("scheduledTasks.setEnabled", { id: "task-1", enabled: false });
  await call("scheduledTasks.delete", { id: "task-1" });
  await call("scheduledTasks.upsert", { projectId: "p-fin", fail: true }); // T3 refused it
  await call("scheduledTasks.upsert", { projectId: "p-somebody-else" }); // no bot's
  await call("scheduledTasks.runNow", { id: "task-1" });
  const respond = (threadId: string, requestId: string, decision: string, extra: object = {}) =>
    call("orchestration.dispatchCommand", { type: "runtime-request.respond", threadId, requestId, decision, ...extra });
  await respond("t-room", "1", "accept", { note: CANARY });
  await respond("t-main", "2", "decline");
  await respond("t-main", "gone", "acceptAlways");
  await respond("t-private", "3", "accept");
  await respond("t-coding", "4", "accept"); // nobody's conversation here
  await respond("t-room", "5", "accept", { fail: true });
  await call("orchestration.dispatchCommand", {
    type: "runtime-request.respond",
    threadId: "t-main",
    requestId: "6",
    answers: { q: CANARY },
  });
  assert.deepEqual(lines(), [
    ["Ana", "routine.created", null, { bot: "Fin" }],
    ["Ana", "routine.changed", null, { bot: "Fin" }],
    ["Ana", "routine.changed", null, { bot: "Fin", on: false }],
    ["Ana", "routine.deleted", null, { bot: "Fin" }],
    ["Ana", "approval.approved", null, { what: "command", bot: "Fin", room: "Financeiro" }],
    ["Ana", "approval.denied", null, { what: "command", bot: "Fin" }],
    ["Ana", "approval.approved", null, { what: "other", bot: "Fin", always: true }],
  ]);
  assert.ok(!bytes().includes(CANARY));
});

test("a bot's routines, card refreshes and Vault saves are its own doing", async (t) => {
  const { lines, bytes, log } = installed(t);
  const wire = createActionLogWire(wireDeps());
  assert.deepEqual(routineChange("schedule_task", { title: CANARY }), { change: "created", enabled: null });
  assert.deepEqual(routineChange("schedule_task", { scheduledTaskId: "x", enabled: false }), {
    change: "changed",
    enabled: false,
  });
  assert.deepEqual(routineChange("delete_scheduled_task", { scheduledTaskId: "x" }), {
    change: "deleted",
    enabled: null,
  });
  assert.equal(routineChange("run_scheduled_task_now", { taskId: "x" }), null);
  wire.botRoutine("fin", "created", null);
  await tick();
  await wire.asBot("fin", () => wire.cardRoutine("fin", "created", null));
  await wire.cardRoutine("fin", "deleted", null); // outside a tool call: the owner's page
  wire.botSaved("fin", { id: "v1", title: "Banco", domain: "banco.example", password: CANARY } as never, false);
  assert.deepEqual(lines(), [
    ["Fin", "routine.created", null, { bot: "Fin" }],
    ["Fin", "routine.created", null, { bot: "Fin" }],
    ["Ana", "routine.deleted", null, { bot: "Fin" }],
    ["Fin", "vault.added", "Banco", {}],
  ]);
  assert.equal(log.page(ORG).entries[0]!.actor.bot, true);
  assert.ok(!bytes().includes(CANARY));
});

test("a request's entry names the person the gatekeeper saw, or the owner", async (t) => {
  const { lines } = installed(t);
  let who: Principal | null = { kind: "person", personId: "bruno", memberships: [] };
  const wire = createActionLogWire(wireDeps({ principal: () => who }));
  const { req } = request("PUT", "/api/bots/fin/vault");
  wire.note(req, ORG, { kind: "vault.granted", subject: { name: "Fin" }, details: { count: 2 } });
  who = null;
  wire.note(req, ORG, { kind: "vault.granted", subject: { name: "Fin" }, details: { all: true } });
  wire.note(req, null, { kind: "vault.exported" }); // no organization, no entry
  assert.deepEqual(lines(), [
    ["Bruno", "vault.granted", "Fin", { count: 2 }],
    ["Ana", "vault.granted", "Fin", { all: true }],
  ]);
});

/** One request through a module's routes, with `body`. */
async function through(
  routes: { handle: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean> },
  method: string,
  address: string,
) {
  const { req, url } = request(method, address);
  assert.equal(await routes.handle(req, {} as ServerResponse, url), true);
}

const appName = async () => "Gmail";
const appConnectionOf = (id: string, status: string) => ({ id, appId: "gmail", status });
test("an app is in the log once its sign-in is done, by whoever started it, and never when it is given up", async (t) => {
  const { lines } = installed(t);
  let who: Principal = { kind: "person", personId: "bruno", memberships: [] };
  const wire = createActionLogWire(wireDeps({ principal: () => who }));
  const { req } = request("POST", "/api/executor/apps/gmail/connections");
  await wire.appConnection(req, appConnectionOf("c1", "pending"), appName, ORG);
  await wire.appConnection(req, appConnectionOf("c2", "pending"), appName, ORG);
  assert.deepEqual(lines(), []);
  who = { kind: "server-owner", personId: "ana" }; // someone else's page asks how it is going
  await wire.appConnection(req, appConnectionOf("c1", "pending"), appName);
  await wire.appConnection(req, appConnectionOf("c1", "completed"), appName);
  await wire.appConnection(req, appConnectionOf("c1", "completed"), appName); // asked again: written once
  await wire.appConnection(req, appConnectionOf("c2", "cancelled"), appName);
  await wire.appConnection(req, appConnectionOf("c2", "completed"), appName);
  await wire.appConnection(req, appConnectionOf("c3", "completed"), appName); // never started here
  assert.deepEqual(lines(), [["Bruno", "connection.connected", "Gmail", { connection: "app" }]]);
});

test("the Vault's routes write what was saved, removed, imported and exported by name, never a value", async (t) => {
  const { lines, bytes } = installed(t);
  const wire = createActionLogWire(wireDeps());
  const item = { id: "v1", title: "Gmail da empresa", domain: "google.com", username: `${CANARY}@x.com` };
  let body: unknown = {};
  const vault = {
    list: async () => [item],
    get: async () => item,
    create: async () => item,
    update: async () => item,
    remove: async () => ({ ok: true }),
    importItems: async () => ({ added: 2, updated: 1, skipped: 0, addedIds: [] }),
    exportCsv: async () => `password\n${CANARY}`,
  };
  const routes = createVaultRoutes({
    vault: vault as never,
    send: () => {},
    readBody: async () => body as never,
    requireJson: () => {},
    note: wire.vaultNote,
  });
  body = { password: CANARY };
  await through(routes, "POST", "/api/vault");
  await through(routes, "PUT", "/api/vault/v1");
  await through(routes, "DELETE", "/api/vault/v1");
  body = { items: [{ password: CANARY }] };
  await through(routes, "POST", "/api/vault/import");
  await through(routes, "GET", "/api/vault/export.csv");
  await through(routes, "GET", "/api/vault/v1?reveal=1"); // looking changes nothing
  assert.deepEqual(lines(), [
    ["Ana", "vault.added", "Gmail da empresa", {}],
    ["Ana", "vault.changed", "Gmail da empresa", {}],
    ["Ana", "vault.removed", "Gmail da empresa", {}],
    ["Ana", "vault.imported", null, { count: 3 }],
    ["Ana", "vault.exported", null, {}],
  ]);
  assert.ok(!bytes().includes(CANARY));
});

test("the owner's changes to an organization and to what it connects are written", async (t) => {
  const { log, dir } = installed(t);
  const store = openOrganizationsStore(dir);
  t.after(() => store.close());
  const first = store.placeUnowned({ bots: [], rooms: [] }).organization.id;
  let body: Record<string, unknown> = {};
  const answers: number[] = [];
  const common = {
    send: (_res: ServerResponse, status: number) => void answers.push(status),
    readBody: async () => body,
    requireJson: () => {},
  };
  const organizations = createOrganizationRoutes({ store: () => store, ...common });
  body = { name: "Empresa", color: "teal" };
  await through(organizations, "POST", "/api/organizations");
  const made = store.list().at(-1)!.id;
  body = { name: "Acme" };
  await through(organizations, "PATCH", `/api/organizations/${made}`);
  await through(organizations, "PATCH", `/api/organizations/${made}`); // the same name: nothing
  const kinds = (org: string) =>
    log
      .page(org)
      .entries.toReversed()
      .map((entry) => [entry.actor.name, entry.kind, entry.subject?.name ?? null, entry.details]);
  assert.deepEqual(kinds(made), [
    ["Ana", "org.created", null, {}],
    ["Ana", "org.changed", null, { field: "name" }],
  ]);

  let gmail = false;
  const view = () => ({
    ai: { kind: "own", ids: gmail ? [] : ["codex"], available: [] },
    mcp: { kind: "own", ids: gmail ? ["gmail"] : [], available: [] },
    executor: { kind: gmail ? "own" : "none", configured: gmail },
  });
  const connections = createConnectionsRoutes({
    organizations: () => store,
    connections: { setChoice: async () => ((gmail = true), true), setExecutorShared: async () => true } as never,
    link: { view, layout: () => ({ ids: [first] }) } as never,
    known: async () => ({ instances: [], servers: [] }),
    changed: () => {},
    ...common,
  });
  body = { mcp: { ids: ["gmail"] } };
  await through(connections, "PUT", `/api/organizations/${made}/connections`);
  assert.deepEqual(kinds(made).slice(2), [
    ["Ana", "connection.disconnected", "codex", { connection: "ai" }],
    ["Ana", "connection.connected", "gmail", { connection: "mcp" }],
    ["Ana", "connection.connected", null, { connection: "executor" }],
  ]);
});
