// install.sh run for real in a temp dir: a fake HOME, a PATH of only the tools it needs, a fake `curl` that serves a
// fake release, and a `bun` that skips `bun install`. Nothing touches the machine's home or the network
// (docs/design/BUN.md, slice 5). install.ps1 can't run here; its text is pinned instead.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readRuntimeChoice, runtimeInServiceFile, stableRuntime } from "./fork-runtime.mts";

const posix = { skip: process.platform === "win32" && "install.sh needs a POSIX shell" };
const here = path.dirname(fileURLToPath(import.meta.url));
const installSh = path.join(here, "..", "install.sh");
const installPs1 = path.join(here, "..", "install.ps1");

const onPath = (name: string) =>
  (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((dir) => path.join(dir, name))
    .find((file) => existsSync(file));

// What install.sh calls besides the shell's own builtins. A PATH of only these, plus the fakes, is how a machine
// "without Node" is made on one that has it.
const TOOLS = [
  "tar",
  "gzip",
  "mktemp",
  "sed",
  "head",
  "awk",
  "cut",
  "sha256sum",
  "shasum",
  "date",
  "ln",
  "readlink",
  "mkdir",
  "rm",
  "mv",
  "chmod",
  "cat",
  "tr",
  "grep",
];

const FAKE_CURL = `#!/bin/sh
# Serves the fake release; any other address fails like an HTTP 404.
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; --retry) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
case "$url" in
  */threebot-*.tar.gz) cat "$RELEASE_DIR/archive.tar.gz" > "$out" ;;
  */SHA256SUMS) cat "$RELEASE_DIR/SHA256SUMS" > "$out" ;;
  *) echo "fake curl: no such address $url" >&2; exit 22 ;;
esac
`;

/** The real binary behind `name`, or null when this machine has none: those tests skip. */
const real = (name: "node" | "bun") => {
  try {
    return stableRuntime(name);
  } catch {
    return null;
  }
};

const VERSION = "0.2.0";
// The CLI of the fake release says what ran it and with what, so a wrapper is proven by running it.
const FAKE_CLI = `console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", runtimeEnv: process.env.KINBOT_RUNTIME ?? null, home: process.env.THREEBOT_HOME, argv: process.argv.slice(2) }));\n`;

function releaseDir(root: string) {
  const dir = path.join(root, "release");
  const stage = path.join(root, "stage", `threebot-${VERSION}`);
  mkdirSync(path.join(stage, "server"), { recursive: true });
  writeFileSync(path.join(stage, "package.json"), JSON.stringify({ version: VERSION }));
  writeFileSync(path.join(stage, "server", "cli.mjs"), FAKE_CLI);
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, "archive.tar.gz");
  const tar = spawnSync("tar", ["-czf", archive, "-C", path.join(root, "stage"), `threebot-${VERSION}`]);
  assert.equal(tar.status, 0, String(tar.stderr));
  const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(path.join(dir, "SHA256SUMS"), `${sum}  threebot-${VERSION}.tar.gz\n`);
  return dir;
}

type Machine = {
  /** A `node` that is the real one. Default: yes. */
  node?: boolean;
  /** A `bun` that is the real one (`bun install` is skipped). Default: yes. */
  bun?: boolean | "old";
};

function machine({ node = true, bun = true }: Machine = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kb-installers-"));
  const tools = path.join(root, "tools");
  const home = path.join(root, "home");
  mkdirSync(tools);
  mkdirSync(home);
  mkdirSync(path.join(root, "tmp"));
  for (const name of TOOLS) {
    const file = onPath(name);
    if (file) symlinkSync(file, path.join(tools, name));
  }
  const script = (name: string, text: string) => {
    writeFileSync(path.join(tools, name), text);
    chmodSync(path.join(tools, name), 0o755);
  };
  script("curl", FAKE_CURL);
  const realNode = real("node");
  if (node && realNode) symlinkSync(realNode, path.join(tools, "node"));
  const realBun = real("bun");
  if (bun === "old") {
    script("bun", `#!/bin/sh\ncase "$1" in --version) echo 1.3.0 ;; -e) exit 1 ;; *) exit 0 ;; esac\n`);
  } else if (bun && realBun) {
    script(
      "bun",
      `#!/bin/sh\n[ "$1" = install ] && { echo "$@" >> "${root}/bun-install.log"; exit 0; }\nexec "${realBun}" "$@"\n`,
    );
  }
  const release = releaseDir(root);
  const bin = path.join(home, ".local", "bin");
  const run = (args: string[] = [], env: Record<string, string> = {}, input?: string) => {
    const result = spawnSync("/bin/sh", input === undefined ? [installSh, ...args] : ["-s", "--", ...args], {
      env: {
        PATH: tools,
        HOME: home,
        TMPDIR: path.join(root, "tmp"),
        RELEASE_DIR: release,
        THREEBOT_VERSION: VERSION,
        THREEBOT_RELEASE_BASE_URL: "https://releases.invalid/dl",
        ...env,
      },
      input,
      encoding: "utf8",
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const wrapper = (name = "kinbot") => readFileSync(path.join(bin, name), "utf8");
  return { root, tools, home, bin, run, wrapper, hasNode: node && !!realNode, hasBun: !!bun && !!realBun };
}

const wrapperText = (m: ReturnType<typeof machine>, runtime: "node" | "bun") => {
  const lines = ["#!/bin/sh", "# Written by the Kinbot installer: runs the installed version."];
  const home = path.join(m.home, ".threebot");
  const cli = `${home}/runtime/current/server/cli.mjs`;
  lines.push(
    runtime === "node"
      ? `THREEBOT_HOME="\${THREEBOT_HOME:-${home}}" exec "${m.tools}/node" "${cli}" "$@"`
      : `THREEBOT_HOME="\${THREEBOT_HOME:-${home}}" exec "${m.tools}/bun" --no-env-file "${cli}" "$@"`,
  );
  return lines.join("\n") + "\n";
};

const nothingWritten = (m: ReturnType<typeof machine>) => {
  assert.equal(existsSync(path.join(m.home, ".threebot")), false, "wrote the data folder");
  assert.equal(existsSync(path.join(m.home, ".local")), false, "wrote the bin folder");
};

const installedLines = (extra: string[] = []) => [
  `Downloading Kinbot ${VERSION}`,
  "Installing server dependencies",
  "",
  `Kinbot ${VERSION} is installed.`,
  ...extra,
];
const nextSteps = (m: ReturnType<typeof machine>) => [
  `Add ${m.bin} to your PATH, or run ${m.bin}/kinbot directly.`,
  "Next: run `kinbot up` to connect it to T3 Code and start it in the background.",
  "",
];

test("with nothing chosen, the installer installs for Bun, needs no Node, and records no choice", posix, (t) => {
  const m = machine({ node: false });
  if (!m.hasBun) return t.skip("needs bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [...installedLines(), ...nextSteps(m)].join("\n"));
  for (const name of ["kinbot", "threebot"]) {
    assert.equal(m.wrapper(name), wrapperText(m, "bun"), name);
    assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
  }
  assert.equal(existsSync(path.join(m.home, ".threebot", "runtime-choice")), false);
});

test(
  "--runtime node writes the same wrapper and says the same things as before the flip, and records the choice",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run(["--runtime", "node"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, [...installedLines(), ...nextSteps(m)].join("\n"));
    for (const name of ["kinbot", "threebot"]) {
      assert.equal(m.wrapper(name), wrapperText(m, "node"), name);
      assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
    }
    assert.equal(readFileSync(path.join(m.home, ".threebot", "runtime-choice"), "utf8"), "node\n");
    const current = path.join(m.home, ".threebot", "runtime", "current");
    assert.equal(lstatSync(current).isSymbolicLink(), true);
    assert.equal(readlinkSync(current), path.join(m.home, ".threebot", "runtime", "versions", VERSION));
    assert.equal(existsSync(path.join(current, ".install-complete")), true);
    assert.equal(
      readFileSync(path.join(m.root, "bun-install.log"), "utf8"),
      "install --frozen-lockfile --production --silent\n",
    );
  },
);

test(
  "the wrapper written with nothing chosen runs the CLI on Bun, and the one from --runtime node on Node",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const home = path.join(m.home, ".threebot");
    assert.equal(m.run().status, 0);
    const ran = () =>
      JSON.parse(
        spawnSync(path.join(m.bin, "kinbot"), ["status", "--json"], {
          env: { PATH: m.tools, HOME: m.home },
          encoding: "utf8",
        }).stdout,
      );
    // The wrapper sets no runtime: Bun is the default, and a Node chosen in .env or runtime-choice must still count.
    assert.deepEqual(ran(), { runtime: "bun", runtimeEnv: null, home, argv: ["status", "--json"] });
    assert.equal(m.run(["--runtime", "node"]).status, 0);
    assert.deepEqual(ran(), { runtime: "node", runtimeEnv: null, home, argv: ["status", "--json"] });
  },
);

test("KINBOT_RUNTIME=bun installs with only Bun on the machine, and the wrapper runs the CLI on Bun", posix, (t) => {
  const m = machine({ node: false });
  if (!m.hasBun) return t.skip("needs bun on PATH");
  assert.equal(existsSync(path.join(m.tools, "node")), false);
  const result = m.run([], { KINBOT_RUNTIME: "bun" });
  assert.equal(result.status, 0, result.stderr);
  for (const name of ["kinbot", "threebot"]) {
    assert.equal(m.wrapper(name), wrapperText(m, "bun"), name);
    assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
  }
  // The wrapper in front of a real bun, with no Node on PATH at all.
  const ran = spawnSync(path.join(m.bin, "kinbot"), ["up"], { env: { PATH: m.tools, HOME: m.home }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(ran.stdout), {
    runtime: "bun",
    runtimeEnv: null,
    home: path.join(m.home, ".threebot"),
    argv: ["up"],
  });
  // What the shell asks for passes through untouched.
  const asked = spawnSync(path.join(m.bin, "kinbot"), ["up"], {
    env: { PATH: m.tools, HOME: m.home, KINBOT_RUNTIME: "node" },
    encoding: "utf8",
  });
  assert.equal(JSON.parse(asked.stdout).runtimeEnv, "node");
  // Bun asked for through the environment, with no earlier choice, is the default said out loud: nothing to remember.
  assert.equal(existsSync(path.join(m.home, ".threebot", "runtime-choice")), false);
});

test(
  "--runtime does the same as KINBOT_RUNTIME, wins over it, and works piped into sh like `curl | sh`",
  posix,
  (t) => {
    const m = machine({ node: false });
    if (!m.hasBun) return t.skip("needs bun on PATH");
    for (const [args, env, input] of [
      [["--runtime", "bun"], {}, undefined],
      [["--runtime=bun"], {}, undefined],
      [["--runtime", "bun"], { KINBOT_RUNTIME: "node" }, undefined],
      [["--runtime", "bun"], {}, readFileSync(installSh, "utf8")],
      [[], { KINBOT_RUNTIME: " Bun " }, undefined],
    ] as const) {
      const result = m.run([...args], { ...env }, input);
      assert.equal(result.status, 0, `${args.join(" ")} ${JSON.stringify(env)}: ${result.stderr}`);
      assert.equal(m.wrapper(), wrapperText(m, "bun"), `${args.join(" ")} ${JSON.stringify(env)}`);
    }
  },
);

test("an unknown runtime or argument is refused before anything is written", posix, (t) => {
  const m = machine();
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  for (const [args, env, message] of [
    [["--runtime", "deno"], {}, /Unknown runtime "deno" in --runtime\. Use node or bun\./],
    [["--runtime=deno"], {}, /Unknown runtime "deno" in --runtime/],
    [[], { KINBOT_RUNTIME: "nodejs" }, /Unknown runtime "nodejs" in KINBOT_RUNTIME\. Use node or bun\./],
    [["--runtime"], {}, /--runtime needs a value: node or bun/],
    [["--runtime", ""], {}, /Unknown runtime ""/],
    [["--runtime", "--other"], {}, /Unknown runtime "--other"/],
    [["--bun"], {}, /Unknown argument "--bun"/],
  ] as const) {
    const result = m.run([...args], { ...env });
    assert.equal(result.status, 1, `${args.join(" ")} ${JSON.stringify(env)}`);
    assert.match(result.stderr, new RegExp(`^kinbot install: ${message.source}`), `${args.join(" ")}`);
    assert.match(result.stderr, message);
    nothingWritten(m);
  }
});

test("the runtime asked for must be installed, and Node only when it is the runtime", posix, (t) => {
  const noNode = machine({ node: false });
  const noBun = machine({ bun: false });
  const oldBun = machine({ bun: "old" });
  if (!real("node") || !real("bun")) return t.skip("needs node and bun on PATH");

  // Nothing chosen is Bun, and Bun is all it needs: Node being gone is no reason to refuse.
  let result = noNode.run();
  assert.equal(result.status, 0, result.stderr);
  result = noBun.run();
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "kinbot install: Bun 1.4.4 or newer is required to run Kinbot: https://bun.sh\n");
  nothingWritten(noBun);
  result = oldBun.run();
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "kinbot install: Bun 1.4.4 or newer is required to run Kinbot; this is 1.3.0\n");
  nothingWritten(oldBun);

  // Node chosen (the way back): the old refusals, word for word.
  const noNodeAgain = machine({ node: false });
  result = noNodeAgain.run(["--runtime", "node"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "kinbot install: Node.js 22.18 or newer is required: https://nodejs.org\n");
  nothingWritten(noNodeAgain);
  // Bun installs the server dependencies for both runtimes, so Node without Bun stops with the old message.
  const noBunAgain = machine({ bun: false });
  result = noBunAgain.run(["--runtime", "node"]);
  assert.equal(result.stderr, "kinbot install: Bun is required to install the server dependencies: https://bun.sh\n");
  nothingWritten(noBunAgain);
});

test(
  "running the installer again without a choice keeps what was chosen on purpose; --runtime node is the way back and --runtime bun the way forward",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const choice = () => readFileSync(path.join(m.home, ".threebot", "runtime-choice"), "utf8");
    assert.equal(m.run().status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    // Back to Node on purpose, and from then on Node stays, with the wrapper the way it always was.
    assert.equal(m.run(["--runtime", "node"]).status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "node"));
    assert.equal(choice(), "node\n");
    assert.equal(m.run().status, 0);
    for (const name of ["kinbot", "threebot"]) assert.equal(m.wrapper(name), wrapperText(m, "node"), name);
    // KINBOT_RUNTIME in the shell is a choice too, in either direction, and replaces the one on file.
    assert.equal(m.run([], { KINBOT_RUNTIME: "bun" }).status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    assert.equal(choice(), "bun\n");
    assert.equal(m.run().status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    assert.equal(m.run(["--runtime", "node"]).status, 0);
    assert.equal(m.run(["--runtime", "bun"]).status, 0);
    assert.equal(choice(), "bun\n");
  },
);

test(
  "an install that ran on Node before the flip moves to Bun when the installer runs again, and says so",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    // What the installer of the Node era left: its wrapper, and no choice on file.
    mkdirSync(m.bin, { recursive: true });
    for (const name of ["kinbot", "threebot"]) writeFileSync(path.join(m.bin, name), wrapperText(m, "node"));
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    assert.equal(
      result.stdout,
      [
        ...installedLines([
          "It ran on Node.js before and runs on Bun now. To stay on Node.js: install.sh --runtime node.",
        ]),
        ...nextSteps(m),
      ].join("\n"),
    );
    assert.equal(existsSync(path.join(m.home, ".threebot", "runtime-choice")), false);
    // Once it is on Bun there is nothing to say, and a Node install that chose Node on purpose is never moved.
    assert.doesNotMatch(m.run().stdout, /ran on Node\.js before/);
    const chosen = machine();
    assert.equal(chosen.run(["--runtime", "node"]).status, 0);
    const again = chosen.run();
    assert.equal(chosen.wrapper(), wrapperText(chosen, "node"));
    assert.doesNotMatch(again.stdout, /ran on Node\.js before/);
  },
);

test(
  "through the Bun wrapper, Node chosen in runtime-choice or THREEBOT_HOME/.env stays Node: `service install` writes Node and keeps the choice",
  { skip: process.platform !== "linux" && "writes a systemd unit" },
  (t) => {
    for (const [how, choose] of [
      ["runtime-choice", (dir: string) => writeFileSync(path.join(dir, "runtime-choice"), "node\n")],
      [".env", (dir: string) => writeFileSync(path.join(dir, ".env"), "KINBOT_RUNTIME=node\n")],
    ] as const) {
      const m = machine();
      if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
      assert.equal(m.run().status, 0);
      assert.equal(m.wrapper(), wrapperText(m, "bun"));
      const home = path.join(m.home, ".threebot");
      choose(home);
      // The release installed is a stand-in; put the real CLI behind the wrapper the installer wrote.
      const current = path.join(home, "runtime", "current");
      rmSync(current);
      symlinkSync(path.join(here, ".."), current);
      const calls = path.join(m.root, "systemctl.log");
      writeFileSync(path.join(m.tools, "systemctl"), `#!/bin/sh\necho "$@" >> "${calls}"\n`);
      chmodSync(path.join(m.tools, "systemctl"), 0o755);
      const config = path.join(m.root, "config");
      const result = spawnSync(path.join(m.bin, "kinbot"), ["service", "install"], {
        env: { PATH: m.tools, HOME: m.home, XDG_CONFIG_HOME: config },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, `${how}: ${result.stderr}`);
      const unit = readFileSync(path.join(config, "systemd", "user", "threebot.service"), "utf8");
      assert.equal(runtimeInServiceFile(unit), "node", `${how}: the wrapper's runtime won over the choice\n${unit}`);
      assert.equal(readRuntimeChoice(home), "node", `${how}: the choice was overwritten`);
      assert.match(readFileSync(calls, "utf8"), /enable --now threebot\.service/);
    }
  },
);

test("install.sh stays valid POSIX sh", posix, () => {
  for (const shell of ["/bin/sh", onPath("dash"), onPath("bash")].filter((s): s is string => !!s)) {
    const result = spawnSync(shell, ["-n", installSh], { encoding: "utf8" });
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
  }
});

// install.ps1 can't run here (no PowerShell). What can be checked is that the launcher it writes for Node is the text
// it always was (now `KINBOT_RUNTIME = "node"`'s output), and that the runtime handling is there and mirrors install.sh.
test("install.ps1: the Node launcher is the one it always was", () => {
  const text = readFileSync(installPs1, "utf8").replace(/\r\n/g, "\n");
  assert.ok(
    text.includes(`    @"
@echo off
set THREEBOT_HOME=$HomeDir
"$nodeExe" "%THREEBOT_HOME%\\runtime\\current\\server\\cli.mjs" %*
"@ | Out-File -Encoding ASCII $launcher`),
    "the Node launcher changed",
  );
});

test("install.ps1 mirrors install.sh: Bun by default, KINBOT_RUNTIME and runtime-choice, the same refusals and launchers", () => {
  const text = readFileSync(installPs1, "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /\$env:KINBOT_RUNTIME/);
  assert.match(text, /Unknown runtime `"\$env:KINBOT_RUNTIME`" in KINBOT_RUNTIME\. Use node or bun\./);
  assert.match(text, /Bun 1\.4\.4 or newer is required to run Kinbot/);
  // A 1.4.4 prerelease (1.4.4-canary) is too old here too, as install.sh counts it.
  assert.ok(text.includes(`$bunBase -eq [version]"1.4.4" -and $bunVer -match '^[^+]*-'`));
  assert.ok(
    text.includes(
      'set THREEBOT_HOME=$HomeDir\n"$bunExe" --no-env-file "%THREEBOT_HOME%\\runtime\\current\\server\\cli.mjs" %*',
    ),
    "the Bun launcher sets no KINBOT_RUNTIME, so a Node chosen in .env or runtime-choice still counts",
  );
  assert.doesNotMatch(text, /set KINBOT_RUNTIME=/);
  // Nothing chosen is Bun, unless runtime-choice says node; Node is only checked when it is the runtime.
  assert.ok(text.includes('$Runtime = if ($chosen -eq "node") { "node" } else { "bun" }'));
  assert.ok(text.includes('Join-Path $HomeDir "runtime-choice"'));
  assert.match(text, /if \(\$Runtime -eq "node"\) \{[^}]*Get-Command node/s);
  // A runtime asked for on purpose is written down: node always, bun only over an earlier choice.
  assert.ok(text.includes('if ($RuntimeAsked -and ($Runtime -eq "node" -or (Test-Path $ChoiceFile)))'));
  assert.ok(text.includes("Set-Content -Path $ChoiceFile -Value $Runtime"));
});
