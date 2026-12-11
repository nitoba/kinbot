// install.sh run for real in a temp dir: a fake HOME, a PATH of only the tools it needs, a fake `curl` that serves a
// fake release, Bun's and T3 Code's installers, T3 Code's address and the gateway's health, and a `bun` that skips
// `bun install`. Nothing touches the machine's home, its ports or the network (docs/design/BUN.md, slice 5;
// docs/design/ROUND-APP.md, R1). install.ps1 can't run here; its text is pinned instead.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readRuntimeChoice, runtimeInServiceFile, stableRuntime } from "./runtime.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end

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
  "bash",
  "sh",
  "id",
  "uname",
  "dirname",
  "cp",
  "tail",
];

const FAKE_CURL = `#!/bin/sh
# Serves the fake release, the two helper installers, T3 Code's address and the gateway's health; any other address
# fails like an HTTP 404 (22), and an address nothing listens on like a refused connection (7). Every address is logged.
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; --retry|--max-time) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
echo "$url" >> "$CURL_LOG"
emit() { if [ -n "$out" ]; then cat > "$out"; else cat; fi; }
case "$url" in
  */kinbot-*.tar.gz) emit < "$RELEASE_DIR/archive.tar.gz" ;;
  */SHA256SUMS) emit < "$RELEASE_DIR/SHA256SUMS" ;;
  */bun-install) if [ -f "$BUN_INSTALLER" ]; then emit < "$BUN_INSTALLER"; else exit 22; fi ;;
  */t3-install.sh) if [ -f "$T3_INSTALLER" ]; then emit < "$T3_INSTALLER"; else exit 22; fi ;;
  */.well-known/t3/environment) if [ -s "$T3_UP_FILE" ]; then emit < "$T3_UP_FILE"; elif [ -f "$T3_UP_FILE" ]; then echo '{}' | emit; else exit 7; fi ;;
  */api/health) if [ -f "$HEALTH_FILE" ]; then emit < "$HEALTH_FILE"; elif [ -n "$LISTENER_EXIT" ]; then exit "$LISTENER_EXIT"; else exit 7; fi ;;
  *) echo "fake curl: no such address $url" >&2; exit 22 ;;
esac
`;

/** The real binary behind `name`, or null when this machine has none: those tests skip. */
// (#84) Never a version manager's shim. vite-plus's `node` and `bun` pick a version by HOME and download one (about 300 MB)
// for every new HOME, and each test has its own: on a Mac with vite-plus that filled the disk. The binary it runs is asked for
// once, here, with the real HOME.
const real = (name: "node" | "bun") => {
  if (name === "bun" && process.versions.bun) return process.execPath;
  try {
    return stableRuntime(name);
  } catch {
    const shim = onPath(name);
    if (!shim) return null;
    const found = spawnSync(shim, ["-p", "process.execPath"], { encoding: "utf8" }).stdout?.trim();
    return found && existsSync(found) ? found : null;
  }
};

const VERSION = "0.2.0";
// The CLI of the fake release says what ran it and with what, so a wrapper is proven by running it.
// `up` and `service restart` also write what the real ones leave behind: a log line, and a gateway answering with the version
// and the runtime it runs on. `up` starts a gateway only when none answers; `service restart` replaces the one that does, and
// RESTART_RUNTIME is a restart whose new gateway still comes up on that runtime (a service file that didn't change).
const FAKE_CLI = `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "setup-link" && process.env.SETUP_LINK === undefined) process.exit(0); // (#240) this Kinbot needs none
if (process.env.CALLS_FILE) appendFileSync(process.env.CALLS_FILE, "kinbot " + argv.join(" ") + "\\n");
if (argv[0] === "memory" && process.env.MEMORY_FAIL) process.exit(1); // (#112) a download that fails
if (argv[0] === "setup-link") { // the first access's one-use link
  console.log(process.env.SETUP_LINK.replace("URL", argv[argv.indexOf("--url") + 1]));
  process.exit(0);
}
const restart = argv.join(" ") === "service restart";
const runtime = (restart && process.env.RESTART_RUNTIME) || (process.versions.bun ? "bun" : "node");
if (process.env.HEALTH_FILE && (restart || (argv[0] === "up" && !existsSync(process.env.HEALTH_FILE)))) writeFileSync(process.env.HEALTH_FILE, JSON.stringify({ ok: true, version: "${VERSION}", runtime }));
// \`address setup\` (the name https://kinbot.localhost, issue #88): ADDRESS_EXIT is how it ended (0 works, 3 falls back), and
// \`address status --json\` says the name the way the real one does once it works.
if (argv[0] === "address") {
  if (argv[1] === "status") console.log(JSON.stringify({ configured: true, url: "https://kinbot.localhost", fallback: "http://127.0.0.1:3780", ready: true }, null, 2));
  else console.log(process.env.ADDRESS_EXIT === "3" ? "The name was not set up. Kinbot still opens at http://127.0.0.1:3780, as before." : "The name https://kinbot.localhost now goes to Kinbot.");
  process.exit(argv[1] === "setup" ? Number(process.env.ADDRESS_EXIT ?? 0) : 0);
}
console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", runtimeEnv: process.env.KINBOT_RUNTIME ?? null, home: process.env.KINBOT_HOME, argv }));
`;

function releaseDir(root: string) {
  const dir = path.join(root, "release");
  const stage = path.join(root, "stage", `kinbot-${VERSION}`);
  mkdirSync(path.join(stage, "server"), { recursive: true });
  writeFileSync(path.join(stage, "package.json"), JSON.stringify({ version: VERSION }));
  writeFileSync(path.join(stage, "server", "cli.mjs"), FAKE_CLI);
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, "archive.tar.gz");
  const tar = spawnSync("tar", ["-czf", archive, "-C", path.join(root, "stage"), `kinbot-${VERSION}`]);
  assert.equal(tar.status, 0, String(tar.stderr));
  const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(path.join(dir, "SHA256SUMS"), `${sum}  kinbot-${VERSION}.tar.gz\n`);
  return dir;
}

type Machine = {
  /** A `node` that is the real one. Default: yes. */
  node?: boolean;
  /** A `bun` that is the real one (`bun install` is skipped). "old" is a 1.3.0 that fails the version check. Default: yes. */
  bun?: boolean | "old";
  /** Bun's installer is served (it drops a working bun in ~/.bun/bin). Default: yes. */
  bunInstaller?: boolean;
  /** A T3 Code already answers at its address (the desktop app, say). Default: yes. */
  t3Running?: boolean;
  /** A `t3` command is on PATH. Default: yes. */
  t3Cli?: boolean;
  /** The T3 Code that answers says it runs this version, from T3's home (~/.t3/runtime/versions/<it>/t3): a T3 Code started over SSH. Default: none. */
  t3Server?: string;
  /** T3 Code's desktop app is installed on this machine (whether or not it is open): its data folder, or the `t3` it writes. Default: no. */
  t3Desktop?: false | "userdata" | "launcher";
  /** The T3 Code desktop app is opened by the user while the installer waits (the installer's first `sleep`). Default: no. */
  t3Opens?: boolean;
  /** A T3 token was saved by an earlier `kinbot up` (this makes the data folder). Default: no. */
  token?: boolean;
  /** `loginctl` is on PATH, and says whether lingering is already on. Default: not there. */
  loginctl?: false | "off" | "on";
  /** A screen exists and `xdg-open` is on PATH. Default: no. */
  browser?: boolean;
  /** A gateway of this version (or `version`) already answers on its port. Default: no. */
  gateway?: string | false;
  /** The gateway that answers is another program's (a Threebot), not an earlier Kinbot. */
  stranger?: boolean;
  /** Something with no JSON health holds the port: the exit curl gives for its /api/health (22 a 404, 52 a raw socket that hangs up). */
  listener?: number;
  /** A fake `uname` that answers Darwin (macOS) and `arch` for `-m`; `translated` is a shell under Rosetta. Default: Linux on x86_64, whatever runs the tests. */
  darwin?: false | { arch: "arm64" | "x86_64"; translated?: boolean };
  /** `sha256sum` is on PATH. Without it the installer asks `shasum`, which is the one macOS has (here a logged fake). Default: yes. */
  sha256sum?: boolean;
};

function machine({
  node = true,
  bun = true,
  bunInstaller = true,
  t3Running = true,
  t3Cli = true,
  t3Server,
  t3Desktop = false,
  t3Opens = false,
  token = false,
  loginctl = false,
  browser = false,
  gateway = false,
  stranger = false,
  listener,
  darwin = false,
  sha256sum = true,
}: Machine = {}) {
  const root = realpathSync(testDir("kb-installers-")); // macOS: /var is a link to /private/var
  const tools = path.join(root, "tools");
  const home = path.join(root, "home");
  mkdirSync(tools);
  mkdirSync(home);
  mkdirSync(path.join(root, "tmp"));
  // macOS answers `uname` with Darwin and has no sha256sum, no loginctl and no xdg-open: the fakes below stand in for it.
  // `uname` is always a fake: a test that says nothing about macOS is a Linux machine, whatever runs the tests.
  const fakeTools = new Set(["uname", ...(sha256sum ? [] : ["sha256sum", "shasum"])]);
  for (const name of TOOLS) {
    const file = onPath(name);
    if (file && !fakeTools.has(name)) symlinkSync(file, path.join(tools, name));
  }
  const script = (name: string, text: string, dir = tools) => {
    writeFileSync(path.join(dir, name), text);
    chmodSync(path.join(dir, name), 0o755);
  };
  script("curl", FAKE_CURL);
  const realNode = real("node");
  if (node && realNode) symlinkSync(realNode, path.join(tools, "node"));
  const realBun = real("bun");
  // A bun that skips `bun install` and otherwise is the real one: the one on PATH, and the one Bun's installer drops.
  const bunScript = `#!/bin/sh\n[ "$1" = install ] && { echo "$@" >> "${root}/bun-install.log"; exit 0; }\nexec "${realBun}" "$@"\n`;
  writeFileSync(path.join(root, "fake-bun"), bunScript);
  if (bun === "old") {
    script("bun", `#!/bin/sh\ncase "$1" in --version) echo 1.3.0 ;; -e) exit 1 ;; *) exit 0 ;; esac\n`);
  } else if (bun && realBun) {
    script("bun", bunScript);
  }
  const calls = path.join(root, "calls.log");
  writeFileSync(calls, "");
  const curlLog = path.join(root, "curl.log");
  writeFileSync(curlLog, "");
  const t3Up = path.join(root, "t3-up");
  const healthFile = path.join(root, "health");
  const lingerFile = path.join(root, "linger");
  if (t3Running) writeFileSync(t3Up, t3Server ? JSON.stringify({ serverVersion: t3Server }) : "");
  if (gateway !== false) writeFileSync(healthFile, JSON.stringify({ ok: true, version: gateway || VERSION }));
  // T3 Code's `t3`: `service install` is what makes it answer.
  writeFileSync(
    path.join(root, "fake-t3"),
    `#!/bin/sh\necho "t3 $*" >> "${calls}"\n[ "$*" = "service install" ] && : > "${t3Up}"\nexit 0\n`,
  );
  if (t3Cli) script("t3", readFileSync(path.join(root, "fake-t3"), "utf8"));
  if (t3Server) {
    const dir = path.join(home, ".t3", "runtime", "versions", t3Server);
    mkdirSync(dir, { recursive: true });
    script("t3", readFileSync(path.join(root, "fake-t3"), "utf8"), dir);
  }
  // `sleep` never sleeps; it is where "the user opens T3 Code" happens, and what the waiting loops are counted by.
  script("sleep", `#!/bin/sh\necho "sleep $*" >> "${calls}"\n${t3Opens ? `: > "${t3Up}"\n` : ""}exit 0\n`);
  if (t3Desktop === "userdata") mkdirSync(path.join(home, ".t3", "userdata"), { recursive: true });
  if (t3Desktop === "launcher") {
    mkdirSync(path.join(home, ".t3", "bin"), { recursive: true });
    script(
      "t3",
      `#!/bin/sh\n# Written by T3 Code: runs the desktop app's bundled t3 CLI.\napp='${home}/Apps/T3-Code-x86_64.AppImage'\necho "t3 $*" >> "${calls}"\n`,
      path.join(home, ".t3", "bin"),
    );
  }
  // The two helper installers: they only write what the real ones leave on disk.
  writeFileSync(
    path.join(root, "bun-installer.sh"),
    `#!/bin/bash\necho "bun-installer BUN_INSTALL=\${BUN_INSTALL:-unset}" >> "${calls}"\nd="\${BUN_INSTALL:-$HOME/.bun}/bin"\nmkdir -p "$d"\ncp "${root}/fake-bun" "$d/bun"\nchmod 755 "$d/bun"\n`,
  );
  writeFileSync(
    path.join(root, "t3-installer.sh"),
    `#!/bin/sh\necho "t3-installer channel=\${T3CODE_CHANNEL:-unset}" >> "${calls}"\nd="\${T3CODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"\nmkdir -p "$d"\ncp "${root}/fake-t3" "$d/t3"\nchmod 755 "$d/t3"\n`,
  );
  if (loginctl) {
    writeFileSync(lingerFile, `Linger=${loginctl === "on" ? "yes" : "no"}\n`);
    script(
      "loginctl",
      `#!/bin/sh\nall="$*"\n[ "$1" = --no-ask-password ] && shift\ncase "$1" in show-user) cat "${lingerFile}" ;; enable-linger) echo "loginctl $all" >> "${calls}"; echo Linger=yes > "${lingerFile}" ;; esac\n`,
    );
  }
  if (browser)
    script(darwin ? "open" : "xdg-open", `#!/bin/sh\necho "${darwin ? "open" : "xdg-open"} $*" >> "${calls}"\n`);
  if (!darwin) script("uname", `#!/bin/sh\ncase "$1" in -m) echo x86_64 ;; *) echo Linux ;; esac\n`);
  if (darwin) {
    script("uname", `#!/bin/sh\ncase "$1" in -m) echo ${darwin.arch} ;; *) echo Darwin ;; esac\n`);
    script(
      "sysctl",
      `#!/bin/sh\n[ "$*" = "-n sysctl.proc_translated" ] || exit 1\necho ${darwin.translated ? 1 : 0}\n`,
    );
    // `arch -arm64 <command>` runs the command as arm64: logged, then run.
    script("arch", `#!/bin/sh\necho "arch $*" >> "${calls}"\nshift\nexec "$@"\n`);
  }
  if (!sha256sum) {
    const realSum = onPath("sha256sum");
    script("shasum", `#!/bin/sh\necho "shasum $*" >> "${calls}"\nshift 2\nexec "${realSum}" "$@"\n`);
  }
  // A gateway that answers is an earlier Kinbot (installed here before) unless the test says it is a stranger's.
  if (gateway && !stranger) {
    const before = path.join(home, ".kinbot", "runtime", "versions", "earlier");
    mkdirSync(before, { recursive: true });
    symlinkSync(before, path.join(home, ".kinbot", "runtime", "current"));
  }
  if (token) {
    mkdirSync(path.join(home, ".kinbot"), { recursive: true });
    writeFileSync(path.join(home, ".kinbot", "t3-token"), "token\n");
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
        KINBOT_VERSION: VERSION,
        KINBOT_RELEASE_BASE_URL: "https://releases.invalid/dl",
        KINBOT_ADDRESS: "off", // the name (issue #88) has its own tests below; the older ones are about the rest of the installer
        KINBOT_TTY: path.join(root, "no-terminal"), // a file that isn't there: this run has no terminal, whatever terminal the tests run in
        KINBOT_BUN_INSTALL_URL: "https://bun.invalid/bun-install",
        KINBOT_T3_INSTALL_URL: "https://t3.invalid/t3-install.sh",
        KINBOT_T3_URL: "http://t3.invalid:3773",
        KINBOT_T3_WAIT: "3",
        KINBOT_MEMORY_INSTALL: "off", // (#112) The memory download has a test of its own below
        CURL_LOG: curlLog,
        CALLS_FILE: calls,
        T3_UP_FILE: t3Up,
        HEALTH_FILE: healthFile,
        ...(listener ? { LISTENER_EXIT: String(listener) } : {}),
        BUN_INSTALLER: bunInstaller ? path.join(root, "bun-installer.sh") : path.join(root, "none"),
        T3_INSTALLER: path.join(root, "t3-installer.sh"),
        ...(browser ? { DISPLAY: ":0" } : {}),
        ...env,
      },
      input,
      encoding: "utf8",
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const wrapper = (name = "kinbot") => readFileSync(path.join(bin, name), "utf8");
  /** What the fakes were asked to do, one line each, in order. */
  const lines = () => readFileSync(calls, "utf8").split("\n").filter(Boolean);
  const log = () => {
    // The installer starts the browser in the background (`xdg-open … &`) and may exit first: wait a little for it.
    if (browser) {
      const until = Date.now() + 2000;
      while (!lines().some((line) => /^(xdg-)?open /.test(line)) && Date.now() < until)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    return lines();
  };
  /** The addresses curl was asked for. */
  const fetched = () => readFileSync(curlLog, "utf8").split("\n").filter(Boolean);
  return {
    root,
    tools,
    home,
    bin,
    run,
    wrapper,
    log,
    fetched,
    hasNode: node && !!realNode,
    hasBun: !!bun && !!realBun,
    freshBun: path.join(home, ".bun", "bin", "bun"),
  };
}

// ---- the name, https://kinbot.localhost (issue #88) ----
// The installer asks first ("[Y/n]", read from the terminal itself: KINBOT_TTY stands for it here), and a run with no terminal
// doesn't ask and doesn't set the name up unless KINBOT_ADDRESS=on. Nothing is written, and no password is asked, on a no.

/** A run that has a terminal answering `answer` ("" is Enter). The test default is KINBOT_ADDRESS=off, so it is cleared here. */
const withAnswer = (m: ReturnType<typeof machine>, answer: string, env: Record<string, string> = {}) => {
  const tty = path.join(m.root, "tty");
  writeFileSync(tty, `${answer}\n`);
  return m.run([], { KINBOT_ADDRESS: "", KINBOT_TTY: tty, ...env });
};

test(
  "the installer asks first; Enter means yes: it sets up the name after `kinbot up`, says so, and opens the browser there",
  posix,
  () => {
    const m = machine({ browser: true });
    const result = withAnswer(m, "");
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stderr,
      /Open Kinbot at https:\/\/kinbot\.localhost\? It asks for your computer password once\. \[Y\/n\]/,
    );
    const calls = m.log();
    const up = calls.indexOf("kinbot up");
    assert.ok(up >= 0 && calls.indexOf("kinbot address setup") > up, calls.join("\n"));
    assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at https:\/\/kinbot\.localhost/);
    assert.match(result.stdout, /The old address, http:\/\/127\.0\.0\.1:3780, keeps working/);
    assert.doesNotMatch(
      result.stdout,
      /install again|notifications get stuck/,
      "nobody has an old install to move",
    );
    assert.ok(calls.includes("xdg-open https://kinbot.localhost/?welcome=1"), calls.join("\n"));
    rmSync(m.root, { recursive: true, force: true });
  },
);

test(
  "a first install opens the one-use link that makes its owner, or prints it where there is no screen",
  posix,
  () => {
    const url = "http://127.0.0.1:3780/?welcome=1";
    const m = machine({ browser: true });
    const result = m.run([], { SETUP_LINK: "URL#setup=abc" });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(m.log().includes(`kinbot setup-link --if-needed --url ${url}`), m.log().join("\n"));
    assert.ok(m.log().includes(`xdg-open ${url}#setup=abc`), m.log().join("\n"));
    assert.ok(!result.stdout.includes("setup=abc"), "a link that was opened isn't left in the terminal too");
    rmSync(m.root, { recursive: true, force: true });

    const headless = machine();
    const printed = headless.run([], { SETUP_LINK: "URL#setup=abc" });
    assert.match(printed.stdout, /open this link in a browser.*\n\s+http:\/\/127\.0\.0\.1:3780\/\?welcome=1#setup=abc/);
    rmSync(headless.root, { recursive: true, force: true });

    // Anything that isn't a link to this app is never opened.
    const other = machine({ browser: true });
    other.run([], { SETUP_LINK: "https://evil.example/#setup=abc" });
    assert.ok(other.log().includes(`xdg-open ${url}`), other.log().join("\n"));
    rmSync(other.root, { recursive: true, force: true });
  },
);

test("yes can be said in more than one way, and no other answer sets it up", posix, () => {
  for (const [answer, expected] of [
    ["s", true],
    ["Sim", true],
    ["y", true],
    ["YES", true],
    ["n", false],
    ["não", false],
    ["nao", false],
    ["talvez", false],
  ] as const) {
    const m = machine();
    const result = withAnswer(m, answer);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(m.log().includes("kinbot address setup"), expected, `${answer}\n${m.log().join("\n")}`);
    rmSync(m.root, { recursive: true, force: true });
  }
});

test(
  "n keeps http://127.0.0.1:3780, writes nothing and asks nothing: no address command runs at all, and the browser opens there",
  posix,
  () => {
    const m = machine({ browser: true });
    const result = withAnswer(m, "n");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!m.log().some((line) => line.includes("address")), m.log().join("\n"));
    assert.match(
      result.stdout,
      /OK: Kinbot stays at http:\/\/127\.0\.0\.1:3780\. For the named address later, in a terminal: kinbot address setup/,
    );
    assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at http:\/\/127\.0\.0\.1:3780/);
    assert.ok(m.log().includes("xdg-open http://127.0.0.1:3780/?welcome=1"), m.log().join("\n"));
    rmSync(m.root, { recursive: true, force: true });
  },
);

test("with no terminal there is nobody to ask: the name is skipped quietly, unless KINBOT_ADDRESS=on", posix, () => {
  const m = machine();
  const result = m.run([], { KINBOT_ADDRESS: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!m.log().some((line) => line.includes("address")), m.log().join("\n"));
  assert.doesNotMatch(result.stderr + result.stdout, /Open Kinbot at|OK: Kinbot stays at/);
  assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at http:\/\/127\.0\.0\.1:3780/);
  const on = machine();
  const forced = on.run([], { KINBOT_ADDRESS: "on" });
  assert.equal(forced.status, 0, forced.stderr);
  assert.ok(on.log().includes("kinbot address setup"), on.log().join("\n"));
  assert.doesNotMatch(forced.stderr, /Open Kinbot at/, "on means it was already decided");
  rmSync(m.root, { recursive: true, force: true });
  rmSync(on.root, { recursive: true, force: true });
});

test("when the name can't be set up the install still ends well, at the old address, in plain words", posix, () => {
  const m = machine({ browser: true });
  const result = withAnswer(m, "", { ADDRESS_EXIT: "3" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /Couldn't set up the named address, and that's fine: Kinbot stays at http:\/\/127\.0\.0\.1:3780, as before\./,
  );
  assert.match(result.stdout, /What this attempt changed was undone/);
  assert.match(result.stdout, /kinbot address setup/);
  assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at http:\/\/127\.0\.0\.1:3780/);
  assert.ok(m.log().includes("xdg-open http://127.0.0.1:3780/?welcome=1"), m.log().join("\n"));
  assert.ok(!m.log().includes("kinbot address status --json"), "no name to ask for");
  rmSync(m.root, { recursive: true, force: true });
});

test("a name that is set up but couldn't be checked (exit 4) is not announced as a success", posix, () => {
  const m = machine({ browser: true });
  const result = withAnswer(m, "", { ADDRESS_EXIT: "4" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /is set up, but it couldn't be checked \(curl is missing\)/);
  assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at http:\/\/127\.0\.0\.1:3780/);
  assert.doesNotMatch(result.stdout, /is at https:\/\/kinbot\.localhost/);
  assert.ok(m.log().includes("xdg-open http://127.0.0.1:3780/?welcome=1"), m.log().join("\n"));
  rmSync(m.root, { recursive: true, force: true });
});

test("--no-address and KINBOT_ADDRESS=off leave the name alone, ask nothing and end at the old address", posix, () => {
  for (const [args, env] of [
    [["--no-address"], { KINBOT_ADDRESS: "on" }],
    [[], { KINBOT_ADDRESS: "off" }],
  ] as const) {
    const m = machine();
    const tty = path.join(m.root, "tty");
    writeFileSync(tty, "\n");
    const result = m.run([...args], { ...env, KINBOT_TTY: tty });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!m.log().some((line) => line.includes("address")), m.log().join("\n"));
    assert.match(result.stdout, /Done! Kinbot 0\.2\.0 is at http:\/\/127\.0\.0\.1:3780/);
    assert.doesNotMatch(result.stdout + result.stderr, /named address|Open Kinbot at/);
    rmSync(m.root, { recursive: true, force: true });
  }
});

const wrapperText = (m: ReturnType<typeof machine>, runtime: "node" | "bun") => {
  const lines = ["#!/bin/sh", "# Written by the Kinbot installer: runs the installed version."];
  const home = path.join(m.home, ".kinbot");
  const cli = `${home}/runtime/current/server/cli.mjs`;
  lines.push(
    runtime === "node"
      ? `KINBOT_HOME="\${KINBOT_HOME:-${home}}" exec "${m.tools}/node" "${cli}" "$@"`
      : `KINBOT_HOME="\${KINBOT_HOME:-${home}}" exec "${m.tools}/bun" --no-env-file "${cli}" "$@"`,
  );
  return lines.join("\n") + "\n";
};

const nothingWritten = (m: ReturnType<typeof machine>) => {
  assert.equal(existsSync(path.join(m.home, ".kinbot")), false, "wrote the data folder");
  assert.equal(existsSync(path.join(m.home, ".local")), false, "wrote the bin folder");
};

/** The lines the installer says, in order, with the fake CLI's own output left out. */
const said = (stdout: string) => stdout.split("\n").filter((line) => line !== "" && !line.startsWith("{"));
const savedLine = () => `Done! Kinbot ${VERSION} is at http://127.0.0.1:3780`;
const pathHint = (m: ReturnType<typeof machine>) =>
  `To use the kinbot command in a terminal, put ${m.bin} on your PATH (or run ${m.bin}/kinbot).`;

test(
  "the installer asks Kinbot to download memory search, and a download that fails never stops the install (#112)",
  posix,
  (t) => {
    const m = machine({ node: false });
    if (!m.hasBun) return t.skip("needs bun on PATH");
    const worked = m.run([], { KINBOT_MEMORY_INSTALL: "" });
    assert.equal(worked.status, 0, worked.stderr);
    assert.ok(said(worked.stdout).includes("Downloading the bots' memory search..."));
    assert.ok(m.log().includes("kinbot memory install"), "the fake CLI was asked to `memory install`");
    assert.ok(
      said(worked.stdout).indexOf("Downloading the bots' memory search...") <
        said(worked.stdout).indexOf("Starting Kinbot..."),
      "before it starts",
    );
    // Offline, or any failure: the install goes on and says the bots keep their files.
    const failed = machine({ node: false }).run([], { KINBOT_MEMORY_INSTALL: "", MEMORY_FAIL: "1" });
    assert.equal(failed.status, 0, failed.stderr);
    assert.ok(
      said(failed.stdout).some((line) =>
        line.startsWith("Couldn't download memory search now. The bots keep reading their memory files"),
      ),
    );
    assert.ok(
      said(failed.stdout).some((line) => line.startsWith("Done! Kinbot")),
      "and it finishes",
    );
    // Off by choice: nothing is asked.
    const off = machine({ node: false });
    off.run([], { KINBOT_MEMORY: "off", KINBOT_MEMORY_INSTALL: "" });
    assert.ok(!off.log().includes("kinbot memory install"));
  },
);

test("with nothing chosen, the installer installs for Bun, needs no Node, and records no choice", posix, (t) => {
  const m = machine({ node: false });
  if (!m.hasBun) return t.skip("needs bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(said(result.stdout), [
    "Checking Bun...",
    `Bun ${spawnSync(path.join(m.tools, "bun"), ["--version"], { encoding: "utf8" }).stdout.trim()} is ready.`,
    "Checking T3 Code...",
    "T3 Code is already running at http://t3.invalid:3773. Using it as it is.",
    `Downloading Kinbot ${VERSION}...`,
    "Preparing Kinbot...",
    "Starting Kinbot...",
    savedLine(),
    pathHint(m),
    "Open the address above in a browser to start.",
  ]);
  for (const name of ["kinbot"]) {
    assert.equal(m.wrapper(name), wrapperText(m, "bun"), name);
    assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
  }
  assert.equal(existsSync(path.join(m.home, ".kinbot", "runtime-choice")), false);
});

test(
  "--runtime node writes the same wrapper and says the same things as before the flip, and records the choice",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run(["--runtime", "node"]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(said(result.stdout).includes(savedLine()), result.stdout);
    for (const name of ["kinbot"]) {
      assert.equal(m.wrapper(name), wrapperText(m, "node"), name);
      assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
    }
    assert.equal(readFileSync(path.join(m.home, ".kinbot", "runtime-choice"), "utf8"), "node\n");
    const current = path.join(m.home, ".kinbot", "runtime", "current");
    assert.equal(lstatSync(current).isSymbolicLink(), true);
    assert.equal(readlinkSync(current), path.join(m.home, ".kinbot", "runtime", "versions", VERSION));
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
    const home = path.join(m.home, ".kinbot");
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
  for (const name of ["kinbot"]) {
    assert.equal(m.wrapper(name), wrapperText(m, "bun"), name);
    assert.equal(statSync(path.join(m.bin, name)).mode & 0o777, 0o755);
  }
  // The wrapper in front of a real bun, with no Node on PATH at all.
  const ran = spawnSync(path.join(m.bin, "kinbot"), ["up"], { env: { PATH: m.tools, HOME: m.home }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(ran.stdout), {
    runtime: "bun",
    runtimeEnv: null,
    home: path.join(m.home, ".kinbot"),
    argv: ["up"],
  });
  // What the shell asks for passes through untouched.
  const asked = spawnSync(path.join(m.bin, "kinbot"), ["up"], {
    env: { PATH: m.tools, HOME: m.home, KINBOT_RUNTIME: "node" },
    encoding: "utf8",
  });
  assert.equal(JSON.parse(asked.stdout).runtimeEnv, "node");
  // Bun asked for through the environment, with no earlier choice, is the default said out loud: nothing to remember.
  assert.equal(existsSync(path.join(m.home, ".kinbot", "runtime-choice")), false);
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
    [["--runtime", "deno"], {}, /unknown runtime "deno" in --runtime\. Use node or bun\./],
    [["--runtime=deno"], {}, /unknown runtime "deno" in --runtime/],
    [[], { KINBOT_RUNTIME: "nodejs" }, /unknown runtime "nodejs" in KINBOT_RUNTIME\. Use node or bun\./],
    [["--runtime"], {}, /--runtime needs a value: node or bun/],
    [["--runtime", ""], {}, /unknown runtime ""/],
    [["--runtime", "--other"], {}, /unknown runtime "--other"/],
    [["--bun"], {}, /unknown argument "--bun"/],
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
  const noBun = machine({ bun: false, bunInstaller: false });
  const oldBun = machine({ bun: "old", bunInstaller: false });
  if (!real("node") || !real("bun")) return t.skip("needs node and bun on PATH");

  // Nothing chosen is Bun, and Bun is all it needs: Node being gone is no reason to refuse.
  let result = noNode.run();
  assert.equal(result.status, 0, result.stderr);
  // A Bun that is missing or too old, with Bun's installer out of reach, stops before anything is written.
  result = noBun.run();
  assert.equal(result.status, 1);
  assert.equal(
    result.stderr,
    "kinbot install: couldn't download the Bun installer: https://bun.invalid/bun-install\n",
  );
  nothingWritten(noBun);
  result = oldBun.run();
  assert.equal(result.status, 1);
  assert.equal(
    result.stderr,
    "kinbot install: couldn't download the Bun installer: https://bun.invalid/bun-install\n",
  );
  nothingWritten(oldBun);

  // Node chosen (the way back): Node has to be there. It is the one thing the installer doesn't install.
  const noNodeAgain = machine({ node: false });
  result = noNodeAgain.run(["--runtime", "node"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "kinbot install: needs Node.js 22.18 or newer: https://nodejs.org\n");
  nothingWritten(noNodeAgain);
  // Bun installs the server dependencies for both runtimes, so Node without Bun gets Bun too.
  const noBunAgain = machine({ bun: false, bunInstaller: false });
  result = noBunAgain.run(["--runtime", "node"]);
  assert.match(result.stderr, /couldn't download the Bun installer/);
  nothingWritten(noBunAgain);
});

test("no Bun: Bun's official installer runs once, into ~/.bun, and the launcher uses that fixed path", posix, (t) => {
  const m = machine({ bun: false });
  if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    m.log().filter((line) => line.startsWith("bun-installer")),
    ["bun-installer BUN_INSTALL=unset"],
  );
  assert.deepEqual(said(result.stdout).slice(0, 3), [
    "Checking Bun...",
    "Installing Bun (about a minute)...",
    `Bun ${spawnSync(m.freshBun, ["--version"], { encoding: "utf8" }).stdout.trim()} is ready.`,
  ]);
  for (const name of ["kinbot"]) {
    assert.equal(
      m.wrapper(name),
      wrapperText(m, "bun").replace(`${m.tools}/bun`, m.freshBun),
      `${name} runs Bun by its fixed path`,
    );
  }
  assert.ok(
    m.fetched().includes("https://bun.invalid/bun-install"),
    "the installer is fetched from the address in KINBOT_BUN_INSTALL_URL",
  );
  // The server dependencies were installed with that Bun.
  assert.equal(
    readFileSync(path.join(m.root, "bun-install.log"), "utf8"),
    "install --frozen-lockfile --production --silent\n",
  );
});

// (#84) On the real Mac the launcher and the service named vite-plus's shim and its versioned Bun, and every run of that shim
// with a new HOME downloaded a Bun of its own. vite-plus lives in ~/.vite-plus by default, in VITE_PLUS_HOME when that is set,
// and anywhere else its `vp` sits next to the `bun` link; each one is a fake shim in a temp HOME that logs when it runs.
const VITE_PLUS_HOMES: {
  name: string;
  home: (m: { home: string; root: string }) => string;
  env?: (dir: string) => Record<string, string>;
  vp?: boolean;
}[] = [
  { name: "~/.vite-plus (its default)", home: (m) => path.join(m.home, ".vite-plus") },
  { name: "~/.local/share/vite-plus", home: (m) => path.join(m.home, ".local", "share", "vite-plus") },
  { name: "VITE_PLUS_HOME", home: (m) => path.join(m.root, "tools-vp"), env: (dir) => ({ VITE_PLUS_HOME: `${dir}/` }) },
  { name: "a home with its `vp` beside `bun`", home: (m) => path.join(m.root, "elsewhere"), vp: true },
];
for (const vitePlus of VITE_PLUS_HOMES)
  test(
    `a version manager's \`bun\` (vite-plus in ${vitePlus.name}) is never run nor written: Bun's own install in ~/.bun is`,
    posix,
    (t) => {
      const m = machine({ bun: false });
      if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
      const vpHome = vitePlus.home(m);
      const shim = path.join(vpHome, "bin");
      mkdirSync(shim, { recursive: true });
      writeFileSync(
        path.join(shim, "bun"),
        `#!/bin/sh\necho "vite-plus bun $*" >> "${path.join(m.root, "calls.log")}"\nexec "${real("bun")}" "$@"\n`,
      );
      chmodSync(path.join(shim, "bun"), 0o755);
      if (vitePlus.vp) {
        writeFileSync(path.join(shim, "vp"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        mkdirSync(path.join(vpHome, "package_manager"));
      }
      const result = m.run([], { PATH: `${shim}:${m.tools}`, ...vitePlus.env?.(vpHome) });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(
        m.log().filter((line) => /^(vite-plus|bun-installer)/.test(line)),
        ["bun-installer BUN_INSTALL=unset"],
        "the shim never ran; Bun's installer put Bun in ~/.bun",
      );
      assert.match(result.stdout, /belongs to a version manager/);
      assert.equal(m.wrapper(), wrapperText(m, "bun").replace(`${m.tools}/bun`, m.freshBun));
    },
  );

// (#84) Install.sh's shim_path, on its own, agrees with isShimPath in server/runtime.mts: vite-plus by its layout, not by
// any folder that happens to be named vite-plus.
test("install.sh's shim_path knows vite-plus by its layout, wherever its home is", posix, () => {
  const text = readFileSync(installSh, "utf8");
  const fn = (name: string) => {
    const m = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, "m").exec(text);
    assert.ok(m, `${name} is in install.sh`);
    return m[0];
  };
  const dir = testDir("tb-shim-");
  const script = path.join(dir, "shim.sh");
  writeFileSync(script, fn("shim_path") + fn("vite_plus_path") + fn("vite_plus_layout"));
  // A file named like a version in the folder it runs from: the `[0-9]*` in vite_plus_path is never expanded against it.
  writeFileSync(path.join(dir, "0.1.14"), "");
  const moved = path.join(dir, "moved", "bin");
  mkdirSync(moved, { recursive: true });
  writeFileSync(path.join(moved, "vp"), "");
  mkdirSync(path.join(dir, "moved", "js_runtime"));
  // A home moved where no layout tells, but its `node` links to its `vp`.
  const linked = path.join(dir, "linked", "bin");
  mkdirSync(path.join(dir, "linked", "current", "bin"), { recursive: true });
  writeFileSync(path.join(dir, "linked", "current", "bin", "vp"), "");
  mkdirSync(linked);
  writeFileSync(path.join(linked, "vp"), "");
  symlinkSync(path.join(dir, "linked", "current", "bin", "vp"), path.join(linked, "node"));
  // `bun add -g vite-plus` and `npm i -g vite-plus`: a `vp` beside a real Bun or Node, which stay what they are.
  const global = path.join(dir, "brew", "bin");
  mkdirSync(path.join(dir, "brew", "Cellar"), { recursive: true });
  mkdirSync(global);
  writeFileSync(path.join(global, "vp"), "");
  writeFileSync(path.join(global, "bun"), "");
  writeFileSync(path.join(dir, "brew", "Cellar", "node"), "");
  symlinkSync(path.join(dir, "brew", "Cellar", "node"), path.join(global, "node"));
  const shim = (file: string, env: Record<string, string> = {}) =>
    spawnSync("/bin/sh", ["-c", `. "${script}"; shim_path "$1"`, "sh", file], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", ...env },
    }).status === 0;
  for (const file of [
    "/Users/me/.vite-plus/bin/bun",
    "/Users/me/.vite-plus/package_manager/bun/1.4.5/bun/bin/bun.native",
    "/Users/me/.vite-plus/js_runtime/node/26.14.0/bin/node",
    "/Users/me/.vite-plus/current/bin/vp",
    "/Users/me/.vite-plus/0.1.14/bin/vp",
    "/home/me/.local/share/vite-plus/bin/bun",
    path.join(moved, "bun"),
    path.join(linked, "node"),
    "/home/me/.volta/bin/node",
  ])
    assert.equal(shim(file), true, file);
  assert.equal(shim("/opt/vp/bin/bun", { VITE_PLUS_HOME: "/opt/vp/" }), true, "VITE_PLUS_HOME");
  assert.equal(
    shim("/opt/vp/package_manager/bun/1.4.5/bun/bin/bun", { VITE_PLUS_HOME: "/opt/vp" }),
    true,
    "VITE_PLUS_HOME",
  );
  for (const file of [
    "/opt/vp/bin/bun",
    "/opt/vpx/bin/bun",
    "/home/me/code/vite-plus/node_modules/.bin/bun",
    "/home/me/code/vite-plus/bin/bun",
    "/home/me/.bun/bin/bun",
    "/usr/bin/bun",
    "bun",
    path.join(global, "bun"),
    path.join(global, "node"),
  ])
    assert.equal(shim(file, { VITE_PLUS_HOME: file.startsWith("/opt/vpx") ? "/opt/vp" : "" }), false, file);
});

// (#84) `bun add -g vite-plus` puts ~/.bun/bin/vp next to the official Bun, and `npm i -g vite-plus` puts a `vp` in Homebrew's
// bin next to its bun. Both Buns are real: the installer took them for vite-plus's, fetched Bun again, and died on a false version error.
for (const where of ["~/.bun/bin (bun add -g vite-plus)", "Homebrew's bin (npm i -g vite-plus)"])
  test(`a \`vp\` beside a real Bun in ${where} doesn't stop the install: that Bun is used`, posix, (t) => {
    const inBunHome = where.startsWith("~");
    const m = machine({ bun: !inBunHome });
    if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
    const dir = inBunHome ? path.join(m.home, ".bun", "bin") : m.tools;
    mkdirSync(dir, { recursive: true });
    if (inBunHome) copyFileSync(path.join(m.root, "fake-bun"), path.join(dir, "bun"));
    chmodSync(path.join(dir, "bun"), 0o755);
    writeFileSync(path.join(dir, "vp"), `#!/bin/sh\necho "vp $*" >> "${path.join(m.root, "calls.log")}"\n`, {
      mode: 0o755,
    });
    const result = m.run([], { PATH: `${dir}:${m.tools}` });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      m.log().filter((line) => /^(vp|bun-installer)/.test(line)),
      [],
      "Bun's installer never ran",
    );
    assert.equal(m.wrapper(), wrapperText(m, "bun").replace(`${m.tools}/bun`, path.join(dir, "bun")));
  });

// (#84) vite-plus's `node` is never run to ask where it is: it downloads a Node for every new HOME and answers with a versioned
// folder. A real `node` further down PATH is written instead; with none, the installer says why.
// vite-plus in ~/.vite-plus: its `bin/node` links to its `vp`, a fake that logs when it runs.
function vitePlusNode(m: ReturnType<typeof machine>) {
  const vpHome = path.join(m.home, ".vite-plus");
  mkdirSync(path.join(vpHome, "current", "bin"), { recursive: true });
  mkdirSync(path.join(vpHome, "bin"));
  const vp = path.join(vpHome, "current", "bin", "vp");
  writeFileSync(vp, `#!/bin/sh\necho "vp $*" >> "${path.join(m.root, "calls.log")}"\nexit 1\n`, { mode: 0o755 });
  symlinkSync(vp, path.join(vpHome, "bin", "vp"));
  symlinkSync(vp, path.join(vpHome, "bin", "node"));
  return { PATH: `${path.join(vpHome, "bin")}:${m.tools}` };
}

test("--runtime node: vite-plus's `node` is never run; a real node further down PATH is written", posix, (t) => {
  const m = machine();
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run(["--runtime", "node"], vitePlusNode(m));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    m.log().filter((line) => line.startsWith("vp")),
    [],
    "vite-plus's node never ran",
  );
  assert.ok(m.wrapper().includes(`exec "${m.tools}/node" `), m.wrapper());
  // No other node: the installer stops and says why, still without running it.
  const alone = machine({ node: false });
  const none = alone.run(["--runtime", "node"], vitePlusNode(alone));
  assert.equal(none.status, 1);
  assert.match(none.stderr, /node on your PATH is vite-plus's/);
  assert.deepEqual(
    alone.log().filter((line) => line.startsWith("vp")),
    [],
  );
});

test("a Bun older than 1.4.4 is replaced by the one Bun's installer puts in BUN_INSTALL, not touched", posix, (t) => {
  const m = machine({ bun: "old" });
  if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
  const custom = path.join(m.root, "bunhome");
  const result = m.run([], { BUN_INSTALL: custom });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    m.log().filter((line) => line.startsWith("bun-installer")),
    [`bun-installer BUN_INSTALL=${custom}`],
  );
  assert.equal(m.wrapper(), wrapperText(m, "bun").replace(`${m.tools}/bun`, path.join(custom, "bin", "bun")));
  assert.equal(
    readFileSync(path.join(m.tools, "bun"), "utf8").includes("1.3.0"),
    true,
    "the old Bun is left as it was",
  );
});

test("a Bun that is new enough is used as it is: Bun's installer is never fetched", posix, (t) => {
  const m = machine();
  if (!m.hasBun) return t.skip("needs bun on PATH");
  assert.equal(m.run().status, 0);
  assert.deepEqual(
    m.fetched().filter((url) => url.includes("bun.invalid")),
    [],
  );
  assert.equal(
    m.log().some((line) => line.startsWith("bun-installer")),
    false,
  );
  assert.equal(existsSync(path.join(m.home, ".bun")), false);
});

test(
  "no t3 and no T3 Code answering: T3's installer (stable channel), then `t3 service install`, then Kinbot",
  posix,
  (t) => {
    const m = machine({ t3Running: false, t3Cli: false });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["t3-installer channel=stable", "t3 service install", "kinbot up"]);
    assert.deepEqual(
      said(result.stdout).filter((line) => /T3|service/.test(line)),
      [
        "Checking T3 Code...",
        "Installing T3 Code (this can take a few minutes)...",
        "Starting T3 Code as a service...",
        "T3 Code is up.",
      ],
    );
    // `kinbot up` found the freshly installed t3: its folder is on the PATH it runs with.
    assert.equal(statSync(path.join(m.bin, "t3")).mode & 0o111, 0o111);
  },
);

test("T3 Code already answers (the desktop app): no service is installed and nothing of T3 is touched", posix, (t) => {
  const m = machine({ t3Running: true, t3Cli: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(m.log(), ["kinbot up"]);
  assert.ok(
    said(result.stdout).includes("T3 Code is already running at http://t3.invalid:3773. Using it as it is."),
  );
  assert.equal(
    m.fetched().some((url) => url.includes("t3.invalid/t3-install.sh")),
    false,
  );
});

test(
  "T3 Code answers and a token is saved: the `t3` command is not even installed, because nothing needs it",
  posix,
  (t) => {
    const m = machine({ t3Running: true, t3Cli: false, token: true });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["kinbot up"]);
    assert.equal(existsSync(path.join(m.bin, "t3")), false);
  },
);

test(
  "T3 Code answers but there is no token and no `t3`: only the command is installed, to ask for the token, no service",
  posix,
  (t) => {
    const m = machine({ t3Running: true, t3Cli: false, token: false });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["t3-installer channel=stable", "kinbot up"]);
  },
);

test(
  "T3 Code started over SSH answers, with no `t3` on PATH and no token: its own `t3` asks for the token, and T3's installer never runs",
  posix,
  (t) => {
    const server = "0.1.14-nightly.20261203.5651";
    const m = machine({ t3Running: true, t3Cli: false, token: false, t3Server: server });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["kinbot up"]);
    assert.equal(
      m.fetched().some((url) => url.includes("t3.invalid/t3-install.sh")),
      false,
    );
    assert.equal(said(result.stdout).includes("Installing T3 Code (this can take a few minutes)..."), false);
    assert.deepEqual(
      readdirSync(path.join(m.home, ".t3", "runtime", "versions")),
      [server],
      "nothing new in T3's home",
    );
    assert.equal(existsSync(path.join(m.bin, "t3")), false);
  },
);

test(
  "T3 Code answers with a version whose folder is not on this machine: T3's installer gives the `t3` command, as before",
  posix,
  (t) => {
    const m = machine({ t3Running: true, t3Cli: false, token: false, t3Server: "0.1.14-nightly.20261203.5651" });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    rmSync(path.join(m.home, ".t3", "runtime"), { recursive: true });
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["t3-installer channel=stable", "kinbot up"]);
  },
);

test("a `t3 service install` that fails stops the installer before Kinbot is put on the machine", posix, (t) => {
  const m = machine({ t3Running: false, t3Cli: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  // `t3 service install` that doesn't make T3 answer: the installer waits, then says what to look at. (Shortened: no sleep.)
  writeFileSync(path.join(m.tools, "t3"), `#!/bin/sh\necho "t3 $*" >> "${m.root}/calls.log"\nexit 3\n`);
  chmodSync(path.join(m.tools, "t3"), 0o755);
  const result = m.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /kinbot install: couldn't start T3 Code as a service\./);
  assert.equal(
    existsSync(path.join(m.home, ".kinbot", "runtime")),
    false,
    "Kinbot is not installed on top of a T3 that failed",
  );
});

test("running it again redoes nothing and downloads nothing", posix, (t) => {
  const m = machine({ bun: false, t3Running: false, t3Cli: false, loginctl: "off", browser: true });
  if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
  const first = m.run();
  assert.equal(first.status, 0, first.stderr);
  const callsAfterFirst = m.log();
  assert.deepEqual(callsAfterFirst, [
    "bun-installer BUN_INSTALL=unset",
    "t3-installer channel=stable",
    "loginctl --no-ask-password enable-linger " +
      (process.env.USER ?? spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim()),
    "t3 service install",
    "kinbot up",
    "xdg-open http://127.0.0.1:3780/?welcome=1",
  ]);
  const fetchedAfterFirst = m.fetched().length;
  const linkAfterFirst = readlinkSync(path.join(m.home, ".kinbot", "runtime", "current"));
  const second = m.run();
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(m.log(), callsAfterFirst, "no installer, service, linger, `up` or browser the second time");
  // Only the two quick questions (T3 Code's address, the gateway's health): no archive, no installer, no checksums.
  assert.deepEqual(m.fetched().slice(fetchedAfterFirst), [
    "http://t3.invalid:3773/.well-known/t3/environment",
    "http://127.0.0.1:3780/api/health",
  ]);
  assert.equal(readlinkSync(path.join(m.home, ".kinbot", "runtime", "current")), linkAfterFirst);
  assert.deepEqual(said(second.stdout), [
    "Checking Bun...",
    `Bun ${spawnSync(m.freshBun, ["--version"], { encoding: "utf8" }).stdout.trim()} is ready.`,
    "Checking T3 Code...",
    "T3 Code is already running at http://t3.invalid:3773. Using it as it is.",
    `Kinbot ${VERSION} is already downloaded.`,
    `Kinbot ${VERSION} is already running.`,
    savedLine(),
    pathHint(m),
  ]);
});

test(
  "an older Kinbot already running is switched to the new version with `service restart`, and the browser is left alone",
  posix,
  (t) => {
    const m = machine({ gateway: "0.1.9", browser: true });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["kinbot up", "kinbot service restart"]);
    assert.ok(said(result.stdout).includes(`Replacing Kinbot 0.1.9 with ${VERSION}...`), result.stdout);
  },
);

test(
  "the same version already running on Bun moves to Node with --runtime node: the service too, not only the command",
  posix,
  (t) => {
    const bunGateway = () => {
      const m = machine({ gateway: VERSION });
      writeFileSync(path.join(m.root, "health"), JSON.stringify({ ok: true, version: VERSION, runtime: "bun" }));
      return m;
    };
    const m = bunGateway();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run(["--runtime", "node"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["kinbot up", "kinbot service restart"]);
    assert.ok(said(result.stdout).includes(`Moving Kinbot ${VERSION} to node...`), result.stdout);
    // Already on the runtime asked for, or none asked for: nothing restarts.
    for (const args of [["--runtime", "bun"], []]) {
      const same = bunGateway();
      assert.equal(same.run(args).status, 0);
      assert.deepEqual(same.log(), [], args.join(" "));
    }
  },
);

test("a move to Node whose restarted gateway still answers on Bun fails, instead of saying it's ready", posix, (t) => {
  const m = machine({ gateway: VERSION });
  writeFileSync(path.join(m.root, "health"), JSON.stringify({ ok: true, version: VERSION, runtime: "bun" }));
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run(["--runtime", "node"], { RESTART_RUNTIME: "bun" });
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr + result.stdout, /didn't come back on node: the one answering still runs on bun/);
  assert.ok(!said(result.stdout).some((line) => line.startsWith("Done!")), result.stdout);
  assert.equal(m.log().filter((line) => line === "sleep 1").length, 89, "waits for it first");
});

test(
  "the browser opens at the welcome page on a first install, and lingering is switched on where allowed",
  posix,
  (t) => {
    const m = machine({ loginctl: "off", browser: true });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    const who = spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim();
    assert.deepEqual(m.log(), [
      `loginctl --no-ask-password enable-linger ${who}`,
      "kinbot up",
      "xdg-open http://127.0.0.1:3780/?welcome=1",
    ]);
    // Already on: nothing to switch.
    const on = machine({ loginctl: "on" });
    assert.equal(on.run().status, 0);
    assert.deepEqual(on.log(), ["kinbot up"]);
    // No screen (a server over ssh): the address is printed instead.
    const headless = machine({ browser: false });
    assert.match(headless.run().stdout, /Open the address above in a browser/);
  },
);

test("a PORT in KINBOT_HOME/.env is the one the address, the health check and the browser use", posix, (t) => {
  const m = machine({ browser: true, token: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  writeFileSync(path.join(m.home, ".kinbot", ".env"), "T3_URL=x\nPORT=4001\n");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(said(result.stdout).includes(`Done! Kinbot ${VERSION} is at http://127.0.0.1:4001`), result.stdout);
  assert.ok(m.log().includes("xdg-open http://127.0.0.1:4001/?welcome=1"));
});

test(
  "running the installer again without a choice keeps what was chosen on purpose; --runtime node is the way back and --runtime bun the way forward",
  posix,
  (t) => {
    const m = machine();
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const choice = () => readFileSync(path.join(m.home, ".kinbot", "runtime-choice"), "utf8");
    assert.equal(m.run().status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    // Back to Node on purpose, and from then on Node stays, with the wrapper the way it always was.
    assert.equal(m.run(["--runtime", "node"]).status, 0);
    assert.equal(m.wrapper(), wrapperText(m, "node"));
    assert.equal(choice(), "node\n");
    assert.equal(m.run().status, 0);
    for (const name of ["kinbot"]) assert.equal(m.wrapper(name), wrapperText(m, "node"), name);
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
    for (const name of ["kinbot"]) writeFileSync(path.join(m.bin, name), wrapperText(m, "node"));
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(m.wrapper(), wrapperText(m, "bun"));
    assert.ok(
      said(result.stdout).includes(
        "It ran on Node.js and runs on Bun now. To stay on Node.js: install.sh --runtime node.",
      ),
      result.stdout,
    );
    assert.equal(existsSync(path.join(m.home, ".kinbot", "runtime-choice")), false);
    // Once it is on Bun there is nothing to say, and a Node install that chose Node on purpose is never moved.
    assert.doesNotMatch(m.run().stdout, /rodava no Node\.js/);
    const chosen = machine();
    assert.equal(chosen.run(["--runtime", "node"]).status, 0);
    const again = chosen.run();
    assert.equal(chosen.wrapper(), wrapperText(chosen, "node"));
    assert.doesNotMatch(again.stdout, /rodava no Node\.js/);
  },
);

test(
  "through the Bun wrapper, Node chosen in runtime-choice or KINBOT_HOME/.env stays Node: `service install` writes Node and keeps the choice",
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
      const home = path.join(m.home, ".kinbot");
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
      const unit = readFileSync(path.join(config, "systemd", "user", "kinbot.service"), "utf8");
      assert.equal(runtimeInServiceFile(unit), "node", `${how}: the wrapper's runtime won over the choice\n${unit}`);
      assert.equal(readRuntimeChoice(home), "node", `${how}: the choice was overwritten`);
      assert.match(readFileSync(calls, "utf8"), /enable --now kinbot\.service/);
    }
  },
);

/** A real node to run (under Bun, one on PATH that isn't a version manager's shim, as on a Mac with vite-plus's node), or null. */
function realNode(): string | null {
  try {
    return stableRuntime("node");
  } catch {
    return null;
  }
}

// A Node the way fnm hands it out: a per-shell folder (wiped at reboot) whose `node` links to the version's real binary.
// The binaries are small scripts that run the real node, so each path can be told apart.
function fnmNode(m: ReturnType<typeof machine>, nodeBinary: string) {
  const make = (...parts: string[]) => {
    const file = path.join(m.root, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\nexec "${nodeBinary}" "$@"\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const stable = make("fnm", "node-versions", "v24.22.1", "installation", "bin", "node");
  const shell = path.join(m.root, "run", "fnm_multishells", "123_456", "bin");
  mkdirSync(shell, { recursive: true });
  symlinkSync(stable, path.join(shell, "node"));
  return { stable, shell, other: make("other", "bin", "node") };
}

test("fnm: the launcher never names the per-shell node, only the real one behind it", posix, (t) => {
  const m = machine({ node: false });
  const nodeBinary = realNode();
  if (!nodeBinary) return t.skip("needs a node on PATH that isn't a version manager's shim");
  if (!m.hasBun) return t.skip("needs bun on PATH");
  const fnm = fnmNode(m, nodeBinary);
  const env = { PATH: `${fnm.shell}${path.delimiter}${m.tools}` };
  const result = m.run(["--runtime", "node"], env);
  assert.equal(result.status, 0, result.stderr);
  for (const name of ["kinbot"]) {
    const text = m.wrapper(name);
    assert.doesNotMatch(text, /fnm_multishells/, name);
    assert.ok(text.includes(`exec "${fnm.stable}" `), `${name}: ${text}`);
  }
  // An older launcher that already holds the per-shell path (written before this fix) is repaired by running it again.
  writeFileSync(path.join(m.bin, "kinbot"), wrapperText(m, "node").replace(`${m.tools}/node`, `${fnm.shell}/node`));
  assert.equal(m.run(["--runtime", "node"], env).status, 0);
  assert.doesNotMatch(m.wrapper("kinbot"), /fnm_multishells/);
});

test("a stable Node an earlier launcher names is kept, whatever `node` is first on PATH today", posix, (t) => {
  const m = machine({ node: false });
  const nodeBinary = realNode();
  if (!nodeBinary) return t.skip("needs a node on PATH that isn't a version manager's shim");
  if (!m.hasBun) return t.skip("needs bun on PATH");
  const fnm = fnmNode(m, nodeBinary);
  assert.equal(
    m.run(["--runtime", "node"], { PATH: `${path.dirname(fnm.other)}${path.delimiter}${m.tools}` }).status,
    0,
  );
  assert.ok(m.wrapper().includes(`exec "${fnm.other}" `));
  // The next run starts from an fnm shell, and keeps the one already written.
  assert.equal(m.run(["--runtime", "node"], { PATH: `${fnm.shell}${path.delimiter}${m.tools}` }).status, 0);
  assert.ok(m.wrapper().includes(`exec "${fnm.other}" `), m.wrapper());
  // One that is gone is not kept: the PATH one's real binary replaces it.
  rmSync(fnm.other);
  assert.equal(m.run(["--runtime", "node"], { PATH: `${fnm.shell}${path.delimiter}${m.tools}` }).status, 0);
  assert.ok(m.wrapper().includes(`exec "${fnm.stable}" `), m.wrapper());
});

test(
  "T3 Code's desktop app is installed but closed: no second T3 as a service, the user is asked to open it",
  posix,
  (t) => {
    for (const t3Desktop of ["userdata", "launcher"] as const) {
      const m = machine({ t3Running: false, t3Cli: t3Desktop === "userdata", t3Desktop });
      if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
      const result = m.run();
      assert.equal(result.status, 1, `${t3Desktop}: ${result.stdout}`);
      assert.match(
        result.stderr,
        /T3 Code is installed but not open\. Open T3 Code and run this command again\./,
      );
      assert.ok(
        said(result.stdout).includes("T3 Code is installed but not open. Open T3 Code; waiting a little..."),
      );
      assert.equal(m.log().filter((line) => line.startsWith("t3 ")).length, 0, `${t3Desktop}: ${m.log()}`);
      assert.equal(m.log().filter((line) => line === "sleep 1").length, 3, "waits a little, as asked");
      assert.equal(existsSync(path.join(m.home, ".kinbot", "runtime")), false, "nothing of Kinbot is installed yet");
    }
  },
);

test("the closed desktop app is opened while the installer waits: it is used as it is, no service", posix, (t) => {
  const m = machine({ t3Running: false, t3Desktop: "userdata", t3Opens: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    said(result.stdout).includes("T3 Code is already running at http://t3.invalid:3773. Using it as it is."),
  );
  assert.deepEqual(m.log(), ["sleep 1", "kinbot up"]);
});

test("the desktop app is closed but its token is saved: Kinbot is installed without a T3 service", posix, (t) => {
  const m = machine({ t3Running: false, t3Desktop: "userdata", token: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const result = m.run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    said(result.stdout).includes(
      "T3 Code is still closed. Going on without it: Kinbot connects when you open T3 Code.",
    ),
  );
  assert.deepEqual(
    m.log().filter((line) => !line.startsWith("sleep")),
    ["kinbot up"],
  );
});

test("T3_URL in KINBOT_HOME/.env is where T3 Code is looked for; KINBOT_T3_URL still wins", posix, (t) => {
  const m = machine({ token: true });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  writeFileSync(path.join(m.home, ".kinbot", ".env"), 'PORT=3780\nT3_URL="http://t3-elsewhere.invalid:4000"\n');
  const result = m.run([], { KINBOT_T3_URL: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    m.fetched().includes("http://t3-elsewhere.invalid:4000/.well-known/t3/environment"),
    m.fetched().join("\n"),
  );
  assert.ok(
    said(result.stdout).includes(
      "T3 Code is already running at http://t3-elsewhere.invalid:4000. Using it as it is.",
    ),
  );
  assert.equal(m.run().status, 0);
  assert.equal(m.fetched().at(-2), "http://t3.invalid:3773/.well-known/t3/environment");
});

test(
  "T3_TOKEN_FILE in KINBOT_HOME/.env is the token file: a token there means no `t3` command is needed",
  posix,
  (t) => {
    const m = machine({ t3Cli: false });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    mkdirSync(path.join(m.home, ".kinbot"), { recursive: true });
    writeFileSync(path.join(m.home, "my-token"), "token\n");
    writeFileSync(path.join(m.home, ".kinbot", ".env"), `T3_TOKEN_FILE=${path.join(m.home, "my-token")}\n`);
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(m.log(), ["kinbot up"]);
    assert.equal(existsSync(path.join(m.bin, "t3")), false);
    // The same .env pointing at a file with nothing in it is no token.
    writeFileSync(path.join(m.home, "my-token"), "");
    assert.equal(m.run().status, 0);
    assert.ok(m.log().includes("t3-installer channel=stable"));
  },
);

test("lingering is asked for without a password prompt and without a terminal", posix, () => {
  const m = machine({ loginctl: "off" });
  assert.equal(m.run().status, 0);
  const who = spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim();
  assert.ok(m.log().includes(`loginctl --no-ask-password enable-linger ${who}`), m.log().join("\n"));
  assert.match(readFileSync(installSh, "utf8"), /--no-ask-password enable-linger "\$who" <\/dev\/null/);
});

// macOS (docs: CONTRIBUTING.md, "macOS"). The installer is run for real with a `uname` that answers Darwin, and the tools a Mac
// has instead (`open`, `shasum`, no `loginctl`). Nothing here runs on a Mac; it only proves what the script does there.
const mac = { arch: "arm64" } as const;

test(
  "Darwin: the browser opens through `open`, lingering is never asked for, and the Mac's own tools are used",
  posix,
  (t) => {
    const m = machine({ darwin: mac, loginctl: "off", browser: true, sha256sum: false });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const log = m.log();
    assert.ok(log.includes("open http://127.0.0.1:3780/?welcome=1"), log.join("\n"));
    assert.equal(
      log.some((line) => line.startsWith("loginctl")),
      false,
      "macOS has no linger",
    );
    assert.equal(
      log.some((line) => line.startsWith("xdg-open")),
      false,
    );
    // Without sha256sum the archive is checked with `shasum -a 256`, and it passes.
    assert.ok(
      log.some((line) => /^shasum -a 256 .*kinbot-0\.2\.0\.tar\.gz$/.test(line)),
      log.join("\n"),
    );
    // The Mac keeps Kinbot on while the user is logged in: the installer says so, in place of the linger line.
    const lines = said(result.stdout);
    assert.ok(
      lines.includes(
        "On a Mac, Kinbot runs while you are logged in. To keep it running, stay logged in and keep the Mac from sleeping (System Settings › Battery/Energy).",
      ),
      result.stdout,
    );
    assert.equal(
      lines.some((line) => /linger|Keeping Kinbot running/.test(line)),
      false,
    );
  },
);

test("Darwin: the PATH hint is the line for ~/.zprofile (or ~/.bash_profile for bash), ready to paste", posix, (t) => {
  const m = machine({ darwin: mac });
  if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
  const hint = (rc: string) => [
    "To use the kinbot command in a terminal, run the line below and open a new Terminal (or run " +
      m.bin +
      "/kinbot):",
    `  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${rc}`,
  ];
  const zsh = m.run([], { SHELL: "/bin/zsh" });
  assert.equal(zsh.status, 0, zsh.stderr);
  assert.deepEqual(
    said(zsh.stdout).filter((line) => /^To use the kinbot command|^ {2}echo/.test(line)),
    hint("~/.zprofile"),
  );
  const bash = m.run([], { SHELL: "/bin/bash" });
  assert.deepEqual(
    said(bash.stdout).filter((line) => /^To use the kinbot command|^ {2}echo/.test(line)),
    hint("~/.bash_profile"),
  );
  // Already on PATH: no hint at all.
  const onIt = m.run([], { PATH: `${m.tools}${path.delimiter}${m.bin}` });
  assert.equal(
    said(onIt.stdout).some((line) => /PATH/.test(line)),
    false,
  );
  // Linux keeps the sentence it always had.
  const linux = machine();
  assert.ok(said(linux.run().stdout).includes(pathHint(linux)));
});

test("a Bun installer that fails points to Homebrew on a Mac and keeps the unzip hint on Linux", posix, () => {
  for (const darwin of [mac, false] as const) {
    const m = machine({ bun: false, darwin });
    writeFileSync(path.join(m.root, "bun-installer.sh"), "#!/bin/bash\necho boom >&2\nexit 1\n");
    const result = m.run();
    assert.equal(result.status, 1);
    if (darwin) {
      assert.match(
        result.stderr,
        /kinbot install: the Bun installer failed\. Install Bun with Homebrew \(brew install oven-sh\/bun\/bun\) and run this command again\./,
      );
      assert.doesNotMatch(result.stderr, /dnf|apt/);
    } else {
      assert.match(
        result.stderr,
        /If unzip is missing, install it \(sudo dnf install unzip, or sudo apt install unzip\)/,
      );
    }
  }
});

test(
  "T3 Code's service that never answers: the hint is `t3 service status` on a Mac, systemctl on Linux",
  posix,
  (t) => {
    for (const darwin of [mac, false] as const) {
      const m = machine({ t3Running: false, t3Cli: true, darwin });
      if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
      // `t3 service install` works but T3 Code does not come up.
      writeFileSync(path.join(m.tools, "t3"), `#!/bin/sh\necho "t3 $*" >> "${m.root}/calls.log"\nexit 0\n`);
      const result = m.run();
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        darwin
          ? new RegExp(`T3 Code didn't answer at http://t3\\.invalid:3773\\. See: ${m.tools}/t3 service status\n`)
          : /See: systemctl --user status t3code\n/,
      );
    }
  },
);

// U2: T3 Code's installer has no `t3` for Intel Macs, so there the installer stops before running it.
test(
  "an Intel Mac with no t3, nothing answering and no desktop app stops before T3's installer, with the way out",
  posix,
  (t) => {
    const m = machine({ t3Running: false, t3Cli: false, darwin: { arch: "x86_64" } });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /kinbot install: this is an Intel Mac/);
    assert.match(result.stderr, /brew install --cask t3-code/);
    assert.match(result.stderr, /https:\/\/t3\.codes\/download/);
    assert.equal(
      m.fetched().some((url) => url.includes("t3-install.sh")),
      false,
      m.fetched().join("\n"),
    );
    assert.deepEqual(m.log(), [], "T3's installer never ran");
    assert.equal(existsSync(path.join(m.home, ".kinbot")), false, "Kinbot is not put on the machine");
  },
);

test(
  "an Intel Mac that already has T3 Code (answering, a `t3` command, or the desktop app being opened) goes on as before",
  posix,
  (t) => {
    const intel = { arch: "x86_64" } as const;
    // Answering, with a token: nothing of T3 is needed.
    const running = machine({ t3Running: true, t3Cli: false, token: true, darwin: intel });
    if (!running.hasNode || !running.hasBun) return t.skip("needs node and bun on PATH");
    assert.equal(running.run().status, 0);
    assert.deepEqual(running.log(), ["kinbot up"]);
    // A `t3` that is there: it starts the service.
    const cli = machine({ t3Running: false, t3Cli: true, darwin: intel });
    assert.equal(cli.run().status, 0);
    assert.deepEqual(cli.log(), ["t3 service install", "kinbot up"]);
    // The desktop app, closed: the installer waits for it to be opened, as it does everywhere. Its `t3` launcher is there.
    const app = machine({ t3Running: false, t3Cli: false, t3Desktop: "launcher", t3Opens: true, darwin: intel });
    const result = app.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(app.log(), ["sleep 1", "kinbot up"]);
    assert.equal(
      app.fetched().some((url) => url.includes("t3-install.sh")),
      false,
    );
  },
);

test(
  "an Intel shell under Rosetta on an Apple Silicon Mac runs T3's installer as arm64, and the Linux run does not",
  posix,
  (t) => {
    const m = machine({ t3Running: false, t3Cli: false, darwin: { arch: "x86_64", translated: true } });
    if (!m.hasNode || !m.hasBun) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.equal(result.status, 0, result.stderr);
    const log = m.log();
    assert.match(log[0] ?? "", /^arch -arm64 sh .*t3-install\.sh$/);
    assert.deepEqual(log.slice(1), ["t3-installer channel=stable", "t3 service install", "kinbot up"]);
    // Native Apple Silicon and Linux run it as plain `sh`.
    for (const darwin of [mac, false] as const) {
      const plain = machine({ t3Running: false, t3Cli: false, darwin });
      assert.equal(plain.run().status, 0);
      assert.deepEqual(plain.log(), ["t3-installer channel=stable", "t3 service install", "kinbot up"]);
    }
  },
);

test("a download cut short anywhere runs nothing", posix, () => {
  const lines = readFileSync(installSh, "utf8").split("\n");
  const cuts = [20, 40, 70, 100, 140, 180, 220, lines.length - 3, lines.length - 2].filter((n) => n < lines.length);
  for (const cut of cuts) {
    const m = machine({ browser: true });
    const result = m.run([], {}, lines.slice(0, cut).join("\n"));
    assert.equal(result.stdout, "", `cut at line ${cut}: ${result.stdout}`);
    assert.deepEqual(m.fetched(), [], `cut at line ${cut}`);
    assert.deepEqual(m.log(), [], `cut at line ${cut}`);
    nothingWritten(m);
  }
  // Whole, it runs: the last line is the call.
  assert.equal(lines.filter(Boolean).at(-1), 'main "$@"');
});

test("install.sh stays valid POSIX sh", posix, () => {
  for (const shell of ["/bin/sh", onPath("dash"), onPath("bash")].filter((s): s is string => !!s)) {
    const result = spawnSync(shell, ["-n", installSh], { encoding: "utf8" });
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
  }
  // macOS runs `sh` as bash 3.2 in POSIX mode.
  const bash = onPath("bash");
  if (bash) assert.equal(spawnSync(bash, ["--posix", "-n", installSh], { encoding: "utf8" }).status, 0);
});

// install.ps1 can't run here (no PowerShell). What can be checked is that the launcher it writes for Node is the text
// it always was (now `KINBOT_RUNTIME = "node"`'s output), and that the runtime handling is there and mirrors install.sh.
test("install.ps1: the Node launcher is the one it always was", () => {
  const text = readFileSync(installPs1, "utf8").replace(/\r\n/g, "\n");
  assert.ok(
    text.includes(`    @"
@echo off
set KINBOT_HOME=$HomeDir
"$nodeExe" "%KINBOT_HOME%\\runtime\\current\\server\\cli.mjs" %*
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
      'set KINBOT_HOME=$HomeDir\n"$bunExe" --no-env-file "%KINBOT_HOME%\\runtime\\current\\server\\cli.mjs" %*',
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

test("the README sends people to Kinbot's own releases and installer, not Kinbot's", () => {
  const readme = readFileSync(path.join(here, "..", "README.md"), "utf8");
  assert.doesNotMatch(readme, /swk-tools\/kinbot\/releases/);
  assert.match(readme, /github\.com\/nitoba\/kinbot\/releases/);
  assert.match(readme, /raw\.githubusercontent\.com\/nitoba\/kinbot\/main\/install\.sh/);
});

// ---- Kinbot and Threebot on one machine: Kinbot never touches Threebot's folder, service, launcher or settings ----

/** Every file and folder under `dir`, with what the files hold: two trees are the same when these are equal. */
const treeOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: false })
    .map((name) => String(name))
    .toSorted()
    .map(
      (name) =>
        `${name} ${lstatSync(path.join(dir, name)).isFile() ? readFileSync(path.join(dir, name), "utf8") : "dir"}`,
    );

test(
  "with a real Threebot installed, the installer leaves its folder, service, launcher and settings alone and installs beside it",
  posix,
  (t) => {
    const m = machine({ bun: false, t3Running: false, t3Cli: false, loginctl: "off" });
    if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
    const threebot = path.join(m.home, ".threebot");
    const units = path.join(m.home, ".config", "systemd", "user");
    mkdirSync(path.join(threebot, "bots", "mine"), { recursive: true });
    mkdirSync(path.join(threebot, "runtime", "versions", "0.1.36"), { recursive: true });
    writeFileSync(path.join(threebot, "bots", "mine", "notes.md"), "hello\n");
    writeFileSync(path.join(threebot, ".env"), "PORT=3780\n");
    writeFileSync(path.join(threebot, "threebot.db"), "threebot's own database");
    mkdirSync(units, { recursive: true });
    writeFileSync(
      path.join(units, "threebot.service"),
      "[Unit]\nDescription=Threebot\n[Service]\nExecStart=/usr/bin/true\n",
    );
    mkdirSync(m.bin, { recursive: true });
    writeFileSync(path.join(m.bin, "threebot"), "#!/bin/sh\n# Written by the Threebot installer\n", { mode: 0o755 });
    const before = [treeOf(threebot), treeOf(units), readFileSync(path.join(m.bin, "threebot"), "utf8")];
    // Its settings are not Kinbot's: they are not read, whatever they say.
    const result = m.run([], {
      THREEBOT_HOME: path.join(m.root, "elsewhere"),
      THREEBOT_VERSION: "9.9.9",
      THREEBOT_INSTALL_BIN_DIR: path.join(m.root, "other-bin"),
      THREEBOT_RELEASE_BASE_URL: "https://threebot.invalid/dl",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual([treeOf(threebot), treeOf(units), readFileSync(path.join(m.bin, "threebot"), "utf8")], before);
    assert.equal(existsSync(path.join(m.home, ".kinbot", "runtime", "current")), true, "Kinbot is in its own folder");
    assert.match(m.wrapper(), /KINBOT_HOME=/);
    assert.doesNotMatch(m.wrapper(), /threebot/i);
    assert.equal(existsSync(path.join(m.root, "elsewhere")), false);
    assert.equal(existsSync(path.join(m.root, "other-bin")), false);
    assert.equal(
      m.fetched().some((url) => /threebot|9\.9\.9/.test(url)),
      false,
      "nothing was fetched under a Threebot name",
    );
    assert.equal(
      spawnSync("grep", ["-ril", "threebot", path.join(m.home, ".kinbot")], { encoding: "utf8" }).stdout.trim(),
      "",
      "nothing Kinbot wrote names Threebot",
    );
  },
);

test(
  "another program answering on Kinbot's port (a Threebot, say) is not 'Kinbot already running': nothing is started, and the way out is said",
  posix,
  (t) => {
    const m = machine({
      bun: false,
      t3Running: false,
      t3Cli: false,
      loginctl: "off",
      gateway: "0.1.36",
      stranger: true,
    });

    for (const [what, exit] of [
      ["a raw TCP listener", 52],
      ["an HTTP server that 404s", 22],
    ] as const) {
      test(
        `another program holding Kinbot's port with no JSON health (${what}) stops the install before \`kinbot up\``,
        posix,
        (context) => {
          const box = machine({ bun: false, t3Running: false, t3Cli: false, loginctl: "off", listener: exit });
          if (!box.hasNode || !real("bun")) return context.skip("needs node and bun on PATH");
          const result = box.run();
          assert.notEqual(result.status, 0, result.stdout);
          assert.match(result.stderr + result.stdout, /port 3780 is already used by another program/);
          assert.equal(
            box.log().some((line) => line.startsWith("kinbot ")),
            false,
            "`kinbot up` never ran",
          );
        },
      );
    }
    if (!m.hasNode || !real("bun")) return t.skip("needs node and bun on PATH");
    const result = m.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr + result.stdout, /port 3780 is already used by another program/);
    assert.match(result.stderr + result.stdout, /PORT=3790/);
    assert.equal(
      m.log().some((line) => line.startsWith("kinbot ")),
      false,
      "`kinbot up` never ran",
    );
  },
);
