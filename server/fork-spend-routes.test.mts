// fork: the spend routes, and the words of the pushes a cap sends.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { CapScope } from "../shared/spend-cap.mts";
import { createSpendRoutes } from "./fork-spend-routes.mts";
import { spendPush } from "./fork-spend-notice.mts";
import type { SpendGuard } from "./fork-spend.mts";

async function serve(origin = true) {
  const calls: string[] = [];
  /** For each view the routes asked for: whether it asked for a current ledger. */
  const views: boolean[] = [];
  const guard = {
    view: async (opts?: { fresh?: boolean }) => {
      views.push(opts?.fresh === true);
      return { caps: {} };
    },
    setCap: async (scope: CapScope, limit: number | null) => {
      if (limit !== null && limit <= 0)
        throw Object.assign(new Error("The limit must be a number of dollars above 0."), { status: 400 });
      calls.push(`set ${scope.kind}:${scope.kind === "bot" ? scope.bot : scope.task} ${limit}`);
    },
    continueAnyway: async (key: string) => void calls.push(`continue ${key}`),
    markSeen: async (key: string) => void calls.push(`seen ${key}`),
    setStallMinutes: async (minutes: number) => void calls.push(`stall ${minutes}`),
  } as unknown as SpendGuard;
  const routes = createSpendRoutes({
    guard,
    send: (res, status, body, headers) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => origin,
    botExists: async (slug) => slug === "scout",
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { calls, views, call, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("a cap is set, changed, removed and continued through the routes", async () => {
  const s = await serve();
  try {
    assert.equal((await s.call("GET", "/api/spend")).status, 200);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: 20 })).status, 200);
    assert.equal((await s.call("PUT", "/api/spend/caps/routine%3Adaily", { limitUsd: 1.5 })).status, 200);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: null })).status, 200);
    assert.equal((await s.call("POST", "/api/spend/caps/bot%3Ascout/continue")).status, 200);
    assert.equal((await s.call("PUT", "/api/spend/config", { stallMinutes: 30 })).status, 200);
    assert.deepEqual(s.calls, [
      "set bot:scout 20",
      "set routine:daily 1.5",
      "set bot:scout null",
      "continue bot:scout",
      "stall 30",
    ]);
  } finally {
    await s.close();
  }
});

test("the background watch reads without a fresh ledger; a screen that shows money asks for one", async () => {
  const s = await serve();
  try {
    await s.call("GET", "/api/spend");
    await s.call("GET", "/api/spend?fresh=1");
    await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: 20 });
    assert.deepEqual(s.views, [false, true, true]);
  } finally {
    await s.close();
  }
});

test("the person can mark an 80% warning seen; a bad key or another origin can't", async () => {
  const s = await serve();
  try {
    assert.equal((await s.call("POST", "/api/spend/caps/bot%3Ascout/seen")).status, 200);
    assert.equal((await s.call("POST", "/api/spend/caps/chat%3Ax/seen")).status, 400);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout/seen", {})).status, 405);
    assert.deepEqual(s.calls, ["seen bot:scout"]);
  } finally {
    await s.close();
  }
  const other = await serve(false);
  try {
    assert.equal((await other.call("POST", "/api/spend/caps/bot%3Ascout/seen")).status, 403);
    assert.deepEqual(other.calls, []);
  } finally {
    await other.close();
  }
});

test("a bad key, a bad limit, a missing bot and a wrong method are refused", async () => {
  const s = await serve();
  try {
    assert.equal((await s.call("PUT", "/api/spend/caps/chat%3Ax", { limitUsd: 1 })).status, 400);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: "20" })).status, 400);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: -3 })).status, 400);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Aghost", { limitUsd: 5 })).status, 404);
    assert.equal((await s.call("DELETE", "/api/spend/caps/bot%3Ascout")).status, 405);
    assert.equal((await s.call("POST", "/api/spend")).status, 405);
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

test("a change from another origin is refused, a read is not", async () => {
  const s = await serve(false);
  try {
    assert.equal((await s.call("GET", "/api/spend")).status, 200);
    assert.equal((await s.call("PUT", "/api/spend/caps/bot%3Ascout", { limitUsd: 20 })).status, 403);
    assert.equal((await s.call("POST", "/api/spend/caps/bot%3Ascout/continue")).status, 403);
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

const ctx = {
  botName: async (key: string) =>
    key.includes("scout") || key.startsWith("routine") ? { slug: "scout", name: "Scout" } : null,
  taskTitle: async () => "Daily digest",
};

test("the warning, the pause and the resume are three pushes with one tag, and a pause is the one that needs you", async () => {
  const warned = await spendPush(
    { kind: "warned", key: "bot:scout", reason: "Approaching cost budget ($8.00 / $10.00)" },
    ctx,
  );
  const paused = await spendPush(
    { kind: "paused", key: "bot:scout", cause: { kind: "budget" }, reason: "Exceeded cost budget ($10.50 / $10.00)" },
    ctx,
  );
  const resumed = await spendPush({ kind: "resumed", key: "bot:scout" }, ctx);
  assert.equal(warned!.title, "Scout is close to its limit");
  assert.equal(warned!.kind, undefined);
  assert.equal(paused!.title, "Scout is paused");
  assert.equal(paused!.kind, "waiting");
  assert.match(paused!.body, /^Paused by budget\./);
  assert.equal(resumed!.kind, "resolved");
  assert.equal(new Set([warned!.tag, paused!.tag, resumed!.tag]).size, 1);
  assert.equal(paused!.url, "/?page=needs");
});

test("a routine's push names the bot and the routine, and an unknown cap says nothing", async () => {
  const push = await spendPush(
    { kind: "paused", key: "routine:daily", cause: { kind: "anomaly", why: "stalled" }, reason: "A run looks stuck" },
    ctx,
  );
  assert.equal(push!.title, "Scout · Daily digest is paused");
  assert.match(push!.body, /no progress/);
  assert.equal(await spendPush({ kind: "resumed", key: "chat:nope" }, ctx), null);
});

test("a run that was stopped is told as a failure, and says the bot keeps working", async () => {
  const push = await spendPush({ kind: "stopped", key: "bot:scout", reason: "No progress for 20 minutes" }, ctx);
  assert.equal(push?.title, "Scout: a run was stopped");
  assert.match(push?.body ?? "", /No progress for 20 minutes\. The bot keeps working\./);
  assert.equal(push?.kind, "failed");
  assert.equal(push?.tag, "spend:bot:scout:stopped", "it doesn't replace a warning or a pause that is still showing");
});
