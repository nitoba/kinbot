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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stableRuntime } from "./fork-runtime.mts";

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
      : `THREEBOT_HOME="\${THREEBOT_HOME:-${home}}" KINBOT_RUNTIME="\${KINBOT_RUNTIME:-bun}" exec "${m.tools}/bun" --no-env-file "${cli}" "$@"`,
  );
  return lines.join("\n") + "\n";
};

const nothingWritten = (m: ReturnType<typeof machine>) => {
  assert.equal(existsSync(path.join(m.home, ".threebot")), false, "wrote the data folder");
  assert.equal(existsSync(path.join(m.home, ".local")), false, "wrote the bin folder");
};

test("with nothing chosen, the installer writes the same wrapper and says the same things as before", posix, (t) => {
  const m = machine();
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    [
      `Downloading Kinbot ${VERSION}`,
      "Installing server dependencies",
      "",
      `Kinbot ${VERSION} is installed.`,
      `Add ${m.bin} to your PATH, or run ${m.bin}/kinbot directly.`,
      "Next: run `kinbot up` to connect it to T3 Code and start it in the background.",
      "",
    ].join("\n"),
  );
  for (const name of ["kinbot", "threebot"]) {
    assert.equal(m.wrapper(name), wrapperText(m, "node"), name);
    assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
  }
  const current = path.join(m.home, ".threebot", "runtime", "current");
  assert.equal(lstatSync(current).isSymbolicLink(), true);
  assert.equal(readlinkSync(current), path.join(m.home, ".threebot", "runtime", "versions", VERSION));
  assert.equal(existsSync(path.join(current, ".install-complete")), true);
  assert.equal(
    readFileSync(path.join(m.root, "bun-install.log"), "utf8"),
    "install --frozen-lockfile --production --silent\n",
  );
});

test("the wrapper written with nothing chosen runs the CLI on Node", posix, (t) => {
  const m = machine();
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  assert.equal(m.run().status, 0);
  const ran = spawnSync(path.join(m.bin, "kinbot"), ["status", "--json"], {
    env: { PATH: m.tools, HOME: m.home },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(ran.stdout), {
    runtime: "node",
    runtimeEnv: null,
    home: path.join(m.home, ".threebot"),
    argv: ["status", "--json"],
  });
});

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
    runtimeEnv: "bun",
    home: path.join(m.home, ".threebot"),
    argv: ["up"],
  });
  // What the shell had already asked for is kept: the wrapper only sets the runtime when nothing did.
  const asked = spawnSync(path.join(m.bin, "kinbot"), ["up"], {
    env: { PATH: m.tools, HOME: m.home, KINBOT_RUNTIME: "node" },
    encoding: "utf8",
  });
  assert.equal(JSON.parse(asked.stdout).runtimeEnv, "node");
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

test(
  "the runtime asked for must be installed, and the other one only when it installs the dependencies",
  posix,
  (t) => {
    const noNode = machine({ node: false });
    const noBun = machine({ bun: false });
    const oldBun = machine({ bun: "old" });
    if (!real("node") || !real("bun")) return t.skip("needs node and bun on PATH");

    // Nothing chosen is Node: the same refusal as before.
    let result = noNode.run();
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "kinbot install: Node.js 22.18 or newer is required: https://nodejs.org\n");
    nothingWritten(noNode);
    result = noNode.run(["--runtime", "node"]);
    assert.match(result.stderr, /^kinbot install: Node\.js 22\.18 or newer is required/);

    // Bun installs the server dependencies for both runtimes, so Node without Bun stops with the old message.
    result = noBun.run();
    assert.equal(result.stderr, "kinbot install: Bun is required to install the server dependencies: https://bun.sh\n");
    nothingWritten(noBun);
    // Bun chosen and missing: it says Bun is the runtime, and never offers to carry on with Node.
    result = noBun.run(["--runtime", "bun"]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "kinbot install: Bun 1.4.4 or newer is required to run Kinbot: https://bun.sh\n");
    nothingWritten(noBun);

    // A Bun older than the one Kinbot was measured on.
    result = oldBun.run(["--runtime", "bun"]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "kinbot install: Bun 1.4.4 or newer is required to run Kinbot; this is 1.3.0\n");
    nothingWritten(oldBun);
  },
);

test(
  "running the installer again without a choice keeps the runtime the wrapper has; --runtime node is the way back",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    assert.equal(m.run(["--runtime", "bun"]).status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    for (const name of ["kinbot", "threebot"]) assert.equal(m.wrapper(name), wrapperText(m, "bun"));
    // No Node is needed to keep Bun: take it off the machine.
    const noNode = machine({ node: false });
    assert.equal(noNode.run(["--runtime", "bun"]).status, 0);
    const again = noNode.run();
    assert.equal(again.status, 0, again.stderr);
    assert.equal(noNode.wrapper(), wrapperText(noNode, "bun"));
    // Back to Node on purpose, and from then on Node stays the way it always was.
    assert.equal(m.run(["--runtime", "node"]).status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "node"));
    assert.equal(m.run().status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "node"));
  },
);

test("install.sh stays valid POSIX sh", posix, () => {
  for (const shell of ["/bin/sh", onPath("dash"), onPath("bash")].filter((s): s is string => !!s)) {
    const result = spawnSync(shell, ["-n", installSh], { encoding: "utf8" });
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
  }
});

// install.ps1 can't run here (no PowerShell). What can be checked is that the launcher it writes with nothing chosen is
// the text it always was, and that the runtime handling is there and mirrors install.sh.
test("install.ps1: the launcher written with nothing chosen is the one it always was", () => {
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

test("install.ps1 mirrors install.sh: KINBOT_RUNTIME, the same refusals and the Bun launcher", () => {
  const text = readFileSync(installPs1, "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /\$env:KINBOT_RUNTIME/);
  assert.match(text, /Unknown runtime `"\$env:KINBOT_RUNTIME`" in KINBOT_RUNTIME\. Use node or bun\./);
  assert.match(text, /Bun 1\.4\.4 or newer is required to run Kinbot/);
  // A 1.4.4 prerelease (1.4.4-canary) is too old here too, as install.sh counts it.
  assert.ok(text.includes(`$bunBase -eq [version]"1.4.4" -and $bunVer -match '^[^+]*-'`));
  assert.ok(
    text.includes('if not defined KINBOT_RUNTIME set KINBOT_RUNTIME=bun\n"$bunExe" --no-env-file "%THREEBOT_HOME%'),
  );
  // Node is only checked when it is the runtime (or, by default, nothing was chosen).
  assert.match(text, /if \(\$Runtime -eq "node"\) \{[^}]*Get-Command node/s);
});
