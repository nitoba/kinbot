// a webhook can't fire a routine a spend cap holds (issue #56, criterion 4); any other routine reaches T3 as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebhookRoutes } from "./routes/webhooks.mts";

function fire(mayRun: Parameters<typeof createWebhookRoutes>[0]["mayRun"]) {
  const ran: string[] = [];
  const audit: string[] = [];
  const routes = createWebhookRoutes({
    webhookToken: "secret",
    authed: async () => false,
    runRoutine: async (id) => void ran.push(id),
    mayRun,
    recordAudit: (entry) => void audit.push(`${entry.target}:${entry.status}`),
    send: (res, status, body) => {
      Object.assign(res, { statusCode: status, body });
    },
  });
  return {
    ran,
    audit,
    async post(id: string) {
      const res = { statusCode: 0, body: null as unknown } as { statusCode: number; body: any };
      const req = { method: "POST", url: `/api/webhooks/${id}`, headers: { authorization: "Bearer secret" } };
      await routes.handle(req as never, res as never, new URL(`http://x${req.url}`));
      return res;
    },
  };
}

test("a routine the guard doesn't hold goes through to T3, as it did before spend caps", async () => {
  const hook = fire(async (id) => (id === "held" ? { ok: false, why: "paused" } : { ok: true }));
  assert.equal((await hook.post("off-in-t3")).statusCode, 202);
  assert.deepEqual(hook.ran, ["off-in-t3"], "T3 decides about a routine that is just switched off");
  const refused = await hook.post("held");
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(hook.ran, ["off-in-t3"]);
  assert.deepEqual(hook.audit, ["off-in-t3:ok", "held:denied"]);
});

test("a routine paused with its author's access says that, not a spending limit", async () => {
  const hook = fire(async () => ({ ok: false, why: "author" }));
  const refused = await hook.post("held");
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body.error, /left the organization or may no longer have routines.*take it over/);
  assert.doesNotMatch(refused.body.error, /spending/);
  assert.deepEqual([hook.ran, hook.audit], [[], ["held:denied"]]);
});

test("a routine held by a cap says so", async () => {
  const hook = fire(async () => ({ ok: false, why: "paused" }));
  const refused = await hook.post("held");
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body.error, /spending limit/);
  assert.deepEqual(hook.ran, []);
});
