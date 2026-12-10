// Settings › Connectors' words and rules (issue #82, part 1): what each app and each MCP server says about itself,
// which bots it is on, and how Executor's setup answers read.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appRows,
  botsLabel,
  botsUsing,
  connectedCount,
  connectedLine,
  executorLine,
  executorProblem,
  executorTitle,
  isSoftFailure,
  matchesServer,
  mcpStatus,
  mcpShown,
  mcpSummary,
  SetupFailure,
  type ExecutorSettings,
} from "../src/lib/kinbot/connectors.ts";

const cloud: ExecutorSettings = {
  source: "app",
  backend: "cloud",
  configured: true,
  organization: "acme-home",
  url: "https://app.executor.sh",
  hasToken: true,
  tokenHint: "••••3f9a",
  tokensUrl: "https://app.executor.sh/account/tokens",
};
const selfHosted: ExecutorSettings = {
  ...cloud,
  backend: "self-hosted",
  url: "https://executor.home.lan",
  organization: null,
};

const account = (name: string, signIn: "saved" | "reconnect" | "unavailable" = "saved", linked = true) => ({
  id: name,
  name,
  linked,
  signIn,
});
const app = (
  name: string,
  status: "connected" | "needs-connection" | "ready" | "unknown",
  accounts = [account(`${name}@mail.test`)],
  error?: string,
) => ({
  id: `app_${name}`,
  slug: name.toLowerCase(),
  name,
  status,
  error,
  requirements: [{ id: "service", scope: "user" as const, name: "Service", cardinality: "many" as const, accounts }],
});

test("the Executor card names where it runs and how many apps work", () => {
  assert.equal(executorTitle(cloud), "Executor Cloud");
  assert.equal(executorTitle(selfHosted), "Executor (self-hosted)");
  assert.equal(executorLine(cloud, 4), "Organization acme-home · 4 apps connected");
  assert.equal(executorLine(cloud, 1), "Organization acme-home · 1 app connected");
  assert.equal(executorLine(cloud, null), "Organization acme-home", "no count while the apps are unknown");
  assert.equal(executorLine(cloud, 4, true), "acme-home · 4 apps", "the phone's shorter line");
  assert.equal(executorLine(selfHosted, 1, true), "executor.home.lan · 1 app");
  assert.equal(executorLine(selfHosted, 0), "executor.home.lan · 0 apps connected");
  assert.equal(
    executorLine({ ...selfHosted, organization: "team" }, 2),
    "executor.home.lan · Organization team · 2 apps connected",
  );
});

test("after Test & save the green line says where it connected and how many apps there are", () => {
  assert.deepEqual(connectedLine(cloud, 12), {
    title: "Connected to acme-home",
    message: "Executor Cloud · 12 apps available. Your bots can use the ones you connect.",
  });
  assert.equal(connectedLine(selfHosted, 1).title, "Connected to executor.home.lan");
});

test("a failed apps listing is a refused token or an Executor that isn't answering, in plain words", () => {
  assert.equal(executorProblem(undefined), null);
  assert.equal(executorProblem("Executor rejected the server access token")?.kind, "token");
  assert.equal(executorProblem("Executor is not reachable right now")?.kind, "network");
  assert.match(executorProblem("Executor rejected the server access token")!.text, /Replace it/);
  assert.ok(isSoftFailure(new SetupFailure("a", "b", "unreachable")));
  assert.ok(!isSoftFailure(new SetupFailure("a", "b", "invalid-token")));
});

test("an app that needs signing in offers Sign in; a connected one shows who it is; Executor's order is kept", () => {
  const rows = appRows([
    app("Gmail", "connected", [account("maria@mail.test")]),
    app("Notion", "needs-connection", [account("maria@work.test", "reconnect")]),
    app("Plain", "ready", []),
    app("Odd", "unknown", [], "Executor could not complete this request"),
  ]);
  assert.deepEqual(
    rows.map((row) => row.name),
    ["Gmail", "Notion", "Plain", "Odd"],
  );
  const [gmail, notion, plain, odd] = rows;
  assert.deepEqual(
    [notion.pill, notion.action, notion.line, notion.tone],
    ["Needs sign-in", "sign-in", "Sign-in expired", "warn"],
  );
  assert.deepEqual([gmail.pill, gmail.action, gmail.line], [null, null, "maria@mail.test"]);
  assert.equal(plain.line, "No sign-in needed");
  assert.equal(odd.line, "Executor could not complete this request");
  assert.equal(odd.tone, "quiet");
  assert.equal(connectedCount([app("A", "connected"), app("B", "needs-connection"), app("C", "connected")]), 2);
});

test("an app that was never signed in says so", () => {
  const [row] = appRows([app("Slack", "needs-connection", [account("a", "saved", false)])]);
  assert.equal(row.line, "Not signed in yet");
  assert.equal(row.action, "sign-in");
});

const bot = (name: string) => ({ name }) as never;
const bots = ["Atlas", "Dev", "Finanças", "Saúde"].map(bot);

test("the words beside a connector's faces", () => {
  assert.equal(botsLabel([], 0), "", "no bots at all says nothing");
  assert.equal(botsLabel([], 4), "No bots");
  assert.equal(botsLabel(bots, 4), "All bots");
  assert.equal(botsLabel([bots[0]], 1), "Atlas", "the only bot is just named");
  assert.equal(botsLabel([bots[1]], 4), "Only Dev");
  assert.equal(botsLabel(bots.slice(0, 2), 4), "Atlas, Dev");
  assert.equal(botsLabel(bots.slice(0, 3), 4), "Atlas, Dev +1");
});

const server = (extra: Record<string, unknown> = {}) =>
  ({ enabled: true, command: "npx", args: ["-y", "pkg"], ...extra }) as never;
const list = (projects = {}) => ({ supported: true, servers: {}, projects }) as never;
const targets = ["a", "b", "c"].map((id) => ({ bot: { name: id.toUpperCase() }, projectId: `p-${id}` }) as never);

test("which bots use a server: its own switch, unless a bot has its own", () => {
  assert.equal(botsUsing("fs", server(), list(), targets).on.length, 3);
  assert.equal(botsUsing("fs", server({ enabled: false }), list(), targets).on.length, 0);
  const some = list({ "p-a": { fs: { enabled: false } }, "p-b": { other: { enabled: true } } });
  assert.deepEqual(
    botsUsing("fs", server(), some, targets).on.map((entry: { name: string }) => entry.name),
    ["B", "C"],
  );
  const only = list({ "p-b": { fs: { enabled: true } } });
  assert.deepEqual(
    botsUsing("fs", server({ enabled: false }), only, targets).on.map((entry: { name: string }) => entry.name),
    ["B"],
  );
  assert.equal(botsUsing("fs", server(), list(), targets).total, 3);
});

test("a server's status comes from what the app knows, and never starts anything", () => {
  const facts = { gateway: null, needsSignIn: false, usedBy: 3 } as const;
  assert.deepEqual(mcpStatus(server(), facts), {
    tone: "good",
    kind: "ready",
    label: "Ready",
    reason: null,
    action: null,
  });
  assert.equal(mcpStatus(server({ enabled: false }), { ...facts, usedBy: 0 }).label, "Off");
  assert.equal(
    mcpStatus(server({ enabled: false, env: { KEY: { stored: false } } }), { ...facts, usedBy: 0, needsSignIn: true })
      .action,
    null,
    "a tool off for everyone waits for nobody",
  );
  assert.equal(mcpStatus(server({ enabled: false }), facts).label, "Ready", "off for the server but on for a bot");
  // A secret the server needs and nobody entered fails it, with the name of the key.
  const missing = mcpStatus(server({ env: { BRAVE_API_KEY: { stored: false }, FINE: "x" } }), facts);
  assert.deepEqual(
    [missing.tone, missing.label, missing.reason, missing.action],
    ["bad", "Failed", "BRAVE_API_KEY is missing", "fix"],
  );
  assert.equal(
    mcpStatus({ enabled: true, url: "https://x.test/mcp", headers: { Authorization: { stored: false } } }, facts)
      .reason,
    "Authorization is missing",
  );
  // A stored secret is fine.
  assert.equal(mcpStatus(server({ env: { KEY: { stored: true } } }), facts).label, "Ready");
  // Signing in: the gateway wants one, or an agent asked for one in a chat.
  assert.deepEqual(
    [
      mcpStatus(server(), { ...facts, gateway: "signed-out" }).label,
      mcpStatus(server(), { ...facts, gateway: "signed-out" }).action,
    ],
    ["Needs sign-in", "sign-in"],
  );
  assert.equal(mcpStatus(server(), { ...facts, needsSignIn: true }).label, "Needs sign-in");
  assert.equal(mcpStatus(server(), { ...facts, gateway: "signed-in" }).label, "Signed in");
  // A failure outranks a sign-in: fix the key first.
  assert.equal(
    mcpStatus(server({ env: { K: { stored: false } } }), { ...facts, gateway: "signed-out" }).label,
    "Failed",
  );
});

test("a credential in a command or an address is masked, and a name loses the characters that reorder it", () => {
  const key = ["abcDEF12", "34567890ab"].join("");
  assert.ok(!mcpShown({ enabled: true, command: "npx", args: ["x", "--token", key] }).includes(key));
  assert.ok(!mcpShown({ enabled: true, url: `https://x.test/mcp?key=${key}` }).includes(key));
  assert.equal(mcpShown(server()), "npx -y pkg");
  const [row] = appRows([{ id: "a", slug: "a", name: "Gm\u202eail", status: "connected", requirements: [] }]);
  assert.equal(row!.name, "Gmail");
});

test("a server shows its command or address, and search reads both", () => {
  assert.equal(mcpSummary(server()), "npx -y pkg");
  assert.equal(
    mcpSummary({ enabled: true, url: "https://api.githubcopilot.com/mcp/" }),
    "https://api.githubcopilot.com/mcp/",
  );
  assert.ok(matchesServer("filesystem", server(), "FILE"));
  assert.ok(matchesServer("github", { enabled: true, url: "https://api.githubcopilot.com/mcp/" }, "copilot"));
  assert.ok(!matchesServer("filesystem", server(), "slack"));
  assert.ok(matchesServer("x", server(), "   "), "a blank search keeps everything");
});
