// The reserve model's routes (#423) over real HTTP: what the owner has to accept is asked by the gateway, not only by the page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { paidReserve, type PlanProvider } from "../shared/reserve.mts";
import { createReserve } from "./reserve.mts";
import { createReserveRoutes } from "./reserve-routes.mts";
import { createReserveStore } from "./reserve-store.mts";

const plan = (percent: number) => ({ windows: [{ id: "x", usedPercent: percent }] });
const PLANS: PlanProvider[] = [
  {
    instanceId: "claude",
    driver: "claudeAgent",
    displayName: "Claude",
    models: [{ slug: "opus" }],
    usageLimits: plan(1),
  },
  {
    instanceId: "claude2",
    driver: "claudeAgent",
    displayName: "Claude 2",
    models: [{ slug: "opus" }],
    usageLimits: plan(1),
  },
  { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "gpt" }], usageLimits: plan(1) },
  {
    instanceId: "google",
    driver: "opencode",
    displayName: "Google",
    auth: { type: "apiKey" },
    models: [{ slug: "pro" }, { slug: "new" }],
  },
  {
    instanceId: "cursor",
    driver: "cursor",
    displayName: "Cursor",
    auth: { type: "apiKey" },
    models: [{ slug: "auto" }],
  },
];

const none = async () => null;

async function serve(t: TestContext, isolated = false) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-routes-"));
  const store = createReserveStore({ dir });
  const reserve = createReserve({
    store,
    providers: async () => PLANS,
    refreshLimits: none,
    ownerOf: none,
    verdict: async () => ({ ok: true }),
    covered: () => (isolated ? ["claude", "claude2"] : null),
    dispatch: none,
    projection: none,
    whole: none,
    withAccess: (_slug, _id, send) => send(),
    setTaskModel: none,
    pins: { get: none, hold: async () => false, adopted: async () => true, release: none },
    paidUse: async () => ({ usd: 0, unpriced: false }),
    usd: async () => 0,
    inRoom: async () => false,
  });
  const routes = createReserveRoutes({
    reserve,
    store,
    botInstance: async (slug) => (slug === "atlas" ? "claude" : null),
    priceOf: async (model) => (model === "new" ? null : { input: 2, output: 12 }),
    send: (res, status, body, headers) => void res.writeHead(status, headers).end(JSON.stringify(body)),
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text);
    },
    requireJson: () => {},
    checkOrigin: (req) => !req.headers["x-elsewhere"],
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/reserve`;
  const call = async (method: string, body?: object, at = "", headers: Record<string, string> = {}) => {
    const res = await fetch(base + at, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { call, put: (body: object) => call("PUT", body) };
}
const to = (instanceId: string, model: string, more: object = {}) => ({ model: { instanceId, model }, ...more });

test("a new install has it off, at 90%, with nothing chosen", async (t) => {
  const { call } = await serve(t);
  assert.deepEqual((await call("GET")).body.settings, { on: false, at: 90, plans: {}, bots: {} });
});

test("another company is refused until the owner accepts that very one; the same company isn't asked", async (t) => {
  const { put } = await serve(t);
  const refused = await put({ plans: { claude: to("codex", "gpt") } });
  assert.deepEqual([refused.status, refused.body.code, refused.body.company], [409, "other-company", "OpenAI"]);
  assert.equal((await put({ plans: { claude: to("codex", "gpt", { acceptsCompany: "Google" }) } })).status, 409);
  const saved = await put({ on: true, plans: { claude: to("codex", "gpt", { acceptsCompany: "OpenAI" }) } });
  assert.deepEqual(saved.body.settings.plans.claude, to("codex", "gpt"));
  assert.equal((await put({ plans: { claude: to("claude2", "opus") } })).status, 200);
});

test("paid by use is off for now: refused whatever is accepted", async (t) => {
  const { put } = await serve(t);
  const limit = { amount: 50, currency: "BRL" };
  const asked = await put({ plans: { claude: to("google", "pro", { acceptsCompany: "Google", limit }) } });
  assert.deepEqual([asked.status, asked.body.code], [409, "no-meter"]);
  assert.match(asked.body.error, /isn't available yet/u);
});

test("an account paid by use needs a limit, and a price for the limit to hold", async (t) => {
  paidReserve.on = true;
  t.after(() => void (paidReserve.on = false));
  const { put } = await serve(t);
  const accepted = { acceptsCompany: "Google" };
  const limit = { amount: 50, currency: "BRL" };
  assert.equal((await put({ plans: { claude: to("google", "pro", accepted) } })).body.code, "needs-limit");
  assert.equal((await put({ plans: { claude: to("google", "new", { ...accepted, limit }) } })).body.code, "no-price");
  assert.equal(
    (await put({ plans: { claude: to("google", "pro", { ...accepted, limit: { amount: -1, currency: "BRL" } }) } }))
      .status,
    400,
  );
  const saved = await put({ plans: { claude: to("google", "pro", { ...accepted, limit }) } });
  assert.deepEqual(saved.body.settings.plans.claude.limit, limit);
  assert.deepEqual(saved.body.settings.plans.claude.price, { input: 2, output: 12 }, "T3 forgets it after a month");
});

test("an account paid by use whose provider says nothing while it answers is refused", async (t) => {
  paidReserve.on = true;
  t.after(() => void (paidReserve.on = false));
  const { put } = await serve(t);
  const asked = to("cursor", "auto", { acceptsCompany: "Cursor", limit: { amount: 50, currency: "BRL" } });
  assert.equal((await put({ plans: { claude: asked } })).body.code, "no-meter");
});

test("isolated bots: a reserve that isn't Claude is refused, and nothing of the save stays", async (t) => {
  const { call, put } = await serve(t, true);
  const refused = await put({ on: true, plans: { claude: to("codex", "gpt", { acceptsCompany: "OpenAI" }) } });
  assert.deepEqual([refused.status, refused.body.code], [409, "isolation"]);
  assert.equal((await call("GET")).body.settings.on, false);
  assert.equal((await put({ plans: { claude: to("claude2", "opus") } })).status, 200);
});

test("a bot follows, has its own (accepted the same way) or never switches", async (t) => {
  const { put } = await serve(t);
  assert.equal((await put({ bots: { nobody: { mode: "never" } } })).status, 404);
  assert.equal((await put({ bots: { atlas: { mode: "sometimes" } } })).status, 400);
  assert.equal(
    (await put({ bots: { atlas: { mode: "own", choice: to("codex", "gpt") } } })).body.code,
    "other-company",
  );
  assert.deepEqual((await put({ bots: { atlas: { mode: "never" } } })).body.settings.bots, {
    atlas: { mode: "never" },
  });
  assert.deepEqual((await put({ bots: { atlas: null } })).body.settings.bots, {});
});

test("a bad percent, another site and a conversation nobody has are refused", async (t) => {
  const { call, put } = await serve(t);
  assert.equal((await put({ at: 85 })).status, 400);
  assert.equal((await call("PUT", { on: true }, "", { "x-elsewhere": "1" })).status, 403);
  assert.equal((await call("POST", undefined, "/threads/t1/back", { "x-elsewhere": "1" })).status, 403);
  assert.equal((await call("POST", undefined, "/threads/t1/back")).status, 404);
  assert.equal((await call("POST", undefined, "/threads/t1/ready")).status, 200);
});
