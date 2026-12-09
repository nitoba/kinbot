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
