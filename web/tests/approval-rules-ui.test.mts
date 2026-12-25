// "Always allow" and "Never allow" on the card, in the Always menu and in Settings (issue #62), and the requests that go stale or
// dead-end (issue #63): old requests with Dismiss, the expiry warning, "waiting on another bot", and a card that always has buttons.
// Driven as a person does it: the Needs you page mounted in happy-dom, Kinbot's engine answered by the test and the gateway's own routes over real
// HTTP. No assertion compares a DOM element itself (a failing one once used 12 GB); they read text, attributes and counts.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before as beforeAll, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { createDismissedRoutes, createDismissedStore } from "../../server/needs-dismissed.mts";
import { createApprovalRuleRoutes, createApprovalRuleStore, createDecisionLog } from "../../server/approval-rules.mts";

type Mod = {
  NeedsYouPage: unknown;
  ApprovalCard: unknown;
  ApprovalRulesPerBot: unknown;
  AccessSection: unknown;
  WorkRows: { Provider: unknown };
  useApp: { setState: (patch: object) => void; getState: () => { toast?: unknown } };
  useDismissed: { setState: (patch: object) => void };
  receiveDismissed: (list: unknown) => void;
  useApprovalRules: { setState: (patch: object) => void; getState: () => { rules: Record<string, unknown[]> } };
  loadApprovalRules: () => Promise<void>;
  runtimeMode: (state: object, bot: object) => string;
  approvalOptions: (value: unknown) => { decision: string; label: string }[];
  workFacts: (shell: object) => { waitsOnBot: boolean };
  needsItems: (rows: unknown[], now: number, dismissed: object) => { id: string }[];
  t3: { call: unknown; dispatch: unknown; stream: unknown };
};
const env = await moduleEnv<Mod>(
  "approval-rules-ui",
  (path) => `export { NeedsYouPage } from ${path("components/kinbot/NeedsYou.tsx")};
             export { ApprovalCard } from ${path("components/Cards.tsx")};
             export { AccessSection } from ${path("components/kinbot/AccessLevel.tsx")};
             export { ApprovalRulesPerBot } from ${path("components/kinbot/ApprovalRulesList.tsx")};
             export { workFacts, needsItems } from ${path("lib/kinbot/needsYou.ts")};
             export { WorkRows } from ${path("components/useWorkOverview.ts")};
             export { useDismissed } from ${path("lib/kinbot/needsDismissed.ts")};
             export { receiveDismissed } from ${path("lib/kinbot/needsDismissedSync.ts")};
             export { useApprovalRules, loadApprovalRules } from ${path("lib/kinbot/approvalRules.ts")};
             export { approvalOptions } from ${path("lib/runtimeRequests.ts")};
             export { runtimeMode } from ${path("store/botsSlice.ts")};
             export { useApp } from ${path("store.ts")};
             export { t3 } from ${path("lib/t3.ts")};`,
);
const { h, mod } = env;
after(async () => {
  await env.close();
});

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const later = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const botOf = (slug: string, name: string, accessLevel?: string) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "ball",
  ...(accessLevel ? { accessLevel } : {}),
});
const atlas = botOf("atlas", "Atlas");
const full = botOf("full", "Full", "full-access");

const needs = (id: string, title: string, bot: typeof atlas, minutes: number, extra: object = {}) => ({
  id,
  title,
  bot,
  inApp: true,
  group: "needs",
  status: "Needs you",
  request: { kind: "inline", id: `${id}-request` },
  requestKind: "approval",
  at: ago(minutes),
  ...extra,
});
const card = (id: string, prompt: string, extra: object = {}) => ({
  id: `${id}-item`,
  threadId: id,
  runId: "run",
  ordinal: 3,
  status: "waiting",
  title: "Run a command",
  prompt,
  type: "approval_request",
  requestKind: "command",
  requestId: `${id}-request`,
  startedAt: null,
  completedAt: null,
  updatedAt: ago(1),
  parentItemId: null,
  options: [
    { decision: "accept", label: "Approve and run" },
    { decision: "decline", label: "Decline" },
  ],
  ...extra,
});
const data = (id: string, prompt: string, item: object = {}, request: object = {}) => ({
  loaded: true,
  runs: {},
  subagents: {},
  items: { [`${id}-item`]: card(id, prompt, item) },
  requests: {
    [`${id}-request`]: {
      id: `${id}-request`,
      kind: "command",
      status: "pending",
      responseCapability: { type: "live" },
      createdAt: ago(2),
      ...request,
    },
  },
});
const shell = (id: string, bot: typeof atlas, updatedAt = ago(1), extra: object = {}) => ({
  id,
  projectId: bot.projectId,
  title: id,
  status: "waiting",
  archivedAt: null,
  pinnedAt: null,
  updatedAt,
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: ["kinbot:chat"],
  ...extra,
});

const dispatched: { type: string; [key: string]: unknown }[] = [];
const order: string[] = [];
function stubT3() {
  dispatched.length = 0;
  order.length = 0;
  const t3 = mod.t3 as { call: unknown; dispatch: unknown; stream: unknown };
  t3.call = async () => ({ sequence: 1 });
  t3.dispatch = async (command: { type: string; decision?: string }) => {
    dispatched.push(command);
    order.push(`T3 ${command.type} ${command.decision ?? ""}`.trim());
    return { sequence: 1 };
  };
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}) });
}

// The gateway's own routes over real HTTP: dismissals and rules, kept in files like the real ones.
const folder = mkdtempSync(join(tmpdir(), "approval-rules-ui-"));
let dismissedStore = createDismissedStore({ file: join(folder, "a", "needs-dismissed.json") });
let ruleStore = createApprovalRuleStore({ file: join(folder, "a", "rules.json") });
let decisionLog = createDecisionLog({ file: join(folder, "a", "decisions.json") });
let gatewayBase = "";
let applyFails = false;
const sendJson = (response: http.ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const readJson = async (request: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
};
const gateway = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const common = { send: sendJson, readBody: readJson, requireJson: () => {}, checkOrigin: () => true };
  const dismissed = createDismissedRoutes({ store: dismissedStore, ...common });
  const rules = createApprovalRuleRoutes({
    store: ruleStore,
    decisions: decisionLog,
    ...common,
    apply: async () => {
      if (applyFails) throw new Error("Kinbot's engine didn't answer the mode change.");
    },
  });
  void dismissed
    .handle(req, res, url)
    .then((handled) => handled || rules.handle(req, res, url))
    .then((handled) => handled || sendJson(res, 404, {}));
});
beforeAll(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  gatewayBase = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});
after(() => {
  gateway.close();
  rmSync(folder, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
const gatewayCalls: string[] = [];
/** The page's requests to the gateway that haven't answered yet. */
const inflight = new Set<Promise<unknown>>();
beforeEach(() => {
  stubT3();
  gatewayCalls.length = 0;
  applyFails = false;
  const stamp = String(Math.random());
  dismissedStore = createDismissedStore({ file: join(folder, stamp, "needs-dismissed.json") });
  ruleStore = createApprovalRuleStore({ file: join(folder, stamp, "rules.json") });
  decisionLog = createDecisionLog({ file: join(folder, stamp, "decisions.json") });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (
      url.startsWith("/api/needs/dismissed") ||
      url.startsWith("/api/approval-") ||
      /^\/api\/bots\/[^/]+\/approval-rules/.test(url)
    ) {
      gatewayCalls.push(`${init?.method ?? "GET"} ${url} ${typeof init?.body === "string" ? init.body : ""}`.trim());
      order.push(`gateway ${init?.method ?? "GET"} ${url}`);
      const answer = realFetch(gatewayBase + url, init);
      inflight.add(answer);
      void answer.catch(() => {}).finally(() => inflight.delete(answer));
      return answer;
    }
    return Response.json([]);
  }) as typeof fetch;
  mod.useDismissed.setState({ dismissed: {}, loaded: false });
  mod.receiveDismissed({});
  mod.useApprovalRules.setState({ rules: {}, decisions: {}, loaded: false });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

function setApp(threads: Record<string, object>, threadData: Record<string, object>, bots: object = { atlas, full }) {
  mod.useApp.setState({ bots, threads, threadData, archivedThreads: {}, rooms: [], toast: null, offline: false });
}
const mountPage = (rows: unknown[], narrow = false) =>
  env.mount(h(mod.WorkRows.Provider, { value: rows }, h(mod.NeedsYouPage, { narrow, onBack: () => {} })));
const open = (id: string) => env.click(document.getElementById(`needs-${id}`));
const pane = () => document.querySelector('section[aria-label="Selected request"]')!;
const toast = () => String(mod.useApp.getState().toast ?? "");
const row = () => document.querySelector('[data-bot="atlas"] [data-rule]')!;
const decisions = (value: unknown) => mod.approvalOptions(value).map((option) => option.decision);
const menuButton = () => pane().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
const openMenu = async () => {
  await env.click(menuButton());
  return [...document.querySelectorAll<HTMLElement>('[data-always-menu] [role="menuitem"]')];
};
const choose = async (name: RegExp) => {
  const items = await openMenu();
  await env.click(items.find((item) => name.test(item.textContent!)));
};
/**
 * Until the page has heard back from the gateway: no request in flight for two passes in a row (an answer can start the next one),
 * however long a loaded machine takes, never a fixed wait.
 */
const settle = async () => {
  for (let quiet = 0; quiet < 2;) {
    await env.mod.act(async () => {
      await Promise.allSettled(inflight);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    quiet = inflight.size === 0 ? quiet + 1 : 0;
  }
};

// ---------- #62: the card ----------

test("the rules live only in the Always menu, for this bot, with the words of what they cover", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls ./build") });
  await mountPage([needs("ls", "Review the build", atlas, 1)]);
  await open("ls");
  assert.equal(pane().querySelector(".kin-rule-line"), null, "no line of its own on the card");
  assert.doesNotMatch(pane().textContent!, /Remember for Atlas/);
  assert.ok(
    ![...pane().querySelectorAll("button")].some((button) => /^(Always|Never) allow/.test(button.textContent!)),
    "neither rule is a button on the card: they are in the menu",
  );
  const items = (await openMenu()).map((item) => item.textContent!);
  assert.match(
    items.find((text) => text.startsWith("Always allow for Atlas"))!,
    /Covers commands that start with `ls`/,
  );
  assert.match(
    items.find((text) => text.startsWith("Never allow for Atlas"))!,
    /Declines commands that start with `ls`, even in Full access/,
  );
});

test("a chained command can be blocked but not allowed: Always allow is not in the menu for it", async () => {
  setApp({ prod: shell("prod", atlas) }, { prod: data("prod", "git revert a3f9c21 && deploy --hot prod") });
  await mountPage([needs("prod", "Production server", atlas, 1)]);
  await open("prod");
  const items = (await openMenu()).map((item) => item.textContent!);
  assert.ok(!items.some((text) => text.startsWith("Always allow")), "one rule can't name a line that does two things");
  assert.match(
    items.find((text) => text.startsWith("Never allow for Atlas"))!,
    /commands that start with `git revert`/,
  );
});

test("a request a Never rule already covers offers neither rule again", async () => {
  await ruleStore.add("atlas", "never", { type: "command", prefix: "rm -rf" });
  mod.useApprovalRules.setState({ rules: { atlas: await ruleStore.get("atlas") }, loaded: true });
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "rm -rf ./tmp-old") });
  await mountPage([needs("ls", "Clean up", atlas, 1)]);
  await open("ls");
  const items = (await openMenu()).map((item) => item.textContent!);
  assert.ok(!items.some((text) => /^(Always|Never) allow/.test(text)), "the menu has no rule to add");
});

test("Never allow declines this request first, then saves the rule on the gateway", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "rm -rf ./tmp-old") });
  await mountPage([needs("ls", "Clean up", atlas, 1)]);
  await open("ls");
  await choose(/^Never allow/);
  await settle();
  const respond = dispatched.find((command) => command.type === "runtime-request.respond");
  assert.equal(respond?.decision, "decline");
  assert.equal(respond?.requestId, "ls-request");
  const post = gatewayCalls.find((call) => call.startsWith("POST /api/bots/atlas/approval-rules"));
  assert.ok(post, "the rule was sent");
  assert.deepEqual(JSON.parse(post!.slice(post!.indexOf("{"))), {
    effect: "never",
    scope: { type: "command", prefix: "rm" },
  });
  assert.ok(
    order.findIndex((entry) => entry.startsWith("T3 runtime-request.respond")) <
      order.findIndex((entry) => entry.startsWith("gateway POST")),
    "the person's answer goes out before the rule is saved",
  );
  assert.deepEqual(
    (await ruleStore.get("atlas")).map((rule) => rule.effect),
    ["never"],
  );
});

test("Always allow accepts this request, then saves the rule with the scope the card showed", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "git status -s") });
  await mountPage([needs("ls", "Check the tree", atlas, 1)]);
  await open("ls");
  await choose(/^Always allow/);
  await settle();
  assert.equal(dispatched.find((command) => command.type === "runtime-request.respond")?.decision, "accept");
  assert.deepEqual(await ruleStore.get("atlas").then((rules) => rules.map((rule) => [rule.effect, rule.scope])), [
    ["allow", { type: "command", prefix: "git status" }],
  ]);
  assert.match(toast(), /won't ask again for commands that start with `git status`/);
});

test("the Always menu has Always allow and Never allow, with their scope, at Full access too", async () => {
  setApp({ rm: shell("rm", full) }, { rm: data("rm", "git status") });
  await mountPage([needs("rm", "Check", full, 1)]);
  await open("rm");
  const items = (await openMenu()).map((item) => item.textContent!);
  assert.match(
    items.find((text) => text.startsWith("Always allow for Full"))!,
    /Covers commands that start with `git status`/,
  );
  assert.match(
    items.find((text) => text.startsWith("Never allow for Full"))!,
    /Declines commands that start with `git status`, even in Full access/,
  );
  assert.ok(!items.some((text) => /full access…/.test(text)), "Full access has no level above it, only the rules");
});

test("what the gateway answered with a Never rule is on the card, in words, and the card says Blocked", async () => {
  const resolved = data("ls", "rm -rf x", { status: "completed" }, { status: "resolved", decision: "decline" });
  setApp({ ls: shell("ls", atlas) }, { ls: resolved });
  mod.useApprovalRules.setState({
    decisions: { "ls-request": { effect: "never", scope: { type: "command", prefix: "rm -rf" }, at: ago(0) } },
    loaded: true,
  });
  await env.mount(
    h(mod.ApprovalCard, {
      threadId: "ls",
      entry: { kind: "approval", item: resolved.items["ls-item"], request: resolved.requests["ls-request"] },
    }),
  );
  // The receipt says it in its title; the reason is one click away.
  await env.click(document.querySelector("section[data-state='resolved'] button[aria-expanded]"));
  const note = document.querySelector("[data-rule-note]")!;
  assert.match(
    note.textContent!,
    /Blocked by your Never rule: commands that start with `rm -rf`\. Atlas was told no, even in Full access\./,
  );
  assert.match(document.querySelector("section[data-state='resolved']")!.textContent!, /Blocked by your Never rule/);
});

// ---------- #62: Settings ----------

test("Settings lists a bot's rules, flips one, edits its scope and removes it", async () => {
  await ruleStore.add("atlas", "never", { type: "command", prefix: "rm -rf" });
  setApp({}, {});
  await env.mount(h(mod.ApprovalRulesPerBot, {}));
  await settle();
  assert.equal(row().getAttribute("data-rule"), "never");
  assert.ok(
    document.querySelector("[data-rule-mode]"),
    "it says T3 asks about every action for a bot with a Never rule",
  );
  // flip to Always allow
  await env.click(env.buttonNamed(/^Never/, row()));
  await settle();
  assert.equal(row().getAttribute("data-rule"), "allow");
  assert.deepEqual(
    (await ruleStore.get("atlas")).map((rule) => rule.effect),
    ["allow"],
  );
  // edit the command
  const input = row().querySelector("input")!;
  await env.typeInto(input, "git push");
  await env.mod.act(async () => void input.dispatchEvent(new env.window.FocusEvent("focusout", { bubbles: true })));
  await settle();
  assert.deepEqual(
    (await ruleStore.get("atlas")).map((rule) => rule.scope),
    [{ type: "command", prefix: "git push" }],
  );
  // remove it
  await env.click(row().querySelector('button[aria-label^="Remove rule"]'));
  await settle();
  assert.deepEqual(await ruleStore.get("atlas"), []);
  assert.ok(!document.querySelector('[data-bot="atlas"] [data-rule]'), "it is gone from the list");
});

test("a rule is added from Settings, and the gateway's refusal is said in its words", async () => {
  setApp({}, {});
  await env.mount(h(mod.ApprovalRulesPerBot, {}));
  await settle();
  await env.click(env.buttonNamed(/Add a rule for Atlas/));
  await env.typeInto(document.querySelector('input[aria-label="Name or command"]'), "git push --force");
  await env.click(env.buttonNamed("Add rule"));
  await settle();
  assert.deepEqual(
    (await ruleStore.get("atlas")).map((rule) => [rule.effect, rule.scope]),
    [["never", { type: "command", prefix: "git push --force" }]],
  );
  // An Always allow for the very same scope is refused: a Never blocks it.
  await env.click(env.buttonNamed(/Add a rule for Atlas/));
  await env.click(document.querySelector('[role="combobox"][aria-label="Rule type"]'));
  await env.click(document.querySelector('[role="option"][data-value="allow"]'));
  await env.typeInto(document.querySelector('input[aria-label="Name or command"]'), "git push --force");
  await env.click(env.buttonNamed("Add rule"));
  await settle();
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /blocked by a Never rule/i);
});

test("a bot with a Never rule runs where T3 asks, at every level, and a bot with none keeps its level's mode", () => {
  const state = { settings: { autoReview: true } };
  mod.useApprovalRules.setState({
    rules: { full: [{ id: "r", effect: "never", scope: { type: "command", prefix: "rm" }, createdAt: ago(1) }] },
  });
  assert.equal(mod.runtimeMode(state, full), "approval-required");
  assert.equal(
    mod.runtimeMode(state, { ...atlas, slug: "atlas", accessLevel: "full-access" }),
    "full-access",
    "another bot's rules don't count",
  );
});

test("the bot's own panel lists its rules under its access level, and a rule can be removed there", async () => {
  await ruleStore.add("atlas", "never", { type: "app", name: "Gmail" });
  setApp({}, {});
  await env.mount(h(mod.AccessSection, { bot: atlas }));
  await settle();
  const panel = document.querySelector("[data-setting='bot-rules']")!;
  assert.ok(panel, "the panel has a Rules block");
  assert.equal(panel.querySelectorAll("[data-rule]").length, 1);
  assert.equal(panel.querySelector("input")!.value, "Gmail", "the scope is in its field, ready to edit");
  await env.click(panel.querySelector('button[aria-label^="Remove rule"]'));
  await settle();
  assert.deepEqual(await ruleStore.get("atlas"), []);
  assert.equal(panel.querySelectorAll("[data-rule]").length, 0);
});

test("a Never rule the gateway couldn't make active is shown as saved but not active, never as active", async () => {
  applyFails = true;
  setApp({}, {}, { atlas: { ...atlas, accessPending: true } });
  await env.mount(h(mod.ApprovalRulesPerBot, {}));
  await settle();
  await env.click(env.buttonNamed(/Add a rule for Atlas/));
  await env.typeInto(document.querySelector('input[aria-label="Name or command"]'), "rm -rf");
  await env.click(env.buttonNamed("Add rule"));
  await settle();
  assert.match(
    document.querySelector('[role="alert"]')!.textContent!,
    /Saved, but not active yet: Kinbot's engine didn't answer the mode change\./,
  );
  assert.equal(
    document.querySelectorAll('[data-bot="atlas"] [data-rule]').length,
    1,
    "the list shows the rule the gateway kept",
  );
  assert.ok(document.querySelector("[data-rule-pending]"), "and says it isn't active yet");
  assert.deepEqual(
    (await ruleStore.get("atlas")).map((rule) => rule.effect),
    ["never"],
  );
});

test("answering with Never allow when the rule can't be made active says so in words", async () => {
  applyFails = true;
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "rm -rf ./tmp-old") });
  await mountPage([needs("ls", "Clean up", atlas, 1)]);
  await open("ls");
  await choose(/^Never allow/);
  await settle();
  assert.equal(dispatched.find((command) => command.type === "runtime-request.respond")?.decision, "decline");
  assert.match(toast(), /Answered\. The rule is saved but not active yet\./);
});

test("under a Never rule on commands the list says file changes ask first too; under another Never it doesn't", async () => {
  await ruleStore.add("atlas", "never", { type: "command", prefix: "rm -rf" });
  await ruleStore.add("full", "never", { type: "app", name: "Gmail" });
  setApp({}, {});
  await env.mount(h(mod.ApprovalRulesPerBot, {}));
  await settle();
  const atlasLine = document.querySelector('[data-bot="atlas"] [data-rule-files]');
  assert.ok(atlasLine, "Atlas has a Never on commands");
  assert.match(atlasLine!.textContent!, /File changes ask first too/);
  assert.equal(
    document.querySelector('[data-bot="full"] [data-rule-files]'),
    null,
    "an app rule says nothing about files",
  );
});

test("choosing every file change in the rule form says it doesn't cover commands that change files", async () => {
  setApp({}, {});
  await env.mount(h(mod.ApprovalRulesPerBot, {}));
  await settle();
  await env.click(env.buttonNamed(/Add a rule for Atlas/));
  assert.equal(document.querySelector("[data-rule-hint]"), null, "no hint for a command rule");
  await env.click(document.querySelector('[role="combobox"][aria-label="What it covers"]'));
  await env.click(document.querySelector('[role="option"][data-value="file-change"]'));
  assert.match(
    document.querySelector("[data-rule-hint]")!.textContent!,
    /not commands that change files \(rm, sed -i, cp\)\. Add a command rule for those\./,
  );
});

// ---------- #63 ----------

test("a request that waited three days says so and can be dismissed from Needs you on every device", async () => {
  const at = ago(3 * 24 * 60);
  setApp({ old: shell("old", atlas, at) }, { old: data("old", "deploy --site marketing", {}, { createdAt: at }) });
  await mountPage([needs("old", "Deploy from last week", atlas, 3 * 24 * 60)]);
  await open("old");
  const notice = pane().querySelector("[data-stale]")!;
  assert.equal(notice.getAttribute("data-stale"), "old");
  assert.match(notice.textContent!, /Waiting for 3 days\. Atlas may have moved on/);
  assert.ok(env.buttonNamed(/^Approve and run/, pane()), "it can still be answered");
  await env.click(env.buttonNamed("Dismiss", notice));
  await settle();
  assert.deepEqual(await dismissedStore.get(), { old: at }, "the gateway keeps it, so the phone and the desktop agree");
  assert.equal(document.getElementById("needs-old"), null, "it left the list");
});

test("a fresh request has no Dismiss: only a stale or dead one can leave Needs you unanswered", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls") });
  await mountPage([needs("ls", "Review", atlas, 2)]);
  await open("ls");
  assert.ok(!pane().querySelector("[data-stale]"));
  assert.ok(!env.buttonNamed("Dismiss", pane()));
});

test("a request T3 can't take an answer for says so and offers Dismiss, not buttons that fail", async () => {
  const at = ago(6 * 24 * 60);
  setApp(
    { dead: shell("dead", atlas, at) },
    { dead: data("dead", "inventory export", {}, { createdAt: at, responseCapability: { type: "not_resumable" } }) },
  );
  await mountPage([needs("dead", "Export the inventory", atlas, 6 * 24 * 60)]);
  await open("dead");
  const notice = pane().querySelector("[data-stale]")!;
  assert.equal(notice.getAttribute("data-stale"), "dead");
  assert.match(notice.textContent!, /can't be answered any more: the run that asked has ended/);
  assert.ok(!env.buttonNamed(/^Approve and run/, pane()), "no yes that would do nothing");
  await env.click(env.buttonNamed("Dismiss", notice));
  await settle();
  assert.equal(document.getElementById("needs-dead"), null);
});

test("a request with a deadline shows the time left, and warns in the last five minutes", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls", { expiresAt: later(30) }) });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  await open("ls");
  let expiry = pane().querySelector("[data-expiry]")!;
  assert.equal(expiry.getAttribute("data-expiry"), "waiting");
  assert.match(expiry.textContent!, /^expires in (29|30) min$/);
  await env.unmount();
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls", { expiresAt: later(4) }) });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  await open("ls");
  expiry = pane().querySelector("[data-expiry]")!;
  assert.equal(expiry.getAttribute("data-expiry"), "soon");
  assert.match(expiry.textContent!, /expires in [34] min · answer soon/);
  assert.ok(expiry.className.includes("text-warn-text"), "in the warning colour, and in words");
});

test("a request past its deadline says it expired", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls", { expiresAt: ago(2) }) });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  await open("ls");
  assert.match(
    pane().querySelector('[data-expiry="expired"]')!.textContent!,
    /Expired\. Kinbot's engine may not take an answer now/,
  );
});

test("a helper's question its own bot answers is not Needs you, and is listed apart", async () => {
  setApp({ ls: shell("ls", atlas), helper: shell("helper", atlas) }, { ls: data("ls", "ls") });
  const helper = needs("helper", "Compare the two deploy tools", atlas, 5, {
    requestKind: "question",
    waitsOnBot: true,
  });
  await mountPage([needs("ls", "Review", atlas, 1), helper]);
  assert.ok(document.getElementById("needs-ls"));
  assert.equal(document.getElementById("needs-helper"), null, "not in the list you act on");
  assert.match(document.querySelector("header")!.textContent!, /1 thing is waiting on you/, "and not in the count");
  const section = document.querySelector('section[aria-label="Waiting on other bots"]')!;
  assert.match(section.textContent!, /Compare the two deploy tools/);
  assert.match(
    section.textContent!,
    /A helper asked Atlas a question\. It comes to you if Atlas can't answer, or hasn't in 10 minutes/,
  );
});

test("only a helper's question T3 says is the bot's to answer waits on another bot: an approval, a secret, a chat's own question and one that doesn't say wait on you", () => {
  const sub = { relationshipToParent: "subagent", parentThreadId: "p", rootThreadId: "p" };
  const asks = (kind: string, extra: object = {}, lineage: object = sub) => ({
    pendingRuntimeRequest: { id: "r", kind, blocking: true, ...extra },
    lineage,
    archivedAt: null,
  });
  assert.equal(mod.workFacts(asks("user_input", { userOnly: false })).waitsOnBot, true, "T3 says the bot answers it");
  assert.equal(
    mod.workFacts(asks("user_input")).waitsOnBot,
    false,
    "a question that doesn't say stays in Needs you: it must not vanish",
  );
  assert.equal(mod.workFacts(asks("user_input", { userOnly: undefined })).waitsOnBot, false);
  assert.equal(
    mod.workFacts(asks("user_input", { userOnly: true })).waitsOnBot,
    false,
    "a secret is only yours to answer",
  );
  assert.equal(mod.workFacts(asks("command", { userOnly: false })).waitsOnBot, false, "an approval is always yours");
  assert.equal(
    mod.workFacts(
      asks("user_input", { userOnly: false }, { relationshipToParent: null, parentThreadId: null, rootThreadId: "x" }),
    ).waitsOnBot,
    false,
    "a chat's own question is yours",
  );
  assert.equal(
    mod.workFacts({
      ...asks("user_input", { userOnly: false }),
      delegatedFrom: { environmentId: "laptop", threadId: "t" },
    }).waitsOnBot,
    true,
    "a task delegated from another machine asks its parent",
  );
  assert.equal(mod.workFacts({ ...asks("user_input", { userOnly: false }), archivedAt: ago(1) }).waitsOnBot, false);
});

test("a helper's question with no userNot here's shell stays in Needs you", () => {
  const sub = { relationshipToParent: "subagent", parentThreadId: "p", rootThreadId: "p" };
  const shellOf = (extra: object) => ({
    pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true, ...extra },
    lineage: sub,
    archivedAt: null,
  });
  const helperRow = (extra: object) => ({
    ...needs("helper", "Helper", atlas, 3, { requestKind: "question" }),
    ...mod.workFacts(shellOf(extra)),
  });
  assert.deepEqual(
    mod.needsItems([helperRow({})], now, {}).map((item) => item.id),
    ["helper"],
    "no userOnly: it stays",
  );
  assert.deepEqual(
    mod.needsItems([helperRow({ userOnly: false })], now, {}).map((item) => item.id),
    [],
    "T3 says the bot answers it: it leaves",
  );
});

test("a stale click can't answer a request that changed: nothing is sent, and the person is told", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "git status") });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  await open("ls");
  const approve = env.buttonNamed(/^Approve and run/, pane())!;
  // T3 changes what the request asks, and the person's click lands before the page has drawn it.
  mod.useApp.setState({ threadData: { ls: data("ls", "git status; rm -rf ~") } });
  approve.click();
  await env.flush();
  await settle();
  assert.deepEqual(
    dispatched.filter((command) => command.type === "runtime-request.respond"),
    [],
    "the approved action is not the one that now waits",
  );
  assert.match(toast(), /This request changed/);
});

test("a card is never left with no buttons, whatever T3 sends as options; a set T3 did send is left alone", () => {
  assert.deepEqual(decisions(undefined), ["accept", "decline"], "no session-wide or permanent allowance, for any bot");
  assert.deepEqual(decisions([]), ["accept", "decline"], "empty options are not an empty card");
  assert.deepEqual(
    decisions([{ decision: "mystery", label: "?" }, { label: "no decision" }, null, 7]),
    ["accept", "decline"],
    "options the app can't read are no options",
  );
  assert.deepEqual(decisions([{ decision: "accept", label: "Yes" }]), ["accept"], "a yes with no no is T3's own set");
  assert.deepEqual(
    decisions([
      { decision: "accept", label: "Yes" },
      { decision: "decline", label: "No" },
    ]),
    ["accept", "decline"],
  );
});

test("a card with empty options still has its buttons on a desktop and on a phone", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls", { options: [] }) });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  await open("ls");
  assert.ok(env.buttonNamed(/^Approve and run/, pane()), "the yes, in the card's own words for a command");
  assert.ok(env.buttonNamed("Decline", pane()));
  await env.unmount();
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls", { options: [] }) });
  await mountPage([needs("ls", "Review", atlas, 1)], true);
  await open("ls");
  const bar = pane().lastElementChild!;
  assert.ok(env.buttonNamed(/^Approve and run/, bar) && env.buttonNamed("Decline", bar), "in the phone's bottom bar");
});

test("resolving a request removes it from Needs you the moment T3 says so", async () => {
  setApp({ ls: shell("ls", atlas) }, { ls: data("ls", "ls") });
  await mountPage([needs("ls", "Review", atlas, 1)]);
  assert.ok(document.getElementById("needs-ls"));
  // T3's shell no longer holds the request: the Work overview has no "needs" row for it.
  await env.render(
    h(
      mod.WorkRows.Provider,
      { value: [needs("ls", "Review", atlas, 1, { group: "done", status: "Completed", request: undefined })] },
      h(mod.NeedsYouPage, { narrow: false, onBack: () => {} }),
    ),
  );
  assert.equal(document.getElementById("needs-ls"), null);
  assert.match(document.querySelector("section[aria-label='Needs you']")!.textContent!, /Nothing|nothing/);
});
