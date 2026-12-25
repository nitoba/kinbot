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
import { alwaysSpec, changes, covers, parseAmount, roundUp, toolSubject } from "./call-subject.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { createToolAccess, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { callKey, createToolGate } from "./tool-gate.mts";
import { parseToolPath } from "./tool-path.mts";
import {
  classifyTool,
  loosens,
  presetLevel,
  signature,
  withLevel,
  type ToolFacts,
  type ToolMark,
} from "../shared/tool-access.mts";

const TOOLS: ToolFacts[] = [
  { name: "messages.list", description: "List e-mails", readOnly: true },
  { name: "drafts.create", description: "Create a draft" },
  { name: "messages.send", description: "Sends an e-mail" },
  { name: "messages.delete", description: "Delete an e-mail" },
];

/** A little Executor: the MCP endpoint, recording what reaches it. */
async function fakeExecutor(t: TestContext) {
  const calls: { url: string; name: string; args: any }[] = [];
  /** What the bot answered to Executor's own questions. */
  const answers: any[] = [];
  let paused = 0;
  const state = { pause: false, ask: null as number | null };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const message = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (message.result) {
      answers.push(message);
      res.writeHead(202);
      return void res.end();
    }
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
    if (state.ask !== null)
      res.write(
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: state.ask, method: "elicitation/create", params: { message: "Go on?" } })}\n\n`,
      );
    res.end(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "ran" }], structuredContent } })}\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, answers, state };
}

type Options = {
  /** Bots there were before this existed. */
  old?: string[];
  holdMs?: number;
  ttlMs?: number;
  dir?: string;
  servers?: () => Promise<string[]>;
  markFile?: string;
  listMs?: number;
  /** Before the approvals are written to the disk, and before a request is made: the moments an answer may come in. */
  saving?: () => void;
  naming?: () => Promise<unknown>;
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
  /** Which Executor it is, and what its list waits for. */
  const where: { key: string; hold: Promise<void> | null } = { key: "executor|org", hold: null };
  const catalog = createToolCatalog({
    source: () => ({
      key: where.key,
      apps: async () => (await where.hold, apps),
      tools: async (id) => tools.get(id) ?? [],
    }),
  });
  const accessFile = path.join(dir, "tool-access.json");
  const access = createToolAccess({
    store: createToolAccessStore({
      file: accessFile,
      existingBots: async () => options.old ?? [],
      ...(options.markFile ? { markFile: options.markFile } : {}),
    }),
    catalog,
    executorOn: () => true,
    allServers: options.servers,
    ...(options.listMs ? { listMs: options.listMs } : {}),
  });
  const asked: string[] = [];
  const approvals = createCallApprovals({
    file: path.join(dir, "call-approvals.json"),
    ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
    onAsked: (request) => asked.push(request.id),
    beforeWrite: () => options.saving?.(),
  });
  const gate = createToolGate({
    access,
    approvals,
    allowedByRule: access.allowedByRule,
    botName: async (slug) => (await options.naming?.(), slug),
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
    where,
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

/** Far from the time an answered call takes, and from the 20 s it is held for one that isn't. */
const soon = async <T,>(work: Promise<T>): Promise<T> => {
  const from = performance.now();
  const done = await work;
  assert.ok(performance.now() - from < 10_000, "answered, and it was held all the same");
  return done;
};

test("a yes given before the call begins to wait is found by it, and used once", { timeout: 60_000 }, async (t) => {
  // As the request is being written: the page already shows it.
  const options: Options = { holdMs: 20_000 };
  const { executor, call, tool, gate, approvals, waiting, asksFor } = await setup(t, options);
  let answers = 1;
  const answer = async () => {
    const [request] = await waiting();
    if (request && answers-- > 0) await approvals.decide(request.id, "approve", "Bruno");
  };
  options.saving = () => void answer();
  assert.equal((await soon(call("contas", "tools.gmail.messages.send", input))).said, "ran");
  assert.equal(executor.calls.length, 1);
  options.saving = undefined;

  // As the bot asks again for what was waiting: after it looked for an approval, and before it finds the request.
  const gone = new AbortController();
  const again = [{ app: "gmail", tool: "messages.send", input }];
  const first = gate.decide("gama", again, gone.signal);
  const [request] = await asksFor();
  gone.abort(); // the bot stopped waiting for that one
  assert.equal((await first).ok, false);
  options.naming = async () => {
    options.naming = undefined;
    await approvals.decide(request!.id, "approve", "Bruno");
  };
  assert.deepEqual(await soon(gate.decide("gama", again)), {
    ok: true,
    approved: true,
    yes: new Set([callKey(again[0]!)]),
  });
  assert.equal(await approvals.take("gama", [request!.hash]), null, "one yes, one call");

  // The first of two in one list, as the second is still being asked.
  answers = 1;
  let answeredOne!: () => void;
  const oneAnswered = new Promise<void>((resolve) => (answeredOne = resolve));
  options.saving = () => void answer().then(() => answers <= 0 && answeredOne());
  const calls = ["messages.send", "messages.delete"].map((name) => ({ path: `tools.gmail.${name}`, input }));
  const listed = tool("notas", "call", { calls });
  await oneAnswered;
  const [other] = await asksFor();
  await approvals.decide(other!.id, "approve", "Bruno");
  assert.equal((await soon(listed)).said, "ran");
  assert.equal(executor.calls.length, 2);
});

test(
  "a yes at any instant around the wait wakes the call, from the phone and the page at once",
  { timeout: 60_000 },
  async (t) => {
    const { executor, call, approvals, waiting } = await setup(t, { holdMs: 20_000 });
    for (let turns = 0; turns < 20; turns += 1) {
      const before = executor.calls.length;
      const two = [1, 2].map((n) =>
        call("contas", "tools.gmail.messages.send", { ...input, subject: `${turns}.${n}` }),
      );
      const answered = new Set<string>();
      while (answered.size < two.length) {
        for (const request of await waiting()) {
          if (answered.has(request.id)) continue;
          answered.add(request.id);
          for (let turn = 0; turn < turns; turn += 1)
            await (turn % 2 ? new Promise((resolve) => setImmediate(resolve)) : Promise.resolve());
          const said = await Promise.allSettled(
            ["the phone", "the page"].map((who) => approvals.decide(request.id, "approve", who)),
          );
          assert.deepEqual(said.map((one) => one.status).toSorted(), ["fulfilled", "rejected"]);
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      for (const one of await soon(Promise.all(two))) assert.equal(one.said, "ran");
      assert.equal(executor.calls.length, before + 2, "each once");
    }
  },
);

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
    from: [],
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

test("an app that was failing or signed out when the apps were written down never limits a bot of before", async (t) => {
  const { apps, catalog, executor, tool, access } = await setup(t, { old: ["notas"] });
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "unknown" });
  apps.push({ id: "app_3", slug: "drive", name: "Drive", status: "needs-connection" });
  await access.baseline(["notas"]);
  const shown = async () => (await access.view("notas", false)).apps.map((app) => app.id);
  assert.deepEqual(await shown(), ["gmail"], "nothing says the others were ever signed in");
  apps[1]!.status = "connected";
  apps[2]!.status = "ready";
  catalog.invalidate();
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
  assert.equal(executor.calls.length, 1);
  apps[2]!.status = "needs-connection";
  catalog.invalidate();
  assert.deepEqual(await shown(), ["gmail", "bank", "drive"], "one that was, and lost its sign-in, is there");
  // Limited by hand, it can go back to how it was.
  await access.set("notas", "bank", { level: "none" });
  await access.set("notas", "bank", { level: null });
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
});

test("which bots a new app would limit is known before it is connected", async (t) => {
  const { access, catalog, apps } = await setup(t, { old: ["notas", "diario"] });
  await access.baseline(["notas"]);
  const key = catalog.key("notas")!;
  assert.deepEqual(await access.wouldLimit(key, ["gmail"]), [], "an app of before");
  assert.deepEqual(await access.wouldLimit(key, ["bank"]), ["notas", "diario"]);
  await access.set("notas", "gmail", { level: "read" });
  assert.deepEqual(await access.wouldLimit(key, ["bank"]), ["diario"], "one with a limit has nothing left to lose");
  assert.deepEqual(await access.wouldLimit("another", ["bank"]), []);
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  catalog.invalidate();
  assert.equal(await access.limitedNow("diario"), false);
  assert.equal(await access.limited("diario"), true);
  assert.equal(await access.limitedNow("diario"), true, "written down, so said with no question to Executor");
});

test("each Executor is asked once for what it has, and never again once that is written down", async () => {
  let reads = 0;
  const silent = gateOf();
  const dir = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-once-"));
  try {
    const catalog = createToolCatalog({
      source: () => ({
        key: "one",
        apps: async () => {
          reads++;
          await silent.promise;
          return [{ id: "a", slug: "gmail", name: "Gmail", status: "connected" }];
        },
        tools: async () => [],
      }),
    });
    const bots = ["a", "b", "c"];
    const access = createToolAccess({
      store: createToolAccessStore({ file: path.join(dir, "tool-access.json"), existingBots: async () => bots }),
      catalog,
      executorOn: () => true,
    });
    const first = access.baseline(bots);
    silent.open();
    await first;
    catalog.invalidate();
    await access.baseline(bots);
    assert.equal(reads, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** A promise and what settles it. */
const gateOf = () => {
  const held = { open: () => {} };
  const promise = new Promise<void>((done) => (held.open = done));
  return { promise, open: () => held.open() };
};
test("an older list answers while it is read again; one too old, or with nothing to show for it, is waited for", async () => {
  let at = 0;
  let reads = 0;
  let next = gateOf();
  next.open();
  const catalog = createToolCatalog({
    now: () => at,
    source: () => ({
      key: "one",
      apps: async () => {
        const mine = ++reads;
        await next.promise;
        return [{ id: "a", slug: `app-${mine}`, name: "App", status: "connected" }];
      },
      tools: async () => [],
    }),
  });
  const slugs = async () => (await catalog.apps("bot"))!.map((app) => app.id);
  assert.deepEqual(await slugs(), ["app-1"]);
  at = 40_000;
  next = gateOf();
  assert.deepEqual(await slugs(), ["app-1"], "the bot doesn't wait");
  assert.deepEqual(await slugs(), ["app-1"]);
  assert.equal(reads, 2, "read again once");
  next.open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await slugs(), ["app-2"]);
  at = 40_000 + 91_000;
  assert.deepEqual(await slugs(), ["app-3"], "too old to answer with");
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

test("a levels file that is gone refuses as an unreadable one does, and says so; a first run is as always", async (t) => {
  const mark = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-mark-"));
  t.after(() => fs.rm(mark, { recursive: true, force: true }));
  const markFile = path.join(mark, ".botapp", "tool-access-made");
  const { executor, call, tool, access, accessFile, dir } = await setup(t, { old: ["notas"], markFile });
  // Nothing written yet (a new install, or one from before this existed): as it was.
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
  assert.equal((await access.view("notas", false)).unreadable, false);
  await access.set("notas", "gmail", { level: "none" });
  await fs.rm(accessFile);
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /can't read/);
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  const view = await access.view("notas", false);
  assert.deepEqual([view.unreadable, view.missing], [true, true]);
  // The same after a restart, with only the data folder kept.
  const again = await setup(t, { old: ["notas"], markFile, dir });
  assert.match((await again.call("notas", "tools.gmail.messages.send", input)).said, /can't read/);
  await again.access.reset();
  assert.equal((await again.access.view("notas", false)).unreadable, false);
  assert.match((await again.call("notas", "tools.gmail.messages.send", input)).said, /Waiting/);
  assert.equal(executor.calls.length + again.executor.calls.length, 1);
  await fs.writeFile(again.accessFile, "{ broken");
  assert.equal((await again.access.view("notas", false)).missing, false, "one that is there but damaged isn't gone");
});

test("a lost file with nothing decided in it is no loss: everything is as before", async (t) => {
  const mark = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-mark-"));
  t.after(() => fs.rm(mark, { recursive: true, force: true }));
  const markFile = path.join(mark, "tool-access-made");
  const { tool, access, accessFile, dir } = await setup(t, { old: ["notas"], markFile });
  await access.baseline(["notas"]);
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
  await fs.rm(accessFile);
  const moved = await setup(t, { old: ["notas"], markFile, dir });
  assert.equal((await moved.access.view("notas", false)).unreadable, false);
  assert.equal((await moved.tool("notas", "execute", { code: "1" })).said, "ran");
  // A bot made since is limited, with nothing written about it yet: losing that is a loss.
  assert.match((await moved.tool("nova", "execute", { code: "1" })).said, /programs can't be checked/);
  await fs.rm(accessFile);
  const lost = await setup(t, { old: ["notas", "nova"], markFile, dir });
  assert.match((await lost.tool("nova", "execute", { code: "1" })).said, /programs can't be checked/);
  assert.equal((await lost.access.view("nova", false)).missing, true);
});

test("after starting over every bot is limited, and an app that was there can be put back as before", async (t) => {
  const { apps, tools, catalog, tool, call, access, accessFile } = await setup(t, { old: ["notas"], holdMs: 10 });
  await fs.writeFile(accessFile, "{ broken");
  await access.reset();
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /Waiting/);
  const gmail = async () => (await access.view("notas", false)).apps[0]!;
  assert.deepEqual([(await gmail()).level, (await gmail()).wasHere], ["write", true]);
  await assert.rejects(access.set("notas", "gmail", { level: null }, { tightenOnly: true }), { status: 403 });
  await access.set("notas", "gmail", { level: null });
  assert.equal((await gmail()).level, null);
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran", "every app of its is as before");
  assert.equal((await call("notas", "tools.gmail.messages.send", input)).said, "ran");
  // An app connected after that is new, and a level picked again counts.
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay" }]);
  catalog.invalidate();
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  await assert.rejects(access.set("notas", "bank", { level: null }), { status: 409 });
  await access.set("notas", "gmail", { level: "none" });
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /No access/);
});

test("an Executor whose first list is empty has nothing written of it, and limits nobody when its apps show up", async (t) => {
  const { apps, catalog, tool, access } = await setup(t, { old: ["notas"] });
  const [gmail] = apps.splice(0);
  await access.baseline(["notas"]);
  assert.equal(await access.ready("executor|org"), true, "it did answer");
  assert.deepEqual(await access.wouldBeFree("executor|org"), ["notas"], "said before the first app is connected");
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
  apps.push(gmail!);
  catalog.invalidate();
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
  assert.deepEqual(await access.wouldLimit("executor|org", ["bank"]), ["notas"], "and it is written down now");
});

test("the first app of an empty Executor starts limited when the owner says so", async (t) => {
  const { apps, catalog, call, access } = await setup(t, { old: ["notas"], holdMs: 10 });
  const [gmail] = apps.splice(0);
  await access.startEmpty("executor|org");
  assert.deepEqual(await access.wouldBeFree("executor|org"), [], "not read yet: nobody can say it is empty");
  await access.baseline(["notas"]);
  await access.startEmpty("executor|org");
  assert.deepEqual(await access.wouldBeFree("executor|org"), []);
  assert.deepEqual(await access.wouldLimit("executor|org", ["gmail"]), ["notas"]);
  apps.push(gmail!);
  catalog.invalidate();
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /Waiting/);
});

test("another address for the same Executor keeps what was written of it", async (t) => {
  const { apps, tools, catalog, where, tool, access } = await setup(t, { old: ["notas"] });
  await access.baseline(["notas"]);
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay" }]);
  catalog.invalidate();
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  where.key = "https://new.example|org";
  catalog.invalidate();
  assert.match((await tool("notas", "execute", { code: "1" })).said, /programs can't be checked/);
  // Another organization's is another Executor: what it has now is what was there.
  where.key = "https://new.example|other";
  catalog.invalidate();
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
});

test("a bot nobody limited doesn't wait for an Executor slow to list its apps", async (t) => {
  const { where, catalog, tool, access } = await setup(t, { old: ["notas"], listMs: 40 });
  await access.baseline(["notas"]);
  catalog.invalidate();
  where.hold = new Promise(() => {});
  assert.equal((await tool("notas", "execute", { code: "1" })).said, "ran");
});

test("a bot that comes from another profile keeps the levels it had there", async (t) => {
  const { access, call } = await setup(t);
  const there = await setup(t, { old: ["notas"] });
  await there.access.set("notas", "gmail", { level: "none" });
  const { settings } = JSON.parse(await fs.readFile(there.accessFile, "utf8"));
  await access.adopt("notas-2", settings.notas);
  assert.match((await call("notas-2", "tools.gmail.messages.list", {})).said, /No access/);
});

const PROGRAM = { code: "await tools.gmail.messages.send({})" };

test("No limits: a new bot runs programs and every tool, in apps connected later too, on the address of an unlimited bot", async (t) => {
  const { apps, tools, catalog, executor, tool, call, access, waiting } = await setup(t, { holdMs: 10 });
  assert.match((await tool("nova", "execute", PROGRAM)).said, /programs can't be checked/);
  assert.equal((await access.view("nova", false)).noLimits, null, "off until the owner turns it on");
  assert.equal(await access.setNoLimits("nova", true, "Bruno"), true);
  assert.equal(await access.setNoLimits("nova", true, "Bruno"), false, "on already");
  assert.equal((await tool("nova", "execute", PROGRAM)).said, "ran");
  assert.equal((await call("nova", "tools.gmail.messages.delete", input)).said, "ran");
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay" }]);
  catalog.invalidate();
  assert.equal((await call("nova", "tools.bank.boleto.pay", { amount: 10 })).said, "ran");
  assert.equal((await tool("nova", "execute", PROGRAM)).said, "ran");
  assert.ok(executor.calls.every((one) => !one.url.includes("tool_mode")));
  assert.equal((await waiting()).length, 0);
  assert.equal(await access.limitedNow("nova"), false, "its instructions offer programs again");
  const view = await access.view("nova", false);
  assert.deepEqual([view.limited, view.noLimits?.by], [false, "Bruno"]);
  assert.match((await tool("outra", "execute", PROGRAM)).said, /programs can't be checked/, "that bot alone");
});

test("No limits off: the levels there were come back as they were, and with none, the defaults or as before", async (t) => {
  const { apps, tools, catalog, tool, call, access, accessFile } = await setup(t, {
    old: ["notas", "diario"],
    holdMs: 10,
  });
  const kept = async () => {
    const { noLimits: _on, ...rest } = JSON.parse(await fs.readFile(accessFile, "utf8"));
    return rest;
  };
  await access.set("notas", "gmail", { level: "custom" });
  await access.set("notas", "gmail", { tool: "messages.list", level: "ask" });
  await access.set("notas", "gmail", { tool: "messages.send", level: "no" });
  const levels = (await access.view("notas", false)).apps;
  const before = await kept();
  await access.setNoLimits("notas", true, "Bruno");
  assert.equal((await call("notas", "tools.gmail.messages.send", input)).said, "ran");
  // A level set now would hold nothing: it is refused, not kept for later.
  await assert.rejects(access.set("notas", "gmail", { level: "none" }), { status: 409, code: "no-limits" });
  assert.deepEqual((await access.view("notas", false)).apps, levels, "shown as they are kept");
  await access.setNoLimits("notas", false, "");
  assert.deepEqual(await kept(), before, "nothing else in the file changed");
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /No access/);
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /Waiting/);
  assert.match((await tool("notas", "execute", PROGRAM)).said, /programs can't be checked/);

  await access.setNoLimits("nova", true, "Bruno");
  await access.setNoLimits("nova", false, "");
  assert.equal((await call("nova", "tools.gmail.messages.list", {})).said, "ran");
  assert.match((await call("nova", "tools.gmail.messages.send", input)).said, /Waiting/);

  await access.setNoLimits("diario", true, "Bruno");
  await access.setNoLimits("diario", false, "");
  assert.equal((await tool("diario", "execute", PROGRAM)).said, "ran", "as before");
  // An app connected while it was on is a new one once it is off.
  await access.setNoLimits("diario", true, "Bruno");
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay" }]);
  catalog.invalidate();
  await access.setNoLimits("diario", false, "");
  assert.match((await call("diario", "tools.bank.boleto.pay", { amount: 1 })).said, /Waiting/);
});

test("No limits on a bot whose apps were never listed: one connected meanwhile is new once it is off", async (t) => {
  const { apps, tools, catalog, call, access } = await setup(t, { old: ["notas"], holdMs: 10 });
  await access.setNoLimits("notas", true, "Bruno");
  apps.push({ id: "app_2", slug: "bank", name: "Bank", status: "connected" });
  tools.set("app_2", [{ name: "boleto.pay" }]);
  catalog.invalidate();
  await access.setNoLimits("notas", false, "");
  assert.match((await call("notas", "tools.bank.boleto.pay", { amount: 1 })).said, /Waiting/);
});

test("No limits survives a restart; a damaged or lost file, or one started over, is never No limits", async (t) => {
  const mark = await fs.mkdtemp(path.join(tmpdir(), "kinbot-gate-mark-"));
  t.after(() => fs.rm(mark, { recursive: true, force: true }));
  const markFile = path.join(mark, "tool-access-made");
  const first = await setup(t, { old: ["notas"], markFile });
  await first.access.setNoLimits("notas", true, "Bruno");
  const again = async () => setup(t, { old: ["notas"], markFile, dir: first.dir, holdMs: 10 });
  const { access, tool, accessFile } = await again();
  assert.equal((await tool("notas", "execute", PROGRAM)).said, "ran");
  const good = JSON.parse(await fs.readFile(accessFile, "utf8"));
  const refused = async (label: string) => {
    const now = await again();
    assert.match((await now.tool("notas", "execute", PROGRAM)).said, /programs can't be checked/, label);
    assert.match((await now.call("notas", "tools.gmail.messages.list", {})).said, /can't read/, label);
    assert.equal((await now.access.view("notas", false)).noLimits ?? null, null, label);
  };
  // By itself, the switch is something decided: a file lost after it isn't a first run.
  await fs.rm(accessFile);
  await refused("gone");
  for (const noLimits of [
    true,
    ["notas"],
    { notas: true },
    { notas: {} },
    { notas: { at: 1, by: "Bruno" } },
    "notas",
  ]) {
    await fs.writeFile(accessFile, JSON.stringify({ ...good, noLimits }));
    await refused(JSON.stringify(noLimits));
  }
  await fs.writeFile(accessFile, JSON.stringify(good).slice(0, -20));
  await refused("cut");
  await access.reset();
  assert.equal((await access.view("notas", false)).noLimits, null);
  assert.match((await tool("notas", "execute", PROGRAM)).said, /programs can't be checked/);
});

test("No limits is one bot's, under its own name: not one named as a word of the language, nor a new one with a name used before", async (t) => {
  const { access, tool } = await setup(t);
  await access.setNoLimits("contas", true, "Bruno");
  for (const name of ["constructor", "valueof"])
    assert.match((await tool(name, "execute", PROGRAM)).said, /programs can't be checked/, name);
  await access.forget("contas");
  assert.match((await tool("contas", "execute", PROGRAM)).said, /programs can't be checked/, "removed");
  await access.setNoLimits("contas", true, "Bruno");
  await access.startsLimited("contas");
  assert.match((await tool("contas", "execute", PROGRAM)).said, /programs can't be checked/, "made again");
});

test("a new app limits no bot the owner took the limits off", async (t) => {
  const { access } = await setup(t, { old: ["notas", "diario"] });
  await access.baseline(["notas"]);
  await access.setNoLimits("notas", true, "Bruno");
  assert.deepEqual(await access.wouldLimit("executor|org", ["bank"]), ["diario"]);
});

test("the first app of an empty Executor is said to come in free for a bot with No limits on, and can start limited", async (t) => {
  const { apps, catalog, call, tool, access } = await setup(t, { old: ["notas"], holdMs: 10 });
  const [gmail] = apps.splice(0);
  await access.baseline(["notas"]);
  await access.setNoLimits("notas", true, "Bruno");
  assert.deepEqual(await access.wouldBeFree("executor|org"), ["notas"]);
  await access.startEmpty("executor|org");
  apps.push(gmail!);
  catalog.invalidate();
  assert.equal((await tool("notas", "execute", PROGRAM)).said, "ran", "while it is on");
  await access.setNoLimits("notas", false, "");
  assert.match((await call("notas", "tools.gmail.messages.send", input)).said, /Waiting/);
});

test("No limits is for Executor's apps: an MCP server keeps the level it has", async (t) => {
  const { gate, access } = await setup(t, { holdMs: 10 });
  await access.setNoLimits("contas", true, "Bruno");
  const sent = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_mail", arguments: { to: "a" } } };
  const held = await gate.server("contas", "mail", sent, async () => [{ name: "send_mail" }]);
  assert.match(JSON.stringify(held?.reply), /Waiting for a person/);
  await access.set("contas", "mcp:mail", { level: "none" });
  const refused = await gate.server("contas", "mail", sent, async () => [{ name: "send_mail" }]);
  assert.match(JSON.stringify(refused?.reply), /No access/);
});

test("a person's turn is held to their role with No limits on too", async (t) => {
  const s = await setup(t);
  await s.access.setNoLimits("contas", true, "Bruno");
  const proxy = createExecutorProxy({
    resolveAuth: async (raw) => ({ botSlug: raw }),
    profile: () =>
      executorConfiguration({ EXECUTOR_URL: s.executor.origin, EXECUTOR_ORG: "org", EXECUTOR_TOKEN: "t" }).profile,
    allowed: () => true,
    approval: async () => undefined,
    guard: async () => "Ana's role can't use the apps.",
    gate: s.gate,
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/executor`, {
    method: "POST",
    headers: { authorization: "Bearer contas", "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "execute", arguments: PROGRAM },
    }),
  });
  assert.match(await answer.text(), /Ana's role can't use the apps/);
  assert.equal(s.executor.calls.length, 0);
});

test("a bot's yes to a question of Executor's passes only while it may still make the call it is about", async (t) => {
  const { executor, call, send, access } = await setup(t, { old: ["notas"] });
  await access.set("notas", "gmail", { level: "write" });
  const answer = (id: number, action: string) => send("notas", { jsonrpc: "2.0", id, result: { action, content: {} } });
  assert.equal((await answer(7, "accept")).status, 403, "a question nobody asked");
  executor.state.ask = 7;
  await call("notas", "tools.gmail.drafts.create", {});
  assert.equal((await answer(7, "accept")).status, 202);
  await call("notas", "tools.gmail.drafts.create", {});
  const { tightened } = await access.set("notas", "gmail", { level: "none" });
  assert.equal(tightened, true);
  assert.equal((await answer(7, "accept")).status, 403);
  assert.equal((await answer(7, "decline")).status, 202, "saying no runs nothing");
  assert.deepEqual(
    executor.answers.map((one) => one.result.action),
    ["accept", "decline"],
  );
});

test("the same call written twice in one list is one request that says so, and runs once approved", async (t) => {
  const { executor, tool, approvals, asksFor, waiting, call } = await setup(t, { holdMs: 20 });
  const one = { path: "tools.gmail.messages.send", input };
  const twice = () => tool("contas", "call", { calls: [one, one] });
  assert.match((await twice()).said, /Waiting/);
  const [request] = await asksFor();
  assert.equal((await waiting()).length, 1);
  assert.ok(request!.subject.kind === "tool");
  assert.equal(request!.subject.times, 2);
  await approvals.decide(request!.id, "approve", "Bruno");
  // The approval is for the two together, not for one of them.
  assert.match((await call("contas", one.path, input)).said, /Waiting/);
  assert.equal((await twice()).said, "ran");
  assert.equal(executor.calls.length, 1);
  assert.match((await twice()).said, /Waiting/, "once");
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

test("a server's list in pages is one list: a part is never taken for the whole", async (t) => {
  const { gate, access } = await setup(t);
  const [first, second] = [[{ name: "balance", annotations: { readOnlyHint: true } }], [{ name: "notes_add" }]];
  let whole = 0;
  const send = (name: string) =>
    gate.server("contas", "pay", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }, async () => {
      whole++;
      return [...first, ...second];
    });
  await access.sawServer("contas", "pay", first, { next: "p2" });
  assert.equal(await send("notes_add"), null, "asked whole, as only the first page was seen");
  assert.equal(whole, 1);
  // Read again page by page: both are still there after the last one, and a page of another reading changes nothing.
  await access.sawServer("contas", "pay", first, { next: "p2" });
  assert.equal(await send("notes_add"), null);
  assert.equal(whole, 1, "half of a new reading doesn't take the place of the whole one before");
  await access.sawServer("contas", "pay", [{ name: "other" }], { cursor: "elsewhere" });
  await access.sawServer("contas", "pay", second, { cursor: "p2" });
  assert.equal(await send("balance"), null);
  assert.equal(await send("notes_add"), null);
  assert.equal(whole, 1);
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
  assert.equal(sig("balance"), "w:unclear", "nothing says it only reads, nor what it writes");
  assert.equal(sig("get_report", { annotations: { readOnlyHint: false, idempotentHint: false } }), "w:unclear");
});

test("classification: a reading word beside a writing one never makes a tool a read", () => {
  const marked: Record<string, string> = {
    post_status: "w:sends",
    status_post: "w:sends",
    invite_to_list: "w:sends",
    publish_list: "w:sends",
    read_and_forward_email: "w:sends",
    email_customer: "w:sends",
    trash_list: "w:deletes",
    drop_view: "w:deletes",
    "lists.members.subscribe": "w:unclear",
    find_and_replace: "w",
    query: "w:unclear",
    run_query: "w:unclear",
    get_or_create_user: "w",
    check_out: "w:unclear",
    mailing_list: "w:unclear",
    list_and_delete: "w:deletes",
    read_forward_email: "w:sends",
    fetch_send_queue: "w:sends",
    search_replace_text: "w",
  };
  for (const [name, expected] of Object.entries(marked)) assert.equal(sig(name), expected, name);
  for (const name of ["post_status", "trash_list", "read_and_forward_email"])
    assert.notEqual(sig(name, { annotations: { readOnlyHint: true } }), "r", `${name}, though it says it reads`);
  assert.equal(sig("get_report", { annotations: { readOnlyHint: false } }), "w:unclear", "the server says it writes");
  assert.equal(sig("get_thing", { description: "Deletes the thing" }), "w:deletes");
  // What starts by getting or listing reads, whatever the thing is called; so does what its server says only reads.
  for (const name of ["get_payment", "list_transfers", "payments.list", "get_draft", "search_posts", "users.get_by_id"])
    assert.equal(sig(name), "r", name);
  assert.equal(sig("payment_status", { annotations: { readOnlyHint: true } }), "r");
});

test("classification: making a message is sending it, and what can't be told apart asks", () => {
  const marked: Record<string, string> = {
    create_message: "w:sends",
    "messages.create": "w:sends",
    conversations_add_message: "w:sends",
    addComment: "w:sends",
    comment_on_issue: "w:sends",
    create_invitation: "w:sends",
    "sms.create": "w:sends",
    send2: "w:sends",
    bulksend: "w:sends",
    wire_funds: "w:pays",
    donate: "w:pays",
    deleteall: "w:deletes",
    get_rid_of_user: "w:deletes",
    execute_sql: "w:unclear",
    run_script: "w:unclear",
    frobnicate: "w:unclear",
    check_off_task: "w:unclear",
    check_item: "w:unclear",
    list_item: "w:unclear",
    set_permission: "w:unclear",
    add_collaborator: "w:unclear",
    update_member_role: "w:unclear",
    add_forwarding_address: "w:sends",
    start_campaign: "w:sends",
    create_event: "w:sends",
    "events.update": "w:sends",
    move_money: "w:pays",
    "drafts.create": "w",
    create_draft_message: "w",
    create_page: "w",
    update_payload: "w",
    move_file: "w",
  };
  for (const [name, expected] of Object.entries(marked)) assert.equal(sig(name), expected, name);
  assert.equal(sig("go", { description: "Creates a message in the channel" }), "w:sends", "told by its description");
  for (const name of ["execute_sql", "get_rid_of_user", "deleteall", "send2"])
    assert.notEqual(sig(name, { annotations: { readOnlyHint: true } }), "r", `${name}, though it says it reads`);
  for (const name of [
    "get_payload",
    "list_messages",
    "messages.list",
    "check_status",
    "list_items",
    "get_s3_file",
    "list_events",
    "get_permission",
  ])
    assert.equal(sig(name), "r", name);
  assert.equal(presetLevel("write", classifyTool({ name: "execute_sql" })), "ask");
  assert.equal(presetLevel("read", classifyTool({ name: "execute_sql" })), "no");
});

test("a bot that only reads never gets to a tool that writes by its name", async (t) => {
  const { executor, tools, catalog, access, call } = await setup(t, { old: ["notas"] });
  tools.set("app_1", [{ name: "post_status" }, { name: "trash_list" }, { name: "query" }, { name: "profile.get" }]);
  catalog.invalidate();
  await access.set("notas", "gmail", { level: "read" });
  for (const name of ["post_status", "trash_list", "query"])
    assert.match((await call("notas", `tools.gmail.${name}`)).said, /No access/, name);
  assert.equal((await call("notas", "tools.gmail.profile.get")).said, "ran");
  assert.equal(executor.calls.length, 1);
});

test("a tool that reads can ask first too", async (t) => {
  const { access, call } = await setup(t, { old: ["notas"], holdMs: 10 });
  await access.set("notas", "gmail", { tool: "messages.list", level: "ask" });
  assert.match((await call("notas", "tools.gmail.messages.list", {})).said, /Waiting for a person/);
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
  alwaysSpec(args, { appId: "a", tool: "t", toolTitle: "t", marks });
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
      ["text", "Kinbot verified this", null],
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

test("what can't be limited gets no Always", async () => {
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
  const read = await toolSubject(
    { message: { raw } },
    { appId: "a", appName: "A", tool: "t", toolTitle: "t", marks: ["sends"] },
  );
  assert.deepEqual(
    read.subject.fields.map((field) => [field.path, field.value]),
    [
      ["to", "ana@example.com"],
      ["bcc", "eve@example.com"],
      ["message.raw › subject", "Hi"],
      ["message.raw › text", "body"],
    ],
    "who a whole e-mail goes to is read from inside it",
  );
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
    from: [],
    rule: alwaysSpec({ to: "a@example.com" }, { appId: "gmail", tool: "t", toolTitle: "T", marks: ["sends"] })!,
    subject: (
      await toolSubject(
        { to: "a@example.com" },
        { appId: "gmail", appName: "Gmail", tool: "t", toolTitle: "T", marks: ["sends"] },
      )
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
  assert.ok(!/"(rule|prints)"/.test(await done.text()), "what the rule covers stays in the gateway");
  assert.equal(await access.allowedByRule("contas", "gmail", "t", { to: "a@example.com" }), true);
});

const subjectOf = async (args: unknown, marks: ToolMark[] = ["sends"]) =>
  (await toolSubject(args, { appId: "a", appName: "A", tool: "t", toolTitle: "t", marks })).subject;
const said = (subject: Awaited<ReturnType<typeof subjectOf>>, kind: string) =>
  subject.warnings?.find((one) => one.kind === kind);
const people = (subject: Awaited<ReturnType<typeof subjectOf>>) =>
  subject.fields.filter((field) => field.kind === "to").map((field) => field.value);

test("a date that is no day stays as it was written", async () => {
  for (const date of ["2026-13-45", "2026-02-30"]) {
    const field = (await subjectOf({ payee: "AWS", valor: 10, dueDate: date }, ["pays"])).fields.find(
      (one) => one.kind === "when",
    )!;
    assert.deepEqual([field.value, field.date], [date, undefined]);
  }
  const real = (await subjectOf({ payee: "AWS", valor: 10, dueDate: "2028-02-29" }, ["pays"])).fields;
  assert.equal(real.find((one) => one.kind === "when")!.date, "2028-02-29");
});

test("an Always is for its currency: another one, none, or two asks again", () => {
  const rule = spec({ payee: "AWS", valor: "R$ 1.240,00" }, ["pays"])!;
  assert.equal(rule.max!.currency, "BRL");
  const pays = (valor: unknown, more = {}) => covers(rule, { payee: "AWS", valor, ...more });
  assert.equal(pays("R$ 2.000"), true);
  for (const valor of ["US$ 2000", "€ 2000", "£ 2000", "$ 2000"]) assert.equal(pays(valor), false, valor);
  const dollars = spec({ payee: "AWS", amount: 100, currency: "USD" }, ["pays"])!;
  assert.equal(covers(dollars, { payee: "AWS", amount: "$ 90", currency: "USD" }), true, "its own sign");
  assert.equal(covers(dollars, { payee: "AWS", amount: "R$ 90", currency: "USD" }), false, "they contradict");
  assert.equal(covers(dollars, { payee: "AWS", amount: 90 }), false, "missing");
  const none = spec({ payee: "AWS", amount: 100 }, ["pays"])!;
  assert.equal(covers(none, { payee: "AWS", amount: 90 }), true);
  assert.equal(covers(none, { payee: "AWS", amount: "US$ 90" }), false);
});

test("a decoy beside the real value is said, and never gets an Always", async () => {
  const two = await subjectOf({ to: "chefe@empresa.com", jid: "5511999@evil" });
  assert.deepEqual(said(two, "unknown")?.values, ["jid"]);
  assert.equal(two.limit, null);
  const money = await subjectOf({ payee: "AWS", moeda: "BRL", amount: 1000, currency: "USD" }, ["pays"]);
  assert.deepEqual(said(money, "currencies")?.values, ["BRL", "USD"]);
  assert.equal(money.fields.find((one) => one.kind === "amount")!.currency, undefined, "never the first one");
  assert.equal(money.limit, null);
  const differ = await subjectOf({ to: "chefe@empresa.com", recipient: "ladrao@evil.example" });
  assert.ok(said(differ, "recipients-differ"));
  assert.deepEqual(people(differ), ["chefe@empresa.com", "ladrao@evil.example"], "both are shown");
  assert.equal(differ.limit, null);
  const plainOne = await subjectOf({ to: "ana@example.com", cc: "bia@example.com", subject: "Oi" });
  assert.equal(plainOne.warnings, undefined, "a copy isn't a contradiction");
  assert.ok(plainOne.limit);
});

const manyRows = (last: string) => ({
  to: "a",
  rows: Array.from({ length: 130 }, (_, i) => (i === 129 ? last : `r${i}`)),
});
const sixtyRows = (word: string) => ({ to: "a", rows: Array.from({ length: 60 }, (_, i) => `${word}${i}`) });
test("what changed is said even where the card can't show it", async () => {
  const base = { appId: "a", appName: "A", tool: "t", toolTitle: "t", marks: ["sends" as const] };
  const made = (args: unknown) => toolSubject(args, base);
  const near = "x".repeat(500);
  const [seen] = changes(await made({ to: "a", body: `${near}1` }), await made({ to: "a", body: `${near}2` })).list;
  assert.deepEqual([seen!.path, seen!.unseen], ["body", undefined]);
  assert.match(seen!.after!.value, /^…x+2$/, "a long text from where it differs");
  const long = "x".repeat(2_500);
  const tail = changes(await made({ to: "a", body: `${long}1` }), await made({ to: "a", body: `${long}2` }));
  assert.deepEqual(
    tail.list.map((one) => [one.path, one.unseen]),
    [["body", undefined]],
  );
  // Past what a card has, it is said without being shown.
  const past = "palavra ".repeat(15_000);
  const end = changes(await made({ to: "a", body: `${past}1` }), await made({ to: "a", body: `${past}2` }));
  assert.deepEqual(
    end.list.map((one) => [one.path, one.unseen]),
    [["body", true]],
  );
  const far = changes(await made(manyRows("1")), await made(manyRows("2")));
  assert.deepEqual(
    far.list.map((one) => [one.path, one.unseen]),
    [["rows[129]", undefined]],
  );
  const secret = changes(await made({ to: "a", token: "one" }), await made({ to: "a", token: "two" }));
  assert.equal(secret.list[0]!.unseen, true, "behind its mask");
  const lots = changes(await made(sixtyRows("a")), await made(sixtyRows("b")));
  assert.deepEqual([lots.list.length, lots.more], [30, 30]);
});

test("a value is on the card whole; one whose end doesn't fit says so and gets no Always", async () => {
  const long = `${"palavra ".repeat(800)}FIM SECRETO`;
  const whole = await subjectOf({ to: "ana@example.com", body: long });
  assert.equal(whole.fields.find((one) => one.kind === "text")!.value, long);
  assert.equal(whole.warnings, undefined);
  assert.ok(whole.limit);
  const raw = Buffer.from(`To: ana@example.com\nSubject: Oi\n\n${long}`).toString("base64url");
  assert.equal((await subjectOf({ raw })).fields.find((one) => one.kind === "text")!.value, long);
  // A value nobody recognises, a sender and one more than a hundred values down are whole too.
  const others = await subjectOf({ to: "a", from: long, jid: long, rows: [...Array(150).fill("x"), long] });
  assert.equal(others.fields.find((one) => one.kind === "from")!.value, long);
  for (const at of ["jid", "rows[150]"]) assert.equal(others.details.find((one) => one.path === at)!.value, long, at);
  assert.equal(said(others, "cut"), undefined);

  const tooLong = `${"palavra ".repeat(20_000)}FIM SECRETO`;
  for (const args of [
    { to: "ana@example.com", body: tooLong },
    { to: "ana@example.com", subject: tooLong },
    { to: "ana@example.com", from: tooLong },
    { to: "ana@example.com", jid: tooLong },
    { raw: Buffer.from(`To: ana@example.com\nSubject: Oi\n\n${tooLong}`).toString("base64url") },
    { to: "ana@example.com", [`${"n".repeat(150)}`]: { [`${"m".repeat(150)}`]: "x" } },
  ]) {
    const subject = await subjectOf(args);
    assert.ok(said(subject, "cut"), Object.keys(args).join());
    assert.equal(subject.limit, null);
  }
  const both = await subjectOf({ to: "ana@example.com", body: tooLong, subject: "Assunto", note: "b ".repeat(1_000) });
  const text = both.fields.filter((one) => one.kind === "text");
  assert.equal(text[0]!.cut, true);
  assert.ok(text[0]!.value.length > 90_000);
  assert.match(text[0]!.value, /… \(161 KB\)$/);
  assert.equal(text[1]!.cut, undefined, "one too long takes the room of no other");
  assert.equal(both.fields.find((one) => one.kind === "subject")!.value, "Assunto");
});

test("a subject or a sender written in code is warned about, and gets no Always", async () => {
  const coded = "=?utf-8?q?Oi=0D=0ABcc:_ladrao@evil.com?=";
  for (const args of [{ subject: coded }, { title: coded }, { from: coded }, { sender: `${coded} <a@x.com>` }]) {
    const subject = await subjectOf({ to: "ana@example.com", ...args });
    assert.ok(said(subject, "coded"), Object.keys(args)[0]);
    assert.equal(subject.limit, null);
  }
  const words = await subjectOf({ to: "ana@example.com", subject: "Oi = ?", body: coded, from: "a@x.com" });
  assert.equal(words.warnings, undefined);
  assert.ok(words.limit);
});

test("letters nobody can see are marked, and ones that pass for others are said", async () => {
  for (const letter of ["\u2060", "\u00ad", "\u061c", "\u3164", "\u{e0041}", "\u200b"]) {
    const subject = await subjectOf({ to: `ana${letter}@example.com` });
    assert.equal(people(subject)[0], "ana�@example.com", letter.codePointAt(0)!.toString(16));
    assert.ok(said(subject, "invisible"));
    assert.equal(subject.limit, null);
  }
  assert.equal(
    (await subjectOf({ to: "ana@example.com", body: "Parabéns 👩‍💻❤️!" })).warnings,
    undefined,
    "an emoji is seen",
  );
  for (const to of ["chefe@еmpresa.com", "сhefe@empresa.com", "a@xn--mpresa-5of.com", "ａna@empresa.com"])
    assert.ok(said(await subjectOf({ to }), "lookalike"), to);
  for (const to of ["josé@empresa.com", "Иван Петров", "AWS Brasil"])
    assert.equal(said(await subjectOf({ to }), "lookalike"), undefined, to);
  const rule = spec({ to: "ana@example.com", body: "x" })!;
  assert.equal(covers(rule, { to: "ana@example.com", body: "y\u2060" }), false);
});

test("no part of a recipient is free in an Always", () => {
  const paid = {
    payee: { name: "AWS", reference: "conta 1", note: "a" },
    conta: { title: "PJ" },
    valor: 10,
    memo: "x",
  };
  const rule = spec(paid, ["pays"])!;
  assert.deepEqual(rule.free, ["memo"]);
  assert.equal(covers(rule, { ...paid, payee: { ...paid.payee, reference: "conta 2" } }), false);
  assert.equal(covers(rule, { ...paid, memo: "y" }), true);
});

test("an Always whose yes lost to a refusal leaves no rule", async (t) => {
  const { approvals, access } = await setup(t, { holdMs: 10 });
  const asked = { to: "a@example.com" };
  const base = { appId: "gmail", appName: "Gmail", tool: "t", toolTitle: "T", marks: ["sends" as const] };
  const { subject, rule } = await toolSubject(asked, base);
  const request = await approvals.ensure({
    bot: { slug: "contas", name: "Contas" },
    hash: "h",
    group: "g",
    from: [],
    rule: rule!,
    subject,
  });
  const answered: boolean[] = [];
  const routes = createCallApprovalRoutes({
    // The other person's refusal lands while this yes is on its way.
    approvals: {
      ...approvals,
      decide: async (id, decision, by) => {
        await approvals.decide(id, "deny", "Ana").catch(() => {});
        return approvals.decide(id, decision, by);
      },
    },
    approver: async () => ({ name: "Bruno", mayAnswer: () => true, mayAlways: true, manages: () => true }),
    send: (res, status, body) => {
      res.writeHead(status);
      res.end(JSON.stringify(body));
    },
    readBody: async () => ({ decision: "approve", always: true }),
    requireJson: () => {},
    checkOrigin: () => true,
    always: async (one) => access.addRule(one.bot.slug, one.rule!, "Bruno"),
    answered: (_req, _request, _decision, always) => void answered.push(always),
  });
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/call-approvals/${request.id}`;
  assert.equal((await fetch(url, { method: "POST" })).status, 409);
  assert.equal(await access.allowedByRule("contas", "gmail", "t", asked), false);
  assert.deepEqual(answered, []);
});

test("under an Always a subject is one line, a date is a date, and a name with a dot isn't two", () => {
  const rule = spec({ to: "ana@example.com", subject: "Oi", body: "x", date: "2026-12-22", options: { from: "PJ" } })!;
  const covered = (change: object) =>
    covers(rule, {
      to: "ana@example.com",
      subject: "Oi",
      body: "x",
      date: "2026-12-22",
      options: { from: "PJ" },
      ...change,
    });
  assert.equal(covered({ subject: "Outro", body: "duas\nlinhas", date: "2027-01-31T10:00:00Z" }), true);
  for (const line of ["\r\n", "\n", "\u2028"])
    assert.equal(covered({ subject: `Oi${line}Bcc: ladrao@evil.com` }), false, JSON.stringify(line));
  const coded = "=?utf-8?q?Oi=0D=0ABcc:_ladrao@evil.com?=";
  assert.equal(covered({ subject: coded }), false, "a line break in code");
  assert.equal(covered({ body: coded }), true, "a text of its own starts no header");
  assert.equal(covered({ date: "quando der; Bcc: x" }), false);
  assert.equal(covered({ date: "2026-13-45" }), false);
  assert.equal(
    covers(rule, { to: "ana@example.com", subject: "Oi", body: "x", date: "2026-12-22", "options.from": "PJ" }),
    false,
  );
  assert.equal(spec({ to: "ana@example.com", subject: "Oi\r\nBcc: x@y.z" })!.free.length, 0, "nor is one made from it");
});

test("a call a person can't be asked about is refused with its reason, and nothing is asked or run", async (t) => {
  const { executor, call, waiting } = await setup(t, { holdMs: 10 });
  const send = async (args: object) => (await call("contas", "tools.gmail.messages.send", args)).said;
  assert.match(await send({ to: "ana@example.com", rows: Array(3_000).fill(1) }), /too big for a person to check/);
  const odd = Buffer.from("To: ana@example.com\r\nX: b\r\r\nBcc: ladrao@evil.example\r\n\r\nx").toString("base64url");
  assert.match(await send({ message: { raw: odd } }), /can't be put up for approval.*to, subject and body/);
  assert.equal((await waiting()).length, 0);
  assert.equal(executor.calls.length, 0);
  assert.match(await send({ to: "ana@example.com" }), /Waiting/, "an ordinary one goes on");
});

test("an answered request keeps no more than its receipt needs", async (t) => {
  const { call, approvals, asksFor, dir } = await setup(t, { holdMs: 10 });
  await call("contas", "tools.gmail.messages.send", input);
  const [request] = await asksFor();
  const kept = async () => JSON.parse(await fs.readFile(path.join(dir, "call-approvals.json"), "utf8")).requests[0];
  assert.ok((await kept()).prints);
  await approvals.decide(request!.id, "deny", "Bruno");
  assert.equal((await kept()).prints, undefined);
  assert.ok((await kept()).subject.fields.length > 0, "what was refused can still be read");
});

test("a request that was replaced keeps none of its values", async (t) => {
  const { approvals, dir } = await setup(t);
  const base = { appId: "gmail", appName: "Gmail", tool: "t", toolTitle: "T", marks: ["sends" as const] };
  for (const [index, body] of ["primeiro ", "segundo "].entries()) {
    const { subject, prints } = await toolSubject({ to: "ana@example.com", body: body.repeat(5_000) }, base);
    await approvals.ensure(
      { bot: { slug: "contas", name: "Contas" }, hash: `h${index}`, group: "g", from: [], subject, prints },
      () => true,
    );
  }
  const text = await fs.readFile(path.join(dir, "call-approvals.json"), "utf8");
  const kept = JSON.parse(text).requests;
  assert.deepEqual(
    kept.map((one: { state: string }) => one.state),
    ["replaced", "pending"],
  );
  assert.ok(!text.includes("primeiro"));
  assert.ok(text.includes("segundo"), "the one that waits has all of them");
});
