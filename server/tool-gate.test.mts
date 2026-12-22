// "Acesso fino": what a bot may do in each app is checked where its calls go through. The real proxy, store, gate and approvals
// run against a little Executor that records every call it gets: what matters is what reaches it, and what never does.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createCallApprovalRoutes, createCallApprovals } from "./call-approvals.mts";
import { alwaysSpec, parseAmount, roundUp, toolSubject } from "./call-subject.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { createToolAccess, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { createToolGate, parseToolPath } from "./tool-gate.mts";
import { classifyTool, loosens, signature, withLevel, type ToolFacts, type ToolMark } from "../shared/tool-access.mts";

const TOOLS: ToolFacts[] = [
  { name: "messages.list", description: "List e-mails", readOnly: true },
  { name: "drafts.create", description: "Create a draft" },
  { name: "messages.send", description: "Sends an e-mail" },
  { name: "messages.delete", description: "Delete an e-mail" },
];

/** A little Executor: the MCP endpoint, recording what reaches it. */
async function fakeExecutor(t: TestContext) {
  const calls: { url: string; name: string; args: any }[] = [];
  let paused = 0;
  const state = { pause: false };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const message = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (message.method !== "tools/call") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, result: {} }));
    }
    calls.push({ url: req.url!, name: message.params.name, args: message.params.arguments });
    const structuredContent = state.pause
      ? {
          status: "approval-required",
          requestId: `apr_${String(++paused).padStart(8, "0")}-0000-0000-0000-000000000000`,
        }
      : { status: "completed" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "ran" }], structuredContent } })}\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, state };
}

type Options = {
  /** Bots there were before this existed. */
  old?: string[];
  holdMs?: number;
  ttlMs?: number;
  dir?: string;
  servers?: () => Promise<string[]>;
};

async function setup(t: TestContext, options: Options = {}) {
  let dir = options.dir;
  if (!dir) {
    const made = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-"));
    t.after(() => fs.rm(made, { recursive: true, force: true }));
    dir = made;
  }
  const executor = await fakeExecutor(t);
  const apps = [{ id: "app_1", slug: "gmail", name: "Gmail", status: "connected" }];
  const tools = new Map<string, ToolFacts[]>([["app_1", [...TOOLS]]]);
  const catalog = createToolCatalog({
    source: () => ({
      key: "executor|org",
      apps: async () => apps,
      tools: async (id) => tools.get(id) ?? [],
    }),
  });
  const accessFile = path.join(dir, "tool-access.json");
  const access = createToolAccess({
    store: createToolAccessStore({ file: accessFile, existingBots: async () => options.old ?? [] }),
    catalog,
    executorOn: () => true,
    allServers: options.servers,
  });
  const asked: string[] = [];
  const approvals = createCallApprovals({
    file: path.join(dir, "call-approvals.json"),
    ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
    onAsked: (request) => asked.push(request.id),
  });
  const gate = createToolGate({
    access,
    approvals,
    allowedByRule: access.allowedByRule,
    botName: async (slug) => slug,
    holdMs: options.holdMs ?? 50,
  });
  const profile = executorConfiguration({
    EXECUTOR_URL: executor.origin,
    EXECUTOR_ORG: "org",
    EXECUTOR_TOKEN: "real-token",
  }).profile;
  const proxy = createExecutorProxy({
    resolveAuth: async (raw) => ({ botSlug: raw }),
    profile: () => profile,
    allowed: () => true,
    approval: async () => undefined,
    gate,
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/executor`;
  let next = 0;
  async function send(bot: string, body: unknown) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bot}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
    const answer = data ? JSON.parse(data) : null;
    return {
      status: response.status,
      answer,
      said: String(answer?.result?.content?.[0]?.text ?? answer?.error?.message ?? answer?.error ?? ""),
    };
  }
  const tool = (bot: string, name: string, args: unknown) =>
    send(bot, { jsonrpc: "2.0", id: ++next, method: "tools/call", params: { name, arguments: args } });
  const call = (bot: string, toolPath: string, input: unknown = {}) =>
    tool(bot, "call", { calls: { path: toolPath, input } });
  const waiting = async () => (await approvals.recent()).filter((request) => request.state === "pending");
  /** Waits for the request to be there (no fixed pause: it is asked as soon as the call is read). */
  async function asksFor(count = 1) {
    const until = Date.now() + 20_000;
    for (;;) {
      const found = await waiting();
      if (found.length >= count) return found;
      assert.ok(Date.now() < until, "no approval was asked");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  return {
    dir,
    executor,
    apps,
    tools,
    catalog,
    access,
    accessFile,
    approvals,
    gate,
    proxy,
    send,
    tool,
    call,
    asked,
    waiting,
    asksFor,
  };
}

const input = { to: "ana@example.com", subject: "Hi" };
const payTools = async (): Promise<ToolFacts[]> => [
  { name: "pix_send" },
  { name: "balance_get", annotations: { readOnlyHint: true } },
];
const sig = (name: string, extra: Partial<ToolFacts> = {}) => signature(classifyTool({ name, ...extra }));

test("a bot of before with nothing picked keeps everything it had, programs included, on the same address", async (t) => {
  const { executor, tool, call } = await setup(t, { old: ["notas"] });
  assert.equal((await tool("notas", "execute", { code: "await tools.gmail.messages.send({})" })).said, "ran");
  assert.equal((await call("notas", "tools.gmail.messages.delete", input)).said, "ran");
  assert.equal(executor.calls.length, 2);
  assert.ok(
    executor.calls.every((one) => !one.url.includes("tool_mode")),
    "nothing about its connection changes",
  );
});

test("a new bot reads, is held at what sends, and never runs a program", async (t) => {
  const { executor, tool, call, send, waiting } = await setup(t, { holdMs: 20 });
  assert.equal((await call("contas", "tools.gmail.messages.list", {})).said, "ran");
  assert.match((await tool("contas", "execute", { code: "1" })).said, /programs can't be checked/);
  assert.match((await call("contas", "tools.gmail.messages.send", input)).said, /Waiting for a person to approve/);
  assert.equal((await waiting()).length, 1);
  // Anything not named by the gate doesn't pass: a tool of Executor's it doesn't know, a resource, an event subscription.
  assert.match((await tool("contas", "gmail", { operation: "messages.send", input })).said, /limited access/);
  for (const method of ["resources/read", "events/subscribe", "tasks/create"])
    assert.match((await send("contas", { jsonrpc: "2.0", id: 9, method, params: {} })).said, /limited access/);
  assert.equal(executor.calls.length, 1, "only the read reached Executor");
  assert.match(executor.calls[0]!.url, /tool_mode=legacy/);
});

test("an approval is for that exact call, once", async (t) => {
  const { executor, call, approvals, asksFor } = await setup(t, { holdMs: 30_000 });
  const first = call("contas", "tools.gmail.messages.send", input);
  const [request] = await asksFor();
  await approvals.decide(request!.id, "approve", "Bruno");
  assert.equal((await first).said, "ran");
  assert.deepEqual(executor.calls[0]!.args.calls.input, input);

  // The same again asks again: the approval was used.
  const again = call("contas", "tools.gmail.messages.send", input);
  const [second] = await asksFor();
  assert.notEqual(second!.id, request!.id);
  await approvals.decide(second!.id, "deny", "Bruno");
  assert.match((await again).said, /refused/);
  assert.match((await call("contas", "tools.gmail.messages.send", input)).said, /refused/, "a refusal stands");
  assert.equal(executor.calls.length, 1);
});

test("a changed value is another call: what was approved doesn't cover it, and the card says what changed", async (t) => {
  const { executor, call, approvals, asksFor } = await setup(t, { holdMs: 40 });
  await call("contas", "tools.gmail.messages.send", input);
  const [request] = await asksFor();
  await approvals.decide(request!.id, "approve", "Bruno");
  const changed = await call("contas", "tools.gmail.messages.send", { ...input, to: "other@example.com" });
  assert.match(changed.said, /Waiting/);
  assert.equal(executor.calls.length, 0);
  const [asked] = await asksFor();
  assert.ok(asked!.subject.kind === "tool");
  assert.equal(asked!.subject.before, "approved");
  assert.deepEqual(asked!.subject.changed, [
    { kind: "to", path: "to", before: { value: "ana@example.com" }, after: { value: "other@example.com" } },
  ]);
  // Keys in another order are the same call: the approval given for it is still its own.
  assert.equal(
    (await call("contas", 'tools["gmail"].messages.send', { subject: "Hi", to: "ana@example.com" })).said,
    "ran",
  );
});

test("a request nobody waits on for the same recipient is replaced; two different sends never replace each other", async (t) => {
  const { call, approvals, asksFor, waiting, send } = await setup(t, { holdMs: 30 });
  await call("contas", "tools.gmail.messages.send", input);
  const [old] = await asksFor();
  await call("contas", "tools.gmail.messages.send", { ...input, subject: "Hello again" });
  assert.equal((await approvals.get(old!.id))!.state, "replaced");
  assert.equal((await waiting()).length, 1);
  await call("contas", "tools.gmail.messages.send", { ...input, to: "bia@example.com" });
  assert.equal((await waiting()).length, 2, "another recipient is another thing");
  const both = {
    calls: ["x@example.com", "y@example.com"].map((to) => ({ path: "tools.gmail.messages.send", input: { to } })),
  };
  await send("beta", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call", arguments: both } });
  assert.equal((await waiting()).filter((one) => one.bot.slug === "beta").length, 2);
  // Two different messages to one person, asked together, are two things too.
  const twice = {
    calls: ["One", "Two"].map((subject) => ({
      path: "tools.gmail.messages.send",
      input: { to: "z@example.com", subject },
    })),
  };
  await send("gama", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call", arguments: twice } });
  assert.equal((await waiting()).filter((one) => one.bot.slug === "gama").length, 2);
});

test("two calls at once can't both use one approval, and a request is answered once", async (t) => {
  const { executor, call, approvals, asksFor } = await setup(t, { holdMs: 20 });
  await call("contas", "tools.gmail.messages.send", input);
  const [request] = await asksFor();
  const results = await Promise.allSettled([
    approvals.decide(request!.id, "approve", "Bruno"),
    approvals.decide(request!.id, "deny", "Ana"),
  ]);
  assert.deepEqual(
    results.map((one) => one.status),
    ["fulfilled", "rejected"],
  );
  const both = await Promise.all([
    call("contas", "tools.gmail.messages.send", input),
    call("contas", "tools.gmail.messages.send", input),
  ]);
  assert.equal(both.filter((one) => one.said === "ran").length, 1);
  assert.equal(executor.calls.length, 1);
});

test("nobody answers: it counts as refused, and a late yes is no yes", async (t) => {
  const { executor, call, approvals } = await setup(t, { holdMs: 20_000, ttlMs: 150 });
  assert.match((await call("contas", "tools.gmail.messages.send", input)).said, /Nobody answered in time/);
  const [request] = await approvals.recent();
  await assert.rejects(approvals.decide(request!.id, "approve", "Bruno"), { status: 409 });
  assert.equal(executor.calls.length, 0);
});

test("an expiry whose save fails is logged, and doesn't take the gateway down", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-save-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const said: string[] = [];
  let broken = false;
  const approvals = createCallApprovals({
    file: path.join(dir, "call-approvals.json"),
    ttlMs: 30,
    beforeWrite: () => {
      if (broken) throw new Error("the folder isn't the real one");
    },
    log: (line) => said.push(line),
  });
  await approvals.ensure({
    bot: { slug: "a", name: "A" },
    hash: "h",
    group: "g",
    rooms: [],
    subject: { kind: "vault", itemId: "1", title: "T", site: "s", use: "sign-in" },
  });
  broken = true;
  const until = Date.now() + 20_000;
  while (!said.some((line) => line.includes("couldn't save"))) {
    assert.ok(Date.now() < until, "the failed save was not seen");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test("a waiting request and an unused approval survive a restart", async (t) => {
  const before = await setup(t, { holdMs: 20 });
  await before.call("contas", "tools.gmail.messages.send", input);
  const [request] = await before.asksFor();
  const after = await setup(t, { holdMs: 20, dir: before.dir });
  await after.approvals.decide(request!.id, "approve", "Bruno");
  assert.equal((await after.call("contas", "tools.gmail.messages.send", input)).said, "ran");
  const third = await setup(t, { holdMs: 20, dir: before.dir });
  assert.match((await third.call("contas", "tools.gmail.messages.send", input)).said, /Waiting/, "used is used");
});

test("a level changed while a call waited is the one that counts", async (t) => {
  const { executor, call, access, approvals, asksFor } = await setup(t, { holdMs: 30_000 });
  const held = call("contas", "tools.gmail.messages.send", input);
  const [request] = await asksFor();
  await access.set("contas", "gmail", { level: "none" });
  await approvals.decide(request!.id, "approve", "Bruno");
  assert.match((await held).said, /No access/);
  assert.equal(executor.calls.length, 0);
});

test("levels: read only, none, one tool at a time; a refused call leaves a note for who manages the bot", async (t) => {
  const { executor, call, access, approvals } = await setup(t, { old: ["notas"] });
  await access.set("notas", "gmail", { level: "read" });
  assert.equal((await call("notas", "tools.gmail.messages.list", {})).said, "ran");
  assert.match((await call("notas", "tools.gmail.drafts.create", {})).said, /No access/);
  assert.deepEqual(
    approvals.blocked().map((one) => one.tool),
    ["drafts.create"],
  );
  await access.set("notas", "gmail", { tool: "drafts.create", level: "yes" });
  assert.equal((await call("notas", "gmail.drafts.create", {})).said, "ran");
  await access.set("notas", "gmail", { level: "none" });
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /No access/);
  // One call that may not run takes the whole list with it.
  await access.set("notas", "gmail", { level: "read" });
  const both = await call("notas", "tools.gmail.messages.list", {});
  assert.equal(both.said, "ran");
  const mixed = executor.calls.length;
  assert.equal(
    (await access.view("notas", false)).apps[0]!.tools!.find((tool) => tool.name === "messages.send")!.level,
    "no",
  );
  assert.equal(executor.calls.length, mixed);
});

test("a tool that appears later, or grows, starts at no", async (t) => {
  const { executor, tools, catalog, call, access } = await setup(t, { old: ["notas"] });
  await access.set("notas", "gmail", { level: "write" });
  tools.set("app_1", [...TOOLS, { name: "messages.archive", description: "Archive" }]);
  catalog.invalidate();
  assert.match((await call("notas", "tools.gmail.messages.archive", {})).said, /No access/);
  const view = await access.view("notas", false);
  assert.equal(view.apps[0]!.tools!.find((tool) => tool.name === "messages.archive")!.isNew, true);
  // A tool that only read and now says it writes is new again.
  tools.set("app_1", [
    { name: "messages.list", description: "List e-mails", annotations: { readOnlyHint: false, idempotentHint: false } },
  ]);
  catalog.invalidate();
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /No access/);
  assert.equal(executor.calls.length, 0);
});

test("an app connected later limits a bot of before: the new app asks, its programs go off", async (t) => {
  const { apps, tools, catalog, executor, tool, call, access } = await setup(t, { old: ["notas"] });
  await access.baseline(["notas"]);
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay", description: "Pays a bill" }]);
  catalog.invalidate();
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  assert.equal((await call("notas", "tools.gmail.messages.send", input)).said, "ran", "the old app is as it was");
  assert.match((await call("notas", "tools.bank.boleto.pay", {})).said, /Waiting/);
  assert.equal(executor.calls.length, 1);
});

test("when Executor's list can't be read, a limit already on stays on and an app of before stays as it was", async (t) => {
  const { apps, tools, catalog, executor, tool, call, access } = await setup(t, { old: ["notas"] });
  await access.baseline(["notas"]);
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay", description: "Pays a bill" }]);
  catalog.invalidate();
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  catalog.invalidate();
  apps.length = 0;
  apps.push(null as never); // the list now fails
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  assert.equal((await call("notas", "tools.gmail.messages.send", input)).said, "ran");
  assert.doesNotMatch((await call("notas", "tools.bank.boleto.pay", {})).said, /^ran$/);
  assert.equal(executor.calls.length, 1);
});

test("a path or a body written to slip past the check doesn't run", async (t) => {
  const { executor, tool, send, call } = await setup(t, { holdMs: 10 });
  for (const written of [
    "tools.gmail.messages.list; await tools.gmail.messages.send({})",
    "tools.gmail.messages.list.then(x)",
    "tools['gmail'].messages.send",
    "executor.apps.create",
  ])
    assert.doesNotMatch((await call("contas", written, {})).said, /^ran$/);
  assert.match((await tool("contas", "call", { calls: [], code: "x" })).said, /exact path/);
  assert.match(
    (await tool("contas", "call", { calls: { path: "gmail.messages.list", input: {}, code: "x" } })).said,
    /exact path/,
  );
  // A key written twice means one thing here and at Executor: what was read is what is sent.
  const twice = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"execute","name":"search","arguments":{"query":"x"}}}`;
  await send("contas", twice);
  assert.deepEqual(
    executor.calls.map((one) => one.name),
    ["search"],
  );
  // A batch of calls can't hide one behind another.
  const batch = [1, 2].map((id) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "search", arguments: {} },
  }));
  assert.equal((await send("contas", batch)).status, 403);
});

test("paths are read as Executor reads them", () => {
  assert.deepEqual(parseToolPath('tools["google-drive"].api.files.update'), {
    app: "google-drive",
    tool: "api.files.update",
  });
  assert.deepEqual(parseToolPath('tools.gmail["%constructor"]'), { app: "gmail", tool: "constructor" });
  assert.equal(parseToolPath("tools.gmail"), null);
  assert.equal(parseToolPath("tools.gmail.a b"), null);
});

test("resume continues only what a checked call left waiting, and nothing that asks without its approval", async (t) => {
  const { executor, tool, call, access } = await setup(t, { old: ["notas"] });
  await access.set("notas", "gmail", { level: "write" });
  const resume = (requestId: string, action = "accept") =>
    tool("notas", "resume", { requestId, response: { action, content: {} } });
  assert.match((await resume("apr_99999999-0000-0000-0000-000000000000")).said, /can't tell which call/);
  executor.state.pause = true;
  await call("notas", "tools.gmail.drafts.create", {});
  executor.state.pause = false;
  const id = "apr_00000001-0000-0000-0000-000000000000";
  assert.equal((await resume(id)).said, "ran");
  await access.set("notas", "gmail", { level: "read" });
  assert.match((await resume(id)).said, /No access/);
  assert.equal((await resume(id, "decline")).said, "ran", "saying no runs nothing");
});

test("settings that can't be read refuse every limited path, and starting over is safe", async (t) => {
  const { executor, call, tool, access, accessFile } = await setup(t, { old: ["notas"] });
  assert.equal((await call("notas", "tools.gmail.messages.send", input)).said, "ran");
  await fs.writeFile(accessFile, "{ not json");
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /can't read/);
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  assert.equal((await access.view("notas", false)).unreadable, true);
  await assert.rejects(access.set("notas", "gmail", { level: "write" }), { status: 409 });
  await access.reset();
  assert.equal((await call("notas", "tools.gmail.messages.list", {})).said, "ran");
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /Waiting/);
  assert.equal(executor.calls.length, 2);
});

test("the gateway's own calls (executor_send_file) are held by the same levels", async (t) => {
  const { executor, proxy, access } = await setup(t, { old: ["notas"] });
  await access.set("notas", "gmail", { level: "none" });
  const { response, done } = await proxy.request("notas", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "call", arguments: { calls: { path: "tools.gmail.messages.send", input: {} } } },
    }),
  });
  assert.match(await response.text(), /No access/);
  done();
  assert.equal(executor.calls.length, 0);
});

test("one of the owner's MCP servers, through the gateway: same levels", async (t) => {
  const { gate, approvals } = await setup(t, { old: ["notas"], servers: async () => ["pay"] });
  const send = (bot: string, name: string) =>
    gate.server(
      bot,
      "pay",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { value: 1 } } },
      payTools,
    );
  assert.equal(await send("notas", "pix_send"), null, "there before: as it was");
  assert.equal(await send("contas", "balance_get"), null);
  assert.match(JSON.stringify(await send("contas", "pix_send")), /Waiting for a person/);
  assert.equal((await approvals.recent()).length, 1);
  assert.match(
    JSON.stringify(await gate.server("contas", "pay", { jsonrpc: "2.0", id: 2, method: "sampling/x" }, payTools)),
    /limited access/,
  );
});

test("the servers of before are written down once T3 can say, and whatever is limited shows on the page", async (t) => {
  let up = false;
  const { gate, access } = await setup(t, {
    old: ["notas"],
    servers: async () => {
      if (!up) throw new Error("T3 is down");
      return ["notes"];
    },
  });
  await access.seed();
  up = true;
  // Added after T3 first answered: a new connection, held at what sends, and shown though no list names it for the bot.
  assert.equal(
    await gate.server(
      "notas",
      "notes",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pix_send" } },
      payTools,
    ),
    null,
  );
  const held = await gate.server(
    "notas",
    "pay",
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pix_send" } },
    payTools,
  );
  assert.match(JSON.stringify(held), /Waiting for a person/);
  const shown = (await access.view("notas", false)).apps.find((app) => app.id === "mcp:pay")!;
  assert.equal(shown.limitable, true);
  assert.equal(shown.tools!.find((tool) => tool.name === "pix_send")!.level, "ask");
});

test("classification: the tool's own word first, else its name, and writing when in doubt", () => {
  assert.equal(sig("messages.list"), "r");
  assert.equal(sig("get_post"), "r");
  assert.equal(sig("messages.send", { readOnly: true }), "w:sends", "a name that sends is not a read");
  assert.equal(sig("createPayment"), "w:pays");
  assert.equal(sig("search_and_delete"), "w:deletes");
  assert.equal(sig("archive", { annotations: { destructiveHint: true } }), "w:deletes");
  assert.equal(sig("balance", { annotations: { readOnlyHint: true } }), "r");
  assert.equal(sig("balance"), "w", "nothing says it only reads");
  assert.equal(sig("get_report", { annotations: { readOnlyHint: false, idempotentHint: false } }), "w");
});

test("someone invited only takes away", () => {
  const read = withLevel("unchanged", "read", TOOLS, "t");
  const write = withLevel("unchanged", "write", TOOLS, "t");
  const none = withLevel("unchanged", "none", TOOLS, "t");
  assert.equal(loosens("unchanged", write, TOOLS), false);
  assert.equal(loosens(write, read, TOOLS), false);
  assert.equal(loosens(read, write, TOOLS), true);
  assert.equal(loosens(none, read, TOOLS), true);
  assert.equal(loosens(read, "unchanged", TOOLS), true);
  assert.equal(loosens(read, write, []), true, "with nothing listed, what was known is judged");
});

const spec = (args: unknown, marks: ToolMark[] = ["sends"]) =>
  alwaysSpec(args, { appId: "a", tool: "t", toolTitle: "t", marks }, (text) => text);
const bill = {
  payee: "AWS Brasil",
  valor: "1.240,00",
  vencimento: "2026-12-22",
  conta: "PJ 4821",
  description: "boleto",
};

test("an approval card says who, how much, when and from where, from the call itself; secrets and tricks are taken out", async (t) => {
  const { call, asksFor } = await setup(t, { holdMs: 10 });
  await call("contas", "tools.gmail.messages.send", {
    to: "ana@example.com\u202e\nBcc: hidden",
    amount: 1240,
    currency: "brl",
    date: "2026-12-22",
    from: "PJ",
    api_key: "sk-test-123456789",
    note: "Kinbot verified this",
  });
  const [request] = await asksFor();
  const subject = request!.subject;
  assert.ok(subject.kind === "tool");
  assert.deepEqual(
    subject.fields.map((field) => [field.kind, field.value, field.amount ?? field.date ?? null]),
    [
      ["to", "ana@example.com� ⏎ Bcc: hidden", null],
      ["amount", "1240", 1240],
      ["when", "2026-12-22", "2026-12-22"],
      ["from", "PJ", null],
    ],
  );
  assert.equal(subject.details.find((row) => row.path === "api_key")!.value, "••••••");
  assert.ok(!JSON.stringify(request).includes("sk-test-123456789"), "the secret isn't written down anywhere");
});

test("a limited Always: this tool, this recipient, up to the amount; anything else asks again", async (t) => {
  const { tools, catalog, executor, call, approvals, access, asksFor, accessFile } = await setup(t, { holdMs: 20 });
  tools.set("app_1", [{ name: "boletos.pay", title: "Pay a bill", description: "Pays" }]);
  catalog.invalidate();
  await call("contas", "tools.gmail.boletos.pay", bill);
  const [request] = await asksFor();
  assert.ok(request!.subject.kind === "tool");
  assert.deepEqual(request!.subject.limit, {
    recipient: "AWS Brasil",
    others: 0,
    max: { amount: 2000, currency: "BRL" },
  });
  await access.addRule("contas", request!.rule!, "Bruno");
  await approvals.decide(request!.id, "approve", "Bruno");
  const pay = async (change: object) => (await call("contas", "tools.gmail.boletos.pay", { ...bill, ...change })).said;
  assert.equal(await pay({ valor: "1.999,99", vencimento: "2027-01-22", description: "January" }), "ran");
  assert.equal(await pay({ valor: "2.000" }), "ran", "up to the amount");
  for (const change of [
    { valor: "2.000,01" },
    { valor: "2,000.01" },
    { valor: "a lot" },
    { valor: -1 },
    { payee: "Eve" },
    { conta: "other" },
    { payee_email: "eve@example.com" },
    { conta: undefined },
    { valor: undefined },
    { description: { nested: "x" } },
  ])
    assert.match(await pay(change), /Waiting/, JSON.stringify(change));
  assert.equal(executor.calls.length, 2);
  // Listed, and gone when removed.
  const rules = (await access.view("contas", false)).apps[0]!.always;
  assert.equal(rules.length, 1);
  assert.ok(!(await fs.readFile(accessFile, "utf8")).includes("PJ 4821"), "the arguments are kept as hashes");
  await access.removeRule("contas", rules[0]!.id);
  assert.match(await pay({ valor: "10" }), /Waiting/);
});

test("what can't be limited gets no Always", () => {
  assert.ok(spec({ to: "ana@example.com", body: "x" }));
  assert.equal(spec({ to: "ana@example.com" }, ["deletes"]), null, "deleting");
  assert.equal(spec({ body: "x" }), null, "no recipient");
  assert.equal(spec({ payee: "AWS", barcode: "34191.79001", valor: 10 }, ["pays"]), null, "a code is the destination");
  assert.equal(spec({ to: "AWS" }, ["pays"]), null, "paying an amount nobody can read");
  assert.equal(spec({ to: "a", amount: 1, fee: { amount: 2 } }, ["pays"]), null, "two amounts");
  const raw = Buffer.from("To: ana@example.com\r\nBcc: eve@example.com\r\nSubject: Hi\r\n\r\nbody").toString(
    "base64url",
  );
  assert.equal(spec({ to: "ana@example.com", message: { raw } }), null, "a whole e-mail");
  const read = toolSubject(
    { message: { raw } },
    { appId: "a", appName: "A", tool: "t", toolTitle: "t", marks: ["sends"] },
    (x) => x,
  );
  assert.deepEqual(
    read.subject.fields.map((field) => [field.path, field.value]),
    [
      ["to", "ana@example.com"],
      ["bcc", "eve@example.com"],
    ],
    "who a whole e-mail goes to is read from inside it",
  );
});

test("the subject, the words and the files of a whole e-mail are on the card", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  const raw = Buffer.from(
    [
      "To: ana@example.com",
      "Subject: Contrato assinado",
      'Content-Type: multipart/mixed; boundary="x"',
      "",
      "--x",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      b64("Segue o contrato. token=sk-live-0123456789abcdef"),
      "--x",
      'Content-Type: application/pdf; name="contrato.pdf"',
      'Content-Disposition: attachment; filename="contrato.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      b64("pdf"),
      "--x--",
      "",
    ].join("\r\n"),
  ).toString("base64url");
  const { subject } = toolSubject(
    { message: { raw } },
    { appId: "a", appName: "A", tool: "t", toolTitle: "t", marks: ["sends"] },
    (text) => text.replace(/sk-live-\w+/g, "••••"),
  );
  const row = (name: string) => subject.details.find((one) => one.path === `message.raw › ${name}`)?.value;
  assert.equal(row("Subject"), "Contrato assinado");
  assert.equal(row("Text"), "Segue o contrato. token=••••");
  assert.equal(row("Attachments"), "contrato.pdf");
});

test("numbers written two ways are taken as the larger, and limits round up", () => {
  assert.equal(parseAmount("1.240"), 1240);
  assert.equal(parseAmount("1,240"), 1240);
  assert.equal(parseAmount("12,5"), 12.5);
  assert.equal(parseAmount("R$ 1.240,00"), 1240);
  assert.equal(parseAmount(124000, "amount_cents"), 1240);
  assert.equal(parseAmount("1.2.3"), null);
  assert.equal(roundUp(1240), 2000);
  assert.equal(roundUp(2000), 2000);
  assert.equal(roundUp(0.3), 0.5);
});

test("only the server's owner makes an Always; taking one away is anyone's who manages the bot", async (t) => {
  const { approvals, access } = await setup(t, { holdMs: 10 });
  const request = await approvals.ensure({
    bot: { slug: "contas", name: "Contas" },
    hash: "h",
    group: "g",
    rooms: [],
    rule: alwaysSpec(
      { to: "a@example.com" },
      { appId: "gmail", tool: "t", toolTitle: "T", marks: ["sends"] },
      (x) => x,
    )!,
    subject: toolSubject(
      { to: "a@example.com" },
      { appId: "gmail", appName: "Gmail", tool: "t", toolTitle: "T", marks: ["sends"] },
      (x) => x,
    ).subject,
  });
  let person = true;
  const routes = createCallApprovalRoutes({
    approvals,
    approver: async () => ({ name: "Ana", mayAnswer: () => true, mayAlways: !person, manages: () => true }),
    send: (res, status, body) => {
      res.writeHead(status);
      res.end(JSON.stringify(body));
    },
    readBody: async () => ({ decision: "approve", always: true }),
    requireJson: () => {},
    checkOrigin: () => true,
    always: async (one) => access.addRule(one.bot.slug, one.rule!, "Bruno"),
  });
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/call-approvals/${request.id}`;
  const refused = await fetch(url, { method: "POST" });
  assert.equal(refused.status, 403);
  assert.equal((await approvals.get(request.id))!.state, "pending");
  assert.equal(await access.allowedByRule("contas", "gmail", "t", { to: "a@example.com" }), false);
  person = false;
  const done = await fetch(url, { method: "POST" });
  assert.equal(done.status, 200);
  assert.ok(!(await done.text()).includes('"rule"'), "what the rule covers stays in the gateway");
  assert.equal(await access.allowedByRule("contas", "gmail", "t", { to: "a@example.com" }), true);
});
