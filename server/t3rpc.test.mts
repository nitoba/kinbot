import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "./t3rpc.mts";

test("a call on a closed socket fails instead of waiting forever", async () => {
  const client = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t" });
  const sent: string[] = [];
  // A closed WebSocket drops what is sent without throwing, as Node's does.
  client.ws = {
    readyState: WebSocket.CLOSED,
    send: (data: string) => {
      sent.push(data);
    },
  } as unknown as WebSocket;
  await assert.rejects(client.call("orchestration.getThreadProjection", { threadId: "T" }), /socket not open/u);
  assert.deepEqual(sent, []);
  assert.equal(client.pending.size, 0);
});

test("a call with its own deadline fails after it and leaves no pending entry; without one it waits as before", async () => {
  const client = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t" });
  client.ws = { readyState: WebSocket.OPEN, send: () => {} } as unknown as WebSocket;
  await assert.rejects(client.call("tag", {}, { timeoutMs: 10 }), { name: "T3TimeoutError" });
  await assert.rejects(client.dispatch({ type: "thread.runtime-mode.set" }, { timeoutMs: 10 }), {
    name: "T3TimeoutError",
  });
  assert.equal(client.pending.size, 0);
  void client.call("tag", {}).catch(() => {});
  assert.equal(client.pending.size, 1, "no deadline: the pending entry stays until T3 answers");
  // The client-wide deadline is still the default, and a per-call one overrides it.
  const timed = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t", timeoutMs: 10_000 });
  timed.ws = client.ws;
  await assert.rejects(timed.call("tag", {}, { timeoutMs: 5 }), { name: "T3TimeoutError" });
  assert.equal(timed.pending.size, 0);
});

test("what T3 says of a conversation comes without a prompt's marks; a routine keeps its own, to be written back", async () => {
  const client = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t" });
  const server = new EventTarget() as EventTarget & Record<string, unknown>;
  const said = { items: [{ text: "npm i \u2060@x/y, @\u2060Alpha", name: "\u2060@a.txt" }] };
  const answer = (message: object) =>
    queueMicrotask(() => server.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })));
  Object.assign(server, {
    readyState: WebSocket.OPEN,
    close() {},
    send(data: string) {
      const { _tag, id, tag } = JSON.parse(data);
      if (_tag !== "Request") return;
      if (/subscribe/.test(tag)) answer({ _tag: "Chunk", requestId: id, values: [said] });
      answer({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value: said } });
    },
  });
  const [realFetch, RealSocket] = [globalThis.fetch, globalThis.WebSocket];
  globalThis.fetch = (async () => Response.json({ ticket: "x" })) as unknown as typeof fetch;
  globalThis.WebSocket = Object.assign(
    function () {
      setTimeout(() => server.dispatchEvent(new Event("open")));
      return server;
    },
    { OPEN: 1, CLOSED: 3 },
  ) as unknown as typeof WebSocket;
  try {
    await client.connect();
    const clean = { items: [{ text: "npm i @x/y, @Alpha", name: "@a.txt" }] };
    assert.deepEqual(await client.call("orchestration.getThreadProjection"), clean);
    const seen: unknown[] = [];
    await client.stream("orchestration.subscribeThread", {}, (item) => seen.push(item)).done;
    await client.stream("scheduledTasks.subscribe", {}, (item) => seen.push(item)).done;
    assert.deepEqual(seen, [clean, said]);
  } finally {
    client.close();
    globalThis.fetch = realFetch;
    globalThis.WebSocket = RealSocket;
  }
});
