// (#306, the owner's decision) Only the server's owner lets a bot do more by itself: Full access, an "Always allow" rule,
// removing a "Never" rule, Executor's automatic approval. A person (an organization's admin, even its owner) only takes freedom
// away: 403 `server-owner-only`, and nothing is saved. A bot the owner put at Full access keeps it until someone lowers it.
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { test } from "node:test";
import type { AccessLevel } from "../shared/access-level.mts";
import { createAccessRoutes } from "./access-routes.mts";
import type { AccessReconciler } from "./access-levels.mts";
import { createApprovalRuleRoutes, createApprovalRuleStore, createDecisionLog } from "./approval-rules.mts";
import { ORG_A, gated, gateFor, membership, person, serverOwner } from "./fake-gate.mts";
import { createPersonMarks } from "./person-marks.mts";
import type { Principal } from "./principal.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { testDir } from "./testdirs.mts";

const admin = person(membership(ORG_A, "admin"));
const orgOwner = person(membership(ORG_A, "owner"));

function answer() {
  const said: { status?: number; body?: any } = {};
  return {
    said,
    send: (_res: ServerResponse, status: number, body: unknown) => void Object.assign(said, { status, body }),
  };
}

/** A bot's level as one route keeps it, and what each request was told. */
function accessDesk(start: AccessLevel | null, defaultLevel: AccessLevel = "auto-review") {
  let level: AccessLevel | null = start;
  const marks = createPersonMarks({ file: path.join(testDir("access-marks-"), "marks.json") });
  return {
    level: () => level,
    async put(principal: Principal, body: unknown) {
      const { req, url, verdict } = await gated(principal, "PUT", "/api/bots/alpha/access");
      assert.ok(verdict.allow);
      const { said, send } = answer();
      const routes = createAccessRoutes({
        reconciler: {
          setLevel: async (
            _slug: string,
            next: AccessLevel | null,
            { confirmFullAccess }: { confirmFullAccess?: boolean },
          ) => {
            if (next === "full-access" && !confirmFullAccess)
              throw Object.assign(new Error("confirm"), { status: 409, code: "confirm-full-access" });
            level = next;
          },
        } as unknown as AccessReconciler,
        send,
        readBody: async () => body,
        requireJson: () => {},
        checkOrigin: () => true,
        defaultLevel: async () => defaultLevel,
        marks,
        levelOf: async () => level,
      });
      assert.equal(await routes.handle(req, {} as ServerResponse, url), true);
      return said;
    },
  };
}

test("a person has a bot ask more than the server's owner set, or as much again, never Full access", async () => {
  for (const who of [admin, orgOwner]) {
    const bot = accessDesk("full-access"); // the server's owner put it there: it keeps working
    assert.equal(bot.level(), "full-access");
    assert.equal((await bot.put(who, { level: "ask-first" })).status, 200);
    assert.equal(bot.level(), "ask-first");
    assert.equal((await bot.put(who, { level: "auto-review" })).status, 200);
    const raised = await bot.put(who, { level: "full-access", confirmFullAccess: true });
    assert.deepEqual([raised.status, raised.body.code], [403, "server-owner-only"]);
    assert.equal(bot.level(), "auto-review", "nothing was saved");
  }
  // Less than the owner set is refused, by a level or by the default, and by any number of steps.
  const strict = accessDesk("ask-first", "auto-review");
  for (const level of ["auto-review", null]) {
    const said = await strict.put(admin, { level });
    assert.deepEqual([said.status, said.body.code], [403, "asks-less"], String(level));
  }
  assert.equal((await strict.put(admin, { level: "ask-first" })).status, 200);
  assert.equal((await strict.put(orgOwner, { level: "auto-review" })).status, 403);
  assert.equal(strict.level(), "ask-first");
  // A bot that followed the default goes back to following it, so a stricter default still reaches it.
  const usual = accessDesk(null, "auto-review");
  assert.equal((await usual.put(admin, { level: "ask-first" })).status, 200);
  assert.equal((await usual.put(admin, { level: "auto-review" })).status, 200);
  assert.equal(usual.level(), null);
  // The owner's change is the new limit.
  assert.equal((await usual.put(admin, { level: "ask-first" })).status, 200);
  assert.equal((await usual.put(serverOwner, { level: "auto-review" })).status, 200);
  assert.equal((await usual.put(serverOwner, { level: "ask-first" })).status, 200);
  assert.equal((await usual.put(admin, { level: "auto-review" })).status, 403);
  const toFull = accessDesk("ask-first", "full-access");
  assert.equal((await toFull.put(admin, { level: null })).status, 403);
  assert.equal(toFull.level(), "ask-first");
});

test("the owner turning back from Full access leaves the level a person may give back", async () => {
  const bot = accessDesk("auto-review", "auto-review");
  assert.equal((await bot.put(admin, { level: "ask-first" })).status, 200);
  await assert.rejects(bot.put(serverOwner, { level: "full-access" }), { status: 409 });
  assert.equal((await bot.put(admin, { level: "auto-review" })).status, 200);
  assert.equal((await bot.put(admin, { level: "ask-first" })).status, 200);
  assert.equal((await bot.put(serverOwner, { level: "ask-first" })).status, 200);
  assert.equal((await bot.put(admin, { level: "auto-review" })).status, 403, "what the owner chose since is the limit");
});

test("the server's owner gives Full access, and follows a Full access default, as before", async () => {
  const bot = accessDesk("ask-first", "full-access");
  assert.equal((await bot.put(serverOwner, { level: "full-access", confirmFullAccess: true })).status, 200);
  assert.equal(bot.level(), "full-access");
  assert.equal((await bot.put(serverOwner, { level: null })).status, 200);
  assert.equal(bot.level(), null);
});

const command = (prefix: string) => ({ type: "command", prefix });

async function rulesDesk() {
  const dir = testDir("access-owner-rules-");
  const store = createApprovalRuleStore({ file: path.join(dir, "rules.json") });
  const decisions = createDecisionLog({ file: path.join(dir, "decisions.json") });
  const ask = async (principal: Principal, method: string, address: string, body: unknown = {}) => {
    const { req, url, verdict } = await gated(principal, method, address);
    assert.ok(verdict.allow, `${method} ${address}`);
    const { said, send } = answer();
    const routes = createApprovalRuleRoutes({
      store,
      decisions,
      send,
      readBody: async () => body,
      requireJson: () => {},
      checkOrigin: () => true,
      knowsBot: async () => true,
      isRemote: async () => false,
      apply: async () => {},
    });
    assert.equal(await routes.handle(req, {} as ServerResponse, url), true);
    return said;
  };
  return { store, ask };
}

test("a person adds Never rules and takes Always allow away; letting a bot do more is the server owner's", async () => {
  const { store, ask } = await rulesDesk();
  const rules = "/api/bots/alpha/approval-rules";
  // The server's owner's rules: an Always allow and a Never.
  assert.equal((await ask(serverOwner, "POST", rules, { effect: "allow", scope: command("git status") })).status, 201);
  assert.equal((await ask(serverOwner, "POST", rules, { effect: "never", scope: command("rm") })).status, 201);
  const [allow, never] = await store.get("alpha");
  assert.deepEqual([allow!.effect, never!.effect], ["allow", "never"]);

  for (const [method, address, body] of [
    ["POST", rules, { effect: "allow", scope: command("curl") }], // a new Always allow
    ["DELETE", `${rules}/${never!.id}`, undefined], // a Never taken away
    ["PATCH", `${rules}/${never!.id}`, { effect: "allow" }], // a Never made Always allow
    ["PATCH", `${rules}/${never!.id}`, { scope: command("rmdir") }], // a Never moved off what it blocked
    ["PATCH", `${rules}/${allow!.id}`, { scope: { type: "kind", kind: "command" } }], // an Always allow made wider
  ] as const) {
    const said = await ask(admin, method, address, body);
    assert.deepEqual([said.status, said.body?.code], [403, "server-owner-only"], `${method} ${JSON.stringify(body)}`);
  }
  assert.deepEqual(await store.get("alpha"), [allow, never], "nothing was saved");

  // Tightening is theirs: a Never, an Always allow made Never, an Always allow taken away.
  assert.equal((await ask(admin, "POST", rules, { effect: "never", scope: command("curl") })).status, 201);
  assert.equal((await ask(admin, "PATCH", `${rules}/${allow!.id}`, { effect: "never" })).status, 200);
  assert.equal((await ask(serverOwner, "POST", rules, { effect: "allow", scope: command("ls") })).status, 201);
  const ls = (await store.get("alpha")).find((rule) => rule.effect === "allow")!;
  assert.equal((await ask(orgOwner, "DELETE", `${rules}/${ls.id}`)).status, 200);
  assert.deepEqual(
    (await store.get("alpha")).map((rule) => rule.effect),
    ["never", "never", "never"],
  );
  // The server's owner takes a Never away, as before.
  assert.equal((await ask(serverOwner, "DELETE", `${rules}/${never!.id}`)).status, 200);
});

async function putBot(principal: Principal, patch: unknown, current: "ask" | "automatic" | undefined) {
  const saved: unknown[] = [];
  const told: unknown[][] = [];
  const { req, url, verdict } = await gated(principal, "PUT", "/api/bots/alpha");
  assert.ok(verdict.allow);
  const { said, send } = answer();
  const bot = { slug: "alpha", name: "Alpha", ...(current ? { executorApproval: current } : {}) };
  const routes = createBotRoutes({
    appDir: testDir("access-owner-bot-"),
    getBot: async () => bot,
    saveBot: async (_slug: string, value: object) => (saved.push(value), { ...bot, ...value }),
    told: (_req: unknown, _slug: string, what: string, _name: string, _org: unknown, words: boolean) =>
      void told.push([what, words]),
    events: { emit: () => {} },
    send,
    readBody: async () => patch,
    requireJson: () => {},
    codingWorkPatch: (value: unknown) => value,
  } as unknown as Parameters<typeof createBotRoutes>[0]);
  assert.equal(await routes.handle(req, {} as ServerResponse, url), true);
  return { said, saved, told };
}

test("Executor's automatic approval is turned on by the server's owner only; a person turns it off, or leaves it on", async () => {
  for (const current of [undefined, "ask"] as const) {
    const { said, saved } = await putBot(admin, { executorApproval: "automatic" }, current);
    assert.deepEqual([said.status, said.body.code], [403, "server-owner-only"]);
    assert.deepEqual(saved, []);
  }
  assert.equal((await putBot(admin, { executorApproval: "ask" }, "automatic")).said.status, 200);
  assert.equal((await putBot(admin, { name: "Alfa", executorApproval: "automatic" }, "automatic")).said.status, 200);
  assert.equal((await putBot(serverOwner, { executorApproval: "automatic" }, "ask")).said.status, 200);
});

test("where a bot sits in a list isn't in the log; how it looks and what it is called are", async () => {
  for (const [patch, told] of [
    [{ pinned: true, section: "Work", hidden: false, notifications: false }, []],
    [{ name: "Alpha" }, []],
    [{ color: "red", pinned: true }, [["changed", false]]],
    [{ name: "Alfa" }, [["changed", true]]],
  ] as const)
    for (const who of [admin, serverOwner]) assert.deepEqual((await putBot(who, patch, undefined)).told, told);
});

test("what else would let a bot do more is closed to a person by the gate", async () => {
  const gate = gateFor(orgOwner);
  for (const [method, address] of [
    ["PUT", "/api/settings"], // the default level, "approve everything"
    ["POST", "/api/bots"], // a new bot at a level of its own
    ["POST", "/api/bots/import"],
    ["GET", "/api/approval-rules"],
    ["POST", "/api/approval-notice/keep"],
    ["POST", "/api/helper-requests/req-1/approve"],
    ["PUT", "/api/routine-checks/x"], // routines, which run on their own
    ["POST", "/api/routine-models/x"],
    ["PUT", "/api/main-bot"],
    ["PUT", "/api/executor/settings"],
    ["POST", "/api/connectors/executor-bots"],
    ["PUT", "/api/access"],
  ] as const) {
    const verdict = await gate.ask(method, address, { "x-kinbot-organization": ORG_A });
    assert.ok(!verdict.allow && verdict.status === 404, `${method} ${address}`);
  }
});
