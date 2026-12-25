// What the tests of the receipt share: the real proxy, gate, levels and receipt, in front of a little Executor with a made-up Google
// Calendar and Gmail whose tools have the real ones' names and answer in their shape.
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type { ToolFacts } from "../shared/tool-access.mts";
import { createCallApprovals, type CallPlace } from "./call-approvals.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { createReceiptStore } from "./receipt-store.mts";
import { createReceipts, type ReceiptDeps } from "./receipts.mts";
import { createToolAccess, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { createToolGate } from "./tool-gate.mts";

type Json = Record<string, any>;
const reads = (name: string) => ({ name, readOnly: true, annotations: { readOnlyHint: true } });
export const APP_TOOLS: Record<string, ToolFacts[]> = {
  agenda: [
    reads("api.events.calendarEventsGet"),
    reads("api.events.calendarEventsList"),
    { name: "api.events.calendarEventsInsert", title: "Create event" },
    { name: "api.events.calendarEventsPatch", title: "Change event" },
    { name: "api.events.calendarEventsUpdate" },
    { name: "api.events.calendarEventsDelete", title: "Delete event" },
  ],
  gmail: [
    reads("api.users.gmailUsersMessagesGet"),
    reads("api.users.gmailUsersMessagesList"),
    reads("api.users.gmailUsersThreadsGet"),
    { name: "api.users.gmailUsersMessagesModify" },
    { name: "api.users.gmailUsersMessagesBatchModify" },
    { name: "api.users.gmailUsersMessagesTrash" },
    { name: "api.users.gmailUsersThreadsModify" },
    { name: "api.users.gmailUsersMessagesSend", title: "Send e-mail" },
  ],
  planilhas: [{ name: "api.values.sheetsSpreadsheetsValuesUpdate", title: "Update values" }],
  // An app that says one of its reads writes.
  notas: [{ name: "notes.get", annotations: { readOnlyHint: false } }, { name: "notes.create" }],
};

const done = (value: unknown) => ({ ok: true, value });

export function fakeGoogle() {
  let serial = 0;
  const stamp = () => ({ etag: `"e${++serial}"`, updated: new Date(1_800_000_000_000 + serial * 1000).toISOString() });
  const events = new Map<string, Json>();
  const mails = new Map<string, { id: string; threadId: string; labelIds: string[]; subject: string; from: string }>();
  const missing = { ok: false, error: { kind: "ToolFailure", message: "The app answered 404: Not Found" } };
  const change = (id: string, body: Json) => {
    const next: Json = { ...events.get(id)!, ...stamp() };
    for (const [key, value] of Object.entries(body))
      if (value === null) delete next[key];
      else if (key === "start" || key === "end")
        next[key] = Object.fromEntries(Object.entries({ ...next[key], ...value }).filter(([, one]) => one !== null));
      else next[key] = value;
    events.set(id, next);
    return next;
  };
  const relabel = (id: string, body: Json) => {
    const mail = mails.get(id)!;
    const removed = body.removeLabelIds ?? [];
    mail.labelIds = [
      ...new Set([...mail.labelIds.filter((one) => !removed.includes(one)), ...(body.addLabelIds ?? [])]),
    ];
    return { id, threadId: mail.threadId, labelIds: mail.labelIds };
  };
  const view = (id: string) => {
    const mail = mails.get(id)!;
    const headers = [
      { name: "From", value: mail.from },
      { name: "Subject", value: mail.subject },
    ];
    return { id, threadId: mail.threadId, labelIds: [...mail.labelIds], payload: { headers } };
  };
  return {
    events,
    mails,
    addEvent: (id: string, fields: Json) => events.set(id, { id, status: "confirmed", ...stamp(), ...fields }),
    addMail: (
      id: string,
      labelIds: string[],
      more: Partial<{ subject: string; from: string; threadId: string }> = {},
    ) =>
      mails.set(id, {
        id,
        threadId: id,
        labelIds,
        subject: `Subject ${id}`,
        from: `Shop ${id} <${id}@shop.test>`,
        ...more,
      }),
    change,
    call(tool: string, input: Json): Json {
      const { path: at = {}, body = {} } = input?.input ?? input ?? {};
      const name = tool.split(".").at(-1)!;
      if (name.startsWith("calendarEvents")) {
        const id = String(at.eventId);
        if (name.endsWith("Insert")) {
          const made = { id: `ev${++serial}`, status: "confirmed", ...stamp(), ...body };
          events.set(made.id, made);
          return done(made);
        }
        if (!events.has(id)) return missing;
        if (name.endsWith("Get")) return done(structuredClone(events.get(id)));
        if (name.endsWith("Delete")) {
          change(id, { status: "cancelled" });
          return done(null);
        }
        return done(structuredClone(change(id, body)));
      }
      if (name === "gmailUsersMessagesSend") return done({ id: "sent-1", labelIds: ["SENT"] });
      if (name === "gmailUsersMessagesBatchModify") {
        for (const id of body.ids) if (mails.has(id)) relabel(id, body);
        return done(null);
      }
      if (name.startsWith("gmailUsersThreads")) {
        const inside = [...mails.values()].filter((mail) => mail.threadId === at.id);
        if (!inside.length) return missing;
        if (name.endsWith("Modify")) for (const { id } of inside) relabel(id, body);
        return done({ id: at.id, messages: inside.map(({ id }) => view(id)) });
      }
      if (name.startsWith("gmailUsersMessages")) {
        const id = String(at.id);
        if (!mails.has(id)) return missing;
        if (name.endsWith("Get")) return done(view(id));
        if (name.endsWith("Trash")) return done(relabel(id, { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] }));
        return done(relabel(id, body));
      }
      if (name.startsWith("sheets")) return done({ updatedRows: 3 });
      return done({});
    },
  };
}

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
    ...more
  }: { old?: string[]; dir?: string } & Partial<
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
  const receipts = createReceipts({
    store,
    facts,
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
