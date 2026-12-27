// `kinbot rollback` on an install whose automatic update is on (the default for a new install). On a real Mac the
// gateway went back to the earlier version and, at its next check about 10 s later, updated itself to the version the
// user had just left. The CLI is run for real on an installed layout, as update-log.test.mts does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createAutoUpdateStore, createAutoUpdater } from "./auto-update.mts";
import { endsWarning, pausesWarning } from "./rollback-limits.mts";
import { appKeysDir } from "./app-keys.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end

const here = path.dirname(fileURLToPath(import.meta.url));
/** What the gateway's update check answers when `version` is out. */
const check = (version: string) => ({
  updateAvailable: true,
  error: null,
  checkedAt: `${version}-check`,
  latest: { version, url: `https://example.test/v${version}` },
});

function installed(home: string, version: string) {
  const dir = path.join(home, "runtime", "versions", version);
  mkdirSync(path.join(dir, "server"), { recursive: true });
  for (const name of readdirSync(here))
    if (/\.m[jt]s$/.test(name) && !name.endsWith(".test.mts"))
      cpSync(path.join(here, name), path.join(dir, "server", name));
  cpSync(path.join(here, "..", "shared"), path.join(dir, "shared"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
  return dir;
}

test("after `kinbot rollback` the automatic update never installs the version the user left, and a newer one still comes", async (t) => {
  if (process.platform === "win32") return t.skip("symlinked versions");
  const home = testDir("kb-rollback-");
  const before = installed(home, "0.3.0");
  const left = installed(home, "0.4.0");
  symlinkSync(before, path.join(home, "runtime", "previous"));
  symlinkSync(left, path.join(home, "runtime", "current"));
  // (#144) An install from before the move, whose state is still in `.botapp`; the CLI copies it to the keys' folder.
  const file = path.join(home, "bots", ".botapp", "auto-update.json");
  await createAutoUpdateStore(file).seedNewInstall();

  // HOME is the temporary folder too, so no background service is installed and none is restarted.
  const result = spawnSync(process.execPath, [path.join(left, "server", "cli.mjs"), "rollback"], {
    env: { PATH: process.env.PATH, HOME: home, KINBOT_HOME: home },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Switched back to 0\.3\.0\./);
  assert.equal(readlinkSync(path.join(home, "runtime", "current")), before);

  // The gateway that starts on 0.1.0 hears from its check that 0.2.0 is out. It reads the keys' folder, or, when 0.1.0
  // is a version from before #144, the copy in `.botapp`: the rollback skipped 0.2.0 in both.
  for (const store of [path.join(appKeysDir(home, home), "auto-update.json"), file]) {
    const installs: string[] = [];
    const gateway = createAutoUpdater({
      store: createAutoUpdateStore(store),
      version: "0.3.0",
      isBusy: async () => [],
      install: async (v) => void installs.push(v),
    });
    assert.equal((await gateway.status()).auto, true, `the rollback leaves the automatic update on (${store})`);
    await gateway.consider(check("0.4.0"));
    assert.deepEqual(installs, [], store);
    await gateway.consider(check("0.5.0"));
    assert.deepEqual(installs, ["0.5.0"], store);
  }
});

test("`kinbot rollback` still finishes when the skip can't be written: it warns, and the version is switched back", (t) => {
  if (process.platform === "win32") return t.skip("symlinked versions");
  const home = testDir("kb-rollback-");
  const before = installed(home, "0.3.0");
  const left = installed(home, "0.4.0");
  symlinkSync(before, path.join(home, "runtime", "previous"));
  symlinkSync(left, path.join(home, "runtime", "current"));
  // A folder (not empty) where auto-update.json goes: the file can't be written over it.
  mkdirSync(path.join(appKeysDir(home, home), "auto-update.json", "in-the-way"), { recursive: true });

  const result = spawnSync(process.execPath, [path.join(left, "server", "cli.mjs"), "rollback"], {
    env: { PATH: process.env.PATH, HOME: home, KINBOT_HOME: home },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Switched back to 0\.3\.0\./);
  assert.match(result.stderr, /Could not mark 0\.4\.0 as skipped/);
  assert.equal(readlinkSync(path.join(home, "runtime", "current")), before);
});

const asking = (ask: boolean) => JSON.stringify({ version: 1, items: { bank: { ask } } });
/** What a rollback says of the limits in use. */
const saysLimits = (levels: string | null, target: "older" | "same", asks: string | null = null, noted = false) => {
  const home = testDir("kb-rollback-");
  const before = installed(home, "0.11.0");
  if (target === "older")
    for (const name of ["tool-gate.mts", "vault-asks.mts"]) rmSync(path.join(before, "server", name));
  const left = installed(home, "0.12.0");
  symlinkSync(before, path.join(home, "runtime", "previous"));
  symlinkSync(left, path.join(home, "runtime", "current"));
  const keys = appKeysDir(home, home);
  mkdirSync(keys, { recursive: true });
  if (levels !== null) writeFileSync(path.join(keys, "tool-access.json"), levels);
  if (asks !== null) writeFileSync(path.join(keys, "vault-ask.json"), asks);
  const data = path.join(home, "bots", ".botapp");
  mkdirSync(data, { recursive: true });
  if (noted) writeFileSync(path.join(data, "tool-access-made"), "");
  const result = spawnSync(process.execPath, [path.join(left, "server", "cli.mjs"), "rollback"], {
    env: { PATH: process.env.PATH, HOME: home, KINBOT_HOME: home },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Switched back to 0\.11\.0\./);
  return result.stdout.includes("ignores them");
};

test("`kinbot rollback` to a version from before the bots' levels says they stop holding, and only then", (t) => {
  if (process.platform === "win32") return t.skip("symlinked versions");
  const set = JSON.stringify({ settings: { notas: { apps: {} } }, later: {} });
  assert.equal(saysLimits(set, "older"), true);
  assert.equal(saysLimits("{ broken", "older"), true, "it is holding every call now");
  assert.equal(saysLimits(set, "same"), false, "a version that knows them");
  assert.equal(saysLimits(JSON.stringify({ settings: {}, later: {} }), "older"), false, "no limit set");
  assert.equal(saysLimits(null, "older"), false);
  assert.equal(saysLimits(null, "older", asking(true)), true, "a login that asks");
  assert.equal(saysLimits(null, "older", asking(false)), false);
  const none = JSON.stringify({ settings: {}, later: {} });
  assert.equal(saysLimits(none, "older", null, true), true, "a bot made since is limited with no level of its own yet");
});

test("`kinbot rollback` says what a version from before the pauses would leave behind", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rollback-pause-"));
  const says = (state: object | string | null, target = path.join(dir, "older")) => {
    rmSync(path.join(dir, "bot-pauses.json"), { force: true });
    if (state !== null)
      writeFileSync(path.join(dir, "bot-pauses.json"), typeof state === "string" ? state : JSON.stringify(state));
    return pausesWarning(target, dir);
  };
  const paused = { bots: { atlas: { phase: "paused", off: [] } }, kept: [{}] };
  assert.match(says(paused), /atlas.*bring the bot back first.*1 message/);
  assert.match(says({ bots: { atlas: { phase: "back", off: [{ id: "r" }] } }, kept: [] }), /atlas/);
  assert.equal(says({ bots: { atlas: { phase: "back", off: [] } }, kept: [] }), "");
  assert.equal(says(null), "");
  assert.equal(says(paused, path.dirname(import.meta.dirname)), "", "a version that knows them");
  rmSync(dir, { recursive: true });
});

test("`kinbot rollback` says that a routine with an end goes on for ever in a version from before ends", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rollback-ends-"));
  const says = (ends: object, target = path.join(dir, "older")) => {
    writeFileSync(path.join(dir, "routine-ends.json"), JSON.stringify({ version: 1, ends }));
    return endsWarning(target, dir);
  };
  assert.match(says({ a: { phase: "on" }, b: { phase: "over" } }), /one routine has an end.*for ever/);
  assert.match(says({ a: { phase: "on" }, b: { phase: "on" } }), /2 routines have an end/);
  assert.equal(says({ b: { phase: "over" } }), "", "an ended one is off in T3 already");
  assert.equal(says({ a: { phase: "on" } }, path.dirname(import.meta.dirname)), "", "a version that knows them");
  rmSync(dir, { recursive: true });
});
