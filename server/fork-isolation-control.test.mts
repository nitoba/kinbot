// fork: the isolation switch against a fake T3: which settings calls it makes, what it keeps for the way back, and
// what it does when T3 or bubblewrap fails. No real T3, no real bwrap, and nothing outside a temp folder.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createIsolation, isolatedInstances, isolatedModel, isolationEnabled } from "./fork-isolation-control.mts";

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
  const root = mkdtempSync(path.join(tmpdir(), "fork-isolation-control-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const threebotHome = path.join(home, ".threebot");
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  const claude = path.join(home, ".local", "bin", "claude");
  writeFileSync(claude, "#!/bin/sh\n");
  chmodSync(claude, 0o755);
  const paths = {
    home,
    threebotHome,
    botsRoot: path.join(threebotHome, "bots"),
    vaultFile: path.join(threebotHome, "vault.enc"),
    vaultKeyFile: path.join(threebotHome, ".vault-key"),
  };
  const wrapper = path.join(threebotHome, "bin", "kinbot-claude");
  const make = (t3: ReturnType<typeof fakeT3>, options: { ok?: boolean; onChange?: () => Promise<void> } = {}) =>
    createIsolation({
      paths,
      rpc: t3.rpc,
      onChange: options.onChange,
      platform: "linux",
      claudeSearchPath: path.join(home, ".local", "bin"),
      checkBwrap: () =>
        options.ok === false
          ? { ok: false, reason: "bwrap cannot start (test)" }
          : { ok: true, bwrap: "/usr/bin/bwrap" },
    });
  return { paths, claude, wrapper, make, stateFile: path.join(threebotHome, "bin", "isolation-state.json") };
}

test("turning it on writes the wrapper and points T3's Claude instance at it with one upsert", async (t) => {
  const { make, wrapper, claude } = setup(t);
  const t3 = fakeT3({ claudeAgent: { driver: "claudeAgent", usageAccess: "allowed" }, codex: { driver: "codex" } });
  const isolation = make(t3);
  const status = await isolation.enable();
  assert.deepEqual(status, { supported: true, enabled: true, active: true, wrappers: [wrapper], error: null });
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
});

test("turning it off puts back the binary path T3 had, or none", async (t) => {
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

test("the bots' Claude settings follow the switch: the gateway's hook runs after each change, with the new state saved", async (t) => {
  const { make, paths } = setup(t);
  const seen: boolean[] = [];
  let fail = false;
  const onChange = async () => {
    seen.push(isolationEnabled(paths.threebotHome));
    if (fail) throw new Error("disk full");
  };
  const isolation = make(fakeT3({ claudeAgent: { driver: "claudeAgent" } }), { onChange });
  assert.equal(isolationEnabled(paths.threebotHome), false, "off before the first change");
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
  assert.equal(isolatedInstances(paths.threebotHome), null);
  assert.equal(isolatedModel(codex, null, fallback), codex, "off: the model is the user's");
  await make(fakeT3({ work: { driver: "claudeAgent" }, codex: { driver: "codex" } })).enable();
  const instances = isolatedInstances(paths.threebotHome);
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
