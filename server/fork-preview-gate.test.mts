// fork: T3's browser stream through the gateway (#119): a Bot's own thread and tab, read-only unless it is the control route,
// quality capped per use, and nothing of the page's query forwarded but what the gate names. Real sockets: a fake T3 stream
// behind the real upgrade handler.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createPreviewGate, mayForward, previewRequest } from "./fork-preview-gate.mts";
import { upgradeT3 } from "./t3-proxy.mts";

const q = (query: string) => new URLSearchParams(query);

test("a view never asks T3 for more than its use may: quality and size are capped, interactive is false", () => {
  const thumb = previewRequest(
    q("threadId=t&tabId=a&use=thumb&maxWidth=1600&maxHeight=1000&quality=95&interactive=true"),
    false,
  )!;
  assert.deepEqual(Object.fromEntries(thumb.query), {
    threadId: "t",
    tabId: "a",
    maxWidth: "480",
    maxHeight: "300",
    quality: "40",
    interactive: "false",
  });
  const view = previewRequest(q("threadId=t&tabId=a&maxWidth=9000&quality=100&interactive=true&extra=1"), false)!;
  assert.equal(view.use, "view");
  assert.deepEqual(Object.fromEntries(view.query), {
    threadId: "t",
    tabId: "a",
    maxWidth: "1920",
    maxHeight: "1200",
    quality: "70",
    interactive: "false",
  });
  const small = previewRequest(q("threadId=t&tabId=a&maxWidth=1&quality=1&paused=true"), false)!;
  assert.deepEqual(Object.fromEntries(small.query), {
    threadId: "t",
    tabId: "a",
    maxWidth: "160",
    maxHeight: "1200",
    quality: "10",
    interactive: "false",
    paused: "true",
  });
});

test("only the control route is interactive, and it asks for a use no matter what the page says", () => {
  const control = previewRequest(q("threadId=t&tabId=a&use=thumb&quality=100"), true)!;
  assert.equal(control.use, "control");
  assert.equal(control.query.get("interactive"), "true");
  assert.equal(control.query.get("quality"), "80");
  assert.equal(previewRequest(q("threadId=t&tabId=a&use=control"), false)!.query.get("interactive"), "false");
});

test("a request with no thread or tab, or an odd one, is refused", () => {
  assert.equal(previewRequest(q("tabId=a"), false), null);
  assert.equal(previewRequest(q("threadId=t"), false), null);
  assert.equal(previewRequest(q("threadId=a b&tabId=a"), false), null);
  assert.equal(previewRequest(q(`threadId=${"x".repeat(201)}&tabId=a`), false), null);
});

test("a read-only stream forwards acks, pause and resume, and never an input", () => {
  for (const type of ["ack", "pause", "resume"])
    assert.equal(mayForward("view", JSON.stringify({ type }), false), true, type);
  for (const message of [
    { type: "takeControl" },
    { type: "mouse" },
    { type: "key" },
    { type: "text", text: "x" },
    { type: "navigate", url: "https://x.test" },
    { type: "releaseControl" },
  ]) {
    assert.equal(mayForward("thumb", JSON.stringify(message), false), false, message.type);
    assert.equal(mayForward("view", JSON.stringify(message), false), false, message.type);
    assert.equal(mayForward("control", JSON.stringify(message), false), true, message.type);
  }
  assert.equal(mayForward("view", Buffer.from("{}"), true), false);
  assert.equal(mayForward("view", "not json", false), false);
});

const gate = createPreviewGate({
  ownsThread: async (environmentId, threadId) => environmentId === null && threadId === "bot-thread",
  serverTabs: async (_environmentId, threadId) => (threadId === "bot-thread" ? ["tab-1"] : []),
});
test("the gate says who is refused: another thread (4403) and a tab the thread does not have (4404)", async () => {
  assert.deepEqual(await gate(null, { threadId: "bot-thread", tabId: "tab-1" }), { ok: true });
  assert.deepEqual((await gate(null, { threadId: "someone-else", tabId: "tab-1" })).ok, false);
  const stranger = await gate(null, { threadId: "someone-else", tabId: "tab-1" });
  assert.equal(!stranger.ok && stranger.code, 4403);
  const gone = await gate(null, { threadId: "bot-thread", tabId: "tab-9" });
  assert.equal(!gone.ok && gone.code, 4404);
  const broken = createPreviewGate({
    ownsThread: async () => {
      throw new Error("down");
    },
    serverTabs: async () => [],
  });
  assert.equal(((await broken(null, { threadId: "bot-thread", tabId: "tab-1" })) as { code: number }).code, 4403);
});

// A fake T3 stream: what it is asked for and what it is told.
const upstreamUrls: string[] = [];
const upstreamInputs: string[] = [];
const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
upstream.on("connection", (socket, request) => {
  upstreamUrls.push(request.url!);
  socket.on("message", (data) => upstreamInputs.push(data.toString()));
  socket.send(JSON.stringify({ type: "control", canOperate: true, controller: "agent", generation: 1, dialog: null }));
});
await new Promise((resolve) => upstream.once("listening", resolve));
const gateway = http.createServer();
gateway.on(
  "upgrade",
  (req, socket, head) =>
    void upgradeT3(req, socket, head, new URL(req.url!, "http://x"), {
      authed: async () => true,
      resolveEnvironment: async () => ({
        baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
        token: "t3-token",
      }),
      previewGate: gate,
    }),
);
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
after(() => {
  upstream.close();
  gateway.close();
  gateway.closeAllConnections();
  for (const client of upstream.clients) client.terminate();
});

const connect = (path: string) =>
  new Promise<{ socket: WebSocket; messages: string[]; closed: Promise<{ code: number; reason: string }> }>(
    (resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${(gateway.address() as AddressInfo).port}${path}`);
      const messages: string[] = [];
      socket.on("message", (data) => messages.push(data.toString()));
      const closed = new Promise<{ code: number; reason: string }>((done) =>
        socket.on("close", (code, reason) => done({ code, reason: reason.toString() })),
      );
      socket.on("open", () => resolve({ socket, messages, closed }));
    },
  );
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "timed out");
};

test("a Bot's tab streams read-only: the page's interactive=true and quality are replaced, inputs never reach T3", async () => {
  upstreamUrls.length = 0;
  upstreamInputs.length = 0;
  const { socket, messages } = await connect(
    "/t3/api/preview-stream/ws?threadId=bot-thread&tabId=tab-1&use=thumb&quality=100&interactive=true&maxWidth=2000",
  );
  await until(() => messages.length > 0);
  assert.equal(upstreamUrls.length, 1);
  const sent = new URL(upstreamUrls[0]!, "http://x").searchParams;
  assert.deepEqual(Object.fromEntries(sent), {
    threadId: "bot-thread",
    tabId: "tab-1",
    maxWidth: "480",
    maxHeight: "300",
    quality: "40",
    interactive: "false",
  });
  socket.send(JSON.stringify({ type: "takeControl" }));
  socket.send(JSON.stringify({ type: "text", text: "secret" }));
  socket.send(JSON.stringify({ type: "ack" }));
  await until(() => upstreamInputs.length > 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(
    upstreamInputs.map((input) => JSON.parse(input).type),
    ["ack"],
  );
  socket.close();
});

test("the control route reaches T3 interactive and forwards input", async () => {
  upstreamUrls.length = 0;
  upstreamInputs.length = 0;
  const { socket, messages } = await connect(
    "/t3/api/preview-stream/control/ws?threadId=bot-thread&tabId=tab-1&interactive=false&quality=100",
  );
  await until(() => messages.length > 0);
  const sent = new URL(upstreamUrls[0]!, "http://x").searchParams;
  assert.equal(sent.get("interactive"), "true");
  assert.equal(sent.get("quality"), "80");
  socket.send(JSON.stringify({ type: "takeControl" }));
  await until(() => upstreamInputs.some((input) => JSON.parse(input).type === "takeControl"));
  socket.close();
});

test("another thread is closed with 4403 and a closed tab with 4404, and T3 is never asked", async () => {
  upstreamUrls.length = 0;
  const stranger = await connect("/t3/api/preview-stream/ws?threadId=someone-else&tabId=tab-1");
  assert.equal((await stranger.closed).code, 4403);
  const gone = await connect("/t3/api/preview-stream/ws?threadId=bot-thread&tabId=tab-9");
  assert.equal((await gone.closed).code, 4404);
  const nameless = await connect("/t3/api/preview-stream/ws?tabId=tab-1");
  assert.equal((await nameless.closed).code, 4403);
  assert.deepEqual(upstreamUrls, []);
});
