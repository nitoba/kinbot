// When memory search runs at all (issue #112): with the background service, or when told to. A gateway started any other way (a
// test's, a terminal's `kinbot serve`) downloads nothing, starts nothing and offers the bots no tool. No real program is used.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createMemoryWire } from "./memory-wire.mts";
import { notOnWindows } from "./test-platform.mts";

function wireFor(env: NodeJS.ProcessEnv) {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-memory-wire-"));
  const keysDir = path.join(root, "keys");
  mkdirSync(keysDir, { mode: 0o700 });
  const installs: string[] = [];
  const wire = createMemoryWire({
    home: path.join(root, "home"),
    keysDir,
    sharedFile: path.join(root, "shared-memory.md"),
    roster: async () => [],
    botExists: async () => false,
    send: () => {},
    log: () => {},
    env,
    store: { install: async (home) => (installs.push(home), Promise.reject(new Error("no network in a test"))) },
  });
  return { wire, root, installs };
}

test("a gateway that isn't the service, and wasn't told to, starts nothing and offers no tool", async () => {
  const { wire, root, installs } = wireFor({});
  try {
    assert.equal(wire.enabled(), false, "decided before start() runs");
    await wire.start();
    const status = await wire.status();
    assert.equal(status.state, "off");
    assert.match(status.message, /background service/);
    assert.equal(wire.enabled(), false);
    assert.deepEqual(installs, [], "nothing downloaded");
    assert.equal(existsSync(path.join(root, "home")), false, "nothing made");
    assert.equal(wire.store.pid(), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("off by choice wins over the service", async () => {
  const { wire, root, installs } = wireFor({ KINBOT_SERVICE: "1", KINBOT_MEMORY: "off" });
  try {
    await wire.start();
    assert.match((await wire.status()).message, /switched off/);
    assert.equal(wire.enabled(), false);
    assert.deepEqual(installs, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "the service looks for its program, and a failed download leaves the bots on their files",
  notOnWindows("ai-memory has no Windows build"),
  async () => {
    for (const env of [{ KINBOT_SERVICE: "1" }, { KINBOT_MEMORY: "on" }]) {
      const { wire, root, installs } = wireFor(env);
      try {
        assert.equal(wire.enabled(), true, "it will start, so the tools are offered");
        await wire.start();
        assert.equal(installs.length, 1, JSON.stringify(env));
        const status = await wire.status();
        assert.equal(status.state, "not-installed");
        assert.match(status.message, /bots keep reading their memory files/);
        assert.equal(wire.enabled(), false, "and with no program they aren't");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);
