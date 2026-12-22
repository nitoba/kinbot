import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  currentRuntime,
  DEFAULT_RUNTIME,
  isShimPath,
  isVersionedDir,
  keptNode,
  preloadFlag,
  readRuntimeChoice,
  requestedRuntime,
  runtimeArgs,
  runtimeChoiceFile,
  runtimeInServiceFile,
  stableRuntime,
  writeRuntimeChoice,
} from "./runtime.mts";
import { installService, launchdPlist, serviceSpec, systemdUnit, windowsRunnerScript } from "./service.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end
import { pathToFileURL } from "node:url";

// The files below are what Linux writes (and Windows, for the .cmd); a Mac adds Homebrew's folder (macos.test.mts).
const goldenPlatform: NodeJS.Platform = process.platform === "win32" ? "win32" : "linux";
const symlinks = { skip: process.platform === "win32" && "symlinks need a privilege on Windows" };

function sandbox() {
  const dir = realpathSync(testDir("kb-runtime-")); // macOS: /var is a link to /private/var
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

test("a runtime is named by --runtime, then KINBOT_RUNTIME, and nothing asks when neither is set", () => {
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

test("a module preloaded before the entry file is --import on Node and --preload on Bun", () => {
  assert.equal(preloadFlag("node"), "--import");
  assert.equal(preloadFlag("bun"), "--preload");
});

test("a child started with the runtime's flags loads the preload, and --no-env-file keeps Bun out of the working directory's .env files", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-runtime-"));
  writeFileSync(path.join(dir, "preload.mjs"), "globalThis.preloaded = 'yes';\n");
  writeFileSync(
    path.join(dir, "entry.mjs"),
    "console.log(JSON.stringify([globalThis.preloaded, process.env.KINBOT_DOTENV_CANARY ?? null]));\n",
  );
  writeFileSync(path.join(dir, ".env.local"), "KINBOT_DOTENV_CANARY=leaked\n");
  const name = currentRuntime();
  const run = (...flags: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile(
        process.execPath,
        [...flags, path.join(dir, "entry.mjs")],
        { cwd: dir, env: { PATH: process.env.PATH, HOME: dir } },
        (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
      ),
    );
  // Node takes an absolute Windows path only as a URL.
  const preload = path.join(dir, "preload.mjs");
  const withPreload = [preloadFlag(name), name === "node" ? pathToFileURL(preload).href : preload];
  // Node never reads .env files by itself; without the flag Bun does.
  assert.equal(await run(...runtimeArgs(name), ...withPreload), '["yes",null]');
  if (name === "bun") assert.equal(await run(...withPreload), '["yes","leaked"]');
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

test("fnm's per-shell node is never the answer: the real binary is, or a stable PATH entry for it", symlinks, () => {
  const s = sandbox();
  const versioned = s.binary("fnm", "node-versions", "v24.22.1", "installation", "bin", "node");
  const shell = s.link(versioned, "run", "fnm_multishells", "123_456", "bin", "node");
  const shellDir = path.dirname(shell);
  // Nothing else on PATH: the running binary itself, which is already the real one.
  assert.equal(
    stableRuntime("node", { execPath: versioned, pathEnv: s.join(shellDir, "/nowhere"), current: "node" }),
    versioned,
  );
  // A stable entry for the same binary after it wins over the per-shell one.
  const entry = s.link(versioned, "usr", "bin", "node");
  assert.equal(
    stableRuntime("node", { execPath: versioned, pathEnv: s.join(shellDir, path.dirname(entry)), current: "node" }),
    entry,
  );
  // Another runtime runs the CLI: the per-shell link is replaced by what it points at.
  const bun = s.binary("bun-install", "bin", "bun");
  assert.equal(stableRuntime("node", { execPath: bun, pathEnv: shellDir, current: "bun" }), versioned);
});

test("a shim that only resolves to another shim (asdf, Volta) is not a runtime either", symlinks, () => {
  const s = sandbox();
  const bun = s.binary("bun-install", "bin", "bun");
  const asdf = s.binary(".asdf", "shims", "node");
  assert.throws(
    () => stableRuntime("node", { execPath: bun, pathEnv: path.dirname(asdf), current: "bun" }),
    /Couldn't find node/,
  );
  const volta = s.link(s.binary(".volta", "bin", "volta-shim"), ".volta", "bin", "node");
  assert.throws(
    () => stableRuntime("node", { execPath: bun, pathEnv: path.dirname(volta), current: "bun" }),
    /Couldn't find node/,
  );
});

test("which paths are per-shell: fnm's folder, nvm's current link and the asdf, Volta, mise and nodenv shims", () => {
  for (const file of [
    "/run/user/1000/fnm_multishells/2149174_1795966052390/bin/node",
    "/home/me/.local/state/fnm_multishells/1_2/bin/node",
    "/home/me/.nvm/current/bin/node",
    "/home/me/.volta/bin/node",
    "/home/me/.asdf/shims/node",
    "/home/me/.local/share/mise/shims/node",
    "/home/me/.nodenv/shims/node",
  ])
    assert.equal(isShimPath(file), true, file);
  for (const file of [
    "/home/me/.local/share/fnm/node-versions/v24.22.1/installation/bin/node",
    "/home/me/.nvm/versions/node/v24.1.0/bin/node",
    "/opt/homebrew/bin/node",
    "/usr/bin/node",
    "/home/me/.bun/bin/bun",
  ])
    assert.equal(isShimPath(file), false, file);
});

test("a service's PATH leaves out fnm's per-shell folder, which is wiped at reboot, and keeps the rest", () => {
  const shell = "/run/user/1000/fnm_multishells/2149174_1795966052390/bin";
  const spec = serviceSpec({
    runtime: "node",
    bin: "/home/me/.local/share/fnm/node-versions/v24.22.1/installation/bin/node",
    cli: "/x/cli.mjs",
    home: "/h",
    pathEnv: ["/home/me/.local/bin", shell, "/home/me/.bun/bin"].join(path.delimiter),
  });
  const dirs = spec.env.PATH.split(path.delimiter);
  assert.equal(dirs.includes(shell), false);
  assert.deepEqual(dirs.slice(0, 3), [
    "/home/me/.local/share/fnm/node-versions/v24.22.1/installation/bin",
    "/home/me/.local/bin",
    "/home/me/.bun/bin",
  ]);
});

// (#84) What the real-Mac test found. vite-plus's `bin/bun` links to its `vp`; the Bun it runs is in a folder named after
// its version, which goes away when vite-plus switches.
// Its home is ~/.vite-plus by default, VITE_PLUS_HOME when that is set, or an XDG share/vite-plus.
for (const [where, vp, env] of [
  ["~/.vite-plus", "/Users/me/.vite-plus", {}],
  ["share/vite-plus", "/Users/me/.local/share/vite-plus", {}],
  ["VITE_PLUS_HOME", "/opt/tools/vp", { VITE_PLUS_HOME: "/opt/tools/vp/" }],
] as const)
  test(`vite-plus's shims and versioned folders are never written; its stable \`bin\` stays on a service's PATH (${where})`, () => {
    for (const file of [
      `${vp}/bin/bun`,
      `${vp}/bin/node`,
      `${vp}/current/bin/vp`,
      `${vp}/0.1.14/bin/vp`,
      `${vp}/js_runtime/node/26.14.0/bin/node`,
      `${vp}/package_manager/bun/1.4.5/bun/bin/bun.native`,
    ])
      assert.equal(isShimPath(file, env), true, file);
    for (const dir of [
      `${vp}/package_manager/bun/1.4.5/bun/bin`,
      `${vp}/js_runtime/node/26.14.0/bin`,
      "/Users/me/.t3/runtime/versions/0.1.14",
      "/home/me/.t3/runtime/versions/0.1.14-nightly.3/bin",
    ])
      assert.equal(isVersionedDir(dir, env), true, dir);
    for (const dir of [
      `${vp}/bin`,
      `${vp}/current/bin`,
      "/Users/me/.bun/bin",
      "/opt/homebrew/bin",
      "/home/me/.local/bin",
      "/home/me/.t3/bin",
    ])
      assert.equal(isVersionedDir(dir, env), false, dir);
    const saved = process.env.VITE_PLUS_HOME; // serviceSpec reads it from the environment, the way a real install does
    if ("VITE_PLUS_HOME" in env) process.env.VITE_PLUS_HOME = env.VITE_PLUS_HOME;
    else delete process.env.VITE_PLUS_HOME;
    try {
      const spec = serviceSpec({
        runtime: "bun",
        bin: "/Users/me/.bun/bin/bun",
        cli: "/x/cli.mjs",
        home: "/h",
        platform: "darwin",
        pathEnv: [
          `${vp}/package_manager/bun/1.4.5/bun/bin`,
          `${vp}/js_runtime/node/26.14.0/bin`,
          `${vp}/bin`,
          "/Users/me/.t3/runtime/versions/0.1.14",
          "/usr/bin",
        ].join(path.delimiter),
      });
      assert.deepEqual(spec.env.PATH.split(path.delimiter).slice(0, 3), [
        "/Users/me/.bun/bin",
        `${vp}/bin`,
        "/usr/bin",
      ]);
    } finally {
      if (saved === undefined) delete process.env.VITE_PLUS_HOME;
      else process.env.VITE_PLUS_HOME = saved;
    }
  });

test("a folder that is only named vite-plus is not vite-plus; a home anywhere is, by its `vp` and its layout", () => {
  for (const file of [
    "/home/me/code/vite-plus/node_modules/.bin/bun",
    "/home/me/code/vite-plus/bin/bun",
    "/home/me/node_modules/vite-plus/bin/node",
    "/opt/tools/vpx/bin/bun",
  ])
    assert.equal(isShimPath(file, { VITE_PLUS_HOME: "/opt/tools/vp" }), false, file);
  for (const dir of ["/home/me/code/vite-plus/js_runtime/node/1/bin", "/home/me/code/vite-plus/package_manager"])
    assert.equal(isVersionedDir(dir, {}), false, dir);
  const s = sandbox();
  const bun = s.binary("anywhere", "bin", "bun");
  assert.equal(isShimPath(bun, {}), false, "no vp beside it");
  s.binary("anywhere", "bin", "vp");
  assert.equal(isShimPath(bun, {}), false, "a vp beside it, with no vite-plus home around it");
  mkdirSync(path.join(s.dir, "anywhere", "package_manager"));
  assert.equal(isShimPath(bun, {}), true, "vite-plus's vp beside it, in its home's layout");
  // Its `bun` and `node` are links to its `vp`: that says vite-plus too, wherever the home is.
  const vp = s.binary("moved", "current", "bin", "vp");
  s.binary("moved", "bin", "vp");
  assert.equal(isShimPath(s.link(vp, "moved", "bin", "node"), {}), true, "a link to vp");
  assert.equal(isShimPath(vp, {}), true, "vite-plus's vp itself");
});

// (#84) `bun add -g vite-plus` puts ~/.bun/bin/vp next to the official Bun, and `npm i -g vite-plus` puts a `vp` in Homebrew's
// bin next to its node and bun. Those are the real runtimes: the installer died re-downloading Bun, and stableRuntime threw.
test(
  "a `vp` from `bun add -g vite-plus` or `npm i -g` beside a real Bun or Node doesn't make it vite-plus's",
  symlinks,
  () => {
    const s = sandbox();
    const bun = s.binary(".bun", "bin", "bun");
    s.link(s.binary(".bun", "install", "global", "node_modules", "vite-plus", "bin", "vp"), ".bun", "bin", "vp");
    assert.equal(isShimPath(bun, {}), false, "~/.bun/bin/bun");
    const cellar = s.binary("homebrew", "Cellar", "node", "26.1.0", "bin", "node");
    const node = s.link(cellar, "homebrew", "bin", "node");
    s.binary("homebrew", "bin", "vp");
    assert.equal(isShimPath(node, {}), false, "Homebrew's node link");
    assert.equal(
      stableRuntime("node", { pathEnv: path.dirname(node), current: "bun", execPath: bun }),
      node,
      "the node beside vp is the one written",
    );
  },
);

test(
  "a Bun run from vite-plus's versioned folder writes Bun's own install instead, when that is new enough",
  symlinks,
  () => {
    const s = sandbox();
    const native = s.binary(".vite-plus", "package_manager", "bun", "1.4.5", "bun", "bin", "bun.native");
    const pathEnv = s.join(
      path.dirname(s.link(native, ".vite-plus", "package_manager", "bun", "1.4.5", "bun", "bin", "bun")),
    );
    const bunInstall = path.join(s.dir, ".bun");
    const own = s.binary(".bun", "bin", "bun");
    const asked = (version: string | null) =>
      stableRuntime("bun", { execPath: native, pathEnv, current: "bun", bunInstall, bunVersion: () => version });
    assert.equal(asked("1.4.5"), own);
    assert.equal(asked("1.4.2"), native, "too old: the running binary is still the only one that works");
    assert.equal(asked(null), native, "won't run");
    // Not a version manager's: the running Bun is kept, as before.
    const plain = s.binary("opt", "bun", "bin", "bun");
    assert.equal(
      stableRuntime("bun", {
        execPath: plain,
        pathEnv: path.dirname(plain),
        current: "bun",
        bunInstall,
        bunVersion: () => "1.4.5",
      }),
      plain,
    );
  },
);

const unitRunning = (node: string) => `[Service]\nExecStart=${node} /h/runtime/current/server/cli.mjs serve\n`;
const there = () => true;
test("the Node an installed unit already runs is kept when it is stable and still there", () => {
  assert.equal(
    keptNode(unitRunning("/home/me/.local/share/fnm/node-versions/v24.22.1/installation/bin/node"), there),
    "/home/me/.local/share/fnm/node-versions/v24.22.1/installation/bin/node",
  );
  assert.equal(keptNode(unitRunning("/run/user/1000/fnm_multishells/1_2/bin/node"), there), undefined, "per-shell");
  assert.equal(
    keptNode(unitRunning("/home/me/.local/bin/node"), () => false),
    undefined,
    "gone",
  );
  assert.equal(keptNode(unitRunning("/home/me/.bun/bin/bun"), there), undefined, "Bun is never kept");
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

// What the service files were at 5b574da, before the runtime was chosen here, and what `--runtime node` still writes:
// the way back from Bun (docs/design/BUN.md, slice 7) must stay byte for byte this.
const home = "/home/me/.kinbot";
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
    <key>Label</key><string>tools.kinbot.gateway</string>
    <key>ProgramArguments</key>
    <array>
      <string>/usr/bin/node</string>
      <string>${cli}</string>
      <string>serve</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
      <key>PATH</key><string>${servicePath}</string>
      <key>KINBOT_HOME</key><string>${home}</string>
      <key>KINBOT_SERVICE</key><string>1</string>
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
Environment=KINBOT_HOME=${home}
Environment=KINBOT_SERVICE=1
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
  `set "KINBOT_HOME=${home}"`,
  'set "KINBOT_SERVICE=1"',
  `"/usr/bin/node" "${cli}" serve >> "${log}" 2>&1`,
  "endlocal",
  "",
].join("\r\n");

test("with runtime node, the launchd plist, systemd unit and Windows .cmd are byte for byte what they were", () => {
  const spec = serviceSpec({ runtime: "node", bin: "/usr/bin/node", cli, home, pathEnv, platform: goldenPlatform });
  assert.equal(launchdPlist(spec), nodePlist);
  assert.equal(systemdUnit(spec), nodeUnit);
  assert.equal(windowsRunnerScript(spec), nodeCmd);
});

const bun = "/home/me/.bun/bin/bun";
const bunPath = [
  path.dirname(bun),
  "/opt/bin",
  "/usr/bin",
  ...(process.platform === "win32" ? [] : ["/usr/local/bin", "/bin"]),
].join(path.delimiter);

test("with runtime bun, the plist, unit and .cmd run bun with --no-env-file and keep bun's folder first on PATH", () => {
  const spec = serviceSpec({ runtime: "bun", bin: bun, cli, home, pathEnv, platform: goldenPlatform });
  assert.equal(spec.env.PATH, bunPath);
  assert.equal(
    systemdUnit(spec),
    nodeUnit
      .replace(`ExecStart=/usr/bin/node ${cli} serve`, `ExecStart=${bun} --no-env-file ${cli} serve`)
      .replaceAll(servicePath, bunPath),
  );
  assert.equal(
    launchdPlist(spec),
    nodePlist
      .replace(
        "      <string>/usr/bin/node</string>",
        `      <string>${bun}</string>\n      <string>--no-env-file</string>`,
      )
      .replaceAll(servicePath, bunPath),
  );
  assert.equal(
    windowsRunnerScript(spec),
    nodeCmd.replace('"/usr/bin/node" ', `"${bun}" "--no-env-file" `).replaceAll(servicePath, bunPath),
  );
});

test("with nothing set the service runs Bun: the same plist, unit and .cmd as runtime bun", () => {
  assert.equal(DEFAULT_RUNTIME, "bun");
  const asked = serviceSpec({ runtime: "bun", bin: bun, cli, home, pathEnv });
  const byDefault = serviceSpec({ bin: bun, cli, home, pathEnv });
  assert.equal(byDefault.runtime, "bun");
  assert.equal(launchdPlist(byDefault), launchdPlist(asked));
  assert.equal(systemdUnit(byDefault), systemdUnit(asked));
  assert.equal(windowsRunnerScript(byDefault), windowsRunnerScript(asked));
  assert.match(systemdUnit(byDefault), new RegExp(`^ExecStart=${bun} --no-env-file `, "m"));
});

test("a path with spaces is quoted for bun the same way as for node", () => {
  const spec = serviceSpec({
    runtime: "bun",
    bin: "/Users/A B/.bun/bin/bun",
    cli: "/Users/A & B/cli.mjs",
    home: "/Users/A & B/.kinbot",
    pathEnv: "",
  });
  assert.match(
    systemdUnit(spec),
    /^ExecStart="\/Users\/A B\/\.bun\/bin\/bun" --no-env-file "\/Users\/A & B\/cli\.mjs" serve$/m,
  );
  assert.match(
    launchdPlist(spec),
    /<string>\/Users\/A B\/\.bun\/bin\/bun<\/string>\s*<string>--no-env-file<\/string>\s*<string>\/Users\/A &amp; B\/cli\.mjs<\/string>/,
  );
});

test("an installed service file says which runtime it runs, so a reinstall without --runtime keeps it", () => {
  const where = "/home/me/My Home/.kinbot";
  for (const [runtime, bin] of [
    ["bun", bun],
    ["node", "/home/me/.bun/bin/node"],
    ["node", "/usr/bin/node"],
    ["bun", "C:\\Users\\Me\\.bun\\bin\\bun.exe"],
    ["node", "C:\\Program Files\\nodejs\\node.exe"],
  ] as const) {
    const spec = serviceSpec({ runtime, bin, cli: path.join(where, "cli.mjs"), home: where, pathEnv });
    for (const text of [systemdUnit(spec), launchdPlist(spec), windowsRunnerScript(spec)]) {
      assert.equal(runtimeInServiceFile(text), runtime, `${bin} in ${text.slice(0, 40)}`);
    }
  }
  assert.equal(runtimeInServiceFile("[Unit]\nDescription=x\n"), undefined);
});

test("`service install --runtime node` writes Node again over a Bun unit", async () => {
  const dir = testDir("kb-way-back-");
  const config = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(dir, "config");
  try {
    const calls: string[] = [];
    const exec = async (command: string, args: string[]) => (calls.push(`${command} ${args.join(" ")}`), "");
    const options = { platform: "linux", exec } as const;
    const where = path.join(dir, ".kinbot");
    const asBun = serviceSpec({ runtime: "bun", bin: bun, cli: path.join(where, "cli.mjs"), home: where, pathEnv });
    const asNode = serviceSpec({
      runtime: "node",
      bin: "/usr/bin/node",
      cli: path.join(where, "cli.mjs"),
      home: where,
      pathEnv,
    });
    const file = await installService(asBun, options);
    assert.match(readFileSync(file, "utf8"), /^ExecStart=\/home\/me\/\.bun\/bin\/bun --no-env-file /m);
    assert.equal(await installService(asNode, options), file);
    assert.equal(readFileSync(file, "utf8"), systemdUnit(asNode));
    assert.doesNotMatch(readFileSync(file, "utf8"), /bun/);
    assert.deepEqual(
      calls.filter((call) => call.includes("enable")),
      Array(2).fill("systemctl --user enable --now kinbot.service"),
    );
  } finally {
    if (config === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = config;
  }
});

const cliMjs = new URL("./cli.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
function kinbot(args: string[], extra: Record<string, string> = {}) {
  const dir = testDir("kb-cli-");
  const env = {
    PATH: path.dirname(process.execPath),
    KINBOT_HOME: path.join(dir, "home"),
    XDG_CONFIG_HOME: path.join(dir, "config"),
    HOME: dir,
    ...extra,
  };
  return new Promise<{ code: unknown; stdout: string; stderr: string; dir: string }>((resolve) =>
    execFile(process.execPath, [cliMjs, ...args], { env, timeout: 20000 }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: unknown }).code ?? 1) : 0, stdout, stderr, dir }),
    ),
  );
}

test("an unknown runtime is refused by the CLI, and nothing is written", async () => {
  for (const [args, extra, message] of [
    [["service", "install", "--runtime", "deno"], {}, /Unknown runtime "deno" in --runtime\. Use node or bun\./],
    [["service", "install", "--runtime=deno"], {}, /Unknown runtime "deno"/],
    [["service", "install", "--runtime"], {}, /--runtime needs a value/],
    [["service", "install", "--no-runtime"], {}, /--runtime needs a value/],
    [["service", "install"], { KINBOT_RUNTIME: "deno" }, /Unknown runtime "deno" in KINBOT_RUNTIME/],
    [["up", "--runtime", "deno", "--port", "3999"], {}, /Unknown runtime "deno"/],
    [["up", "--no-service", "--runtime", "deno", "--port", "3999"], {}, /Unknown runtime "deno"/],
  ] as const) {
    const result = await kinbot([...args], { ...extra });
    assert.equal(result.code, 1, args.join(" "));
    assert.match(result.stderr, message);
    assert.equal(existsSync(path.join(result.dir, "config")), false, `${args.join(" ")} wrote a service file`);
    assert.deepEqual(
      existsSync(path.join(result.dir, "home")) ? readdirSync(path.join(result.dir, "home")) : [],
      [],
      `${args.join(" ")} wrote settings`,
    );
  }
});

test("looking the service up needs no runtime besides the one running (Bun without Node on PATH)", async () => {
  const result = await kinbot(["service", "status"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Not installed/);
});

const configOf = (gemini: string): { command: string } =>
  JSON.parse(readFileSync(path.join(gemini, "config", "mcp_config.json"), "utf8")).mcpServers.kinbot;

test("`bridge install` writes the runtime asked for, and the one running the CLI when nothing asks", async () => {
  const other = currentRuntime() === "node" ? "bun" : "node"; // the one this test is not running on, so PATH has to be searched
  const dir = testDir("kb-bridge-");
  const fake = path.join(dir, "tools", process.platform === "win32" ? `${other}.exe` : other);
  mkdirSync(path.dirname(fake), { recursive: true });
  writeFileSync(fake, "#!/bin/sh\n");
  chmodSync(fake, 0o755);
  const PATH = [path.dirname(process.execPath), path.dirname(fake)].join(path.delimiter);
  const asked = path.join(dir, "gemini-bun");
  assert.equal((await kinbot(["bridge", "install", "--runtime", other], { PATH, GEMINI_HOME: asked })).code, 0);
  assert.equal(configOf(asked).command, fake);
  const viaEnv = path.join(dir, "gemini-env");
  assert.equal((await kinbot(["bridge", "install"], { PATH, GEMINI_HOME: viaEnv, KINBOT_RUNTIME: other })).code, 0);
  assert.equal(configOf(viaEnv).command, fake);
  const plain = path.join(dir, "gemini-plain");
  assert.equal((await kinbot(["bridge", "install"], { PATH, GEMINI_HOME: plain })).code, 0);
  assert.equal(configOf(plain).command, stableRuntime(currentRuntime(), { pathEnv: PATH }));
});

// A machine of its own: fake node, bun and systemctl on PATH (the systemctl only logs), and a home, config and HOME in a
// temp folder. Nothing here can reach a real service.
function machine() {
  const dir = testDir("kb-flip-");
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["node", "bun"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const systemctl = path.join(dir, "systemctl.log");
  writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\necho "$@" >> "${systemctl}"\n`);
  chmodSync(path.join(bin, "systemctl"), 0o755);
  const env = {
    PATH: [path.dirname(process.execPath), bin].join(path.delimiter),
    KINBOT_HOME: path.join(dir, "home"),
    XDG_CONFIG_HOME: path.join(dir, "config"),
    HOME: dir,
  };
  const unit = path.join(dir, "config", "systemd", "user", "kinbot.service");
  return { dir, bin, env, unit, systemctl, home: env.KINBOT_HOME };
}
const linux = { skip: process.platform !== "linux" && "writes a systemd unit" };

test("a service installed with nothing chosen runs the default, Bun, and records no choice", linux, async () => {
  const m = machine();
  const result = await kinbot(["service", "install"], m.env);
  assert.equal(result.code, 0, result.stderr);
  const wanted = stableRuntime("bun", { pathEnv: m.env.PATH }); // the fake bun under Node; this very bun when the CLI runs on it
  assert.ok(
    readFileSync(m.unit, "utf8")
      .split("\n")
      .some((line) => line.startsWith(`ExecStart=${wanted} --no-env-file `)),
  );
  assert.equal(existsSync(path.join(m.home, "runtime-choice")), false);
});

test(
  "`service install --runtime node` writes Node and records the choice, which a later install without options keeps",
  linux,
  async () => {
    const m = machine();
    assert.equal((await kinbot(["service", "install", "--runtime", "node"], m.env)).code, 0);
    assert.equal(readFileSync(path.join(m.home, "runtime-choice"), "utf8"), "node\n");
    assert.match(readFileSync(m.unit, "utf8"), /^ExecStart=\S*node \S*cli\.mjs serve$/m);
    // A reinstall with no option stays on Node, and so does one that starts from a Bun unit after the choice was made.
    assert.equal((await kinbot(["service", "install"], m.env)).code, 0);
    assert.match(readFileSync(m.unit, "utf8"), /^ExecStart=\S*node /m);
    writeFileSync(
      m.unit,
      readFileSync(m.unit, "utf8").replace(
        /^ExecStart=\S*node /m,
        `ExecStart=${path.join(m.bin, "bun")} --no-env-file `,
      ),
    );
    assert.equal((await kinbot(["service", "install"], m.env)).code, 0);
    assert.match(readFileSync(m.unit, "utf8"), /^ExecStart=\S*node /m);
  },
);

test(
  "`service install` from an fnm shell writes the real node, and no per-shell folder anywhere in the unit",
  {
    // Under `bun test` the running binary is Bun, not a Node an fnm shell would put on PATH.
    skip: process.versions.bun
      ? "needs to run under Node"
      : !symlinks.skip && process.platform !== "linux"
        ? "writes a systemd unit"
        : symlinks.skip,
  },
  async () => {
    const m = machine();
    const shell = path.join(m.dir, "run", "fnm_multishells", "123_456", "bin");
    mkdirSync(shell, { recursive: true });
    symlinkSync(process.execPath, path.join(shell, "node"));
    const env = { ...m.env, PATH: [shell, m.env.PATH].join(path.delimiter), KINBOT_RUNTIME: "node" };
    const result = await kinbot(["service", "install"], env);
    assert.equal(result.code, 0, result.stderr);
    const text = readFileSync(m.unit, "utf8");
    assert.doesNotMatch(text, /fnm_multishells/);
    assert.match(
      text,
      new RegExp(`^ExecStart=${realpathSync(process.execPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m"),
    );
  },
);

test(
  "`service install` keeps the stable Node the installed unit already runs, and replaces one that is gone",
  linux,
  async () => {
    const m = machine();
    const pinned = path.join(m.dir, "pinned", "bin", "node");
    mkdirSync(path.dirname(pinned), { recursive: true });
    writeFileSync(pinned, "#!/bin/sh\n");
    chmodSync(pinned, 0o755);
    mkdirSync(path.dirname(m.unit), { recursive: true });
    const old = `[Service]\nExecStart=${pinned} ${m.home}/runtime/current/server/cli.mjs serve\n`;
    writeFileSync(m.unit, old);
    assert.equal((await kinbot(["service", "install"], m.env)).code, 0);
    assert.match(
      readFileSync(m.unit, "utf8"),
      new RegExp(`^ExecStart=${pinned.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m"),
    );
    rmSync(pinned);
    writeFileSync(m.unit, old);
    assert.equal((await kinbot(["service", "install"], m.env)).code, 0);
    assert.doesNotMatch(readFileSync(m.unit, "utf8"), new RegExp(`^ExecStart=${pinned}`, "m"));
  },
);

test("KINBOT_RUNTIME=node on an install is a choice too, and `--runtime bun` over it replaces it", linux, async () => {
  const m = machine();
  assert.equal((await kinbot(["service", "install"], { ...m.env, KINBOT_RUNTIME: "node" })).code, 0);
  assert.equal(readFileSync(path.join(m.home, "runtime-choice"), "utf8"), "node\n");
  assert.equal((await kinbot(["service", "install", "--runtime", "bun"], m.env)).code, 0);
  assert.equal(readFileSync(path.join(m.home, "runtime-choice"), "utf8"), "bun\n");
  assert.match(readFileSync(m.unit, "utf8"), /^ExecStart=\S*bun --no-env-file /m);
});

test("the recorded choice is read back, and anything else in the file is no choice", () => {
  const dir = testDir("kb-choice-");
  assert.equal(readRuntimeChoice(dir), undefined);
  writeRuntimeChoice(dir, "node");
  assert.equal(readRuntimeChoice(dir), "node");
  writeFileSync(runtimeChoiceFile(dir), " Bun \n");
  assert.equal(readRuntimeChoice(dir), "bun");
  writeFileSync(runtimeChoiceFile(dir), "deno\n");
  assert.equal(readRuntimeChoice(dir), undefined);
});
