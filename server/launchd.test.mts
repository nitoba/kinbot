// Loading a launchd agent without racing its own bootout (docs/design/BUN.md, slice 7). `launchctl` is faked: each
// test scripts what `print` and `bootstrap` answer, and the waits are recorded instead of slept.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import path from "node:path";
import { test } from "node:test";
import { loadLaunchAgent, shellQuote, startLaunchdJob } from "./launchd.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end
import { needsPosixService } from "./test-platform.mts";

const domain = "gui/501";
const label = "tools.kinbot.gateway";
const file = "/Users/me/Library/LaunchAgents/tools.kinbot.gateway.plist";

/** A launchctl whose `print` finds the job `loadedFor` more times, and whose `bootstrap` fails with `failures` first. */
function launchctl({ loadedFor = 0, failures = [] as string[] } = {}) {
  const calls: string[] = [];
  const waits: number[] = [];
  let loaded = loadedFor;
  const exec = async (command: string, args: string[]) => {
    calls.push(`${command} ${args.join(" ")}`);
    if (args[0] === "print") {
      if (loaded-- > 0) return "state = running";
      throw new Error(
        `launchctl print ${args[1]} failed (113): Could not find service "${label}" in domain for user gui: 501`,
      );
    }
    if (args[0] === "bootstrap" && failures.length) {
      const failure = failures.shift()!;
      throw new Error(
        `launchctl bootstrap ${args.slice(1).join(" ")} failed (${failure.split(":")[0]}): Bootstrap failed: ${failure}`,
      );
    }
    return "";
  };
  const sleep = async (ms: number) => void waits.push(ms);
  return { calls, waits, deps: { domain, label, file, exec, sleep } };
}

test("bootstrap waits until bootout has really unloaded the old job", async () => {
  const l = launchctl({ loadedFor: 3 });
  await loadLaunchAgent(l.deps);
  assert.deepEqual(l.calls, [
    `launchctl bootout ${domain}/${label}`,
    `launchctl print ${domain}/${label}`,
    `launchctl print ${domain}/${label}`,
    `launchctl print ${domain}/${label}`,
    `launchctl print ${domain}/${label}`,
    `launchctl enable ${domain}/${label}`,
    `launchctl bootstrap ${domain} ${file}`,
  ]);
  assert.deepEqual(l.waits, [250, 250, 250]);
});

test("bootstrap is retried, with a growing wait, on `5: Input/output error` and `37: Operation already in progress`", async () => {
  const l = launchctl({ failures: ["5: Input/output error", "37: Operation already in progress"] });
  await loadLaunchAgent(l.deps);
  assert.equal(l.calls.filter((call) => call.startsWith("launchctl bootstrap")).length, 3);
  assert.deepEqual(l.waits, [500, 1000]);
});

test("a bootstrap error that isn't the race is not retried", async () => {
  const l = launchctl({ failures: ["122: Path had bad ownership/permissions"] });
  await assert.rejects(loadLaunchAgent(l.deps), /bad ownership/);
  assert.equal(l.calls.filter((call) => call.startsWith("launchctl bootstrap")).length, 1);
});

test("when bootstrap never takes, the error says nothing is loaded and gives the exact command that loads it", async () => {
  const l = launchctl({ failures: Array(20).fill("5: Input/output error") });
  await assert.rejects(loadLaunchAgent(l.deps), (error: Error) => {
    assert.match(error.message, /Input\/output error/);
    assert.match(error.message, /Nothing is loaded for tools\.kinbot\.gateway/);
    assert.ok(error.message.includes(`launchctl bootstrap ${domain} '${file}'`), error.message);
    return true;
  });
  const tries = l.calls.filter((call) => call.startsWith("launchctl bootstrap")).length;
  assert.equal(tries, 6, "bounded");
  assert.ok(l.waits.reduce((a, b) => a + b, 0) <= 15_000, "the retries end in seconds, not minutes");
});

test("an old job that never unloads is waited on for a bounded time, and the error says it is still loaded", async () => {
  const l = launchctl({ loadedFor: Infinity, failures: Array(20).fill("5: Input/output error") });
  await assert.rejects(loadLaunchAgent(l.deps), (error: Error) => {
    assert.match(error.message, /launchd still has the earlier tools\.kinbot\.gateway loaded/);
    assert.ok(error.message.includes(`launchctl bootout ${domain}/${label}; launchctl bootstrap ${domain} '${file}'`));
    return true;
  });
  assert.ok(l.waits.reduce((a, b) => a + b, 0) <= 60_000, "bounded even when launchd never lets go");
});

test("a one-shot job is written as its own plist, run once and never kept alive, then loaded the same careful way", async () => {
  const dir = testDir("kb-launchd-");
  const plist = path.join(dir, "runtime-migrate.plist");
  const l = launchctl();
  await startLaunchdJob({
    domain,
    label: "tools.kinbot.gateway.migrate",
    file: plist,
    args: ["/usr/local/bin/node", "/Users/me/.kinbot/runtime/current/server/cli.mjs", "service", "migrate"],
    env: { PATH: "/usr/bin:/bin", KINBOT_HOME: "/Users/me/.kinbot & co" },
    workdir: "/Users/me/.kinbot",
    log: path.join(dir, "logs", "runtime-migrate.log"),
    exec: l.deps.exec,
    sleep: l.deps.sleep,
  });
  const text = readFileSync(plist, "utf8");
  assert.match(text, /<key>Label<\/key><string>tools\.kinbot\.gateway\.migrate<\/string>/);
  assert.match(
    text,
    /<string>\/usr\/local\/bin\/node<\/string>\s*<string>[^<]*cli\.mjs<\/string>\s*<string>service<\/string>\s*<string>migrate<\/string>/,
  );
  assert.match(text, /<key>KINBOT_HOME<\/key><string>\/Users\/me\/\.kinbot &amp; co<\/string>/);
  assert.match(text, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(text, /<key>KeepAlive<\/key><false\/>/);
  assert.deepEqual(l.calls, [
    "launchctl bootout gui/501/tools.kinbot.gateway.migrate",
    "launchctl print gui/501/tools.kinbot.gateway.migrate",
    "launchctl enable gui/501/tools.kinbot.gateway.migrate",
    `launchctl bootstrap gui/501 ${plist}`,
  ]);
});

test(
  "the recovery command quotes a path with an apostrophe so it pastes into a shell as one word",
  needsPosixService,
  async () => {
    const { execFileSync } = await import("node:child_process");
    for (const value of ["/Users/me/Library/LaunchAgents/x.plist", "/Users/O'Brien/My Agents/x.plist", "a''b"]) {
      const echoed = execFileSync("/bin/sh", ["-c", `printf %s ${shellQuote(value)}`], { encoding: "utf8" });
      assert.equal(echoed, value);
    }
  },
);
