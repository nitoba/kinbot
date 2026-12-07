// fork: a webhook can't fire a routine that is switched off or held by a spend cap (issue #56, criterion 4).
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

test("a switched-off routine answers 409 and never reaches T3's runNow", async () => {
  const hook = fire(async (id) => (id === "off" ? { ok: false, why: "disabled" } : { ok: true }));
  const refused = await hook.post("off");
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body.error, /switched off/);
  assert.deepEqual(hook.ran, []);
  assert.equal((await hook.post("on")).statusCode, 202);
  assert.deepEqual(hook.ran, ["on"]);
  assert.deepEqual(hook.audit, ["off:denied", "on:ok"]);
});

test("a routine held by a cap says so", async () => {
  const hook = fire(async () => ({ ok: false, why: "paused" }));
  const refused = await hook.post("held");
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body.error, /spending limit/);
  assert.deepEqual(hook.ran, []);
});
