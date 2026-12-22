// The isolation switch against a fake T3: which settings calls it makes, what it keeps for the way back, and
// what it does when T3 or bubblewrap fails. No real T3, no real bwrap, and nothing outside a temp folder.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { withFix } from "./link-fix.mts";
import {
  createIsolation,
  createIsolationRoutes,
  isolatedInstances,
  isolatedModel,
  isolationEnabled,
  NEEDS_PASSWORD,
  requestAuthed,
  type AuthFacts,
} from "./isolation-control.mts";
import { needsSandboxHost } from "./test-platform.mts";

type Call = { tag: string; payload: any };

/** T3's settings as the RPC shows them: `server.getSettings` reads the map, `server.updateSettings` upserts into it. */
function fakeT3(providerInstances: Record<string, any>, { failUpdateAt }: { failUpdateAt?: number } = {}) {
  const calls: Call[] = [];
  let updates = 0;
  const rpc = async () => ({
    call: async (tag: string, payload: any) => {
      calls.push({ tag, payload });
      if (tag === "server.getSettings") return { providerInstances: structuredClone(providerInstances) };
      if (tag === "server.updateSettings") {
        if (++updates === failUpdateAt) throw new Error("T3 said no");
        const { operation, instanceId, instance } = payload.providerInstanceMutation;
        assert.equal(operation, "upsert");
        providerInstances[instanceId] = structuredClone(instance);
        return { providerInstances };
      }
      throw new Error(`unexpected ${tag}`);
    },
  });
  return { rpc, calls, providerInstances, updates: () => calls.filter((call) => call.tag === "server.updateSettings") };
}

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "isolation-control-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  const claude = path.join(home, ".local", "bin", "claude");
  writeFileSync(claude, "#!/bin/sh\n");
  chmodSync(claude, 0o755);
  const paths = {
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
  };
  const wrapper = path.join(kinbotHome, "bin", "kinbot-claude");
  const make = (
    t3: ReturnType<typeof fakeT3>,
    options: { ok?: boolean; onChange?: () => Promise<void>; beforeOn?: () => Promise<void>; check?: () => void } = {},
  ) =>
    createIsolation({
      paths,
      rpc: t3.rpc,
      onChange: options.onChange,
      check: options.check,
      beforeOn: options.beforeOn,
      platform: "linux",
      claudeSearchPath: path.join(home, ".local", "bin"),
      checkBwrap: () =>
        options.ok === false
          ? { ok: false, reason: "bwrap cannot start (test)" }
          : { ok: true, bwrap: "/usr/bin/bwrap" },
    });
  return { paths, claude, wrapper, make, stateFile: path.join(kinbotHome, "bin", "isolation-state.json") };
}

test(
  "turning it on writes the wrapper and points T3's Claude instance at it with one upsert",
  needsSandboxHost,
  async (t) => {
    const { make, wrapper, claude } = setup(t);
    const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent", usageAccess: "allowed" }, codex: { driver: "codex" } });
    const isolation = make(t3);
    const status = await isolation.enable();
    assert.deepEqual(status, {
      supported: true,
      enabled: true,
      active: true,
      wrappers: [wrapper],
      error: null,
      fix: null,
    });
    assert.equal(t3.updates().length, 1);
    assert.deepEqual(t3.updates()[0].payload, {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: "claudeAgent",
        instance: { driver: "claudeAgent", usageAccess: "allowed", config: { binaryPath: wrapper } },
      },
    });
    assert.deepEqual(t3.providerInstances.codex, { driver: "codex" }, "Codex is left alone");
    const script = readFileSync(wrapper, "utf8");
    assert.match(script, new RegExp(`CLAUDE='${claude.replaceAll("/", "\\/")}'`));
    assert.equal(statSync(wrapper).mode & 0o777, 0o755);
  },
);

test("turning it off puts back the binary path T3 had, or none", needsSandboxHost, async (t) => {
  const first = setup(t);
  const elsewhere = path.join(first.paths.home, "claude-elsewhere");
  writeFileSync(elsewhere, "#!/bin/sh\n");
  chmodSync(elsewhere, 0o755);
  const withBinary = fakeT3({ claudeAgent: { driver: "claudeAgent", config: { binaryPath: elsewhere, other: 1 } } });
  const isolation = first.make(withBinary);
  await isolation.enable();
  assert.equal(withBinary.providerInstances.claudeAgent.config.binaryPath, first.wrapper);
  assert.match(
    readFileSync(first.wrapper, "utf8"),
    new RegExp(`CLAUDE='${elsewhere.replaceAll("/", "\\/")}'`),
    "it wraps the binary T3 had",
  );
  const off = await isolation.disable();
  assert.equal(off.enabled, false);
  assert.deepEqual(withBinary.providerInstances.claudeAgent.config, { binaryPath: elsewhere, other: 1 });

  const second = setup(t);
  const plain = fakeT3({ claudeAgent: { driver: "claudeAgent", usageAccess: "allowed" } });
  const again = second.make(plain);
  await again.enable();
  await again.disable();
  assert.deepEqual(
    plain.providerInstances.claudeAgent,
    { driver: "claudeAgent", usageAccess: "allowed" },
    "no config key is left behind",
  );
});

test("turning it on twice keeps the first binary path, and an instance the user changed meanwhile stays theirs", async (t) => {
  const { make, wrapper } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const isolation = make(t3);
  await isolation.enable();
  await isolation.enable();
  assert.equal(t3.providerInstances.claudeAgent.config.binaryPath, wrapper);
  t3.providerInstances.claudeAgent.config.binaryPath = "/the/users/own/claude";
  await isolation.disable();
  assert.equal(t3.providerInstances.claudeAgent.config.binaryPath, "/the/users/own/claude");
});

test("every claudeAgent instance gets a wrapper, and a T3 with none gets the default one", async (t) => {
  const { make, wrapper } = setup(t);
  const t3 = fakeT3({
    work: { driver: "claudeAgent", displayName: "Work" },
    claudeAgent: { driver: "claudeAgent" },
    other: { driver: "codex" },
  });
  await make(t3).enable();
  assert.equal(t3.providerInstances.work.config.binaryPath, `${wrapper}-work`);
  assert.equal(t3.providerInstances.work.displayName, "Work");
  assert.equal(t3.providerInstances.claudeAgent.config.binaryPath, wrapper);
  const bare = fakeT3({});
  await setup(t).make(bare).enable();
  assert.equal(bare.updates()[0].payload.providerInstanceMutation.instanceId, "claudeAgent");
  assert.equal(bare.updates()[0].payload.providerInstanceMutation.instance.driver, "claudeAgent");
});

test("without bubblewrap nothing is installed and T3 is not asked to change", async (t) => {
  const { make, wrapper, stateFile } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const status = await make(t3, { ok: false }).enable();
  assert.equal(status.enabled, false);
  assert.equal(status.supported, false);
  assert.equal(status.error, "bwrap cannot start (test)");
  assert.equal(status.reason, "bwrap cannot start (test)");
  assert.equal(t3.updates().length, 0);
  assert.ok(!existsSync(wrapper));
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).enabled, false);
});

test("a link a bot could swap on the way to what the gateway trusts refuses the switch before T3 is touched", async (t) => {
  const { make, wrapper, stateFile } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const status = await make(t3, {
    check: () => {
      throw withFix("/h/.config is a link (or not a folder) on the way to the keys' folder", "rm '/h/.config' && …");
    },
  }).enable();
  assert.equal(status.enabled, false);
  assert.match(status.error ?? "", /\.config is a link/);
  assert.equal(status.fix, "rm '/h/.config' && …", "(#161) the change that fixes it comes with the error");
  assert.equal((await make(t3).status()).fix, "rm '/h/.config' && …", "and stays while the error does");
  assert.equal(t3.updates().length, 0);
  assert.ok(!existsSync(wrapper));
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).enabled, false);
});

test("a T3 that refuses leaves it off, with the error shown, and undoes the instances it had already changed", async (t) => {
  const { make } = setup(t);
  const t3 = fakeT3(
    { a: { driver: "claudeAgent" }, b: { driver: "claudeAgent", config: { binaryPath: "/x" } } },
    { failUpdateAt: 2 },
  );
  const status = await make(t3).enable();
  assert.equal(status.enabled, false);
  assert.match(status.error ?? "", /T3 said no/);
  assert.equal(t3.providerInstances.a.config, undefined, "the instance changed first was put back");
  assert.equal(t3.providerInstances.b.config.binaryPath, "/x");
});

test("a T3 that hides an instance's secret environment values is not rewritten", async (t) => {
  const { make } = setup(t);
  const t3 = fakeT3({
    claudeAgent: {
      driver: "claudeAgent",
      environment: [{ name: "KEY", value: "", sensitive: true, valueRedacted: true }],
    },
  });
  const status = await make(t3).enable();
  assert.equal(status.enabled, false);
  assert.match(status.error ?? "", /secret environment values/);
  assert.equal(t3.updates().length, 0);
});

test("turning it on writes what Claude reads in a conversation with people beside the wrapper", async (t) => {
  const { make, wrapper } = setup(t);
  await make(fakeT3({ claudeAgent: { driver: "claudeAgent" } })).enable();
  const settings = JSON.parse(readFileSync(path.join(path.dirname(wrapper), "kinbot-people-settings.json"), "utf8"));
  assert.match(JSON.stringify(settings.hooks.PreToolUse), /memory_remember/);
});

test("when T3 does not answer, enabling fails with its error and the status says the state is unknown", async (t) => {
  const { paths, make } = setup(t);
  const on = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  await make(on).enable();
  const down = createIsolation({
    paths,
    rpc: async () => {
      throw new Error("T3 is down");
    },
    platform: "linux",
    checkBwrap: () => ({ ok: true, bwrap: "/usr/bin/bwrap" }),
  });
  assert.equal((await down.status()).active, null);
  assert.match((await down.disable()).error ?? "", /T3 is down/);
  assert.equal((await down.status()).enabled, true, "a failed off leaves it on");
});

test("refresh rewrites the wrapper for the Claude that is there now, only while it is on", async (t) => {
  const { make, wrapper } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const isolation = make(t3);
  isolation.refresh();
  assert.ok(!existsSync(wrapper), "off: nothing is written");
  await isolation.enable();
  writeFileSync(wrapper, "tampered");
  isolation.refresh();
  assert.match(readFileSync(wrapper, "utf8"), /^#!\/bin\/sh/);
});

test("the folders T3 gives its Claude accounts are hidden from a bot, also one it gives later", async (t) => {
  const { make, wrapper, paths } = setup(t);
  for (const name of ["one", "two"]) {
    mkdirSync(path.join(paths.home, name));
    writeFileSync(path.join(paths.home, name, ".credentials.json"), "x");
  }
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent", config: { homePath: "~/one" } } });
  const isolation = make(t3);
  await isolation.learnFolders();
  assert.ok(!existsSync(wrapper), "it is off");
  await isolation.enable();
  const named = (name: string) => readFileSync(wrapper, "utf8").includes(`'${path.join(paths.home, name)}'`);
  assert.deepEqual([named("one"), named("two")], [true, false]);
  t3.providerInstances.other = {
    driver: "claudeAgent",
    environment: [{ name: "CLAUDE_CONFIG_DIR", value: path.join(paths.home, "two") }],
  };
  await isolation.learnFolders();
  assert.deepEqual([named("one"), named("two")], [true, true]);
  assert.equal(isolation.refresh(), undefined);
  assert.deepEqual([named("one"), named("two")], [true, true]);
});

test("a Claude account added while it is on starts in a wrapper of its own, and is forgotten when it goes", async (t) => {
  const { make, paths, stateFile } = setup(t);
  const folder = path.join(paths.home, ".claude-work");
  mkdirSync(path.join(folder, "projects"), { recursive: true });
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const isolation = make(t3);
  assert.equal(await isolation.cover("claudeAgent_kinbot-work", folder), null, "off: nothing to start in");
  assert.ok(!existsSync(stateFile));
  await isolation.enable();
  const { since } = JSON.parse(readFileSync(stateFile, "utf8"));
  const wrapper = await isolation.cover("claudeAgent_kinbot-work", folder);
  assert.equal(wrapper, path.join(paths.kinbotHome, "bin", "kinbot-claude-claudeAgent_kinbot-work"));
  assert.ok(
    readFileSync(wrapper, "utf8").includes(`'${folder}'`),
    "its folder is an account's, hidden from the others' bots",
  );
  assert.deepEqual(isolatedInstances(paths.kinbotHome), ["claudeAgent", "claudeAgent_kinbot-work"]);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).since, since);
  t3.providerInstances["claudeAgent_kinbot-work"] = {
    driver: "claudeAgent",
    config: { homePath: folder, binaryPath: wrapper },
  };
  assert.equal((await isolation.status()).active, true);
  delete t3.providerInstances["claudeAgent_kinbot-work"];
  await isolation.forget("claudeAgent_kinbot-work");
  assert.deepEqual(isolatedInstances(paths.kinbotHome), ["claudeAgent"]);
  t3.providerInstances["claudeAgent_kinbot-work"] = { driver: "claudeAgent", config: { homePath: folder } };
  const again = await isolation.cover("claudeAgent_kinbot-work", folder);
  t3.providerInstances["claudeAgent_kinbot-work"].config.binaryPath = again;
  await isolation.disable();
  assert.deepEqual(
    t3.providerInstances["claudeAgent_kinbot-work"].config,
    { homePath: folder },
    "off: its Claude is the usual one",
  );
});

test("the bots' Claude settings follow the switch: the gateway's hook runs after each change, with the new state saved", async (t) => {
  const { make, paths } = setup(t);
  const seen: boolean[] = [];
  let fail = false;
  const onChange = async () => {
    seen.push(isolationEnabled(paths.kinbotHome));
    if (fail) throw new Error("disk full");
  };
  const isolation = make(fakeT3({ claudeAgent: { driver: "claudeAgent" } }), { onChange });
  assert.equal(isolationEnabled(paths.kinbotHome), false, "off before the first change");
  await isolation.enable();
  await isolation.disable();
  await isolation.disable();
  assert.deepEqual(seen, [true, false, false], "turning off when off still brings stray settings in line");
  fail = true;
  const status = await isolation.enable();
  assert.equal(status.enabled, true);
  assert.equal(status.error, "The bots' Claude settings didn't follow: disk full");
  const failed = await make(fakeT3({}), { ok: false, onChange }).enable();
  assert.equal(failed.error, "bwrap cannot start (test)");
  assert.equal(seen.length, 4, "a change that didn't happen doesn't run it");
});

test("while it is on, every Bot the gateway starts runs on a Claude instance that launches the wrapper", async (t) => {
  const { make, paths } = setup(t);
  const fallback = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
  const codex = { instanceId: "codex", model: "gpt-5" };
  assert.equal(isolatedInstances(paths.kinbotHome), null);
  assert.equal(isolatedModel(codex, null, fallback), codex, "off: the model is the user's");
  await make(fakeT3({ work: { driver: "claudeAgent" }, codex: { driver: "codex" } })).enable();
  const instances = isolatedInstances(paths.kinbotHome);
  assert.deepEqual(instances, ["work"]);
  // A helper Bot's bot.json, or the project's default, asking for Codex.
  assert.deepEqual(isolatedModel(codex, instances, fallback), { instanceId: "work", model: "claude-opus-5-5" });
  assert.deepEqual(isolatedModel(undefined, instances, fallback), { instanceId: "work", model: "claude-opus-5-5" });
  const ours = { instanceId: "work", model: "claude-sonnet-5-5" };
  assert.equal(isolatedModel(ours, instances, fallback), ours);
});

/** The Claude a wrapper runs. */
const runs = (file: string) => /^CLAUDE='(.*)'$/m.exec(readFileSync(file, "utf8"))?.[1];

test("each instance's wrapper runs that instance's own Claude", async (t) => {
  const { make, paths, claude, wrapper } = setup(t);
  const other = path.join(paths.home, "claude-beta");
  writeFileSync(other, "#!/bin/sh\n");
  chmodSync(other, 0o755);
  const t3 = fakeT3({
    claudeAgent: { driver: "claudeAgent" },
    beta: { driver: "claudeAgent", config: { binaryPath: other } },
  });
  const isolation = make(t3);
  await isolation.enable();
  assert.equal(runs(t3.providerInstances.claudeAgent.config.binaryPath), claude);
  assert.equal(runs(t3.providerInstances.beta.config.binaryPath), other, "not the first instance's Claude");
  // Turned on again, an instance already on its wrapper keeps its own Claude and isn't wrapped twice.
  await isolation.enable();
  assert.equal(runs(`${wrapper}-beta`), other);
  await isolation.disable();
  assert.deepEqual(t3.providerInstances.beta.config, { binaryPath: other });
});

test("on and off asked at once run one after the other, in the order asked", async (t) => {
  const { make } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent" } });
  const slow = async () => {
    const client = await t3.rpc();
    return {
      call: async (tag: string, payload: any) => (
        await new Promise((r) => setTimeout(r, 5)),
        client.call(tag, payload)
      ),
    };
  };
  const isolation = make({ ...t3, rpc: slow });
  const [on, off] = await Promise.all([isolation.enable(), isolation.disable()]);
  assert.equal(on.enabled, true);
  assert.equal(off.enabled, false);
  assert.equal(t3.providerInstances.claudeAgent.config, undefined, "off came last, so T3 runs the real Claude");
});

// ---- while bots are isolated, Kinbot's API needs a session everywhere -------------------------------------------

const facts = (extra: Partial<AuthFacts> = {}): AuthFacts => ({
  isolated: false,
  tailnet: false,
  tailnetUser: () => false,
  hasAccess: false,
  accessToken: async () => false,
  passwordSet: async () => false,
  session: () => false,
  ...extra,
});

test("with isolation off, who gets in is what it was: the open setup with no password, the Tailscale header alone", async () => {
  assert.equal(await requestAuthed(facts()), true, "no password, no Access: open on this computer");
  assert.equal(await requestAuthed(facts({ passwordSet: async () => true })), false);
  assert.equal(await requestAuthed(facts({ passwordSet: async () => true, session: () => true })), true);
  assert.equal(await requestAuthed(facts({ tailnet: true, tailnetUser: () => true })), true, "the header was enough");
  assert.equal(
    await requestAuthed(facts({ tailnet: true, session: () => true })),
    false,
    "and nothing else counts there",
  );
  assert.equal(await requestAuthed(facts({ hasAccess: true })), false, "Access configured, no token: closed");
  assert.equal(await requestAuthed(facts({ hasAccess: true, accessToken: async () => true })), true);
});

test("with isolation on, a request from this computer needs a session: the open setup is closed", async () => {
  const on = { isolated: true };
  assert.equal(await requestAuthed(facts(on)), false, "no password: nobody, not even a bot's process on the loopback");
  assert.equal(
    await requestAuthed(facts({ ...on, session: () => true })),
    false,
    "a session from the open setup is no key",
  );
  assert.equal(await requestAuthed(facts({ ...on, passwordSet: async () => true })), false);
  assert.equal(await requestAuthed(facts({ ...on, passwordSet: async () => true, session: () => true })), true);
  assert.equal(await requestAuthed(facts({ ...on, hasAccess: true, accessToken: async () => true })), true);
});

test("with isolation on, the Tailscale header alone opens nothing: any process here can send it", async () => {
  const tailnet = { isolated: true, tailnet: true, tailnetUser: () => true, passwordSet: async () => true };
  assert.equal(await requestAuthed(facts(tailnet)), false);
  assert.equal(await requestAuthed(facts({ ...tailnet, session: () => true })), true);
  assert.equal(await requestAuthed(facts({ ...tailnet, tailnetUser: () => false, session: () => true })), false);
  assert.equal(
    await requestAuthed(facts({ ...tailnet, passwordSet: async () => false, session: () => true })),
    false,
    "without a password a session proves nothing",
  );
});

/** The route with a fake gateway around it: what it answered, and how often the session was renewed. */
function routeSetup(
  t: TestContext,
  {
    password,
    onChange,
    failBeforeOn = false,
    ok,
    unseenKeys,
  }: {
    unseenKeys?: (seen: unknown) => boolean;
    password: boolean;
    onChange?: () => Promise<void>;
    failBeforeOn?: boolean;
    ok?: boolean;
  },
) {
  const { make, paths, stateFile } = setup(t);
  let renewed = 0;
  // The gateway rotates the session secret here; the saved state must not say on yet.
  const beforeOn = async () => {
    assert.equal(isolationEnabled(paths.kinbotHome), false, "the secret changes before the state says on");
    renewed++;
    if (failBeforeOn) throw new Error("the disk is full");
  };
  const isolation = make(fakeT3({ claudeAgent: { driver: "claudeAgent" } }), { beforeOn, onChange, ok });
  const passwordState = { set: password };
  const routes = createIsolationRoutes({
    isolation,
    send: (res, status, body, headers = {}) => Object.assign(res, { status, body, headers }),
    readBody: async (req) => (req as unknown as { body: unknown }).body,
    requireJson: () => {},
    checkOrigin: () => true,
    passwordSet: async () => passwordState.set,
    unseenKeys,
    freshSession: async () => ({ "set-cookie": "bot_session=new" }),
  });
  const call = async (method: string, body?: unknown) => {
    const res = {} as { status: number; body: any; headers: Record<string, string> };
    const req = { method, headers: {}, body };
    assert.equal(await routes.handle(req as never, res as never, new URL("http://x/api/isolation")), true);
    return res;
  };
  return { call, isolation, passwordState, renewed: () => renewed, kinbotHome: paths.kinbotHome, stateFile };
}

// (#84) On the real Mac the switch asked for a password first, then said it isn't available there.
test("where isolation can't run, turning it on says so at once: no password is asked for and nothing is saved", async (t) => {
  const { call, renewed, stateFile } = routeSetup(t, { password: false, ok: false });
  const got = await call("PUT", { enabled: true });
  assert.notEqual(got.body.code, "needs-password");
  assert.equal(got.body.supported, false);
  assert.equal(got.body.error, "bwrap cannot start (test)");
  assert.equal(got.body.enabled, false);
  assert.equal(existsSync(stateFile), false);
  assert.equal(renewed(), 0, "nobody was signed out");
});

test("with access keys already here, turning isolation on waits for the owner to have seen them", async (t) => {
  const { call } = routeSetup(t, {
    password: true,
    unseenKeys: (seen) => !(seen as string[] | undefined)?.includes("a"),
  });
  const refused = await call("PUT", { enabled: true });
  assert.deepEqual([refused.status, refused.body.code], [409, "keys-found"]);
  assert.equal((await call("PUT", { enabled: true, keys: ["a"] })).body.enabled, true);
  assert.notEqual((await call("PUT", { enabled: true })).body.code, "keys-found", "already on: nothing new to ask");
  assert.equal((await call("PUT", { enabled: false })).body.enabled, false);
});

test("turning isolation on without a password is refused with a sentence that says where to set one", async (t) => {
  const { call, isolation, renewed } = routeSetup(t, { password: false });
  const got = await call("GET");
  assert.equal(got.body.passwordSet, false);
  const refused = await call("PUT", { enabled: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "needs-password");
  assert.equal(refused.body.error, NEEDS_PASSWORD);
  assert.match(refused.body.error, /Settings → Remote access → Password/);
  assert.equal(refused.body.enabled, false);
  assert.equal((await isolation.status()).enabled, false, "nothing was changed");
  assert.equal(renewed(), 0);
  assert.equal((await call("PUT", { enabled: false })).status, 200, "turning it off never needs one");
});

test("turning isolation on with a password signs everyone out and hands this browser a new session", async (t) => {
  const { call, renewed } = routeSetup(t, { password: true });
  const on = await call("PUT", { enabled: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.enabled, true);
  assert.equal(on.body.passwordSet, true);
  assert.equal(on.headers["set-cookie"], "bot_session=new");
  assert.equal(renewed(), 1, "a session made with a secret a bot could read while it was off stops working");
  const off = await call("PUT", { enabled: false });
  assert.equal(off.headers["set-cookie"], undefined, "turning it off keeps everyone signed in");
  assert.equal(renewed(), 1);
});

test("a password removed while isolation is being turned on wins: the switch stays off", async (t) => {
  const { call, isolation, passwordState, renewed, kinbotHome } = routeSetup(t, { password: true });
  // The gateway's password change runs in the switch's queue; this one is queued first and takes the password away.
  const removal = isolation.exclusive(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (!isolationEnabled(kinbotHome)) passwordState.set = false;
    return !passwordState.set;
  });
  const [removed, on] = await Promise.all([removal, call("PUT", { enabled: true })]);
  assert.equal(removed, true);
  assert.equal(on.status, 409);
  assert.equal(on.body.code, "needs-password");
  assert.equal(isolationEnabled(kinbotHome), false);
  assert.equal(renewed(), 0);
});

test("a password removal queued after turning on sees the switch on and keeps the password", async (t) => {
  const { isolation, passwordState, kinbotHome } = routeSetup(t, { password: true });
  const on = isolation.enableIf(async () => passwordState.set);
  const removal = isolation.exclusive(async () => {
    if (!isolationEnabled(kinbotHome)) passwordState.set = false;
    return !passwordState.set;
  });
  assert.equal((await on)?.enabled, true);
  assert.equal(await removal, false);
  assert.equal(passwordState.set, true);
});

test("turning on that fails after the sign-out still hands this browser a new session", async (t) => {
  // The switch went on and the secret changed, then the bots' settings failed: on, with the error shown.
  const late = routeSetup(t, {
    password: true,
    onChange: async () => {
      throw new Error("a bot's folder is gone");
    },
  });
  const on = await late.call("PUT", { enabled: true });
  assert.equal(on.status, 502);
  assert.equal(on.body.enabled, true);
  assert.match(on.body.error, /a bot's folder is gone/);
  assert.equal(on.headers["set-cookie"], "bot_session=new", "the browser that turned it on stays signed in");
  // The secret's own step failed: the switch stays off, and the browser still gets a session for whatever changed.
  const early = routeSetup(t, { password: true, failBeforeOn: true });
  const failed = await early.call("PUT", { enabled: true });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.enabled, false);
  assert.equal(failed.headers["set-cookie"], "bot_session=new");
});

test("a T3 that never answers fails the change in time, and the queue behind it moves on", async (t) => {
  const { paths, stateFile } = setup(t);
  const calls: string[] = [];
  const isolation = createIsolation({
    paths,
    rpc: async () => ({
      call: (tag: string) => {
        calls.push(tag);
        if (tag === "server.getSettings")
          return Promise.resolve({ providerInstances: { claudeAgent: { driver: "claudeAgent" } } });
        return new Promise(() => {}); // the upsert hangs
      },
    }),
    platform: "linux",
    claudeSearchPath: path.join(paths.home, ".local", "bin"),
    checkBwrap: () => ({ ok: true, bwrap: "/usr/bin/bwrap" }),
    callTimeoutMs: 50,
  });
  const on = isolation.enable();
  // The gateway's password change waits in the same queue.
  const passwordChange = isolation.exclusive(async () => "changed");
  const result = await on;
  assert.match(result.error ?? "", /didn't answer in time/);
  assert.equal(result.enabled, false);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).enabled, false);
  assert.equal(await passwordChange, "changed");
  assert.ok(calls.includes("server.updateSettings"));
});

test("a T3 connection that never opens fails the change in time too", async (t) => {
  const { paths } = setup(t);
  const isolation = createIsolation({
    paths,
    rpc: () => new Promise(() => {}),
    platform: "linux",
    claudeSearchPath: path.join(paths.home, ".local", "bin"),
    checkBwrap: () => ({ ok: true, bwrap: "/usr/bin/bwrap" }),
    callTimeoutMs: 50,
  });
  assert.match((await isolation.enable()).error ?? "", /didn't answer in time/);
  assert.equal(await isolation.exclusive(async () => "next"), "next");
});

test("#67: the switch remembers when it went on, keeps that while it stays on, and forgets it when it goes off", async (t) => {
  const { make } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent", usageAccess: "allowed" } });
  const isolation = make(t3);
  assert.equal(isolation.since(), null, "off: no count");
  await isolation.enable();
  const first = isolation.since();
  assert.ok(first && Number.isFinite(Date.parse(first)) && Date.now() - Date.parse(first) < 5_000);
  await new Promise((resolve) => setTimeout(resolve, 15));
  await isolation.enable();
  assert.equal(isolation.since(), first, "turning it on again keeps the first time");
  await isolation.disable();
  assert.equal(isolation.since(), null);
  await isolation.enable();
  assert.notEqual(isolation.since(), first, "a new run starts a new count");
});
