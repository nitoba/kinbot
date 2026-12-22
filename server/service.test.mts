import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { stableRuntime } from "./runtime.mts"; // stableNode moved here
import {
  launchdPlist,
  restartService,
  serviceRunning,
  serviceSpec,
  startService,
  stopService,
  stopWindowsGateway,
  systemdUnit,
} from "./service.mts";
import { needsPosixService } from "./test-platform.mts";

const spec = serviceSpec({
  runtime: "node",
  bin: "/usr/bin/node",
  cli: "/home/me/.kinbot/runtime/current/server/cli.mjs",
  home: "/home/me/.kinbot",
  pathEnv: "/opt/bin:/usr/bin",
});

test("the launchd agent runs `serve` from the current link and keeps the user's PATH", () => {
  const plist = launchdPlist(spec);
  assert.match(plist, /<string>tools\.kinbot\.gateway<\/string>/);
  assert.match(
    plist,
    /<string>\/usr\/bin\/node<\/string>\s*<string>\/home\/me\/\.kinbot\/runtime\/current\/server\/cli\.mjs<\/string>\s*<string>serve<\/string>/,
  );
  assert.match(
    plist,
    new RegExp(`<key>PATH</key><string>/usr/bin${path.delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/opt/bin`),
  );
  assert.match(plist, /<key>KINBOT_SERVICE<\/key><string>1<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
});

test("values are escaped in the plist and quoted in the systemd unit", () => {
  const odd = serviceSpec({
    runtime: "node",
    bin: "/usr/bin/node",
    cli: "/Users/A & B/cli.mjs",
    home: "/Users/A & B/.kinbot",
    pathEnv: "",
  });
  assert.match(launchdPlist(odd), /A &amp; B/);
  const unit = systemdUnit(odd);
  assert.match(unit, /^ExecStart=\/usr\/bin\/node "\/Users\/A & B\/cli\.mjs" serve$/m);
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
});

test("the service uses the PATH entry for node, not the versioned folder it points into", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-node-"));
  const cellar = path.join(dir, "Cellar", "node", "26.0.0", "bin");
  mkdirSync(cellar, { recursive: true });
  writeFileSync(path.join(cellar, "node"), "#!/bin/sh\n");
  chmodSync(path.join(cellar, "node"), 0o755);
  mkdirSync(path.join(dir, "bin"));
  symlinkSync(path.join(cellar, "node"), path.join(dir, "bin", "node"));
  assert.equal(
    stableRuntime("node", {
      execPath: path.join(cellar, "node"),
      pathEnv: `/nowhere${path.delimiter}${path.join(dir, "bin")}`,
      current: "node",
    }),
    path.join(dir, "bin", "node"),
  );
  assert.equal(
    stableRuntime("node", { execPath: path.join(cellar, "node"), pathEnv: "/nowhere", current: "node" }),
    path.join(cellar, "node"),
  );
});

test("Windows restart stops only the gateway, preserving its updater child", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "tb-stop-"));
  const service = serviceSpec({ runtime: "node", bin: process.execPath, cli: path.join(home, "cli.mjs"), home });
  writeFileSync(path.join(home, "gateway.pid"), "12345");
  const calls: { command: string; args: string[] }[] = [];
  await stopWindowsGateway(service, async (command, args) => {
    calls.push({ command, args });
    return "";
  });
  assert.deepEqual(calls, [{ command: "taskkill", args: ["/PID", "12345", "/F"] }]);
});

type Call = { command: string; args: string[] };
const recorder = (answer: (call: Call) => string = () => "") => {
  const calls: Call[] = [];
  const exec = async (command: string, args: string[]) => {
    const call = { command: path.basename(command), args };
    calls.push(call);
    return answer(call);
  };
  return { calls, exec };
};

test(
  "stop and start: systemd stops and starts the unit, launchd unloads the job and loads it again",
  needsPosixService,
  async () => {
    const linux = recorder();
    await stopService(spec, { platform: "linux", exec: linux.exec });
    await startService(spec, { platform: "linux", exec: linux.exec });
    assert.deepEqual(linux.calls, [
      { command: "systemctl", args: ["--user", "stop", "kinbot.service"] },
      { command: "systemctl", args: ["--user", "start", "kinbot.service"] },
    ]);
    const mac = recorder(({ args }) => {
      if (args[0] === "print") throw new Error("Could not find service");
      return "";
    });
    const home = mkdtempSync(path.join(tmpdir(), "tb-mac-"));
    await stopService(spec, { platform: "darwin", exec: mac.exec });
    assert.deepEqual(mac.calls[0].args.slice(0, 1), ["bootout"]);
    assert.match(mac.calls[0].args[1], /^gui\/\d+\/tools\.kinbot\.gateway$/);
    mac.calls.length = 0;
    await startService(spec, { platform: "darwin", exec: mac.exec, osHome: home });
    assert.ok(
      mac.calls.some(
        ({ args }) =>
          args[0] === "bootstrap" &&
          args[2] === path.join(home, "Library", "LaunchAgents", "tools.kinbot.gateway.plist"),
      ),
      JSON.stringify(mac.calls),
    );
  },
);

test("stop on Windows kills the gateway it started", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "tb-stop-"));
  const service = serviceSpec({ runtime: "node", bin: process.execPath, cli: path.join(home, "cli.mjs"), home });
  writeFileSync(path.join(home, "gateway.pid"), "12345");
  const win = recorder();
  await stopService(service, { platform: "win32", exec: win.exec });
  assert.deepEqual(win.calls, [{ command: "taskkill", args: ["/PID", "12345", "/F"] }]);
});

test("running means the gateway process runs now: an active unit, a launchd job in state running, a live pid", async () => {
  const fails = (message: string) => () => {
    throw new Error(message);
  };
  assert.equal(await serviceRunning(spec, { platform: "linux", exec: recorder(() => "active\n").exec }), true);
  assert.equal(
    await serviceRunning(spec, { platform: "linux", exec: recorder(fails("activating")).exec }),
    false,
    "restart-looping or stopped",
  );
  assert.equal(
    await serviceRunning(spec, {
      platform: "darwin",
      exec: recorder(() => "gui/501/tools.kinbot.gateway = {\n\tstate = running\n\tpid = 412\n}").exec,
    }),
    true,
  );
  assert.equal(
    await serviceRunning(spec, {
      platform: "darwin",
      exec: recorder(() => "gui/501/tools.kinbot.gateway = {\n\tstate = not running\n}").exec,
    }),
    false,
  );
  assert.equal(
    await serviceRunning(spec, { platform: "darwin", exec: recorder(fails("Could not find service")).exec }),
    false,
    "booted out",
  );
  const home = mkdtempSync(path.join(tmpdir(), "tb-pid-"));
  const service = serviceSpec({ runtime: "node", bin: process.execPath, cli: path.join(home, "cli.mjs"), home });
  assert.equal(await serviceRunning(service, { platform: "win32" }), false, "no pid file");
  writeFileSync(path.join(home, "gateway.pid"), String(process.pid));
  assert.equal(await serviceRunning(service, { platform: "win32" }), true);
});

test("restart on macOS after `service stop` loads the job again and then kickstarts it; a loaded job is only kickstarted", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "tb-mac-"));
  const plist = path.join(home, "Library", "LaunchAgents", "tools.kinbot.gateway.plist");
  let loaded = false;
  const mac = recorder(({ args }) => {
    if (args[0] === "print" && !loaded) throw new Error("Could not find service");
    if (args[0] === "bootstrap") loaded = true;
    return "";
  });
  await restartService(spec, { platform: "darwin", exec: mac.exec, osHome: home });
  const verbs = mac.calls.map(({ args }) => args[0]);
  assert.ok(
    verbs.indexOf("bootstrap") >= 0 && verbs.indexOf("bootstrap") < verbs.indexOf("kickstart"),
    verbs.join(" "),
  );
  assert.deepEqual(mac.calls.find(({ args }) => args[0] === "bootstrap")?.args.slice(2), [plist]);
  assert.deepEqual(mac.calls.at(-1)?.args.slice(0, 2), ["kickstart", "-k"]);
  mac.calls.length = 0;
  await restartService(spec, { platform: "darwin", exec: mac.exec, osHome: home });
  assert.deepEqual(
    mac.calls.map(({ args }) => args[0]),
    ["print", "kickstart"],
  );
});
