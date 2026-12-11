// Settings › Models and the model picker show every provider (docs/design/ROUND-APP.md, R3), the data shape: one
// status per provider, the button that fixes it, which providers can run a bot, and what the sign-in dialog shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canRun,
  keepRunning,
  lockedLabel,
  lockedProviders,
  pickable,
  rowOf,
  runnableIds,
  runs,
  safeUrl,
  sameStates,
  statusOf,
  viewOf,
  withTask,
  type ProviderInfo,
  type ProviderTask,
} from "../src/lib/kinbot/providersModel.ts";

const base: ProviderInfo = {
  id: "codex",
  driver: "codex",
  name: "Codex",
  installed: true,
  version: "0.173.0",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: true,
  account: { email: "sample@example.invalid", label: "ChatGPT Plus", type: "chatgpt" },
  canInstall: false,
  signIn: "cli",
  auth: "authenticated",
  task: null,
};
const signedOut: ProviderInfo = {
  ...base,
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  signedIn: false,
  account: null,
  auth: "unauthenticated",
  status: "error",
};
const notInstalled: ProviderInfo = {
  ...base,
  id: "antigravity",
  driver: "antigravity",
  name: "Antigravity",
  installed: false,
  version: null,
  signedIn: false,
  account: null,
  canInstall: true,
  signIn: "t3",
};
const off: ProviderInfo = { ...notInstalled, id: "cursor", driver: "cursor", name: "Grok Build", enabled: false };
const own: ProviderInfo = {
  ...base,
  id: "opencode",
  driver: "opencode",
  name: "OpenCode",
  signedIn: false,
  account: null,
  signIn: "none",
  auth: "unknown",
};
const list = [base, signedOut, notInstalled, off, own];

const task = (patch: Partial<ProviderTask>): ProviderTask => ({
  kind: "sign-in",
  via: "cli",
  phase: "waiting",
  step: null,
  progress: null,
  interaction: null,
  message: null,
  startedAt: "2026-12-06T12:00:00.000Z",
  expiresAt: null,
  ...patch,
});

test("each provider has one status", () => {
  assert.deepEqual(list.map(statusOf), ["connected", "needs-sign-in", "not-installed", "off", "ready"]);
});

test("a row says the state and offers the button that fixes it", () => {
  const rows = Object.fromEntries(list.map((provider) => [provider.id, rowOf(provider)]));
  assert.equal(rows.codex.label, "Connected · sample@example.invalid");
  assert.equal(rows.codex.detail, "ChatGPT Plus");
  assert.equal(rows.codex.action, null, "nothing to fix");
  assert.equal(rows.claudeAgent.label, "Needs sign-in");
  assert.deepEqual(rows.claudeAgent.action, { kind: "sign-in", label: "Sign in" });
  assert.equal(rows.antigravity.label, "Not installed");
  assert.deepEqual(rows.antigravity.action, { kind: "install", label: "Install" });
  assert.equal(rows.cursor.label, "Off", "turned off in T3: no button here");
  assert.equal(rows.cursor.action, null);
  assert.equal(rows.opencode.label, "Ready", "nothing here can sign it in, and T3 says it runs");
  assert.equal(rows.opencode.action, null);
});

test("a connected provider without an e-mail still says Connected", () => {
  assert.equal(rowOf({ ...base, account: null }).label, "Connected");
});

test("a provider that is not installed and that nothing here can install has no button", () => {
  assert.equal(rowOf({ ...notInstalled, canInstall: false }).action, null);
});

test("a task in progress turns the row into its own state, and a failed one into Try again with the reason", () => {
  const running = rowOf({ ...signedOut, task: task({ phase: "waiting" }) });
  assert.equal(running.label, "Signing in…");
  assert.equal(running.tone, "busy");
  assert.deepEqual(running.action, { kind: "sign-in", label: "Continue" });
  const installing = rowOf({ ...notInstalled, task: task({ kind: "install", phase: "running" }) });
  assert.equal(installing.label, "Installing…");
  const failed = rowOf({ ...signedOut, task: task({ phase: "failed", message: "That code wasn't accepted." }) });
  assert.equal(failed.label, "Needs sign-in");
  assert.equal(failed.detail, "Couldn't sign in · That code wasn't accepted.");
  assert.equal(failed.action?.label, "Try again");
  const done = rowOf({ ...base, task: task({ phase: "succeeded" }) });
  assert.equal(done.label, "Connected · sample@example.invalid", "a finished task changes nothing on the row");
});

test("only a signed-in provider can run a bot", () => {
  assert.deepEqual(
    list.filter(canRun).map((provider) => provider.id),
    ["codex", "opencode"],
  );
  assert.deepEqual([...runnableIds(list)!], ["codex", "opencode"]);
  assert.equal(runnableIds(null), null, "before the gateway has said, nobody is ruled out");
});

test("a picker offers T3's providers that can run, and all of them while nobody has said", () => {
  const t3 = [{ instanceId: "codex" }, { instanceId: "claudeAgent" }, { instanceId: "unknown" }];
  assert.deepEqual(
    pickable(t3, list).map((provider) => provider.instanceId),
    ["codex", "unknown"],
    "claude can't run; a provider the gateway doesn't know is T3's word alone",
  );
  assert.equal(pickable(t3, null), t3);
});

test("runs: true unless the gateway says that provider can't", () => {
  assert.equal(runs(list, "codex"), true);
  assert.equal(runs(list, "claudeAgent"), false);
  assert.equal(runs(list, "something-else"), true);
  assert.equal(runs(null, "claudeAgent"), true);
});

test("the picker lists dimmed the providers that can't run and have a button", () => {
  assert.deepEqual(
    lockedProviders(list).map((provider) => provider.id),
    ["claudeAgent", "antigravity"],
    "off has none",
  );
  assert.equal(lockedLabel(signedOut), "Sign in to use");
  assert.equal(lockedLabel(notInstalled), "Install to use");
  assert.deepEqual(lockedProviders(null), []);
});

test("a task's event replaces that provider's task only", () => {
  const next = withTask(list, "claudeAgent", task({ phase: "starting" }));
  assert.equal(next![1].task?.phase, "starting");
  assert.equal(next![0], list[0], "the others are the same objects");
  assert.equal(withTask(list, "nobody", task({})), list, "an unknown provider changes nothing");
  assert.equal(withTask(null, "codex", null), null);
});

test("two lists tell the same story unless who can do what changed", () => {
  assert.ok(
    sameStates(
      list,
      list.map((provider) => ({ ...provider, task: task({}) })),
    ),
    "a task moving doesn't count",
  );
  assert.ok(!sameStates(list, [{ ...base }, { ...signedOut, signedIn: true }, ...list.slice(2)]), "a sign-in does");
  assert.ok(!sameStates(list, list.slice(1)));
});

// ---------- the dialog ----------

test("the dialog follows the task: link, device code, terminal, credentials", () => {
  const link = viewOf(
    {
      ...signedOut,
      task: task({
        interaction: { kind: "link", url: "https://claude.ai/oauth/authorize?x=1", acceptsCode: true, consent: false },
      }),
    },
    "sign-in",
    true,
  );
  assert.deepEqual(link, {
    step: "link",
    url: "https://claude.ai/oauth/authorize?x=1",
    acceptsCode: true,
    consent: false,
    message: null,
  });
  assert.deepEqual(
    viewOf(
      {
        ...signedOut,
        task: task({
          interaction: { kind: "device-code", url: "https://example.invalid/device", userCode: "ABCD-1234" },
        }),
      },
      "sign-in",
      true,
    ),
    { step: "device", url: "https://example.invalid/device", userCode: "ABCD-1234" },
  );
  assert.deepEqual(
    viewOf(
      { ...signedOut, task: task({ interaction: { kind: "terminal", output: "Open the page" } }) },
      "sign-in",
      true,
    ),
    {
      step: "terminal",
      output: "Open the page",
    },
  );
  const fields = [{ name: "token", label: "Token", secret: true }];
  assert.deepEqual(
    viewOf({ ...signedOut, task: task({ interaction: { kind: "credentials", fields } }) }, "sign-in", true),
    {
      step: "credentials",
      fields,
      message: null,
    },
  );
});

test("a code the CLI refused comes back with the task's message on the same link", () => {
  const view = viewOf(
    {
      ...signedOut,
      task: task({
        message: "That code wasn't accepted.",
        interaction: { kind: "link", url: "https://claude.ai/x", acceptsCode: true, consent: false },
      }),
    },
    "sign-in",
    true,
  );
  assert.equal(view.step === "link" && view.message, "That code wasn't accepted.");
});

test("the dialog's ends: connected, failed, cancelled, and waiting for the task to appear", () => {
  assert.deepEqual(viewOf({ ...base, task: task({ phase: "succeeded" }) }, "sign-in", true), {
    step: "connected",
    who: "sample@example.invalid",
  });
  assert.deepEqual(
    viewOf(
      { ...signedOut, task: task({ phase: "failed", message: "The sign-in took too long and was stopped." }) },
      "sign-in",
      true,
    ),
    {
      step: "failed",
      message: "The sign-in took too long and was stopped. Try again to get a new link.",
    },
  );
  assert.equal(viewOf({ ...signedOut, task: task({ phase: "cancelled" }) }, "sign-in", true).step, "cancelled");
  assert.equal(viewOf(signedOut, "sign-in", false).step, "idle", "nothing asked yet");
  assert.equal(viewOf(signedOut, "sign-in", true).step, "starting", "asked, the answer is on its way");
  assert.equal(viewOf(base, "sign-in", false).step, "connected", "already signed in");
  assert.equal(viewOf(signedOut, "sign-in", true).step, "starting");
});

test("an install shows its step and how much has downloaded; another kind's task is not this flow's", () => {
  const view = viewOf(
    {
      ...notInstalled,
      task: task({
        kind: "install",
        phase: "running",
        step: "downloading",
        progress: { downloadedBytes: 25, totalBytes: 100 },
      }),
    },
    "install",
    true,
  );
  assert.deepEqual(view, { step: "installing", label: "Downloading…", percent: 25 });
  const unknownSize = viewOf(
    {
      ...notInstalled,
      task: task({
        kind: "install",
        phase: "running",
        step: "extracting",
        progress: { downloadedBytes: 5, totalBytes: null },
      }),
    },
    "install",
    true,
  );
  assert.deepEqual(unknownSize, { step: "installing", label: "Unpacking…", percent: null });
  assert.equal(
    viewOf({ ...notInstalled, task: task({ kind: "install", phase: "succeeded" }) }, "install", true).step,
    "installed",
  );
  assert.equal(
    viewOf({ ...signedOut, task: task({ kind: "install", phase: "running" }) }, "sign-in", true).step,
    "starting",
    "an install is not a sign-in",
  );
});

test("only http and https links are put in a link", () => {
  assert.equal(safeUrl("https://claude.ai/oauth/authorize?a=1"), "https://claude.ai/oauth/authorize?a=1");
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("not a url"), null);
});

test("a list read before a task started doesn't wipe the task the page already holds", () => {
  const running = task({ phase: "running", kind: "install" });
  const held = [{ ...notInstalled, task: running }, signedOut];
  const stale = [notInstalled, { ...signedOut, task: task({ phase: "waiting" }) }];
  const merged = keepRunning(stale, held);
  assert.equal(merged[0].task, running, "kept");
  assert.equal(merged[1].task?.phase, "waiting", "the list's own task stays");
  const finished = keepRunning([notInstalled], [{ ...notInstalled, task: task({ phase: "succeeded" }) }]);
  assert.equal(finished[0].task, null, "a task that ended is not held on to");
  assert.equal(keepRunning(stale, null), stale);
});

test("T3 says ready and can't tell who is signed in: it runs, shown as Ready, never Needs sign-in", () => {
  const unsure: ProviderInfo = { ...signedOut, status: "ready", auth: "unknown" };
  assert.equal(statusOf(unsure), "ready");
  assert.ok(canRun(unsure));
  assert.equal(rowOf(unsure).label, "Ready");
  assert.equal(rowOf(unsure).action, null, "nothing to fix: it runs");
  assert.deepEqual(
    pickable([{ instanceId: "claudeAgent" }], [unsure]).map((entry) => entry.instanceId),
    ["claudeAgent"],
  );
  // What T3 says is wrong still needs the button.
  assert.equal(statusOf({ ...unsure, status: "error", auth: "unauthenticated" }), "needs-sign-in");
  assert.equal(statusOf({ ...unsure, status: "warning" }), "needs-sign-in", "T3 doesn't say it runs");
  assert.equal(statusOf({ ...unsure, auth: "unauthenticated" }), "needs-sign-in", "T3 says it isn't signed in");
});

const shape = (id: string, patch: Partial<ProviderInfo>): ProviderInfo => ({
  ...base,
  id,
  driver: id,
  name: id,
  signIn: "none",
  account: null,
  ...patch,
});

test("every provider the owner's T3 reports as ready today stays pickable", () => {
  // `server.getConfig` as measured (read-only): the shapes, not the accounts.
  const authed = ["codex", "claudeAgent", "opencode", "antigravity", "kiro", "pi"].map((id) =>
    shape(id, { signIn: id === "codex" || id === "claudeAgent" ? "cli" : "t3" }),
  );
  const omp = shape("acpRegistry_omp", { signedIn: false, auth: "unknown" });
  const disabled = ["cursor", "fx", "muse"].map((id) =>
    shape(id, { enabled: false, installed: false, signedIn: false, auth: "unknown", status: "disabled", signIn: "t3" }),
  );
  const t3 = [...authed, omp, ...disabled];
  assert.deepEqual(
    pickable(
      t3.map((entry) => ({ instanceId: entry.id })),
      t3,
    ).map((entry) => entry.instanceId),
    [...authed, omp].map((entry) => entry.id),
  );
});
