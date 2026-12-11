// The providers routes over real HTTP, on the fake T3's providers scenario. No real T3 and no real CLI.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { createProviders } from "./providers.mts";
import { createProviderRoutes } from "./providers-routes.mts";
import { CliUnavailable } from "./providers-cli.mts";
import { T3Client } from "./t3rpc.mts";

const ORIGIN = "http://app.test";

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
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) {
    throw Object.assign(new Error("content-type must be application/json"), { status: 415 });
  }
};

async function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "providers-routes-"));
  const fake = await startFakeT3(root, 0, { scenario: "providers" });
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  const providers = createProviders({
    rpc: async () => client,
    cli: () => {
      throw new CliUnavailable("not-installed", "claude isn't installed on this machine.");
    },
  });
  const signIns: { remote?: boolean }[] = [];
  const asked: unknown[] = [];
  const routes = createProviderRoutes({
    accounts: {
      add: async (body) => (asked.push(["add", body]), { id: "new" }),
      remove: async (id) => void asked.push(["remove", id]),
      turnOn: async (id) => void asked.push(["turnOn", id]),
    },
    providers: {
      ...providers,
      signIn: (id, body, options) => (signIns.push({ remote: options?.remote }), providers.signIn(id, body, options)),
    },
    send,
    readBody,
    requireJson,
    checkOrigin: (req) => req.headers.origin === ORIGIN,
    heartbeatMs: 50,
  });
  // As the gateway answers: a thrown error with a status becomes that status, with its code.
  const server = http.createServer(async (req, res) => {
    try {
      if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) send(res, 404, { error: "not found" });
    } catch (error) {
      const failed = error as { status?: number; code?: string; message?: string };
      if (!res.headersSent)
        send(res, failed.status ?? 500, { error: failed.message, ...(failed.code ? { code: failed.code } : {}) });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    routes.closeStreams();
    await providers.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    client.close();
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (
    method: string,
    url: string,
    {
      json,
      origin = ORIGIN,
      headers = {},
    }: { json?: unknown; origin?: string | null; headers?: Record<string, string> } = {},
  ) => {
    const response = await fetch(base + url, {
      method,
      headers: {
        ...(origin ? { origin } : {}),
        ...(json !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) };
  };
  return { call, base, fake, signIns, asked };
}

test("GET /api/providers lists every provider and is never cached", async (t) => {
  const { call } = await setup(t);
  const { status, headers, body } = await call("GET", "/api/providers", { origin: null });
  assert.equal(status, 200);
  assert.equal(headers.get("cache-control"), "no-store");
  assert.deepEqual(
    body.providers.map((entry: any) => [entry.id, entry.signedIn, entry.enabled]),
    [
      ["fixture", false, true],
      ["claudeAgent", false, true],
      ["codex", true, true],
      ["cursor", false, false],
      ["antigravity", false, true],
      ["opencode", true, true],
    ],
  );
});

test("sign-in answers with the link, with or without a body, and cancel stops it", async (t) => {
  const { call } = await setup(t);
  const started = await call("POST", "/api/providers/cursor/sign-in");
  assert.equal(started.status, 202);
  assert.equal(started.body.task.phase, "waiting");
  assert.match(started.body.task.interaction.url, /^https:\/\/fixture\.invalid\/authorize/);
  const again = await call("POST", "/api/providers/cursor/sign-in", { json: {} });
  assert.equal(again.body.task.startedAt, started.body.task.startedAt, "the same flow");
  const cancelled = await call("DELETE", "/api/providers/cursor/sign-in");
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.task.phase, "cancelled");
});

test("the code route answers a waiting sign-in and needs JSON", async (t) => {
  const { call } = await setup(t);
  assert.equal(
    (await call("POST", "/api/providers/cursor/sign-in/code", { json: { code: "x" } })).body.code,
    "no-sign-in",
  );
  await call("POST", "/api/providers/cursor/sign-in");
  const plain = await call("POST", "/api/providers/cursor/sign-in/code", { headers: { "content-type": "text/plain" } });
  assert.equal(plain.status, 415);
  const bad = await call("POST", "/api/providers/cursor/sign-in/code", { json: { code: "a\nb" } });
  assert.deepEqual([bad.status, bad.body.code], [400, "bad-code"]);
  const answered = await call("POST", "/api/providers/cursor/sign-in/code", { json: { code: "bad" } });
  assert.equal(answered.status, 200);
  assert.equal(answered.body.task.phase, "failed");
});

test("install starts T3's install; what can't be installed is a 409 with its code", async (t) => {
  const { call } = await setup(t);
  const started = await call("POST", "/api/providers/antigravity/install");
  assert.equal(started.status, 202);
  assert.equal(started.body.task.phase, "running");
  const busy = await call("POST", "/api/providers/antigravity/sign-in");
  assert.deepEqual([busy.status, busy.body.code], [409, "busy"]);
  const installed = await call("POST", "/api/providers/codex/install");
  assert.deepEqual([installed.status, installed.body.code], [409, "already-installed"]);
  const unknown = await call("POST", "/api/providers/nope/install");
  assert.deepEqual([unknown.status, unknown.body.code], [404, "unknown-provider"]);
  const missing = await call("POST", "/api/providers/claudeAgent/sign-in");
  assert.deepEqual([missing.status, missing.body.code], [409, "not-installed"]);
});

test("a change that didn't come from the app is refused before anything runs", async (t) => {
  const { call, fake } = await setup(t);
  for (const [method, url] of [
    ["POST", "/api/providers/cursor/sign-in"],
    ["POST", "/api/providers/antigravity/install"],
    ["DELETE", "/api/providers/cursor/sign-in"],
    ["POST", "/api/providers/cursor/sign-in/code"],
  ]) {
    for (const origin of [null, "http://evil.test"])
      assert.equal((await call(method, url, { origin, json: {} })).status, 403, `${method} ${url} from ${origin}`);
  }
  assert.equal(fake.providers!.calls.length, 0);
});

test("a provider id with a broken escape is a 404, not a 500", async (t) => {
  const { call } = await setup(t);
  for (const [method, url] of [
    ["POST", "/api/providers/%E0%A4%A/install"],
    ["POST", "/api/providers/%/sign-in"],
    ["DELETE", "/api/providers/%zz/sign-in"],
    ["POST", "/api/providers/%ff/sign-in/code"],
  ]) {
    const { status, body } = await call(method, url, { json: {} });
    assert.deepEqual([status, body.code], [404, "unknown-provider"], `${method} ${url}`);
  }
});

test("the route says whether the request came from this machine", async (t) => {
  const { call, signIns } = await setup(t);
  await call("POST", "/api/providers/cursor/sign-in");
  await call("DELETE", "/api/providers/cursor/sign-in");
  await call("POST", "/api/providers/cursor/sign-in", { headers: { "x-forwarded-for": "100.64.0.9" } });
  await call("DELETE", "/api/providers/cursor/sign-in");
  await call("POST", "/api/providers/cursor/sign-in", { headers: { "cf-ray": "abc" } });
  await call("DELETE", "/api/providers/cursor/sign-in");
  assert.deepEqual(signIns, [{ remote: false }, { remote: true }, { remote: true }]);
});

test("routes of other shapes fall through", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("PUT", "/api/providers")).status, 404);
  assert.equal((await call("GET", "/api/providers/cursor/install")).status, 404);
  assert.equal((await call("PUT", "/api/providers/cursor/sign-in")).status, 404);
  assert.equal((await call("GET", "/api/providers/cursor")).status, 404);
});

test("the event stream starts with the list and follows every change of a task", async (t) => {
  const { call, base, fake } = await setup(t);
  const response = await fetch(`${base}/api/providers/events`);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const reader = response.body!.getReader();
  let text = "";
  const read = async (until: RegExp) => {
    const decoder = new TextDecoder();
    const end = Date.now() + 3000;
    while (!until.test(text) && Date.now() < end) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    assert.match(text, until);
  };
  await read(/event: providers\ndata: .*"id":"cursor"/);
  await call("POST", "/api/providers/cursor/sign-in");
  await read(/event: task\ndata: \{"id":"cursor","task":\{"kind":"sign-in","via":"t3","phase":"waiting"/);
  fake.providers!.finishSignIn("cursor");
  await read(/"phase":"succeeded"[\s\S]*event: providers\ndata: .*"signedIn":true/);
  await reader.cancel();
});

test("an account is added, turned on and taken out only from the app's own page", async (t) => {
  const { call, asked } = await setup(t);
  const json = { driver: "claudeAgent", name: "Work" };
  for (const [method, url, body] of [
    ["POST", "/api/providers", json],
    ["DELETE", "/api/providers/new", undefined],
    ["POST", "/api/providers/cursor/turn-on", undefined],
    ["POST", "/api/providers/codex/sign-out", undefined],
  ] as const)
    for (const origin of [null, "https://evil.example"])
      assert.equal((await call(method, url, { origin, json: body })).status, 403, `${method} ${url}`);
  assert.deepEqual(asked, []);
  assert.deepEqual(await call("POST", "/api/providers", { json }).then(({ status, body }) => [status, body]), [
    201,
    { id: "new" },
  ]);
  assert.equal((await call("POST", "/api/providers/cursor/turn-on")).status, 200);
  assert.equal((await call("DELETE", "/api/providers/new")).status, 200);
  // T3 doesn't hold Codex's sign-in in this scenario.
  assert.equal((await call("POST", "/api/providers/codex/sign-out")).body.code, "cannot-sign-out");
  assert.deepEqual(asked, [
    ["add", json],
    ["turnOn", "cursor"],
    ["remove", "new"],
  ]);
  for (const [method, url] of [
    ["GET", "/api/providers/codex"],
    ["PUT", "/api/providers/codex"],
    ["POST", "/api/providers/codex"],
  ])
    assert.equal((await call(method!, url!)).status, 404);
});
