// What Kinbot does differently on a Mac, proven on Linux with the platform passed in and `launchctl` faked
// (CONTRIBUTING.md, "macOS"; nothing here runs on a Mac).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

import path from "node:path";
import { test } from "node:test";
import { startLaunchdJob } from "./launchd.mts";
import { usualDirs } from "./providers-cli.mts";
import { describeLaunchd, launchdIfMac, launchdStatus, loginNote } from "./service-status.mts";
import { launchdPlist, serviceSpec } from "./service.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end
import { needsPosixService } from "./test-platform.mts";

const base = {
  runtime: "bun",
  bin: "/Users/me/.bun/bin/bun",
  cli: "/Users/me/.kinbot/runtime/current/server/cli.mjs",
  home: "/Users/me/.kinbot",
} as const;
const dirsOf = (pathEnv: string) => pathEnv.split(path.delimiter);

// ---------- U7: Homebrew on PATH ----------

test("a Mac's service PATH has Homebrew's folder, and Linux and Windows do not", () => {
  const darwin = dirsOf(serviceSpec({ ...base, pathEnv: "/Users/me/.local/bin", platform: "darwin" }).env.PATH);
  assert.deepEqual(darwin, [
    "/Users/me/.bun/bin",
    "/Users/me/.local/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ]);
  const linux = dirsOf(serviceSpec({ ...base, pathEnv: "/home/me/.local/bin", platform: "linux" }).env.PATH);
  assert.deepEqual(linux, ["/Users/me/.bun/bin", "/home/me/.local/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
  assert.equal(linux.includes("/opt/homebrew/bin"), false);
  const windows = dirsOf(serviceSpec({ ...base, pathEnv: "C:\\bin", platform: "win32" }).env.PATH);
  assert.equal(windows.includes("/opt/homebrew/bin"), false);
  assert.equal(windows.includes("/usr/bin"), false);
});

test("Homebrew's folder is not repeated when the user's PATH already has it, and the launchd plist carries it", () => {
  const spec = serviceSpec({
    ...base,
    pathEnv: ["/opt/homebrew/bin", "/usr/bin"].join(path.delimiter),
    platform: "darwin",
  });
  assert.equal(dirsOf(spec.env.PATH).filter((dir) => dir === "/opt/homebrew/bin").length, 1);
  const bare = serviceSpec({ ...base, pathEnv: "", platform: "darwin" });
  assert.match(launchdPlist(bare), /<key>PATH<\/key><string>[^<]*\/opt\/homebrew\/bin[^<]*<\/string>/);
});

test(
  "the folders a provider's CLI is looked for in: Homebrew's only on a Mac, the others as before",
  needsPosixService,
  () => {
    const home = "/Users/me";
    assert.deepEqual(usualDirs(home, "darwin"), [
      "/Users/me/.local/bin",
      "/Users/me/.bun/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
    ]);
    assert.deepEqual(usualDirs(home, "linux"), [
      "/Users/me/.local/bin",
      "/Users/me/.bun/bin",
      "/usr/local/bin",
      "/usr/bin",
    ]);
    assert.deepEqual(usualDirs(home), usualDirs(home, process.platform));
  },
);

// ---------- U8: what launchd says about the service ----------

const domain = "gui/501";
const label = "tools.kinbot.gateway";
/** `launchctl print` as macOS writes it: the job's own fields one tab in, and blocks of their own (with fields of their own) deeper. */
const printed = (state: string, extra = "") => `${domain}/${label} = {
\tactive count = 1
\tpath = /Users/me/Library/LaunchAgents/${label}.plist
\ttype = LaunchAgent
\tstate = ${state}
\tprogram = /Users/me/.bun/bin/bun
\targuments = {
\t\t/Users/me/.bun/bin/bun
\t\t--no-env-file
\t\t/Users/me/.kinbot/runtime/current/server/cli.mjs
\t\tserve
\t}
\tendpoints = {
\t\t"tools.kinbot.gateway" = {
\t\t\tport = 0x1234
\t\t\tstate = active
\t\t\tpid = 99999
\t\t}
\t}
${extra}}
`;
function fakeLaunchctl(answer: () => string) {
  const calls: string[] = [];
  const exec = async (command: string, args: string[]) => {
    calls.push(`${command} ${args.join(" ")}`);
    return answer();
  };
  return { calls, exec };
}
const refused = (code: number, text: string) => () => {
  throw Object.assign(new Error(`launchctl print gui/501/${label} failed (${code}): ${text}`), { code });
};

test("a loaded job: its own state and pid are read, not the ones of the blocks inside it", async () => {
  const l = fakeLaunchctl(() => printed("running", "\tpid = 4321\n\tlast exit status = 0\n"));
  const status = await launchdStatus({ label, domain, exec: l.exec });
  assert.deepEqual(status, { loaded: true, state: "running", pid: 4321, lastExit: "0" });
  assert.deepEqual(l.calls, [`launchctl print ${domain}/${label}`]);
  assert.equal(describeLaunchd(status), "running (pid 4321)");
});

test("a job launchd gave up on shows its state and the exit status; one with no pid shows none", async () => {
  const l = fakeLaunchctl(() => printed("not running", "\tlast exit status = 78\n"));
  const status = await launchdStatus({ label, domain, exec: l.exec });
  assert.deepEqual(status, { loaded: true, state: "not running", pid: null, lastExit: "78" });
  assert.equal(describeLaunchd(status), "not running (last exit status 78)");
  const waiting = await launchdStatus({ label, domain, exec: fakeLaunchctl(() => printed("waiting")).exec });
  assert.equal(describeLaunchd(waiting), "waiting");
});

test("a job that is not loaded, or a launchd that can't be asked, is told apart", async () => {
  const missing = await launchdStatus({
    label,
    domain,
    exec: fakeLaunchctl(refused(113, `Could not find service "${label}" in domain for user gui: 501`)).exec,
  });
  assert.equal(missing.loaded, false);
  assert.equal(missing.loaded === false && missing.reason, "not-loaded");
  assert.equal(describeLaunchd(missing), "not loaded by launchd; run `kinbot service install` to load it");
  // An ssh session with no screen: there is no gui domain to ask.
  const noScreen = await launchdStatus({
    label,
    domain,
    exec: fakeLaunchctl(refused(125, "Domain does not support specified action")).exec,
  });
  assert.equal(noScreen.loaded === false && noScreen.reason, "unreachable");
  assert.match(
    describeLaunchd(noScreen),
    /^launchd did not answer \(launchctl print gui\/501\/tools\.kinbot\.gateway failed \(125\)/,
  );
});

test(
  "only a Mac with the service installed is asked; Linux and a Mac without it never run launchctl",
  needsPosixService,
  async () => {
    const l = fakeLaunchctl(() => printed("running", "\tpid = 7\n"));
    assert.equal(await launchdIfMac({ platform: "linux", installed: true, label, exec: l.exec }), null);
    assert.equal(await launchdIfMac({ platform: "win32", installed: true, label, exec: l.exec }), null);
    assert.equal(await launchdIfMac({ platform: "darwin", installed: false, label, exec: l.exec }), null);
    assert.deepEqual(l.calls, []);
    const mac = await launchdIfMac({ platform: "darwin", installed: true, label, exec: l.exec });
    assert.deepEqual(mac, { loaded: true, state: "running", pid: 7, lastExit: null });
    assert.equal(l.calls.length, 1);
    assert.match(l.calls[0]!, /^launchctl print gui\/\d+\/tools\.kinbot\.gateway$/);
  },
);

test("`kinbot up` says how to keep Kinbot on: linger on Linux as before, staying logged in on a Mac", () => {
  assert.equal(
    loginNote("linux"),
    "On a server, run `loginctl enable-linger $USER` so it keeps running after you log out.",
  );
  assert.match(loginNote("darwin") ?? "", /^On a Mac, Kinbot runs while you are logged in\./);
  assert.equal(loginNote("win32"), null);
});

// The plist launchd reads is XML that has to parse as a property list; Python's plistlib is the reader at hand on Linux.
const python = spawnSync("python3", ["--version"]).status === 0;
const plistOf = (text: string) => {
  const result = spawnSync(
    "python3",
    ["-I", "-c", "import json,plistlib,sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))"],
    { input: text, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, unknown>;
};

test(
  "the service plist parses as a property list, with what launchd needs, even for awkward paths",
  { skip: needsPosixService.skip || (!python && "needs python3") },
  () => {
    const spec = serviceSpec({ ...base, pathEnv: "/Users/me/.local/bin", platform: "darwin" });
    const plist = plistOf(launchdPlist(spec));
    assert.equal(plist.Label, label);
    assert.deepEqual(plist.ProgramArguments, [spec.bin, ...spec.args, spec.cli, "serve"]);
    assert.equal(plist.RunAtLoad, true);
    assert.equal(plist.KeepAlive, true);
    assert.equal(plist.ThrottleInterval, 5);
    assert.equal(plist.StandardOutPath, "/Users/me/.kinbot/logs/gateway.log");
    const env = plist.EnvironmentVariables as Record<string, string>;
    assert.ok(env.PATH?.split(":").includes("/opt/homebrew/bin"), env.PATH);
    assert.equal(env.KINBOT_SERVICE, "1");
    // Characters XML treats as its own survive the trip.
    const odd = serviceSpec({
      ...base,
      cli: "/Users/A & B/<x>/cli.mjs",
      home: "/Users/A & B/.kinbot",
      pathEnv: "",
      platform: "darwin",
    });
    const oddPlist = plistOf(launchdPlist(odd));
    assert.deepEqual(oddPlist.ProgramArguments, [odd.bin, ...odd.args, odd.cli, "serve"]);
    assert.equal(oddPlist.WorkingDirectory, "/Users/A & B/.kinbot");
  },
);

test(
  "the one-shot launchd job (the Bun migration helper) writes a plist that parses too",
  { skip: !python && "needs python3" },
  async () => {
    const dir = testDir("kb-plist-");
    try {
      const file = path.join(dir, "jobs", `${label}.migrate.plist`);
      await startLaunchdJob({
        domain,
        label: `${label}.migrate`,
        file,
        exec: async () => "",
        sleep: async () => {},
        args: ["/Users/me/.bun/bin/bun", "--no-env-file", "/Users/me/cli.mjs", "service", "migrate"],
        env: { PATH: "/opt/homebrew/bin:/usr/bin", NOTE: `a "quoted" & <odd> value` },
        workdir: "/Users/me/.kinbot",
        log: path.join(dir, "logs", "migrate.log"),
      });
      const plist = plistOf(readFileSync(file, "utf8"));
      assert.equal(plist.Label, `${label}.migrate`);
      assert.equal(plist.KeepAlive, false);
      assert.equal(plist.RunAtLoad, true);
      assert.equal((plist.EnvironmentVariables as Record<string, string>).NOTE, `a "quoted" & <odd> value`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
