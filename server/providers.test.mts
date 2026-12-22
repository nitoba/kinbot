// The providers API against the fake T3 (scenario `providers`: signed in, signed out, disabled, not installed) and
// fake CLIs. No real T3, no real `claude` or `codex`, nothing outside a temp folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { cliEnv, startCli } from "./providers-cli.mts";
import { createProviders, ProviderError, toProvider, type ProviderEvent } from "./providers.mts";
import { T3Client } from "./t3rpc.mts";
import { fakeCli } from "./fake-cli.mts";

// A killed process whose parent hasn't reaped it yet (a helper handed to init or a subreaper) is a zombie: gone.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    if (process.platform === "win32") return true; // no zombies there
    if (process.platform === "linux") return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    return !execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).startsWith("Z");
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.ok(check(), "timed out waiting");
};
const rejects = (promise: Promise<unknown>, status: number, code: string) =>
  assert.rejects(
    promise,
    (error: unknown) => error instanceof ProviderError && error.status === status && error.code === code,
  );

/** A fake T3 with the providers scenario, a gateway-side controller on it, and a folder of fake CLIs. */
async function setup(t: TestContext, options: { ttlMs?: number; retainMs?: number; now?: () => number } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "providers-"));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const fake = await startFakeT3(root, 0, { scenario: "providers" });
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  const spawned: string[] = [];
  const providers = createProviders({
    rpc: async () => client,
    cli: (action) => {
      spawned.push(`${action.driver}:${action.kind}`);
      return startCli(action, {
        home: root,
        searchPath: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
        extraDirs: [],
        env: cliEnv({ HOME: root }),
      });
    },
    settleMs: 3000,
    ...options,
  });
  const events: ProviderEvent[] = [];
  providers.subscribe((event) => events.push(event));
  t.after(async () => {
    await providers.close();
    client.close();
    await fake.close();
    // Windows has no process groups: once a CLI has ended by itself, nothing ties what it left to it, and that holds this folder.
    const helper = path.join(root, "helper");
    if (process.platform === "win32" && existsSync(helper)) {
      const pid = Number(readFileSync(helper, "utf8"));
      if (alive(pid)) process.kill(pid);
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });
  const script = (name: string, body: string) => void fakeCli(bin, name, body);
  /** A `claude` that prints a link, waits for the pasted code and records what it did. */
  const fakeClaude = (after = "echo done") =>
    script(
      "claude",
      `pid $$ >> "${root}/starts"\nhelper &\npid $! > "${root}/helper"\nprintf 'visit:\\nhttps://claude.ai/oauth/authorize?fake=1\\nPaste code here > '\nread code\necho "$code" > "${root}/code"\n${after}`,
    );
  const calls = (tag: string) => fake.providers!.calls.filter((call) => call.tag === tag);
  return { root, fake, providers, events, spawned, script, fakeClaude, calls };
}

test("every provider is listed with its real state", async (t) => {
  const { providers } = await setup(t);
  const list = await providers.list();
  const byId = Object.fromEntries(list.map((entry) => [entry.id, entry]));
  assert.deepEqual(
    list.map((entry) => entry.id),
    ["fixture", "claudeAgent", "codex", "cursor", "antigravity", "opencode"],
  );
  assert.deepEqual(
    {
      signedIn: byId.claudeAgent.signedIn,
      installed: byId.claudeAgent.installed,
      signIn: byId.claudeAgent.signIn,
      account: byId.claudeAgent.account,
    },
    { signedIn: false, installed: true, signIn: "cli", account: null },
    "signed out; T3 can't sign it in, the CLI does",
  );
  assert.deepEqual(byId.codex.account, { email: "sample@example.invalid", label: "ChatGPT Plus", type: "chatgpt" });
  assert.equal(byId.codex.signedIn, true);
  assert.equal(byId.codex.signIn, "cli");
  assert.deepEqual(
    {
      enabled: byId.cursor.enabled,
      installed: byId.cursor.installed,
      canInstall: byId.cursor.canInstall,
      signIn: byId.cursor.signIn,
      status: byId.cursor.status,
    },
    { enabled: false, installed: false, canInstall: false, signIn: "t3", status: "disabled" },
  );
  assert.deepEqual(
    { canInstall: byId.antigravity.canInstall, installed: byId.antigravity.installed },
    { canInstall: true, installed: false },
  );
  assert.deepEqual(
    { signedIn: byId.opencode.signedIn, account: byId.opencode.account, signIn: byId.opencode.signIn },
    { signedIn: true, account: null, signIn: "none" },
  );
  assert.ok(list.every((entry) => entry.task === null));
});

test("another instance of a driver has no CLI sign-in: it could be another account", () => {
  const other = toProvider({
    instanceId: "claudeAgent_work",
    driver: "claudeAgent",
    installed: true,
    enabled: true,
    status: "ready",
    setup: {},
  });
  assert.equal(other.signIn, "none");
  assert.equal(
    toProvider({ instanceId: "claudeAgent", driver: "claudeAgent", installed: false, setup: {} }).canInstall,
    true,
  );
});

test("T3 signs a provider in: the link comes back, the end is followed, and the list is refreshed", async (t) => {
  const { providers, fake, events, calls } = await setup(t);
  const task = await providers.signIn("cursor");
  assert.equal(task.phase, "waiting");
  assert.equal(task.via, "t3");
  assert.match((task.interaction as { url: string }).url, /^https:\/\/fixture\.invalid\/authorize\?flow=/);
  assert.equal(task.interaction?.kind, "link");
  assert.equal((await providers.list()).find((entry) => entry.id === "cursor")!.task?.phase, "waiting");

  fake.providers!.finishSignIn("cursor");
  await until(() => events.some((event) => event.type === "providers"));
  const done = events.findLast((event) => event.type === "task") as Extract<ProviderEvent, { type: "task" }>;
  assert.equal(done.task?.phase, "succeeded");
  assert.equal(calls("server.refreshProviders").length, 1, "T3 re-reads the provider once");
  assert.deepEqual(calls("server.refreshProviders")[0].payload, { instanceId: "cursor" });
  const cursor = (
    events.findLast((event) => event.type === "providers") as Extract<ProviderEvent, { type: "providers" }>
  ).providers.find((entry) => entry.id === "cursor")!;
  assert.equal(cursor.signedIn, true);
  assert.equal(cursor.task?.phase, "succeeded", "the result stays in the list for a moment");
});

test("two clicks on Sign in start one flow", async (t) => {
  const { providers, calls } = await setup(t);
  const [first, second] = await Promise.all([providers.signIn("cursor"), providers.signIn("cursor")]);
  assert.equal(first.startedAt, second.startedAt);
  assert.equal(calls("provider.auth.start").length, 1);
  assert.equal((await providers.signIn("cursor")).startedAt, first.startedAt, "a later click too, while it runs");
  assert.equal(calls("provider.auth.start").length, 1);
});

test("cancelling a T3 sign-in tells T3 and ends the task", async (t) => {
  const { providers, calls } = await setup(t);
  await providers.signIn("cursor");
  const task = await providers.cancelSignIn("cursor");
  assert.equal(task?.phase, "cancelled");
  assert.equal(calls("provider.auth.cancel").length, 1);
  assert.match(calls("provider.auth.cancel")[0].payload.flowId, /^flow-/);
  assert.equal((await providers.cancelSignIn("cursor"))?.phase, "cancelled", "cancelling twice is harmless");
  assert.equal(calls("provider.auth.cancel").length, 1);
  assert.equal((await providers.signIn("cursor")).phase, "waiting", "and a new sign-in starts after it");
});

test("a pasted callback goes to T3, and a wrong one fails the sign-in with T3's words", async (t) => {
  const { providers, calls, fake } = await setup(t);
  await providers.signIn("cursor");
  const task = await providers.answer("cursor", { code: "bad" });
  assert.equal(task.phase, "failed");
  assert.equal(task.message, "That callback didn't match the sign-in.");
  assert.deepEqual(calls("provider.auth.complete")[0].payload.callbackUrl, "bad");
  await providers.signIn("cursor");
  await providers.answer("cursor", { code: "http://localhost/callback?code=ok" });
  await until(
    () => fake.providers!.config().find((entry) => entry.instanceId === "cursor")!.auth.status === "authenticated",
  );
});

test("T3 installs a provider and its progress is followed to the end", async (t) => {
  const { providers, fake, events, calls } = await setup(t);
  const task = await providers.install("antigravity");
  assert.equal(task.phase, "running");
  assert.equal(task.step, "downloading");
  assert.deepEqual(task.progress, { downloadedBytes: 10, totalBytes: 100 });
  assert.equal(
    (await providers.install("antigravity")).startedAt,
    task.startedAt,
    "asking again returns the running install",
  );
  assert.equal(calls("provider.install.start").length, 1);

  fake.providers!.stepInstall("antigravity"); // extracting
  await until(() => events.some((event) => event.type === "task" && event.task?.step === "extracting"));
  fake.providers!.stepInstall("antigravity"); // verifying
  fake.providers!.stepInstall("antigravity"); // succeeded
  await until(() => events.some((event) => event.type === "providers"));
  const listed = (
    events.findLast((event) => event.type === "providers") as Extract<ProviderEvent, { type: "providers" }>
  ).providers.find((entry) => entry.id === "antigravity")!;
  assert.deepEqual(
    { installed: listed.installed, canInstall: listed.canInstall, task: listed.task?.phase },
    { installed: true, canInstall: false, task: "succeeded" },
  );
});

test("what can't be installed or signed in says so instead of calling T3", async (t) => {
  const { providers, calls } = await setup(t);
  await rejects(providers.install("opencode"), 409, "already-installed");
  await rejects(providers.install("cursor"), 409, "cannot-install");
  await rejects(providers.signIn("opencode"), 409, "cannot-sign-in");
  await rejects(providers.signIn("nope"), 404, "unknown-provider");
  await rejects(providers.signIn("../x"), 404, "unknown-provider");
  await rejects(providers.signIn("cursor", { method: "rm" }), 400, "bad-method");
  assert.equal(calls("provider.install.start").length + calls("provider.auth.start").length, 0);
});

test("one task per provider: the other kind waits its turn", async (t) => {
  const { providers } = await setup(t);
  await providers.signIn("antigravity");
  await rejects(providers.install("antigravity"), 409, "busy");
  await providers.cancelSignIn("antigravity");
  assert.equal((await providers.install("antigravity")).phase, "running");
  await rejects(providers.signIn("antigravity"), 409, "busy");
});

test("a CLI sign-in gives the link, takes the pasted code and ends when the CLI does", async (t) => {
  const { providers, fakeClaude, root, events, calls } = await setup(t);
  fakeClaude();
  const task = await providers.signIn("claudeAgent");
  assert.equal(task.phase, "waiting");
  assert.equal(task.via, "cli");
  assert.deepEqual(task.interaction, {
    kind: "link",
    url: "https://claude.ai/oauth/authorize?fake=1",
    acceptsCode: true,
    consent: false,
  });

  const answered = await providers.answer("claudeAgent", { code: "abc#def" });
  assert.equal(answered.interaction, null);
  await until(() => events.some((event) => event.type === "providers"));
  assert.equal(readFileSync(path.join(root, "code"), "utf8").trim(), "abc#def");
  const end = events.findLast((event) => event.type === "task") as Extract<ProviderEvent, { type: "task" }>;
  assert.equal(end.task?.phase, "succeeded");
  assert.equal(calls("server.refreshProviders").length, 1);
  const helper = Number(readFileSync(path.join(root, "helper"), "utf8"));
  if (process.platform === "win32") return; // see `setup`
  assert.equal(alive(helper), false, "nothing the CLI started stays running");
});

test("two clicks on Sign in open one process", async (t) => {
  const { providers, fakeClaude, root, spawned } = await setup(t);
  fakeClaude();
  const [first, second] = await Promise.all([providers.signIn("claudeAgent"), providers.signIn("claudeAgent")]);
  assert.equal(first.startedAt, second.startedAt);
  await providers.signIn("claudeAgent");
  assert.deepEqual(spawned, ["claudeAgent:login"]);
  assert.equal(readFileSync(path.join(root, "starts"), "utf8").trim().split("\n").length, 1);
});

test("cancelling a CLI sign-in kills the process and answers once it is gone", async (t) => {
  const { providers, fakeClaude, root } = await setup(t);
  fakeClaude();
  await providers.signIn("claudeAgent");
  const pid = Number(readFileSync(path.join(root, "starts"), "utf8").trim());
  const helper = Number(readFileSync(path.join(root, "helper"), "utf8"));
  assert.ok(alive(pid) && alive(helper));
  const task = await providers.cancelSignIn("claudeAgent");
  assert.equal(task?.phase, "cancelled");
  assert.equal(alive(pid), false);
  assert.equal(alive(helper), false);
});

test("a pending sign-in expires: it is stopped and says why", async (t) => {
  const { providers, fakeClaude, root, events } = await setup(t, { ttlMs: 1_000 });
  fakeClaude();
  const task = await providers.signIn("claudeAgent");
  assert.ok(task.expiresAt);
  const pid = Number(readFileSync(path.join(root, "starts"), "utf8").trim());
  await until(() => events.some((event) => event.type === "task" && event.task?.phase === "failed"));
  const end = events.findLast((event) => event.type === "task") as Extract<ProviderEvent, { type: "task" }>;
  assert.equal(end.task?.message, "The sign-in took too long and was stopped.");
  await until(() => !alive(pid));
  assert.equal((await providers.list()).find((entry) => entry.id === "claudeAgent")!.task?.phase, "failed");
});

test("a CLI that fails says its last line, without the link", async (t) => {
  const { providers, fakeClaude, events } = await setup(t);
  fakeClaude(`echo "Invalid code https://claude.ai/leak?state=1"\nexit 1`);
  await providers.signIn("claudeAgent");
  assert.equal((await providers.answer("claudeAgent", { code: "wrong" })).phase, "running");
  await until(() => events.some((event) => event.type === "task" && event.task?.phase === "failed"));
  const failed = events.findLast((event) => event.type === "task") as Extract<ProviderEvent, { type: "task" }>;
  assert.equal(failed.task?.message, "Invalid code");
});

test("a provider whose program isn't on this machine is refused with a clear code", async (t) => {
  const { providers } = await setup(t); // no `claude` in the fake bin
  await rejects(providers.signIn("claudeAgent"), 409, "not-installed");
  assert.equal((await providers.list()).find((entry) => entry.id === "claudeAgent")!.task, null);
});

test("an answer needs a sign-in that waits, and a code that can't carry a second line", async (t) => {
  const { providers, fakeClaude } = await setup(t);
  fakeClaude();
  await rejects(providers.answer("claudeAgent", { code: "x" }), 409, "no-sign-in");
  await providers.signIn("claudeAgent");
  await rejects(providers.answer("claudeAgent", { code: "one\nrm -rf" }), 400, "bad-code");
  await rejects(providers.answer("claudeAgent", { code: "" }), 400, "bad-code");
  await rejects(providers.answer("claudeAgent", { code: 42 }), 400, "bad-code");
  await rejects(providers.answer("claudeAgent", { action: "maybe" }), 400, "bad-action");
});

test("a finished task leaves the list after a minute", async (t) => {
  let clock = 1_000_000;
  const { providers, fake, events } = await setup(t, { now: () => clock });
  await providers.signIn("cursor");
  fake.providers!.finishSignIn("cursor");
  await until(() => events.some((event) => event.type === "providers"));
  const phase = () => providers.list().then((list) => list.find((entry) => entry.id === "cursor")!.task?.phase ?? null);
  assert.equal(await phase(), "succeeded");
  clock += 61_000;
  assert.equal(await phase(), null);
});

test("closing the gateway stops the CLIs the app started", async (t) => {
  const { providers, fakeClaude, root } = await setup(t);
  fakeClaude();
  await providers.signIn("claudeAgent");
  const pid = Number(readFileSync(path.join(root, "starts"), "utf8").trim());
  await providers.close();
  assert.equal(alive(pid), false);
  assert.equal(existsSync(path.join(root, "code")), false);
});

test("Codex signs in with a device code when the request isn't from this machine", async (t) => {
  const { providers, script, root } = await setup(t);
  // Records how it was called, prints what `codex login --device-auth` prints, and stays up.
  script(
    "codex",
    `echo "$*" >> "${root}/codex-args"\nprintf 'Open\\n   https://auth.openai.com/codex/device\\n\\n2. Enter this one-time code\\n   NHQ5-UIKOX\\n\\nbye\\n'\nhelper`,
  );
  const args = () => readFileSync(path.join(root, "codex-args"), "utf8").trim().split("\n");
  const remote = await providers.signIn("codex", {}, { remote: true });
  assert.deepEqual(args(), ["login --device-auth"]);
  assert.equal(remote.interaction?.kind, "device-code");
  await providers.cancelSignIn("codex");
  // The browser flow asks for a callback on the server's own localhost:1455, which a phone can't reach: even a
  // request for it is answered with the device code.
  await providers.signIn("codex", { method: "browser" }, { remote: true });
  assert.deepEqual(args().at(-1), "login --device-auth");
  await providers.cancelSignIn("codex");
  // From this machine the browser flow stays the default.
  await providers.signIn("codex", {}, { remote: false }).catch(() => {});
  assert.equal(args().at(-1), "login");
});

test("a code that wasn't accepted brings the prompt back: the sign-in waits again with the same link", async (t) => {
  const { providers, script, root } = await setup(t);
  // The first code is refused (the CLI asks again); the second is taken.
  script(
    "claude",
    `printf 'visit:\\nhttps://claude.ai/oauth/authorize?fake=1\\nPaste code here if prompted > '\nread one\nprintf 'Invalid code. Paste code here if prompted > '\nread two\necho "$one $two" > "${root}/codes"\necho done`,
  );
  const first = await providers.signIn("claudeAgent");
  const link = first.interaction;
  assert.equal((await providers.answer("claudeAgent", { code: "wrong" })).phase, "running");
  const waiting = async () => (await providers.list()).find((entry) => entry.id === "claudeAgent")!.task!;
  let task = await waiting();
  for (let i = 0; i < 100 && task.phase !== "waiting"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    task = await waiting();
  }
  assert.equal(task.phase, "waiting");
  assert.deepEqual(task.interaction, link, "the same link, so the person can open it again");
  assert.match(task.message ?? "", /wasn't accepted/);
  assert.equal(task.message?.includes("https://"), false);
  // The second answer is no longer a 409.
  assert.equal((await providers.answer("claudeAgent", { code: "right" })).phase, "running");
  // `echo ... > codes` creates the file before it writes the line: wait for the line.
  await until(
    () => existsSync(path.join(root, "codes")) && readFileSync(path.join(root, "codes"), "utf8").endsWith("\n"),
  );
  assert.equal(readFileSync(path.join(root, "codes"), "utf8").trim(), "wrong right");
});

test("a running fixture finishes a provider flow over HTTP: the CLI's credentials show up on the next refresh", async (t) => {
  const { providers, fake } = await setup(t);
  const post = (route: string) => fetch(`http://127.0.0.1:${fake.port}/fixture/providers/${route}`, { method: "POST" });
  const state = async () => (await providers.list()).find((entry) => entry.id === "claudeAgent")!;
  assert.equal((await state()).signedIn, false);
  assert.equal((await post("claudeAgent/credentials")).status, 200);
  assert.equal((await state()).signedIn, false, "written, but T3 hasn't looked yet");
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await rpc.connect();
  await rpc.call("server.refreshProviders", { instanceId: "claudeAgent" });
  rpc.close();
  const signedIn = await state();
  assert.equal(signedIn.signedIn, true, "the next refresh finds the credentials");
  assert.equal(signedIn.account?.email, "sample@example.invalid");
  assert.equal((await post("antigravity/step-install")).status, 200);
  assert.notEqual((await post("claudeAgent/nonsense")).status, 200, "an action it doesn't know does nothing");
});

const rawClaude = (patch: object) => ({
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  installed: true,
  enabled: true,
  status: "ready",
  setup: {},
  ...patch,
});

test("the provider carries what T3 says about auth, so a ready provider with unknown auth isn't taken for signed out", () => {
  assert.equal(toProvider(rawClaude({ auth: { status: "authenticated" } })).auth, "authenticated");
  assert.equal(toProvider(rawClaude({ auth: { status: "unauthenticated" } })).auth, "unauthenticated");
  assert.equal(toProvider(rawClaude({ auth: { status: "unknown" } })).auth, "unknown");
  assert.equal(toProvider(rawClaude({})).auth, "unknown", "T3 said nothing");
  assert.equal(toProvider(rawClaude({ auth: { status: "surprise" } })).auth, "unknown");
});
