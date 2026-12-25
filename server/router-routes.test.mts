// (#125) The routes behind Settings › Room router, over real HTTP, with a fake decision server standing in for
// every provider. A key is never in a response, a wrong key saves nothing, and Remove sends rooms back to their lead.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createRouterStore } from "./router-config.mts";
import { createRoomRouter } from "./room-router.mts";
import { createRouterRoutes } from "./router-routes.mts";
import type { Room } from "./rooms.mts";

const KEY = "sk-fake-router-0123456789abcdef";
const servers: http.Server[] = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));

const listen = async (handler: http.RequestListener) => {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

type Mode = "good" | "slow" | "redirect" | "html";
/** Decides like a good model: a deploy question goes to Dev (b1), "thanks" to nobody; a wrong key is a 401. */
async function provider(mode: () => Mode = () => "good") {
  const seen: { url: string; auth?: string; body: any }[] = [];
  const base = await listen((req, res) => {
    // Everything a provider is asked is a POST. Anything else is somebody else's, who still knows the port from another test.
    if (req.method !== "POST") return void (res.writeHead(404), res.end());
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
      seen.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      if (req.headers.authorization !== undefined && req.headers.authorization !== `Bearer ${KEY}` && mode() !== "html")
        return void (res.writeHead(401), res.end("{}"));
      const m = mode();
      if (m === "slow") return;
      if (m === "redirect") return void (res.writeHead(302, { location: "http://127.0.0.1:9/login" }), res.end());
      if (m === "html") return void res.end("<html>hello</html>");
      const thanks = /thanks/i.test(body?.state ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          answers: {
            needs_bot: { type: "noul", noul: thanks ? 0.02 : 0.95 },
            who: { type: "choice", choice: "b1", confidence: 0.92, probabilities: { b1: 0.92 } },
          },
        }),
      );
    });
  });
  return { seen, base };
}

async function setup(t: { after(fn: () => void): void }, mode?: () => Mode) {
  const dir = await mkdtemp(path.join(tmpdir(), "router-routes-"));
  t.after(() => void rm(dir, { recursive: true, force: true }));
  const fake = await provider(mode);
  const store = createRouterStore({ file: path.join(dir, "router.json"), keyFile: path.join(dir, ".vault-key") });
  const router = createRoomRouter({ store });
  const rooms: Room[] = [
    { id: "r1", name: "infra", parentId: null, settings: { defaultResponder: "router", lead: "alpha" } },
    { id: "r2", name: "home", parentId: null, settings: { defaultResponder: "lead", lead: "alpha" } },
    { id: "r3", name: "study", parentId: null, settings: { defaultResponder: "router", lead: "alpha" } },
  ] as unknown as Room[];
  const updates: unknown[] = [];
  let changes = 0;
  const routes = createRouterRoutes({
    store,
    router,
    rooms: {
      list: async () => rooms,
      update: async (id, patch) => {
        updates.push([id, patch]);
        const room = rooms.find((candidate) => candidate.id === id)!;
        Object.assign(room.settings, (patch as { settings: object }).settings);
        return room;
      },
    },
    changed: () => void (changes += 1),
    send: (res, status, body, headers) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    },
    requireJson: (req) => {
      if (!String(req.headers["content-type"] ?? "").includes("json"))
        throw Object.assign(new Error("send JSON"), { status: 415 });
    },
    checkOrigin: (req) => req.headers.origin === undefined || req.headers.origin === "http://kinbot.test",
  });
  const gateway = await listen(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
      res.writeHead(404);
      res.end();
    }
  });
  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${gateway}${route}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  const draft = (extra: Record<string, unknown> = {}) => ({
    provider: { kind: "local", url: `${fake.base}/v1/systemone`, protocol: "systemone", model: "m-1" },
    ...extra,
  });
  const custom = (apiKey: string | undefined, over: Record<string, unknown> = {}) => ({
    provider: {
      kind: "custom",
      url: `${fake.base}/v1/systemone`,
      protocol: "systemone",
      model: "m-1",
      placement: { in: "header", name: "authorization", scheme: "Bearer" },
      ...over,
    },
    ...(apiKey === undefined ? {} : { apiKey }),
  });
  return { call, fake, draft, custom, store, rooms, updates, dir, changes: () => changes, router };
}

test("with nothing saved the page is told 'none', and no room is on the router yet to list", async (t) => {
  const s = await setup(t);
  const { status, json } = await s.call("GET", "/api/router");
  assert.equal(status, 200);
  assert.equal(json.status, "none");
  assert.equal(json.provider, null);
  assert.equal(json.limit, 500);
  assert.deepEqual(
    json.rooms.map((room: { id: string }) => room.id),
    ["r1", "r3"],
  );
});

test("a test sends the two fixed cases and says it works", async (t) => {
  const s = await setup(t);
  const { json } = await s.call("POST", "/api/router/test", s.custom(KEY));
  assert.equal(json.result.ok, true, JSON.stringify(json));
  assert.equal(s.fake.seen.length, 2, "one request per sample message");
  assert.match(s.fake.seen[0]!.body.state, /Did the staging deploy finish\?/);
  assert.match(s.fake.seen[1]!.body.state, /thanks!/);
  assert.equal(s.fake.seen[0]!.auth, `Bearer ${KEY}`);
  assert.equal((await s.call("GET", "/api/router")).json.provider, null, "a test saves nothing");
});

test("a wrong key says so and saves nothing; the response never carries a key", async (t) => {
  const s = await setup(t);
  const { json, text } = await s.call("PUT", "/api/router", s.custom("sk-wrong-key-zzzzzzzzzz"));
  assert.equal(json.saved, false);
  assert.equal(json.result.kind, "auth");
  assert.match(json.result.title, /key wasn't accepted/);
  assert.ok(!text.includes("sk-wrong"));
  assert.equal((await s.call("GET", "/api/router")).json.status, "none");
});

test("a passing test saves; the page reads the hint, never the key, and the file holds no clear key", async (t) => {
  const s = await setup(t);
  const put = await s.call("PUT", "/api/router", s.custom(KEY));
  assert.equal(put.json.saved, true);
  assert.ok(s.changes() >= 1);
  const got = await s.call("GET", "/api/router");
  assert.equal(got.json.status, "ready");
  assert.equal(got.json.provider.hasKey, true);
  assert.equal(got.json.provider.keyHint, "sk-fake-…cdef");
  assert.ok(!got.text.includes(KEY) && !put.text.includes(KEY));
  assert.ok(!(await readFile(path.join(s.dir, "router.json"), "utf8")).includes(KEY));
  assert.ok(got.json.lastTest.ms >= 0);
});

test("editing with the key field blank keeps the saved key, for the same address only", async (t) => {
  const s = await setup(t);
  await s.call("PUT", "/api/router", s.custom(KEY));
  const same = await s.call("PUT", "/api/router", s.custom(undefined, { model: "m-2" }));
  assert.equal(same.json.saved, true, "same address, blank key: the saved one is used");
  const other = await s.call("PUT", "/api/router", s.custom(undefined, { url: "http://localhost:9/v1/systemone" }));
  assert.equal(other.json.saved, false, "another address is never handed the saved key");
  assert.equal(other.json.result.kind, "auth");
});

test("editing with the key field blank asks for the key again when only its place changes", async (t) => {
  const s = await setup(t);
  await s.call("PUT", "/api/router", s.custom(KEY));
  const moved = await s.call(
    "PUT",
    "/api/router",
    s.custom(undefined, { placement: { in: "query", name: "key", scheme: "raw" } }),
  );
  assert.equal(moved.json.saved, false, "the saved key isn't put in the address on its own");
  assert.equal(s.fake.seen.filter((c) => c.url.includes("key=")).length, 0, "and nothing was sent with it there");
  assert.equal(
    (await s.call("PUT", "/api/router", s.custom(KEY, { placement: { in: "query", name: "key", scheme: "raw" } }))).json
      .saved,
    true,
    "pasting it again is the person's choice",
  );
});

test("a provider that answers in the wrong language, redirects or is too slow gets a plain message", async (t) => {
  let mode: Mode = "html";
  const s = await setup(t, () => mode);
  const html = await s.call("POST", "/api/router/test", s.custom(KEY));
  assert.equal(html.json.result.kind, "bad-reply");
  assert.match(html.json.result.title, /not like Jev/);
  mode = "redirect";
  const redirect = await s.call("POST", "/api/router/test", s.custom(KEY));
  assert.equal(redirect.json.result.kind, "redirect");
  assert.deepEqual(redirect.json.result.redirect, { from: s.fake.base.replace("http://", ""), to: "127.0.0.1:9" });
  assert.equal(s.fake.seen.length, 2, "one request each: a redirect is never followed");
  mode = "slow";
  const slow = await s.call("POST", "/api/router/test", {
    ...s.custom(KEY),
    provider: { ...s.custom(KEY).provider, protocol: "systemone" },
  });
  assert.equal(slow.json.result.kind, "timeout");
  assert.match(slow.json.result.title, /No answer within 1\.5 s/);
});

test("an address that isn't allowed is refused before anything is sent", async (t) => {
  const s = await setup(t);
  for (const url of ["http://example.com/x", "https://user:pw@example.com/x", "javascript:alert(1)"]) {
    const { status, json } = await s.call("POST", "/api/router/test", s.custom(KEY, { url }));
    assert.equal(status, 400, url);
    assert.ok(json.error);
  }
  assert.equal(s.fake.seen.length, 0);
});

test("a local model needs no key, and the daily limit is kept in range", async (t) => {
  const s = await setup(t);
  assert.equal((await s.call("PUT", "/api/router", s.draft())).json.saved, true);
  assert.equal((await s.call("PATCH", "/api/router", { limit: 1000 })).json.limit, 1000);
  assert.equal((await s.call("PATCH", "/api/router", { limit: 3 })).status, 400);
  assert.equal((await s.call("PATCH", "/api/router", { limit: "lots" })).status, 400);
});

test("a request from another site is refused", async (t) => {
  const s = await setup(t);
  assert.equal((await s.call("PUT", "/api/router", s.custom(KEY), { origin: "https://evil.example" })).status, 403);
  assert.equal((await s.call("DELETE", "/api/router", undefined, { origin: "https://evil.example" })).status, 403);
});

test("Remove deletes the key and sends the rooms on the router back to their lead, naming them", async (t) => {
  const s = await setup(t);
  await s.call("PUT", "/api/router", s.custom(KEY));
  const removed = await s.call("DELETE", "/api/router");
  assert.equal(removed.status, 200);
  assert.deepEqual(
    removed.json.removedFrom.map((room: { name: string }) => room.name),
    ["infra", "study"],
  );
  assert.equal(removed.json.status, "none");
  assert.equal(removed.json.provider, null);
  assert.deepEqual(
    s.rooms.map((room) => room.settings.defaultResponder),
    ["lead", "lead", "lead"],
  );
  assert.ok(!(await readFile(path.join(s.dir, "router.json"), "utf8")).includes('sealed": "{'), "the seal is gone");
  assert.equal((await s.store.open()).state, "none");
});

test("'Try now' ends a pause; the page sees the pause while it lasts", async (t) => {
  const s = await setup(t, () => "good");
  await s.call("PUT", "/api/router", s.custom(KEY));
  // Three failures in a row, from the router itself (a key the provider no longer accepts).
  await s.store.save(
    {
      kind: "custom",
      url: `${s.fake.base}/v1/systemone`,
      protocol: "systemone",
      model: "m",
      placement: { in: "header", name: "authorization", scheme: "Bearer" },
    },
    "sk-revoked-0000000000000",
    { ms: 1, at: "x" },
  );
  const room = {
    ...s.rooms[0]!,
    members: [
      { slug: "alpha", status: "ready" },
      { slug: "beta", status: "ready" },
    ],
    routing: {},
    description: "",
  } as unknown as Room;
  for (let index = 0; index < 3; index += 1)
    await s.router.route({ room, text: "hello", history: [], before: "9", nameOf: (slug) => slug });
  const paused = await s.call("GET", "/api/router");
  assert.equal(paused.json.status, "paused");
  assert.ok(Date.parse(paused.json.pausedUntil) > Date.now());
  assert.equal(paused.json.pauseReason, "auth");
  assert.equal((await s.call("POST", "/api/router/resume")).json.status, "ready");
});
