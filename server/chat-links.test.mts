// Which chat was continued in which (#65): the model, the file store (one writer at a time, survives a restart) and the
// routes over real HTTP, including a foreign origin and a body that isn't a pair.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createChatLinksRoutes, createChatLinksStore, MAX_LINKS, parseLinks, parsePair } from "./chat-links.mts";
import { later } from "./test-cleanup.mts";

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-chat-links-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "chat-links.json");
}
const onDisk = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("a file is read for well-formed pairs only, never a chat continued in itself, and capped", () => {
  assert.deepEqual(parseLinks({ a: "b", "bad id": "c", d: "d", e: 5, f: "g h" }), { a: "b" });
  assert.deepEqual(parseLinks(null), {});
  assert.deepEqual(parseLinks([["a", "b"]]), {});
  const many = Object.fromEntries(Array.from({ length: MAX_LINKS + 10 }, (_, i) => [`from${i}`, `to${i}`]));
  assert.equal(Object.keys(parseLinks(many)).length, MAX_LINKS);
});

test("a pair needs two chat ids and two different ones", () => {
  assert.deepEqual(parsePair({ from: "a", to: "b" }), { value: { from: "a", to: "b" } });
  for (const body of [{}, { from: "a" }, { from: "a", to: "a" }, { from: "a b", to: "c" }, { from: 1, to: "c" }, null])
    assert.ok("error" in parsePair(body), JSON.stringify(body));
});

test("a link is kept on disk, survives a new store, and the newest continuation of a chat is the one that counts", async (t) => {
  const file = tempFile(t);
  const store = createChatLinksStore({ file });
  assert.deepEqual(await store.link({ from: "old", to: "new1" }), { old: "new1" });
  assert.deepEqual(await store.link({ from: "old", to: "new2" }), { old: "new2" });
  assert.deepEqual(onDisk(file), { old: "new2" });
  assert.deepEqual(await createChatLinksStore({ file }).get(), { old: "new2" });
});

test("a file that can't be read is no links; the same link again is quiet; concurrent links are all kept", async (t) => {
  const file = tempFile(t);
  const heard: unknown[] = [];
  const store = createChatLinksStore({ file, onChange: (links) => heard.push(links) });
  await store.link({ from: "a", to: "b" });
  await store.link({ from: "a", to: "b" });
  assert.equal(heard.length, 1);
  writeFileSync(file, "{ nope");
  assert.deepEqual(await createChatLinksStore({ file }).get(), {});
  const fresh = createChatLinksStore({ file: tempFile(t) });
  await Promise.all(["a", "b", "c", "d"].map((id) => fresh.link({ from: id, to: `${id}2` })));
  assert.deepEqual(Object.keys(await fresh.get()).toSorted(), ["a", "b", "c", "d"]);
});

const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const readBody = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
};
const requireJson = (req: http.IncomingMessage) => {
  if (!String(req.headers["content-type"] ?? "").includes("application/json"))
    throw Object.assign(new Error("expected JSON"), { status: 415 });
};

async function serve(t: TestContext, origin = true) {
  const store = createChatLinksStore({ file: tempFile(t) });
  const routes = createChatLinksRoutes({ store, send, readBody, requireJson, checkOrigin: () => origin });
  const server = http.createServer((req, res) => {
    void routes
      .handle(req, res, new URL(req.url ?? "/", "http://x"))
      .then((handled) => handled || send(res, 404, { error: "no" }))
      .catch((error) => send(res, error.status ?? 500, { error: error.message }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(`${base}/api/chat-links`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { base, post, store };
}

test("GET answers with the links, never cached, and another device sees what the first linked", async (t) => {
  const { base, post } = await serve(t);
  const empty = await fetch(`${base}/api/chat-links`);
  assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.deepEqual(await empty.json(), { links: {} });
  assert.equal((await post({ from: "old", to: "new" })).status, 200);
  assert.deepEqual(await (await fetch(`${base}/api/chat-links`)).json(), { links: { old: "new" } });
});

test("POST refuses what is not a pair, a foreign origin and a body that is not JSON; nothing is saved", async (t) => {
  const { post, store } = await serve(t);
  for (const body of [{}, { from: "a" }, { from: "a", to: "a" }, [] as unknown])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal((await post("{}", { "content-type": "text/plain" })).status, 415);
  assert.deepEqual(await store.get(), {});
  const foreign = await serve(t, false);
  assert.equal((await foreign.post({ from: "a", to: "b" })).status, 403);
  assert.deepEqual(await foreign.store.get(), {});
});

test("a deleted chat takes its links with it, as the old chat and as the new one", async (t) => {
  const { base, post, store } = await serve(t);
  await post({ from: "a", to: "b" });
  await post({ from: "b", to: "c" });
  await post({ from: "x", to: "y" });
  const gone = await fetch(`${base}/api/chat-links?thread=b`, { method: "DELETE" });
  assert.equal(gone.status, 200);
  assert.deepEqual(await gone.json(), { links: { x: "y" } });
  assert.deepEqual(await store.get(), { x: "y" });
  assert.equal((await fetch(`${base}/api/chat-links?thread=bad%20id`, { method: "DELETE" })).status, 400);
  const foreign = await serve(t, false);
  await foreign.store.link({ from: "a", to: "b" });
  assert.equal((await fetch(`${foreign.base}/api/chat-links?thread=a`, { method: "DELETE" })).status, 403);
  assert.deepEqual(await foreign.store.get(), { a: "b" });
});
