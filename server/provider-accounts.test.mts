// The accounts the app adds to T3, against the fake T3 (scenario `accounts`) and a home in a temp folder. No real T3 and no real sign-in.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { createProviderAccounts } from "./provider-accounts.mts";
import { createProviders, ProviderError } from "./providers.mts";
import { T3Client } from "./t3rpc.mts";

const rejects = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof ProviderError && error.code === code);

async function setup(
  t: TestContext,
  {
    here = true,
    cover = async () => null as string | null,
  }: { here?: boolean; cover?: () => Promise<string | null> } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "provider-accounts-"));
  const home = path.join(root, "home");
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", ".credentials.json"), "FIRST");
  const fake = await startFakeT3(root, 0, { scenario: "accounts" });
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  const providers = createProviders({
    rpc: async () => client,
    t3Here: () => here,
    cli: () => {
      throw new Error("no CLI runs here");
    },
  });
  const forgot: string[] = [];
  const accounts = createProviderAccounts({
    rpc: async () => client,
    providers,
    home,
    here: () => here,
    waitMs: 2_000,
    isolation: {
      exclusive: (change) => change(),
      cover,
      forget: async (id) => void forgot.push(id),
    },
  });
  t.after(async () => {
    await providers.close();
    client.close();
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  });
  const of = async (id: string) => (await providers.list()).find((provider) => provider.id === id)!;
  return { home, fake, providers, accounts, forgot, of, fx: fake.providers! };
}

test("a second Claude is an instance of its own, with its own new folder, and the first one isn't touched", async (t) => {
  const s = await setup(t);
  const before = JSON.stringify(await s.of("claudeAgent"));
  assert.equal((await s.of("claudeAgent")).canAddAnother, true);
  const { id } = await s.accounts.add({ driver: "claudeAgent", name: "  Trabalho  São Paulo " });
  assert.equal(id, "claudeAgent_kinbot_trabalho-sao-paulo");
  const dir = path.join(s.home, ".claude-trabalho-sao-paulo");
  assert.deepEqual(s.fx.instances, {
    [id]: { driver: "claudeAgent", displayName: "Trabalho São Paulo", enabled: true, config: { homePath: dir } },
  });
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const made = await s.of(id);
  assert.deepEqual([made.name, made.signedIn, made.signIn, made.canRemove], ["Trabalho São Paulo", false, "t3", true]);
  assert.equal(JSON.stringify(await s.of("claudeAgent")), before);

  // The sign-in is that instance's.
  await s.providers.signIn(id);
  await s.providers.answer(id, { code: "http://localhost/callback" });
  assert.deepEqual(
    s.fx.calls.filter(({ tag }) => tag === "provider.auth.start").map(({ payload }) => payload),
    [{ instanceId: id }],
  );
  assert.equal((await s.of(id)).signedIn, true);
});

test("a folder that is there already, or a name that is taken, is never used again", async (t) => {
  const s = await setup(t);
  mkdirSync(path.join(s.home, ".claude-work"));
  const { id } = await s.accounts.add({ driver: "claudeAgent", name: "Work" });
  assert.equal(s.fx.instances[id].config.homePath, path.join(s.home, ".claude-work-2"));
  await rejects(s.accounts.add({ driver: "claudeAgent", name: "work" }), "name-taken");
  await rejects(s.accounts.add({ driver: "claudeAgent", name: "CLAUDE" }), "name-taken");
  for (const name of ["", "  ", "a\nb\u0000", "x".repeat(41), 5])
    await rejects(s.accounts.add({ driver: "claudeAgent", name }), "bad-name");
  // A name with no letter a folder can have.
  const odd = await s.accounts.add({ driver: "claudeAgent", name: "仕事 ../.." });
  assert.equal(path.dirname(s.fx.instances[odd.id].config.homePath), s.home);
});

test("only Claude, and only where T3 runs on this computer", async (t) => {
  const s = await setup(t);
  await rejects(s.accounts.add({ driver: "codex", name: "Work" }), "cannot-add");
  assert.equal((await s.of("codex")).canAddAnother, false);
  const away = await setup(t, { here: false });
  assert.equal((await away.of("claudeAgent")).canAddAnother, false);
  await rejects(away.accounts.add({ driver: "claudeAgent", name: "Work" }), "elsewhere");
  assert.deepEqual(readdirSync(away.home), [".claude"]);
});

test("while bots are isolated the account starts in its wrapper, and one that can't be covered isn't made", async (t) => {
  const s = await setup(t, { cover: async () => "/wrapped" });
  const { id } = await s.accounts.add({ driver: "claudeAgent", name: "Work" });
  assert.equal(s.fx.instances[id].config.binaryPath, "/wrapped");
  const bad = await setup(t, {
    cover: async () => {
      throw new Error("bwrap cannot start");
    },
  });
  await assert.rejects(bad.accounts.add({ driver: "claudeAgent", name: "Work" }), /bwrap/);
  assert.deepEqual(bad.fx.instances, {});
  assert.deepEqual(bad.forgot, ["claudeAgent_kinbot_work"]);
  assert.deepEqual(readdirSync(bad.home), [".claude"]);
});

test("only an account added here, and signed out, can be taken out", async (t) => {
  const s = await setup(t);
  const { id } = await s.accounts.add({ driver: "claudeAgent", name: "Work" });
  const dir = path.join(s.home, ".claude-work");
  await s.providers.signIn(id);
  await s.providers.answer(id, { code: "http://localhost/callback" });
  await rejects(s.accounts.remove(id), "signed-in");
  writeFileSync(path.join(dir, "kept"), "");
  await s.providers.signOut(id);
  await s.accounts.remove(id);
  assert.ok(!(await s.of(id)));
  assert.ok(existsSync(path.join(dir, "kept")), "a folder that holds something stays");
  for (const other of ["claudeAgent", "codex_work"]) await rejects(s.accounts.remove(other), "not-ours");
  await rejects(s.accounts.remove("claudeAgent_kinbot_nope"), "unknown-provider");

  const again = await s.accounts.add({ driver: "claudeAgent", name: "Empty" });
  await s.providers.signIn(again.id);
  await s.accounts.remove(again.id);
  assert.ok(!existsSync(path.join(s.home, ".claude-empty")));
  await s.accounts.add({ driver: "claudeAgent", name: "Empty" });
  assert.equal((await s.of(again.id)).task, null, "the sign-in that was stopped isn't the new account's");
});

test("signing out is T3's, only of one that is signed in and not signing in", async (t) => {
  const s = await setup(t);
  await rejects(s.providers.signOut("antigravity"), "cannot-sign-out");
  await s.providers.signIn("claudeAgent");
  await rejects(s.providers.signOut("claudeAgent"), "busy");
  await s.providers.cancelSignIn("claudeAgent");
  await s.providers.signOut("claudeAgent");
  assert.deepEqual(
    s.fx.calls.filter(({ tag }) => tag === "provider.auth.logout").map(({ payload }) => payload),
    [{ instanceId: "claudeAgent" }],
  );
  assert.equal((await s.of("claudeAgent")).signedIn, false);
});

test("turning a provider on changes nothing else of it, and refuses what T3 hides", async (t) => {
  const s = await setup(t);
  s.fx.instances.cursor = { driver: "cursor", enabled: false, displayName: "Grok", config: { enabled: false, a: 1 } };
  await s.accounts.turnOn("cursor");
  assert.deepEqual(s.fx.instances.cursor, {
    driver: "cursor",
    enabled: true,
    displayName: "Grok",
    config: { enabled: true, a: 1 },
  });
  assert.equal((await s.of("cursor")).enabled, true);
  const hidden = await setup(t);
  hidden.fx.instances.cursor = { driver: "cursor", environment: [{ name: "KEY", value: "", valueRedacted: true }] };
  await rejects(hidden.accounts.turnOn("cursor"), "cannot-turn-on");
});
