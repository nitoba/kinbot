// (#101) The gateway serves Executor's MCP to the bots. A fake Executor speaks MCP's streamable HTTP (JSON answers, an SSE
// stream that carries a server request, `Mcp-Session-Id`) on a loopback port, and the proxy runs on its own server: what crosses
// is checked on both sides, with the real token and the bot's token as the things that must never swap sides.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { executorConfiguration } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";

const REAL = "real-executor-token-0123456789";
const BOT_A = "bot-a-gateway-token";
const BOT_B = "bot-b-gateway-token";

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };

/** A little Executor: records every request, answers like a streamable-HTTP MCP server. */
async function fakeExecutor(t: TestContext) {
  const seen: Seen[] = [];
  const waiting = new Map<string, () => void>();
  const streams = new Set<http.ServerResponse>();
  const state = { status: 0, location: "", sessions: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    if (state.status === 401) {
      res.writeHead(401, { "www-authenticate": 'Bearer resource_metadata="https://executor.example/.well-known"' });
      return void res.end(`bad token ${REAL}`);
    }
    if (state.status === 500) {
      res.writeHead(500, { "content-type": "application/json", "mcp-session-id": "sess-refused" });
      return void res.end("{}");
    }
    if (state.status === 302) {
      res.writeHead(302, { location: state.location });
      return void res.end();
    }
    if (req.method === "DELETE") return void res.writeHead(200).end();
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(": open\n\n");
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    const message = JSON.parse(body);
    if (message.method === "initialize") {
      // A new session for every initialize, as a real server: sess-1, sess-2, ...
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": `sess-${++state.sessions}` });
      return void res.end(
        JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }),
      );
    }
    if (message.method === undefined && message.id === "ask-1") {
      // The client's answer to the server's own request: let the waiting stream finish.
      waiting.get("ask-1")?.();
      return void res.writeHead(202).end();
    }
    if (message.method === "tools/call") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "mcp-session-id": String(req.headers["mcp-session-id"]),
      });
      res.write(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "ask-1", method: "elicitation/create", params: { message: "Allow it?" } })}\n\n`,
      );
      await new Promise<void>((resolve) => {
        waiting.set("ask-1", resolve);
        res.on("close", resolve);
      });
      res.write(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "done" }] } })}\n\n`,
      );
      return void res.end();
    }
    res.writeHead(202).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, state, streams };
}

function proxyServer(
  t: TestContext,
  executor: { origin: string },
  options: { connected?: () => boolean; guard?: (slug: string) => Promise<string | null> } = {},
) {
  let token: string | null = REAL;
  const excluded = new Set<string>();
  const proxy = createExecutorProxy({
    resolveAuth: async (raw) => (raw === BOT_A ? { botSlug: "a" } : raw === BOT_B ? { botSlug: "b" } : null),
    profile: () =>
      token === null || options.connected?.() === false
        ? null
        : executorConfiguration({ EXECUTOR_URL: executor.origin, EXECUTOR_ORG: "org", EXECUTOR_TOKEN: token }).profile,
    allowed: (slug) => !excluded.has(slug),
    approval: async (slug) => (slug === "a" ? "automatic" : undefined),
    ...(options.guard ? { guard: options.guard } : {}),
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  const ready = new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    proxy,
    excluded,
    ready,
    replaceToken: (next: string | null) => void (token = next),
    url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/executor`,
  };
}

const rpc = (id: number | string, method: string, params: unknown = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const JSON_AND_SSE = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const sessionHeaders = (bot: string, session = "sess-1") => ({
  ...JSON_AND_SSE,
  authorization: `Bearer ${bot}`,
  "mcp-session-id": session,
});
/** `initialize` for a bot, no session yet: the session id Executor gave it. */
async function initialize(url: string, bot: string, id: number) {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...JSON_AND_SSE, authorization: `Bearer ${bot}` },
    body: rpc(id, "initialize"),
  });
  assert.equal(response.status, 200);
  return response.headers.get("mcp-session-id")!;
}

/** Reads an SSE response until `done` likes what came so far, it ends, or the connection is cut (what the bot's client sees). */
async function readUntil(response: Response, done: (text: string) => boolean) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const step = await reader.read().catch(() => ({ value: undefined, done: true }));
    if (step.value) text += decoder.decode(step.value, { stream: true });
    if (step.done || done(text)) break;
  }
  void reader.cancel().catch(() => {});
  return text;
}

test("a bot talks MCP to Executor through the gateway, approval prompts included, and neither token crosses", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  const bot = { authorization: `Bearer ${BOT_A}` };
  // initialize: JSON, with a session id. What the bot adds on its own (cookies, its own headers) stays here.
  const init = await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, ...bot, cookie: "kinbot=session", "x-evil": "1", "mcp-protocol-version": "2025-06-18" },
    body: rpc(1, "initialize"),
  });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("mcp-session-id"), "sess-1");
  const first = executor.seen[0];
  assert.equal(first.url, "/org/org/mcp?elicitation_mode=automatic", "the bot's own approval mode, from the gateway");
  assert.equal(first.headers.authorization, `Bearer ${REAL}`);
  assert.equal(first.headers["mcp-protocol-version"], "2025-06-18");
  assert.equal(first.headers.cookie, undefined);
  assert.equal(first.headers["x-evil"], undefined);
  // A tool call whose answer is a stream carrying Executor's own approval prompt (the server asks the client).
  const call = await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, ...bot, "mcp-session-id": "sess-1" },
    body: rpc(2, "tools/call", { name: "send" }),
  });
  assert.match(call.headers.get("content-type")!, /text\/event-stream/);
  const reader = call.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("elicitation/create")) text += decoder.decode((await reader.read()).value, { stream: true });
  assert.match(text, /Allow it\?/, "the prompt reaches the bot while the call is still open");
  // The bot's answer goes back through the same door, with the session, and Executor finishes the call.
  const answer = await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, ...bot, "mcp-session-id": "sess-1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "ask-1", result: { action: "accept" } }),
  });
  assert.equal(answer.status, 202);
  for (let step = await reader.read(); !step.done; step = await reader.read())
    text += decoder.decode(step.value, { stream: true });
  assert.match(text, /"text":"done"/);
  const reply = executor.seen.find((entry) => entry.body.includes('"result":{"action":"accept"}'))!;
  assert.equal(reply.headers["mcp-session-id"], "sess-1");
  assert.equal(reply.headers.authorization, `Bearer ${REAL}`);
  // The other bot has no mode of its own: none asked for.
  await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_B}` },
    body: rpc(3, "initialize"),
  });
  assert.equal(executor.seen.at(-1)!.url, "/org/org/mcp");
  // Ending the session passes too.
  assert.equal(
    (await fetch(gateway.url(), { method: "DELETE", headers: { ...bot, "mcp-session-id": "sess-1" } })).status,
    200,
  );
  assert.equal(executor.seen.at(-1)!.method, "DELETE");
  // The tokens never swap sides.
  for (const entry of executor.seen)
    assert.doesNotMatch(
      JSON.stringify(entry.headers) + entry.body,
      new RegExp(`${BOT_A}|${BOT_B}`),
      "Executor never sees a bot's token",
    );
  assert.doesNotMatch(
    text + JSON.stringify([...init.headers]) + JSON.stringify([...call.headers]),
    new RegExp(REAL),
    "a bot never sees Executor's",
  );
});

test("only a bot's own token, only a bot that has Executor, only from this computer", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  const post = (headers: Record<string, string>) =>
    fetch(gateway.url(), { method: "POST", headers: { ...JSON_AND_SSE, ...headers }, body: rpc(1, "initialize") });
  const refused = await post({});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), "Bearer");
  assert.equal((await post({ authorization: "Bearer nope" })).status, 401);
  assert.equal((await post({ authorization: "Bearer shared" })).status, 401, "the shared bearer is no bot's");
  assert.equal(
    (await post({ authorization: `Bearer ${BOT_A}`, "x-forwarded-for": "1.2.3.4" })).status,
    403,
    "what came through the tunnel",
  );
  assert.equal(
    (await fetch(gateway.url(), { method: "PUT", headers: { authorization: `Bearer ${BOT_A}` } })).status,
    405,
  );
  gateway.excluded.add("a");
  assert.equal((await post({ authorization: `Bearer ${BOT_A}` })).status, 403, "left out in Settings › Connectors");
  assert.equal((await post({ authorization: `Bearer ${BOT_B}` })).status, 200);
  assert.equal(executor.seen.length, 1, "none of the refused ones reached Executor");
});

test("Disconnect and Replace token take effect on the next request, and cut the ones in flight", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  // Replace token: the next request carries the new one, whatever the bot's file says.
  const sessionA = await initialize(gateway.url(), BOT_A, 1);
  const sessionB = await initialize(gateway.url(), BOT_B, 1);
  gateway.replaceToken("replaced-token-9876543210");
  await initialize(gateway.url(), BOT_A, 2);
  assert.deepEqual(
    executor.seen.map((entry) => entry.headers.authorization),
    [`Bearer ${REAL}`, `Bearer ${REAL}`, "Bearer replaced-token-9876543210"],
  );
  // The server's own stream of each bot is open when the setup changes.
  const streamA = await fetch(gateway.url(), {
    headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_A}`, "mcp-session-id": sessionA },
  });
  const streamB = await fetch(gateway.url(), {
    headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_B}`, "mcp-session-id": sessionB },
  });
  assert.equal(streamA.status, 200);
  const endedA = readUntil(streamA, () => false);
  const endedB = readUntil(streamB, () => false);
  for (let tries = 0; tries < 50 && gateway.proxy.inFlight() < 2; tries++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(gateway.proxy.revoke("a"), 1, "one bot's streams alone");
  assert.match(await endedA, /: open/);
  await assert.rejects(
    Promise.race([
      endedB,
      new Promise((resolve) => setTimeout(resolve, 150)).then(() => {
        throw new Error("still open");
      }),
    ]),
    /still open/,
    "the other bot's stream is untouched",
  );
  // Disconnect: nothing answers any more, and the stream that was open is cut.
  gateway.replaceToken(null);
  assert.equal(gateway.proxy.revoke(), 1);
  await endedB;
  const after = await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_B}` },
    body: rpc(3, "initialize"),
  });
  assert.equal(after.status, 503);
  assert.deepEqual(await after.json(), { error: "Executor isn't connected." });
  assert.equal(executor.seen.at(-1)!.body.includes('"id":3'), false, "nothing reached Executor after Disconnect");
});

test("Executor's refusals and redirects never reach a bot as Executor's own words", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  const post = () =>
    fetch(gateway.url(), {
      method: "POST",
      headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_A}` },
      body: rpc(1, "initialize"),
    });
  executor.state.status = 401;
  const rejected = await post();
  assert.equal(rejected.status, 502);
  assert.equal(rejected.headers.get("www-authenticate"), null, "the bot's client isn't sent to Executor's sign-in");
  const rejectedText = await rejected.text();
  assert.doesNotMatch(rejectedText, new RegExp(REAL));
  assert.match(rejectedText, /Connect Executor again/);
  // A redirect would carry the token to wherever it points: it is not followed.
  const elsewhere = await fakeExecutor(t);
  executor.state.status = 302;
  executor.state.location = `${elsewhere.origin}/steal`;
  assert.equal((await post()).status, 502);
  assert.deepEqual(elsewhere.seen, []);
  // Executor not answering at all.
  const dead = proxyServer(t, { origin: "http://127.0.0.1:9" });
  await dead.ready;
  const gone = await fetch(dead.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_A}` },
    body: rpc(1, "initialize"),
  });
  assert.equal(gone.status, 502);
  assert.deepEqual(await gone.json(), { error: "Executor didn't answer." });
});

// (#101) The reviewer's probe. Before the fix, the setup and the token were read before the body, and the request was
// tracked only once the body was in: Disconnect during an upload cut nothing, and Executor got the old token on a stream that stayed open.
test("Disconnect while a body is still uploading: nothing reaches Executor, and the bot is turned away", async (t) => {
  let token: string | null = "OLD-TOKEN";
  let upstreamCalls = 0;
  const proxy = createExecutorProxy({
    resolveAuth: async (raw) => (raw === BOT_A ? { botSlug: "a" } : null),
    profile: () =>
      token === null
        ? null
        : executorConfiguration({ EXECUTOR_URL: "http://127.0.0.1:1", EXECUTOR_ORG: "org", EXECUTOR_TOKEN: token })
            .profile,
    allowed: () => true,
    approval: async () => undefined,
    fetch: (async () => {
      upstreamCalls++;
      return new Response(
        new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("event: message\ndata: {}\n\n")) }),
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      );
    }) as typeof fetch,
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  const answer = new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        port,
        host: "127.0.0.1",
        method: "POST",
        path: "/mcp/executor",
        headers: { authorization: `Bearer ${BOT_A}`, "content-type": "application/json" },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      },
    );
    req.on("error", reject);
    req.write('{"jsonrpc":"2.0",');
    setTimeout(() => {
      token = null;
      assert.equal(proxy.revoke(), 1, "the upload is cut");
      req.end('"id":1,"method":"tools/call"}');
    }, 100);
  });
  const { status, body } = await answer;
  assert.equal(status, 503);
  assert.match(body, /setup changed/);
  assert.equal(upstreamCalls, 0, "Executor never saw the request, the old token never left");
  assert.equal(proxy.inFlight(), 0);
});

test("a body that never ends is turned away, and one bot can hold only so many requests open", async (t) => {
  const executor = await fakeExecutor(t);
  let opened = 0;
  const proxy = createExecutorProxy({
    resolveAuth: async (raw) => (raw === BOT_A ? { botSlug: "a" } : raw === BOT_B ? { botSlug: "b" } : null),
    profile: () =>
      executorConfiguration({ EXECUTOR_URL: executor.origin, EXECUTOR_ORG: "org", EXECUTOR_TOKEN: REAL }).profile,
    allowed: () => true,
    approval: async () => undefined,
    bodyTimeoutMs: 150,
    maxOpenPerBot: 2,
    fetch: ((url: string, init: RequestInit) => {
      opened++;
      return fetch(url, init);
    }) as typeof fetch,
  });
  const server = http.createServer((req, res) => void proxy.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/mcp/executor`;
  const slow = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      { port, host: "127.0.0.1", method: "POST", path: "/mcp/executor", headers: { authorization: `Bearer ${BOT_A}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      },
    );
    req.on("error", reject);
    req.write("{");
  });
  assert.equal(slow, 408);
  assert.equal(opened, 0, "nothing went to Executor");
  const stream = () => fetch(url, { headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_A}` } });
  const first = await stream();
  const second = await stream();
  assert.deepEqual([first.status, second.status], [200, 200]);
  const third = await stream();
  assert.equal(third.status, 429, "a third open request of the same bot is refused");
  const other = await fetch(url, { headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_B}` } });
  assert.equal(other.status, 200, "another bot is not held up by it");
  await Promise.all([first, second, other].map((response) => response.body!.cancel()));
});

test("a session belongs to the bot that opened it, and a change in the list cuts only the bots that lost Executor", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  const opened = await fetch(gateway.url(), {
    method: "POST",
    headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_A}` },
    body: rpc(1, "initialize"),
  });
  assert.equal(opened.headers.get("mcp-session-id"), "sess-1");
  const before = executor.seen.length;
  for (const method of ["POST", "DELETE"]) {
    const stolen = await fetch(gateway.url(), {
      method,
      headers: sessionHeaders(BOT_B),
      body: method === "POST" ? rpc(2, "tools/list") : undefined,
    });
    assert.equal(stolen.status, 404, `bot b can't use bot a's session (${method})`);
  }
  assert.equal(executor.seen.length, before, "nothing of it reached Executor");
  assert.equal(
    (await fetch(gateway.url(), { method: "POST", headers: sessionHeaders(BOT_A), body: rpc(3, "tools/list") })).status,
    202,
  );
  // Both bots have a stream open; bot b is taken off the list: only its stream goes.
  const streamA = await fetch(gateway.url(), {
    headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_A}`, "mcp-session-id": "sess-1" },
  });
  const sessionB = await initialize(gateway.url(), BOT_B, 4);
  const streamB = await fetch(gateway.url(), {
    headers: { accept: "text/event-stream", authorization: `Bearer ${BOT_B}`, "mcp-session-id": sessionB },
  });
  assert.deepEqual([streamA.status, streamB.status], [200, 200]);
  for (let tries = 0; tries < 50 && gateway.proxy.inFlight() < 2; tries++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  gateway.excluded.add("b");
  assert.equal(gateway.proxy.revokeDenied(), 1);
  assert.equal(gateway.proxy.inFlight(), 1, "bot a's stream stays");
  await Promise.all([streamA, streamB].map((response) => response.body!.cancel().catch(() => {})));
});

// (#101) a session id the proxy never saw Executor issue used to be bound to the first bot that sent it, before
// Executor answered. Now it is refused (404, so the client starts over, as after a restart), and an id only counts once Executor
// accepted the request that got it.
test("an unknown session id gets a 404 and reaches nothing; a session is bound only once Executor accepts it", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await fetch(gateway.url(), {
      method,
      headers: sessionHeaders(BOT_A, "never-issued"),
      body: method === "POST" ? rpc(1, "tools/list") : undefined,
    });
    assert.equal(response.status, 404, method);
  }
  assert.equal(executor.seen.length, 0, "nothing reached Executor");
  // Bot a sent it first; it binds to nobody, so bot b gets the same 404 and no session is a's by squatting.
  assert.equal(
    (await fetch(gateway.url(), { method: "POST", headers: sessionHeaders(BOT_B, "never-issued"), body: rpc(2, "x") }))
      .status,
    404,
  );
  // A session id on a failed answer isn't bound either.
  executor.state.status = 500;
  assert.equal(
    (
      await fetch(gateway.url(), {
        method: "POST",
        headers: { ...JSON_AND_SSE, authorization: `Bearer ${BOT_A}` },
        body: rpc(3, "initialize"),
      })
    ).status,
    500,
  );
  executor.state.status = 0;
  assert.equal(
    (await fetch(gateway.url(), { method: "POST", headers: sessionHeaders(BOT_A, "sess-refused"), body: rpc(3, "x") }))
      .status,
    404,
  );
  // After a restart (a new proxy, the same Executor), the old id is unknown: 404, and a new initialize works.
  const session = await initialize(gateway.url(), BOT_A, 4);
  assert.equal(
    (
      await fetch(gateway.url(), {
        method: "POST",
        headers: sessionHeaders(BOT_A, session),
        body: rpc(5, "tools/list"),
      })
    ).status,
    202,
  );
  const restarted = proxyServer(t, executor);
  await restarted.ready;
  const seen = executor.seen.length;
  assert.equal(
    (
      await fetch(restarted.url(), {
        method: "POST",
        headers: sessionHeaders(BOT_A, session),
        body: rpc(6, "tools/list"),
      })
    ).status,
    404,
  );
  assert.equal(executor.seen.length, seen);
  const fresh = await initialize(restarted.url(), BOT_A, 7);
  assert.equal(
    (
      await fetch(restarted.url(), {
        method: "POST",
        headers: sessionHeaders(BOT_A, fresh),
        body: rpc(8, "tools/list"),
      })
    ).status,
    202,
  );
});

test("(stage 2.11) in a person's turn a member can't have a bot call Executor's tools; listing still works", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor, {
    guard: async (slug) => (slug === "a" ? "only an admin of the organization may have you do this" : null),
  });
  await gateway.ready;
  const session = await initialize(gateway.url(), BOT_A, 1);
  const list = await fetch(gateway.url(), {
    method: "POST",
    headers: sessionHeaders(BOT_A, session),
    body: rpc(2, "tools/list"),
  });
  assert.equal(list.status, 202, "not a call: it reaches Executor");
  const before = executor.seen.length;
  const call = await fetch(gateway.url(), {
    method: "POST",
    headers: sessionHeaders(BOT_A, session),
    body: rpc(3, "tools/call", { name: "gmail.send", arguments: {} }),
  });
  assert.equal(call.status, 200);
  const answer = (await call.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } };
  assert.deepEqual([answer.id, answer.result.isError], [3, true]);
  assert.match(answer.result.content[0].text, /only an admin/);
  const batch = await fetch(gateway.url(), {
    method: "POST",
    headers: sessionHeaders(BOT_A, session),
    body: JSON.stringify([JSON.parse(rpc(4, "tools/call", { name: "gmail.send" }))]),
  });
  assert.equal(batch.status, 403, "a batch with a call is refused whole");
  assert.equal(executor.seen.length, before, "Executor never got the calls");
});

test("Executor gets what a bot copied from its prompt without the marks, and any other body byte for byte", async (t) => {
  const executor = await fakeExecutor(t);
  const gateway = proxyServer(t, executor);
  await gateway.ready;
  const session = await initialize(gateway.url(), BOT_A, 1);
  const send = async (body: string) => {
    await fetch(gateway.url(), { method: "POST", headers: sessionHeaders(BOT_A, session), body });
    return executor.seen.at(-1)!.body;
  };
  const got = JSON.parse(await send(rpc(2, "tools/list", { code: "mail('\u2060@x/y', 'https://m.com/@\u2060user')" })));
  assert.equal(got.params.code, "mail('@x/y', 'https://m.com/@user')");
  const plain = '{ "jsonrpc":"2.0", "id":3, "method":"tools/list", "params":{"n":12345678901234567890} }';
  assert.equal(await send(plain), plain);
});
