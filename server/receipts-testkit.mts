// What the tests of the receipt share: the real proxy, gate, levels and receipt, in front of a little Executor with a made-up Google
// Calendar and Gmail (fake-google.mts).
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { createCallApprovals, type CallPlace } from "./call-approvals.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { APP_TOOLS, fails, fakeGoogle } from "./fake-google.mts";
import { createReceiptStore } from "./receipt-store.mts";
import { createReceipts, type ReceiptDeps } from "./receipts.mts";
import { createReceiptUndo, type UndoDeps } from "./receipt-undo.mts";
import { createToolAccess, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { createToolGate } from "./tool-gate.mts";
import { parseToolPath } from "./tool-path.mts";

type Json = Record<string, any>;

/** What a call waits for before it is made, one after another: a person's yes, or something its tool asks midway. */
type Step = "approval" | "input";
type Asking = { index: number; one: Json; steps: Step[] };
type Running = { asking: Asking[]; values: Json[]; single: boolean };

/**
 * A little Executor, which answers as the real one does (branch v2, b96e676f): at most 100 calls in one message, only so many
 * messages at once (`room`), and the calls that ask something ask one at a time, holding their place until they are answered.
 * `on` may answer a message in its place: a result, `"hang"`, `"cut"`, or a status.
 */
export async function fakeExecutor(t: TestContext) {
  const google = fakeGoogle();
  const calls: { path: string; input: any }[] = [];
  const state: {
    on: ((message: Json) => unknown) | null;
    asks: ((path: string) => Step[]) | null;
    batch: unknown[] | null;
    client: string;
    /** The session of the message being answered. */
    session: string;
    room: number;
    /** How long an answer takes, by the calls in its message, and a session to open. */
    pace: ((paths: string[]) => number) | null;
    openMs: number;
  } = { on: null, asks: null, batch: null, client: "", session: "", room: 64, pace: null, openMs: 0 };
  /** Things being read at once, now and at most. */
  const reading = { now: 0, most: 0 };
  const open = new Set<Running>();
  const waiting = new Map<string, Running>();
  let asked = 0;
  let sessions = 0;
  const clients = new Map<string, string>();
  /** What each session still waits for: ending it cuts all of that. */
  const pending = new Map<string, Set<http.ServerResponse>>();

  const run = (one: Json) => {
    // A path only this reads isn't one Kinbot may leave out.
    const { app, tool } = parseToolPath(one.path) ?? { app: "", tool: String(one.path) };
    calls.push({ path: `${app}.${tool}`, input: one.input });
    return { path: one.path, ...google.call(tool, one.input) };
  };
  /** Its next question, or its end. */
  const drive = (one: Running): Json => {
    const step = one.asking[0]?.steps[0];
    if (!step) {
      open.delete(one);
      const value = one.single ? one.values[0] : one.values;
      return { status: "completed", execution: { ok: true, value, toolCalls: [] } };
    }
    const requestId = `${step === "approval" ? "apr" : "elc"}_${++asked}`;
    waiting.set(requestId, one);
    return { status: `${step}-required`, requestId };
  };
  function call(given: Json | Json[]): Json {
    const all = [given].flat();
    if (open.size >= state.room) return { status: "capacity-exceeded" };
    if (all.length > 100)
      return { status: "completed", execution: { ok: false, error: { kind: "ToolCallLimitExceeded", message: "" } } };
    const values: Json[] = [];
    const asking: Asking[] = [];
    for (const [index, one] of all.entries()) {
      const steps = state.asks?.(String(one.path)) ?? [];
      if (steps.length) asking.push({ index, one, steps: [...steps] });
      else values[index] = run(one);
    }
    const running = { asking, values, single: !Array.isArray(given) };
    open.add(running);
    return drive(running);
  }
  function resume({ requestId, response }: Json): Json {
    const one = waiting.get(requestId);
    if (!one) return { status: "unavailable", requestId, reason: "not-found", message: "", pending: [] };
    waiting.delete(requestId);
    const now = one.asking[0]!;
    if (response?.action !== "accept") {
      const step = now.steps[0];
      one.values[now.index] = {
        path: now.one.path,
        ...(step === "approval" ? fails.denied() : fails.thrown("nobody answered")),
      };
      one.asking.shift();
    } else {
      now.steps.shift();
      if (!now.steps.length) {
        one.values[now.index] = run(now.one);
        one.asking.shift();
      }
    }
    return drive(one);
  }
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "");
    const own = String(req.headers["mcp-session-id"]);
    if (req.method === "DELETE") {
      for (const one of pending.get(own) ?? []) one.destroy();
      return void res.writeHead(200).end();
    }
    const held = pending.get(own) ?? new Set();
    pending.set(own, held.add(res));
    res.once("close", () => held.delete(res));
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
      await pause(state.openMs);
      const id = `s${++sessions}`;
      clients.set(id, String(message.params?.clientInfo?.name ?? ""));
      res.setHeader("mcp-session-id", id);
      return answer({ protocolVersion: "2025-06-18" });
    }
    state.session = own;
    state.client = clients.get(own) ?? "";
    const special = await state.on?.(message);
    if (special === "hang") return;
    if (special === "cut") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": going\n\n");
      return void setTimeout(() => res.destroy(), 10);
    }
    if (typeof special === "number") return void res.writeHead(special).end("{}");
    if (special) return answer(special);
    const say = (body: Json) => answer({ structuredContent: body });
    if (message.params?.name === "resume") return say(resume(message.params.arguments));
    if (message.params?.name !== "call") return say({ status: "completed", execution: { ok: true, value: null } });
    const { calls: given } = message.params.arguments;
    const said = call(given);
    const paths = [given].flat().map((one: Json) => String(one?.path));
    const gets = paths.filter((one) => one.endsWith("Get")).length;
    reading.most = Math.max(reading.most, (reading.now += gets));
    await pause(state.pace?.(paths) ?? 0);
    reading.now -= gets;
    say(said);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    google,
    calls,
    state,
    waiting,
    reading,
    sessions: () => sessions,
  };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * What a real Executor and Google took, measured on 2026-12-25 with everything open: 0.6 s to read one event and 1.5 s for 30; 1.2 s to
 * change one, 3.7 s for 20.
 */
export const REAL_PACE = (paths: string[]) =>
  paths.every((one) => one.endsWith("Get")) ? 570 + 31 * paths.length : 1_070 + 130 * paths.length;

export const PLACE: CallPlace = { threadId: "chat-1", rooms: [], privateChat: false };

/** Every call names its account, as Executor wants. */
const named = (one: Json): Json =>
  one.input?.accountId ? one : { ...one, input: { accountId: "acc", input: one.input ?? {} } };

export async function setup(
  t: TestContext,
  {
    old = ["atlas"],
    dir: given,
    beforeMs = 5_000,
    quietMs = 100,
    maxOpenPerBot,
    executorOf = () => "executor|org",
    ...more
  }: {
    /** Which Executor each bot has. */
    executorOf?: UndoDeps["executor"];
    old?: string[];
    dir?: string;
    beforeMs?: number | null;
    quietMs?: number;
    maxOpenPerBot?: number;
  } & Partial<Pick<ReceiptDeps, "origin" | "facts" | "mailCard" | "now" | "mask">> = {},
) {
  const dir = given ?? (await fs.mkdtemp(path.join(tmpdir(), "kinbot-receipts-")));
  // A line may still be on its way to the disk.
  if (!given) t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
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
    executor: executorOf,
    async may(slug, app, tool) {
      const told = says.get(tool.split(".").at(-1)!) ?? says.get(app);
      if (told) return told;
      const found = await access.check(slug, app, tool);
      return found.ok ? found.level : "no";
    },
    tools: async (_slug, app) => (APP_TOOLS[app] ?? []).map((one) => one.name),
    // `null`: the limits there are.
    ...(beforeMs === null ? {} : { beforeMs: () => beforeMs }),
    quietMs,
    laterMs: 20,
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
  const tool = (name: string, asked: any, { bot = "atlas", signal }: { bot?: string; signal?: AbortSignal } = {}) => {
    const { calls } = asked ?? {};
    const args = name === "call" ? { calls: Array.isArray(calls) ? calls.map(named) : named(calls) } : asked;
    return send(bot, { jsonrpc: "2.0", id: ++next, method: "tools/call", params: { name, arguments: args } }, signal);
  };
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
