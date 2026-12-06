import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { currentRuntime, requestedRuntime, runtimeArgs, stableRuntime } from "./fork-runtime.mts";
import { launchdPlist, serviceSpec, systemdUnit, windowsRunnerScript } from "./service.mts";

const symlinks = { skip: process.platform === "win32" && "symlinks need a privilege on Windows" };

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-runtime-"));
  const binary = (...parts: string[]) => {
    const file = path.join(dir, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o755);
    return file;
  };
  const link = (target: string, ...parts: string[]) => {
    const file = path.join(dir, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    symlinkSync(target, file);
    return file;
  };
  return { dir, binary, link, join: (...dirs: string[]) => dirs.join(path.delimiter) };
}

test("a runtime is named by --runtime, then KINBOT_RUNTIME, and nothing asks for Node by default", () => {
  assert.equal(requestedRuntime(undefined, {}), undefined);
  assert.equal(requestedRuntime(undefined, { KINBOT_RUNTIME: "" }), undefined);
  assert.equal(requestedRuntime(undefined, { KINBOT_RUNTIME: "bun" }), "bun");
  assert.equal(requestedRuntime("node", { KINBOT_RUNTIME: "bun" }), "node");
  assert.equal(requestedRuntime(" Bun ", {}), "bun");
});

test("an unknown runtime is refused, naming the value and where it came from", () => {
  assert.throws(() => requestedRuntime("deno", {}), /Unknown runtime "deno" in --runtime\. Use node or bun\./);
  assert.throws(
    () => requestedRuntime(undefined, { KINBOT_RUNTIME: "nodejs" }),
    /Unknown runtime "nodejs" in KINBOT_RUNTIME/,
  );
  assert.throws(() => requestedRuntime("", {}), /Unknown runtime/);
  assert.throws(() => requestedRuntime(true, {}), /--runtime needs a value: node or bun/);
  assert.throws(() => requestedRuntime(false, {}), /--runtime needs a value/);
});

test("the running runtime is told apart by process.versions.bun", () => {
  assert.equal(currentRuntime({ bun: "1.4.5" }), "bun");
  assert.equal(currentRuntime({}), "node");
});

test("Bun gets --no-env-file, so it reads the same .env as Node (the CLI's own); Node gets nothing", () => {
  assert.deepEqual(runtimeArgs("node"), []);
  assert.deepEqual(runtimeArgs("bun"), ["--no-env-file"]);
});

test("the running runtime is written as its PATH entry, not the versioned folder", symlinks, () => {
  const s = sandbox();
  const versioned = s.binary("Cellar", "bun", "1.4.5", "bin", "bun");
  const entry = s.link(versioned, "bin", "bun");
  const pathEnv = s.join("/nowhere", path.join(s.dir, "bin"));
  assert.equal(stableRuntime("bun", { execPath: versioned, pathEnv, current: "bun" }), entry);
  assert.equal(stableRuntime("bun", { execPath: versioned, pathEnv: "/nowhere", current: "bun" }), versioned);
});

test("Bun is found on PATH when Node runs the CLI, and Node when Bun does", () => {
  const s = sandbox();
  const node = s.binary("node-install", "bin", "node");
  const bun = s.binary("bun-install", "bin", "bun");
  const pathEnv = s.join(path.dirname(node), path.dirname(bun));
  assert.equal(stableRuntime("bun", { execPath: node, pathEnv, current: "node" }), bun);
  assert.equal(stableRuntime("node", { execPath: bun, pathEnv, current: "bun" }), node);
});

test("a `node` that is only Bun's temporary link to itself is not a Node", symlinks, () => {
  const s = sandbox();
  const bun = s.binary("bun-install", "bin", "bun");
  const temporary = s.link(bun, "bun-node-abc", "node");
  const node = s.binary("node-install", "bin", "node");
  const only = s.join(path.dirname(temporary));
  assert.throws(() => stableRuntime("node", { execPath: bun, pathEnv: only, current: "bun" }), /Couldn't find node/);
  const both = s.join(path.dirname(temporary), path.dirname(node));
  assert.equal(stableRuntime("node", { execPath: bun, pathEnv: both, current: "bun" }), node);
});

test("Bun falls back to its own install folder, and a missing Bun is an error, never Node", () => {
  const s = sandbox();
  const node = s.binary("node-install", "bin", "node");
  const installed = s.binary("bun-home", "bin", process.platform === "win32" ? "bun.exe" : "bun");
  const bunInstall = path.join(s.dir, "bun-home");
  assert.equal(stableRuntime("bun", { execPath: node, pathEnv: "/nowhere", current: "node", bunInstall }), installed);
  assert.throws(
    () =>
      stableRuntime("bun", {
        execPath: node,
        pathEnv: path.dirname(node),
        current: "node",
        bunInstall: path.join(s.dir, "none"),
      }),
    /Couldn't find bun on PATH or in ~\/\.bun\/bin\. Install it from https:\/\/bun\.sh, or use --runtime node\./,
  );
});

// What the service files were at 5b574da, before the runtime was chosen here. With nothing set, they must stay
// byte for byte this (Node).
const home = "/home/me/.threebot";
const cli = `${home}/runtime/current/server/cli.mjs`;
const log = path.join(home, "logs", "gateway.log");
const servicePath = ["/usr/bin", "/opt/bin", ...(process.platform === "win32" ? [] : ["/usr/local/bin", "/bin"])].join(
  path.delimiter,
);
const pathEnv = ["/opt/bin", "/usr/bin"].join(path.delimiter);

const nodePlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>tools.threebot.gateway</string>
    <key>ProgramArguments</key>
    <array>
      <string>/usr/bin/node</string>
      <string>${cli}</string>
      <string>serve</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
      <key>PATH</key><string>${servicePath}</string>
      <key>THREEBOT_HOME</key><string>${home}</string>
      <key>THREEBOT_SERVICE</key><string>1</string>
    </dict>
    <key>WorkingDirectory</key><string>${home}</string>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>5</integer>
    <key>ProcessType</key><string>Interactive</string>
    <key>StandardOutPath</key><string>${log}</string>
    <key>StandardErrorPath</key><string>${log}</string>
  </dict>
</plist>
`;

const nodeUnit = `[Unit]
Description=Kinbot
After=network-online.target

[Service]
ExecStart=/usr/bin/node ${cli} serve
WorkingDirectory=${home}
Environment=PATH=${servicePath}
Environment=THREEBOT_HOME=${home}
Environment=THREEBOT_SERVICE=1
Restart=always
RestartSec=5
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;

const nodeCmd = [
  "@echo off",
  "setlocal",
  `set "PATH=${servicePath}"`,
  `set "THREEBOT_HOME=${home}"`,
  'set "THREEBOT_SERVICE=1"',
  `"/usr/bin/node" "${cli}" serve >> "${log}" 2>&1`,
  "endlocal",
  "",
].join("\r\n");

test("with nothing set, the launchd plist, systemd unit and Windows .cmd are byte for byte what they were", () => {
  const spec = serviceSpec({ node: "/usr/bin/node", cli, home, pathEnv });
  assert.equal(launchdPlist(spec), nodePlist);
  assert.equal(systemdUnit(spec), nodeUnit);
  assert.equal(windowsRunnerScript(spec), nodeCmd);
});
