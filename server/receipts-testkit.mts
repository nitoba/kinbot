// What the tests of the receipt share: the real proxy, gate, levels and receipt, in front of a little Executor with a made-up Google
// Calendar and Gmail whose tools have the real ones' names and answer in their shape.
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { createCallApprovals, type CallPlace } from "./call-approvals.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { APP_TOOLS, fakeGoogle } from "./fake-google.mts";
import { createReceiptStore } from "./receipt-store.mts";
import { createReceipts, type ReceiptDeps } from "./receipts.mts";
import { createReceiptUndo, type UndoDeps } from "./receipt-undo.mts";
import { createToolAccess, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { createToolGate } from "./tool-gate.mts";

type Json = Record<string, any>;

/** A little Executor. `on` may answer a message in its place: a result, `"hang"`, `"cut"`, or a status. */
export async function fakeExecutor(t: TestContext) {
  const google = fakeGoogle();
  const calls: { path: string; input: any }[] = [];
  const state: { on: ((message: Json) => unknown) | null; batch: unknown[] | null; client: string } = {
    on: null,
    batch: null,
    client: "",
  };
  let sessions = 0;
  const clients = new Map<string, string>();
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "");
    if (req.method === "DELETE") return void res.writeHead(200).end();
    const sent: unknown = JSON.parse(text || "{}");
    if (Array.isArray(sent) && state.batch) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify(state.batch));
    }
    const message = sent as Json;
    if (message.id === undefined) return void res.writeHead(202).end();
    const answer = (result: unknown) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n\n`);
    };
    if (message.method === "initialize") {
      const id = `s${++sessions}`;
      clients.set(id, String(message.params?.clientInfo?.name ?? ""));
      res.setHeader("mcp-session-id", id);
      return answer({ protocolVersion: "2025-06-18" });
    }
    state.client = clients.get(String(req.headers["mcp-session-id"])) ?? "";
    const special = await state.on?.(message);
    if (special === "hang") return;
    if (special === "cut") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": going\n\n");
      return void setTimeout(() => res.destroy(), 10);
    }
    if (typeof special === "number") return void res.writeHead(special).end("{}");
    if (special) return answer(special);
    if (message.params?.name !== "call") return answer({ structuredContent: { status: "completed" } });
    const given = message.params.arguments.calls;
    const run = (one: Json) => {
      const [, app, ...tool] = String(one.path).split(".");
      calls.push({ path: `${app}.${tool.join(".")}`, input: one.input });
      return { path: one.path, ...google.call(tool.join("."), one.input) };
    };
    const value = Array.isArray(given) ? given.map(run) : run(given);
    answer({ structuredContent: { status: "completed", execution: { ok: true, value, toolCalls: [] } } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, google, calls, state };
}

export const PLACE: CallPlace = { threadId: "chat-1", rooms: [], privateChat: false };

export async function setup(
  t: TestContext,
  {
    old = ["atlas"],
    dir: given,
    beforeMs = 5_000,
    maxOpenPerBot,
    ...more
  }: { old?: string[]; dir?: string; beforeMs?: number; maxOpenPerBot?: number } & Partial<
    Pick<ReceiptDeps, "origin" | "facts" | "mailCard" | "now" | "mask">
  > = {},
) {
  const dir = given ?? (await fs.mkdtemp(path.join(tmpdir(), "kinbot-receipts-")));
  if (!given) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const executor = await fakeExecutor(t);
  const catalog = createToolCatalog({
    source: () => ({
      key: "executor|org",
      apps: async () =>
        Object.keys(APP_TOOLS).map((slug) => ({ id: slug, slug, name: `App ${slug}`, status: "connected" })),
      tools: async (id) => APP_TOOLS[id] ?? [],
    }),
  });
  const access = createToolAccess({
    store: createToolAccessStore({ file: path.join(dir, "tool-access.json"), existingBots: async () => old }),
    catalog,
    executorOn: () => true,
  });
  const approvals = createCallApprovals({ file: path.join(dir, "call-approvals.json") });
  const gate = createToolGate({ access, approvals, botName: async (slug) => slug, holdMs: 20_000 });
  const store = createReceiptStore({ dir: path.join(dir, "receipts"), ...(more.now ? { now: more.now } : {}) });
  const facts: ReceiptDeps["facts"] = async (slug, app, tool) => {
    const found = (await catalog.apps(slug))!.find((one) => one.id === app);
    if (!found) return { appName: app, tool: null };
    return { appName: found.name, tool: (await catalog.tools(slug, found)).find((one) => one.name === tool) ?? null };
  };
  const logged: string[] = [];
  /** What the test says of a tool in the place of its level. */
  const says = new Map<string, Awaited<ReturnType<UndoDeps["may"]>>>();
  const undo = createReceiptUndo({
    store,
    request: (slug, init) => proxy.request(slug, { lane: "undo", ...init, asBot: false, gated: false }),
    generation: (slug) => proxy.generation(slug),
    async may(slug, app, tool) {
      const told = says.get(tool.split(".").at(-1)!) ?? says.get(app);
      if (told) return told;
      const found = await access.check(slug, app, tool);
      return found.ok ? found.level : "no";
    },
    tools: async (_slug, app) => (APP_TOOLS[app] ?? []).map((one) => one.name),
    beforeMs,
    log: (line) => logged.push(line),
    ...(more.now ? { now: more.now } : {}),
    ...(more.mask ? { mask: more.mask } : {}),
  });
  t.after(undo.close);
  const receipts = createReceipts({
    store,
    facts,
    undo,
    origin: async () => [PLACE],
    log: (line) => logged.push(line),
    ...more,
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
    receipts,
    ...(maxOpenPerBot ? { maxOpenPerBot } : {}),
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/executor`;
  let next = 0;
  async function send(bot: string, body: unknown, signal?: AbortSignal) {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${bot}`, "content-type": "application/json", accept: "text/event-stream" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
    return { status: response.status, answer: data ? JSON.parse(data) : null };
  }
  const tool = (name: string, args: unknown, { bot = "atlas", signal }: { bot?: string; signal?: AbortSignal } = {}) =>
    send(bot, { jsonrpc: "2.0", id: ++next, method: "tools/call", params: { name, arguments: args } }, signal);
  const call = (toolPath: string, input: unknown = {}, bot = "atlas") =>
    tool("call", { calls: { path: `tools.${toolPath}`, input } }, { bot });
  /** The bot's lines, once `ready` says they are as they will be. */
  async function lines(ready: (lines: Awaited<ReturnType<typeof store.read>>["lines"]) => boolean, bot = "atlas") {
    const until = Date.now() + 10_000;
    for (;;) {
      const { lines: now } = await store.read(bot);
      if (ready(now)) return structuredClone(now);
      if (Date.now() > until) throw new Error(`the receipt never got there: ${JSON.stringify(now, null, 1)}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  /** What is there once everything asked so far has been taken down: a call of its own marks the end. */
  async function settled(bot = "atlas") {
    await call("planilhas.api.values.sheetsSpreadsheetsValuesUpdate", { body: {} }, bot);
    const all = await lines(
      (now) => now.at(-1)?.what.kind === "sheet" && now.every((one) => one.outcome !== "sent"),
      bot,
    );
    return all.slice(0, -1);
  }
  return {
    says,
    undo,
    dir,
    executor,
    access,
    approvals,
    catalog,
    facts,
    store,
    receipts,
    proxy,
    send,
    tool,
    call,
    lines,
    settled,
    logged,
  };
}
