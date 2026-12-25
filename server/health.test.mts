// The Health page's checks, the service PATH diagnosis and fix, the 5-second deadline and the routes over real HTTP
// (issue #69). Nothing here runs a real provider, a real service manager or T3: every program is a file in a temp folder.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  chmodSync,
  existsSync as existsSyncOf,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "./testdirs.mts"; // The real path: macOS's /var is a link
import path from "node:path";
import { afterEach, test } from "node:test";
import { healthNeeds, isCheckId, issueCount, summaryLine, worstState, type HealthCheck } from "../shared/health.mts";
import { guardBinaries } from "./binaries.mts";
import { addFolderToService, createHealthRoutes, type ServiceControl } from "./health-routes.mts";
import { candidateDirs, dropInSettingPath, searchCommand, withDirOnPath } from "./health-path.mts";
import { macReloadScript, scheduleRestart } from "./health-service.mts";
import { createGatewayHealth } from "./health-wire.mts";
import { requestIsRemote } from "./providers-routes.mts";
import { ACTION_LOG_DB } from "./action-log.mts";
import { setAsideFiles } from "./health-aside.mts";
import {
  createHealth,
  foldersChecks,
  providerChecks,
  pushChecks,
  remoteChecks,
  serviceChecks,
  t3Checks,
  unanswered,
  withDeadline,
  type Source,
  type SourceDeps,
} from "./health.mts";
import type { Provider } from "./providers.mts";
import { launchdPlist, serviceSpec, systemdUnit } from "./service.mts";
import { needsPosixService } from "./test-platform.mts";

const roots: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-health-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  guardBinaries(undefined);
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** An executable named `name` in `dir`, standing for a provider's command. */
function plant(dir: string, name: string) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, 0o755);
  return file;
}

const provider = (patch: Partial<Provider> = {}): Provider => ({
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  installed: true,
  version: "2.1.0",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: true,
  auth: "authenticated",
  account: { email: "sample@example.invalid", label: null, type: null },
  canSignOut: false,
  canAddAnother: false,
  canRemove: false,
  canInstall: false,
  signIn: "cli",
  task: null,
  ...patch,
});

function deps(patch: Partial<SourceDeps> & { home: string }): SourceDeps {
  return {
    platform: "linux",
    servicePath: () => "/usr/local/bin:/usr/bin:/bin",
    service: async () => ({ managed: true, installed: true, linger: true, detail: "" }),
    t3Config: async () => ({ environment: { serverVersion: "0.1.27" } }),
    t3Range: null,
    version: "0.2.0",
    providers: async () => [provider()],
    push: async () => ({ devices: 1 }),
    access: async () => ({}),
    mayUse: () => true,
    ...patch,
  };
}

// --- the command is where a terminal finds it and the service doesn't (acceptance: names exactly that) --------------------

test("a provider's command outside the service's PATH is named, with its folder and the one fix", async () => {
  const home = temp();
  const file = plant(path.join(home, ".bun", "bin"), "claude");
  const [row] = await providerChecks(deps({ home, providers: async () => [provider()] }));
  assert.equal(row.id, "provider:claudeAgent");
  assert.equal(row.state, "problem");
  assert.match(row.message, /command \(claude\) is in ~[\\/]\.bun[\\/]bin/);
  assert.match(row.message, /background service can't see that folder/);
  assert.deepEqual(row.action, {
    id: "fix-path",
    label: "Add the folder",
    param: path.join(home, ".bun", "bin"),
    confirm: row.action?.confirm,
  });
  assert.ok(row.action?.confirm?.includes("restart"));
  assert.ok(row.detail?.includes(file));
  assert.ok(row.detail?.includes("/usr/local/bin:/usr/bin:/bin"), "the PATH the service looks in is shown");
});

test("with the command on the service's PATH the same provider is fine", async () => {
  const home = temp();
  const bin = path.join(home, ".bun", "bin");
  plant(bin, "claude");
  const [row] = await providerChecks(deps({ home, servicePath: () => [bin, "/usr/bin"].join(path.delimiter) }));
  assert.equal(row.state, "ok");
  assert.equal(row.message, "Claude is ready, signed in as sample@example.invalid.");
  assert.equal(row.action, undefined);
});

test("a command installed through fnm is found in its real folder, never in the per-shell one", async () => {
  const home = temp();
  const real = path.join(home, ".local", "share", "fnm", "node-versions", "v22.5.0", "installation", "bin");
  plant(real, "codex");
  const older = path.join(home, ".local", "share", "fnm", "node-versions", "v20.1.0", "installation", "bin");
  plant(older, "codex");
  const search = searchCommand("codex", { servicePath: "/usr/bin", home, platform: "linux", env: {} });
  assert.equal(search.kind, "elsewhere");
  assert.equal(search.kind === "elsewhere" && search.dir, real, "the newest version wins");
  const dirs = candidateDirs(home, { platform: "linux", env: {} });
  assert.ok(!dirs.some((dir) => dir.includes("fnm_multishells")));
  const row = (
    await providerChecks(
      deps({ home, providers: async () => [provider({ id: "codex", driver: "codex", name: "Codex" })] }),
    )
  )[0];
  assert.match(
    row.message,
    /Codex's command \(codex\) is in ~[\\/]\.local[\\/]share[\\/]fnm[\\/]node-versions[\\/]v22\.5\.0[\\/]installation[\\/]bin/,
  );
});

test("a folder bots can change is named but never offered while bots are isolated", async () => {
  const home = temp();
  plant(path.join(home, ".bun", "bin"), "claude");
  const [row] = await providerChecks(deps({ home, mayUse: () => false }));
  assert.equal(row.state, "problem");
  assert.equal(row.action, undefined, "no one-click fix for a folder a bot can write");
  assert.match(row.detail ?? "", /won't run from it while bots are isolated/);
});

test("signed out, not installed, off: each says what it means and has one action", async () => {
  const home = temp();
  const rows = await providerChecks(
    deps({
      home,
      servicePath: () => "/usr/bin",
      providers: async () => [
        provider({ signedIn: false, auth: "unauthenticated" }),
        provider({ id: "codex", driver: "codex", name: "Codex", installed: false, canInstall: true }),
        provider({ id: "cursor", driver: "cursor", name: "Grok Build", enabled: false }),
      ],
    }),
  );
  assert.equal(rows.length, 2, "a provider that is turned off is not a problem");
  const [signedOut, missing] = rows;
  assert.equal(signedOut.message, "Claude is installed but not signed in, so bots can't use it yet.");
  assert.deepEqual(signedOut.action, { id: "sign-in", label: "Sign in", param: "claudeAgent" });
  assert.equal(missing.message, "Codex isn't installed on this computer, so bots can't use it.");
  assert.deepEqual(missing.action, { id: "install", label: "Install", param: "codex" });
});

test("no provider turned on is one problem with a way to the list", async () => {
  const [row] = await providerChecks(deps({ home: temp(), providers: async () => [provider({ enabled: false })] }));
  assert.equal(row.state, "problem");
  assert.equal(row.action?.id, "open-providers");
});

// --- the systemd file's PATH (acceptance: fnm and Bun installs) --------------------------------------------------------

test("the systemd unit's frozen PATH loses the fnm and Bun folders, and the fix adds one at the END", () => {
  const home = "/home/sample";
  // The shell had fnm's per-shell folder and Bun's on its PATH when the service was installed: the first is dropped for good.
  const spec = serviceSpec({
    cli: "/home/sample/.kinbot/cli.mjs",
    home: `${home}/.kinbot`,
    bin: "/home/sample/.bun/bin/bun",
    pathEnv: "/run/user/1000/fnm_multishells/123_456/bin:/usr/local/bin:/usr/bin",
    platform: "linux",
  });
  const unit = systemdUnit(spec);
  const line = /^Environment="?PATH=(.*?)"?$/m.exec(unit)?.[1] ?? "";
  assert.ok(!line.includes("fnm_multishells"), "the per-shell folder never reaches the service");
  assert.ok(line.includes("/home/sample/.bun/bin"), "Bun's own folder is on it because the runtime lives there");
  const fnm = `${home}/.local/share/fnm/node-versions/v22.5.0/installation/bin`;
  const fixed = withDirOnPath(unit, fnm, "systemd");
  assert.ok(fixed);
  const next = /^Environment="?PATH=(.*?)"?$/m.exec(fixed)?.[1] ?? "";
  assert.equal(next, `${line}:${fnm}`);
  assert.equal(next.split(":").at(-1), fnm, "the folder is last");
  assert.ok(
    next.split(":").indexOf("/usr/bin") < next.split(":").indexOf(fnm),
    "so it can never shadow /usr/bin's node or git",
  );
  assert.equal(withDirOnPath(fixed, fnm, "systemd"), fixed, "asking again changes nothing");
  assert.equal(
    fixed.replace(/^Environment="?PATH=.*$/m, ""),
    unit.replace(/^Environment="?PATH=.*$/m, ""),
    "only the PATH line differs",
  );
});

test("a folder with a space keeps the unit's quoting, and a % is written as %% (systemd's specifier)", () => {
  const spec = serviceSpec({ cli: "/c.mjs", home: "/h", bin: "/usr/bin/bun", pathEnv: "/usr/bin", platform: "linux" });
  const unit = withDirOnPath(systemdUnit(spec), "/home/a b/.volta/bin", "systemd")!;
  assert.match(unit, /^Environment="PATH=[^"]*:\/home\/a b\/\.volta\/bin"$/m);
  const percent = withDirOnPath(systemdUnit(spec), "/opt/100%/bin", "systemd")!;
  assert.match(percent, /^Environment=PATH=.*:\/opt\/100%%\/bin$/m, "systemd would read a lone % as a specifier");
  assert.equal(withDirOnPath(percent, "/opt/100%/bin", "systemd"), percent, "already there: the %% is understood as %");
  assert.equal(withDirOnPath("[Service]\nExecStart=/x\n", "/a", "systemd"), null, "no PATH line: the caller says so");
});

test("a plist is edited at the end too, and its entities (&apos;, &#39;, &amp;) are read and written back right", () => {
  const plist = launchdPlist(
    serviceSpec({ cli: "/c.mjs", home: "/h", bin: "/usr/local/bin/bun", pathEnv: "/usr/bin", platform: "darwin" }),
  );
  const mac = withDirOnPath(plist, "/Users/a/.volta/bin", "launchd")!;
  assert.match(mac, /<key>PATH<\/key><string>[^<]*:\/Users\/a\/\.volta\/bin<\/string>/);
  const odd = plist.replace(/(<key>PATH<\/key><string>)[^<]*/, "$1/Users/o&apos;brien/bin:/Users/x&#39;y/bin:/a&amp;b");
  const edited = withDirOnPath(odd, "/Users/o'brien/bin", "launchd")!;
  assert.equal(edited, odd, "&apos; is the same folder as the ' that was asked for");
  const more = withDirOnPath(odd, "/Users/a/.fnm/bin", "launchd")!;
  const value = /<key>PATH<\/key><string>([^<]*)<\/string>/.exec(more)![1];
  assert.ok(!value.includes("&amp;apos;") && !value.includes("&amp;amp;"), "nothing is encoded twice");
  assert.equal(withDirOnPath(odd, "/Users/x'y/bin", "launchd"), odd, "&#39; is read too");
  assert.equal(withDirOnPath(odd, "/a&b", "launchd"), odd, "and &amp;");
});

test("a drop-in that sets PATH is found, because it wins over the unit", () => {
  const home = temp();
  const unit = path.join(home, "kinbot.service");
  writeFileSync(unit, "[Service]\n");
  assert.equal(dropInSettingPath(unit), null);
  mkdirSync(`${unit}.d`);
  writeFileSync(path.join(`${unit}.d`, "10-other.conf"), "[Service]\nEnvironment=FOO=1\n");
  assert.equal(dropInSettingPath(unit), null, "other settings don't count");
  writeFileSync(path.join(`${unit}.d`, "20-path.conf"), '[Service]\nEnvironment="PATH=/x:/usr/bin"\n');
  assert.equal(dropInSettingPath(unit), path.join(`${unit}.d`, "20-path.conf"));
});

/**
 * A service the test controls: the person's home is `home`, Kinbot's own is a different folder (`home/data`), as in
 * production (`~` and `~/.kinbot`). Every step of the service manager is recorded in `calls`.
 */
function control(home: string, over: Partial<ServiceControl> = {}, platform: NodeJS.Platform = "linux") {
  const unitFile = path.join(home, "kinbot.service");
  const calls: string[] = [];
  const spec = serviceSpec({
    cli: "/c.mjs",
    home: path.join(home, ".kinbot"),
    bin: "/usr/bin/bun",
    pathEnv: "/usr/bin",
    platform,
  });
  writeFileSync(unitFile, systemdUnit(spec));
  const service: ServiceControl = {
    home: path.join(home, "data"),
    userHome: home,
    platform,
    env: {},
    file: () => unitFile,
    installed: () => true,
    reload: async () => void calls.push("reload"),
    verify: async (dir) => void calls.push(`verify:${dir}`),
    restart: async () => void calls.push("restart"),
    managed: () => true,
    ...over,
  };
  return { service, unitFile, calls };
}

const fnmBin = (home: string) =>
  path.join(home, ".local", "share", "fnm", "node-versions", "v22.5.0", "installation", "bin");

test(
  "adding the folder rewrites the unit at the end of its PATH, keeps the old one, and the command is then found",
  needsPosixService,
  async () => {
    const home = temp();
    const dir = fnmBin(home);
    plant(dir, "claude");
    const { service, unitFile } = control(home);
    const before = readFileSync(unitFile, "utf8");
    const result = await addFolderToService(dir, service);
    assert.deepEqual(result, { changed: true, file: unitFile, target: unitFile, previous: before });
    const after = readFileSync(unitFile, "utf8");
    assert.notEqual(after, before);
    const kept = readdirSync(path.join(home, "data", "runtime", "backups", "service"));
    assert.equal(kept.length, 1, "the copy is kept under Kinbot's own folder, not the person's home");
    assert.equal(readFileSync(path.join(home, "data", "runtime", "backups", "service", kept[0]), "utf8"), before);
    // What the service will see after its restart: the PATH line of the new file.
    const nextPath = /^Environment="?PATH=(.*?)"?$/m.exec(after)![1];
    assert.equal(searchCommand("claude", { servicePath: nextPath, home, platform: "linux", env: {} }).kind, "on-path");
    assert.equal((await addFolderToService(dir, service)).changed, false);
  },
);

test("the folders are looked for in the person's home, never in Kinbot's own folder", async () => {
  const home = temp();
  const dir = fnmBin(home);
  plant(dir, "claude");
  const { service } = control(home);
  // Pointing the lookup at Kinbot's folder (the old bug: `~/.kinbot`) finds nothing, and the person's folder is refused.
  await assert.rejects(addFolderToService(dir, { ...service, userHome: service.home }), {
    status: 400,
    message: /isn't one Kinbot looks in/,
  });
  assert.equal((await addFolderToService(dir, service)).changed, true);
});

test("only a folder that Kinbot looks in and that holds a provider's command can be added", async () => {
  const home = temp();
  const { service } = control(home);
  await assert.rejects(addFolderToService("relative/bin", service), { status: 400 });
  await assert.rejects(addFolderToService("/etc", service), { status: 400, message: /isn't one Kinbot looks in/ });
  const empty = path.join(home, ".bun", "bin");
  mkdirSync(empty, { recursive: true });
  await assert.rejects(addFolderToService(empty, service), {
    status: 400,
    message: /None of the AI providers' commands/,
  });
});

test("while bots are isolated a folder they can write is refused", async () => {
  const home = temp();
  const dir = path.join(home, ".bun", "bin");
  plant(dir, "claude");
  guardBinaries({ isolated: () => true, locked: () => ({ dirs: [], files: [] }) });
  const { service, unitFile } = control(home);
  const before = readFileSync(unitFile, "utf8");
  await assert.rejects(addFolderToService(dir, service), { status: 409, message: /Bots can change/ });
  assert.equal(readFileSync(unitFile, "utf8"), before, "the unit was not touched");
});

test("no service on this computer: nothing is written", async () => {
  const home = temp();
  const dir = path.join(home, ".bun", "bin");
  plant(dir, "claude");
  const { service } = control(home);
  await assert.rejects(addFolderToService(dir, { ...service, installed: () => false }), {
    status: 409,
    message: /isn't installed as a background service/,
  });
});

test(
  "a service file that is a link is edited where it really is, and the link stays a link",
  needsPosixService,
  async () => {
    const home = temp();
    const dir = path.join(home, ".bun", "bin");
    plant(dir, "claude");
    const { service, unitFile } = control(home);
    const real = path.join(home, "dotfiles-kinbot.service");
    writeFileSync(real, readFileSync(unitFile));
    rmSync(unitFile);
    symlinkSync(real, unitFile);
    const edit = await addFolderToService(dir, service);
    assert.equal(edit.changed, true);
    assert.equal(edit.target, real);
    assert.ok(lstatSync(unitFile).isSymbolicLink(), "the link was not replaced by a file");
    assert.ok(readFileSync(real, "utf8").includes(dir), "the real file has the folder");
  },
);

test("a drop-in that sets PATH makes the edit refuse with the file's name, and touches nothing", async () => {
  const home = temp();
  const dir = path.join(home, ".bun", "bin");
  plant(dir, "claude");
  const { service, unitFile } = control(home);
  mkdirSync(`${unitFile}.d`);
  writeFileSync(path.join(`${unitFile}.d`, "path.conf"), "[Service]\nEnvironment=PATH=/x\n");
  const before = readFileSync(unitFile, "utf8");
  await assert.rejects(addFolderToService(dir, service), {
    status: 409,
    message: /path\.conf sets the service's PATH and wins/,
  });
  assert.equal(readFileSync(unitFile, "utf8"), before);
});

test("Windows has no button: the edit refuses, and the row says to run `kinbot service install`", async () => {
  const home = temp();
  const dir = path.join(home, ".bun", "bin");
  plant(dir, "claude");
  const { service } = control(home, {}, "win32");
  await assert.rejects(addFolderToService(dir, service), { status: 409, message: /kinbot service install/ });
  const [row] = await providerChecks(deps({ home, platform: "win32", providers: async () => [provider()] }));
  assert.equal(row.state, "problem");
  assert.match(row.message, /can't see that folder/);
  assert.equal(row.action?.id, "guide", "a guide, not a fix-path button");
  assert.ok(row.guide?.some((step) => step.includes("kinbot service install")));
});

// --- restarting through the service manager ---------------------------------------------------------------------------

test("on a Mac the restart boots the job out and in again, from the plist: kickstart would not read it", async () => {
  const spawned: { command: string; args: string[] }[] = [];
  await scheduleRestart({
    platform: "darwin",
    unit: "kinbot.service",
    label: "tools.kinbot.gateway",
    file: "/Users/a/Library/LaunchAgents/tools.kinbot.gateway.plist",
    domain: "gui/501",
    exec: async () => "",
    spawn: (command, args) => void spawned.push({ command, args }),
  });
  assert.equal(spawned.length, 1);
  const script = spawned[0].args.at(-1)!;
  assert.equal(spawned[0].command, "/bin/sh");
  assert.ok(script.includes("launchctl bootout 'gui/501/tools.kinbot.gateway'"));
  assert.ok(
    script.includes("launchctl bootstrap 'gui/501' '/Users/a/Library/LaunchAgents/tools.kinbot.gateway.plist'"),
  );
  assert.ok(script.indexOf("bootout") < script.indexOf("bootstrap"), "out first, then in");
  assert.ok(!script.includes("kickstart"));
  assert.ok(script.startsWith("sleep "), "after the answer has gone out");
  assert.equal(
    macReloadScript({ domain: "gui/1", label: "l", file: "/f p" }).includes("'/f p'"),
    true,
    "paths are quoted",
  );
});

test("on Linux the restart is a systemd timer that runs after the answer, and a failure to schedule it is thrown", async () => {
  const ran: string[][] = [];
  await scheduleRestart({
    platform: "linux",
    unit: "kinbot.service",
    label: "x",
    file: "/x",
    domain: "d",
    exec: async (command, args = []) => (ran.push([command, ...args]), ""),
  });
  assert.equal(ran[0][0], "systemd-run");
  assert.ok(ran[0].includes("--on-active=2"), "not now: the answer goes out first");
  assert.deepEqual(ran[0].slice(-3), ["--user", "restart", "kinbot.service"]);
  await assert.rejects(
    scheduleRestart({
      platform: "linux",
      unit: "u",
      label: "x",
      file: "/x",
      domain: "d",
      exec: async () => {
        throw new Error("no systemd-run");
      },
    }),
    /no systemd-run/,
  );
});

// --- every check ends within its deadline and never holds the page (acceptance) ---------------------------------------

test("a source that never answers becomes a 'didn't answer' row within the deadline, and the others still arrive", async () => {
  const never: Source = {
    owns: (id) => id === "t3",
    title: "T3 Code",
    run: () => new Promise<HealthCheck[]>(() => {}),
    fallback: (error) => [unanswered({ id: "t3", group: "kinbot", title: "T3 Code" }, error)],
  };
  const fast: Source = {
    owns: (id) => id === "push",
    title: "Notifications",
    run: async () => [{ id: "push", group: "reach", title: "Notifications", state: "ok", message: "fine" }],
    fallback: () => [],
  };
  const health = createHealth({ sources: [never, fast], checkpoints: () => [], deadlineMs: 60 });
  const started = Date.now();
  const report = await health.report({ fresh: true });
  assert.ok(Date.now() - started < 2000, "ended by the deadline, not by the source");
  assert.deepEqual(
    report.checks.map((row) => [row.id, row.state]),
    [
      ["t3", "warn"],
      ["push", "ok"],
    ],
  );
  assert.match(report.checks[0].message, /didn't answer in time/);
  assert.match(report.checks[0].detail ?? "", /didn't answer in 0\.06 seconds/);
});

test("the real deadline is five seconds", async () => {
  const { DEADLINE_MS } = await import("./health.mts");
  assert.equal(DEADLINE_MS, 5000);
  await assert.rejects(withDeadline(new Promise(() => {}), 10, "X"), {
    timedOut: true,
    message: "X didn't answer in 0.01 seconds",
  });
});

test("a throwing source is a row too, and the report is cached briefly, forgotten after an action", async () => {
  let runs = 0;
  const source: Source = {
    owns: (id) => id === "t3",
    title: "T3 Code",
    run: async () => {
      runs += 1;
      throw new Error("boom");
    },
    fallback: (error) => [unanswered({ id: "t3", group: "kinbot", title: "T3 Code" }, error)],
  };
  let at = 1_000;
  const health = createHealth({ sources: [source], checkpoints: () => [], now: () => at, ttlMs: 10_000 });
  const first = await health.report();
  assert.equal(first.checks[0].message, "T3 Code couldn't be checked right now.");
  at += 5_000;
  await health.report();
  assert.equal(runs, 1, "a young report answers");
  await health.report({ fresh: true });
  assert.equal(runs, 2);
  health.forget();
  await health.report();
  assert.equal(runs, 3);
});

// --- the other rows, in plain language --------------------------------------------------------------------------------

test("the service row: ok, in a window, signed out of the machine", async () => {
  const home = temp();
  const d = (service: Awaited<ReturnType<SourceDeps["service"]>>) => deps({ home, service: async () => service });
  assert.equal((await serviceChecks(d({ managed: true, installed: true, linger: true, detail: "" })))[0].state, "ok");
  const window = (await serviceChecks(d({ managed: false, installed: false, linger: null, detail: "" })))[0];
  assert.equal(window.state, "warn");
  assert.match(window.message, /running in a window/);
  assert.deepEqual(window.action, { id: "guide", label: "Show me how" });
  assert.ok(window.guide?.some((step) => step.includes("kinbot service install")));
  const linger = (await serviceChecks(d({ managed: true, installed: true, linger: false, detail: "" })))[0];
  assert.match(linger.message, /stops when you sign out/);
  assert.ok(linger.guide?.some((step) => step.includes("loginctl enable-linger")));
});

test("the T3 row: connected, unreachable, outside the supported range", async () => {
  const home = temp();
  assert.equal((await t3Checks(deps({ home })))[0].message, "Kinbot's engine 0.1.27 is connected.");
  const down = (await t3Checks(deps({ home, t3Config: async () => Promise.reject(new Error("ECONNREFUSED")) })))[0];
  assert.equal(down.state, "problem");
  assert.match(down.message, /can't reach its engine/);
  assert.ok(down.guide?.some((step) => step.includes("systemctl --user restart t3code")));
  const mac = (
    await t3Checks(deps({ home, platform: "darwin", t3Config: async () => Promise.reject(new Error("ECONNREFUSED")) }))
  )[0];
  assert.ok(mac.guide?.some((step) => step.includes("t3 service restart")));
  const old = (await t3Checks(deps({ home, t3Range: { min: "0.3.0", before: "0.4.0" }, version: "0.2.0" })))[0];
  assert.equal(old.state, "warn");
  assert.match(old.message, /needs T3 Code 0\.3\.0 or newer/);
});

test("the notifications and access rows: a ✓ only when it really works, amber when you would miss something, muted when off is fine", async () => {
  const home = temp();
  const two = (await pushChecks(deps({ home, push: async () => ({ devices: 2 }) })))[0];
  assert.equal(two.message, "2 devices get notifications from your bots.");
  assert.equal(two.state, "ok");
  assert.equal(two.action, undefined);
  const none = (await pushChecks(deps({ home, push: async () => ({ devices: 0 }) })))[0];
  assert.match(none.message, /No phone or computer gets notifications yet/);
  assert.equal(none.state, "warn", "no device hears from the bots: not a ✓");
  assert.equal(none.action?.id, "open-notifications");
  const broken = (await pushChecks(deps({ home, push: async () => Promise.reject(new Error("keys")) })))[0];
  assert.equal(broken.state, "problem");
  const local = (await remoteChecks(deps({ home })))[0];
  assert.match(local.message, /Only this computer can open Kinbot/);
  assert.equal(local.state, "optional", "off is a fine choice: not a ✓, not amber, not counted");
  assert.equal(local.action?.id, "open-remote", "and it may still offer to set it up");
  const on = (
    await remoteChecks(
      deps({ home, access: async () => ({ tailscale: { enabled: true, serving: true, url: "https://x.ts.net" } }) }),
    )
  )[0];
  assert.equal(on.state, "ok");
  assert.equal(on.action, undefined);
  const tunnel = (
    await remoteChecks(
      deps({ home, access: async () => ({ tunnel: { enabled: true, url: null, error: "no token" } }) }),
    )
  )[0];
  assert.equal(tunnel.state, "problem");
  assert.equal(tunnel.action?.id, "open-remote");
  const idle = (
    await remoteChecks(deps({ home, access: async () => ({ tailscale: { enabled: true, serving: false } }) }))
  )[0];
  assert.equal(idle.state, "warn");
});

test("every row agrees with itself: a ✓ never has a button, a warning or problem always has one, an optional row may", async () => {
  const home = temp();
  plant(path.join(home, ".bun", "bin"), "claude");
  const variants: Partial<SourceDeps>[] = [
    {},
    { push: async () => ({ devices: 0 }) },
    { push: async () => Promise.reject(new Error("x")) },
    { access: async () => ({ tunnel: { enabled: true, url: "https://t.example", error: null } }) },
    { access: async () => ({ tunnel: { enabled: true, url: null, error: "bad" } }) },
    { access: async () => ({ tailscale: { enabled: true, serving: false } }) },
    { service: async () => ({ managed: false, installed: false, linger: null, detail: "" }) },
    { service: async () => ({ managed: true, installed: true, linger: false, detail: "" }) },
    { t3Config: async () => Promise.reject(new Error("down")) },
    { t3Range: { min: "0.3.0", before: "0.4.0" } },
    {
      providers: async () => [
        provider({ signedIn: false, auth: "unauthenticated" }),
        provider({ id: "codex", driver: "codex", name: "Codex", installed: false, canInstall: true }),
      ],
    },
    {
      providers: async () => [provider({ status: "warning", message: "Slow" })],
      servicePath: () => `${path.join(home, ".bun", "bin")}:/usr/bin`,
    },
    { providers: async () => [provider({ enabled: false })] },
    { platform: "win32" },
  ];
  let seen = 0;
  let optional = 0;
  for (const variant of variants) {
    const d = deps({ home, ...variant });
    const rows = [
      ...(await serviceChecks(d)),
      ...(await t3Checks(d)),
      ...(await providerChecks(d)),
      ...(await pushChecks(d).catch(() => [])),
      ...(await remoteChecks(d)),
    ];
    for (const row of rows) {
      seen += 1;
      if (row.state === "ok")
        assert.equal(row.action, undefined, `${row.id} is fine but offers "${row.action?.label}": ${row.message}`);
      else if (row.state === "optional")
        optional += 1; // may offer to set it up, or not
      else assert.ok(row.action, `${row.id} is ${row.state} (${row.message}) but offers nothing to do`);
    }
  }
  assert.ok(seen > 40);
  assert.ok(optional > 0, "remote access off is optional");
  // A row that didn't answer says so, and has its own button.
  const late = unanswered(
    { id: "t3", group: "kinbot", title: "T3 Code" },
    Object.assign(new Error("slow"), { timedOut: true }),
  );
  assert.equal(late.state, "warn");
  assert.deepEqual(late.action, { id: "recheck", label: "Check again" });
});

test("each damaged file that started again is a row with what to do, and goes with its copy", () => {
  const keys = temp();
  const app = temp();
  const names = ["access.json", "push.json", "oauth-signins.json", ACTION_LOG_DB];
  const others = [
    "private-chat-memory.json",
    "telemetry.json",
    "routine-triggers.json",
    "left-threads.json",
    "person-marks.json",
  ];
  for (const name of names) writeFileSync(path.join(keys, `${name}.broken-1766500000000`), "x");
  for (const name of others) writeFileSync(path.join(app, `${name}.broken-1766500000000`), "x");
  const rows = () => foldersChecks({ keysDir: keys, lost: null, leftovers: [], setAside: setAsideFiles([keys, app]) });
  assert.equal(rows().length, 9);
  assert.equal(new Set(rows().map((row) => row.message)).size, 9);
  for (const row of rows()) {
    assert.ok(isCheckId(row.id) && row.id.startsWith("set-aside:"));
    const keep = row.id.endsWith("left-threads.json"); // nothing to do about that one
    assert.deepEqual([row.needsYou, row.action?.id, row.guide?.length], [!keep, "guide", 2]);
    // The temporary folders' own names may have any letters.
    const words = [row.message, ...row.guide!].join().replaceAll(keys, "").replaceAll(app, "");
    assert.doesNotMatch(words, /T3/);
    assert.equal(row.guide![1]!.includes(row.detail!), !keep, "the copy that keeps Kinbot careful isn't to be deleted");
  }
  rmSync(path.join(keys, "push.json.broken-1766500000000"));
  assert.equal(rows().length, 8);
});

test("the page's summary counts what isn't fine", () => {
  const rows = [{ state: "ok" }, { state: "warn" }, { state: "problem" }, { state: "problem" }] as HealthCheck[];
  assert.equal(worstState(rows), "problem");
  assert.equal(issueCount({ checks: rows }), 3);
  assert.equal(summaryLine({ checks: rows }), "2 problems · 1 to look at");
  assert.equal(summaryLine({ checks: [rows[0]] }), "Everything looks fine");
  assert.equal(summaryLine(null), "Checking…");
});

// --- the routes over real HTTP -----------------------------------------------------------------------------------------

async function serve(handler: ReturnType<typeof createHealthRoutes>) {
  const server = http.createServer((req, res) => {
    void handler.handle(req, res, new URL(req.url!, "http://x")).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

const send: Parameters<typeof createHealthRoutes>[0]["send"] = (res, status, body, headers) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const readBody: Parameters<typeof createHealthRoutes>[0]["readBody"] = async (req) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
};

/** The routes over a fake data watch and a service the test controls. `x-remote: 1` makes a request come from another device. */
async function serveRoutes(
  service: ServiceControl,
  calls: string[],
  isRemote?: (req: http.IncomingMessage) => boolean,
) {
  const rows: HealthCheck[] = [
    { id: "provider:claudeAgent", group: "providers", title: "Claude", state: "problem", message: "m" },
  ];
  const health = createHealth({
    sources: [
      { owns: (id) => id.startsWith("provider:"), title: "AI providers", run: async () => rows, fallback: () => [] },
    ],
    checkpoints: () => [],
  });
  const data = {
    checkpoint: async (by: string) => (
      calls.push(`checkpoint:${by}`),
      { at: "t", db: "kinbot", by, ok: true, before: 2048, after: 0 }
    ),
    backupKinbot: async () => (calls.push("backup"), { file: "f", bytes: 10 }),
    trimKinbot: async () => (
      calls.push("trim"),
      { removed: { audit: 3 }, before: 3000, after: 1000, backup: { file: "f", bytes: 1 } }
    ),
  };
  const routes = createHealthRoutes({
    health,
    data: data as never,
    service,
    send,
    readBody,
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin !== "https://evil.example",
    isRemote: isRemote ?? ((req) => req.headers["x-remote"] === "1"),
  });
  const served = await serve(routes);
  const post = (action: string, init: { headers?: Record<string, string>; param?: string } = {}) =>
    fetch(`${served.base}/api/health/actions/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...init.headers },
      body: JSON.stringify(init.param ? { param: init.param } : {}),
    });
  return { ...served, post };
}

test("GET report, GET one check, and POST actions refuse what they should", async () => {
  const home = temp();
  const calls: string[] = [];
  const { service } = control(home, { restart: async () => void calls.push("restart") });
  const { base, close, post } = await serveRoutes(service, calls);
  try {
    const report = await (await fetch(`${base}/api/health/report?fresh=1`)).json();
    assert.equal(report.checks[0].id, "provider:claudeAgent");
    assert.deepEqual(report.checkpoints, []);
    assert.equal((await fetch(`${base}/api/health/checks/${encodeURIComponent("provider:claudeAgent")}`)).status, 200);
    assert.equal((await fetch(`${base}/api/health/checks/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/health/report`, { method: "POST" })).status, 405);
    assert.equal((await post("rm-rf")).status, 404);
    assert.equal((await post("checkpoint-t3")).status, 404, "there is no action that touches the engine's database");
    assert.equal((await post("checkpoint-kinbot", { headers: { origin: "https://evil.example" } })).status, 403);
    const shrink = await post("checkpoint-kinbot");
    assert.deepEqual(await shrink.json(), { ok: true, message: "The log went from 2 KB to 0 B." });
    const trimmed = await (await post("trim-kinbot")).json();
    assert.match(trimmed.message, /Removed 3 old activity entries.*A copy was made first/);
    const restart = await post("restart-service");
    assert.equal((await restart.json()).restarting, true);
    assert.ok(calls.includes("restart"), "the restart was scheduled before the answer, so a failure could be reported");
  } finally {
    await close();
  }
});

test("Stop and delete runs from any device for what its button named, and says what came of it", async () => {
  let outcome: "deleted" | "kept" | "failed" | "changed" = "failed";
  const asked: unknown[] = [];
  const served = await serve(
    createHealthRoutes({
      health: { forget: () => {} } as never,
      data: {} as never,
      service: control(temp()).service,
      clearLeft: async (shown) => (asked.push(shown), outcome),
      send,
      readBody,
      requireJson: () => {},
      checkOrigin: () => true,
      isRemote: () => true,
    }),
  );
  const ask = async () => {
    const body = JSON.stringify({ param: "mark" });
    const answer = await fetch(`${served.base}/api/health/actions/clear-left`, { method: "POST", body });
    const said = (await answer.json()) as { message?: string; error?: string };
    return [answer.status, said.message ?? said.error];
  };
  try {
    assert.deepEqual(await ask(), [409, "It couldn’t be stopped and deleted now. Try again in a moment."]);
    outcome = "changed";
    assert.deepEqual(await ask(), [409, "This changed since you opened it, so nothing was deleted. Look again."]);
    outcome = "kept";
    assert.match(String((await ask())[1]), /left alone/);
    outcome = "deleted";
    assert.deepEqual(await ask(), [200, "Stopped and deleted."]);
    assert.deepEqual(new Set(asked), new Set(["mark"]));
  } finally {
    await served.close();
  }
});

test("Accept takes only what its row showed, and says when it changed", async () => {
  const asked: unknown[] = [];
  const served = await serve(
    createHealthRoutes({
      health: { forget: () => {} } as never,
      data: {} as never,
      service: control(temp()).service,
      acceptRepo: async (shown) => (asked.push(shown), shown === "row/now"),
      send,
      readBody,
      requireJson: () => {},
      checkOrigin: () => true,
      isRemote: () => true,
    }),
  );
  const ask = async (param: string) => {
    const body = JSON.stringify({ param });
    return (await fetch(`${served.base}/api/health/actions/accept-repo`, { method: "POST", body })).status;
  };
  try {
    assert.deepEqual([await ask("row/now"), await ask("row/before")], [200, 409]);
    assert.deepEqual(asked, ["row/now", "row/before"]);
  } finally {
    await served.close();
  }
});

test("everything that changes the service or the data is for this computer only: the checkpoint, the copy, the cleanup, the PATH fix", async () => {
  const home = temp();
  const calls: string[] = [];
  const { service } = control(home);
  const { close, post } = await serveRoutes(service, calls);
  try {
    for (const action of ["checkpoint-kinbot", "backup-kinbot", "trim-kinbot", "fix-path"])
      assert.equal((await post(action, { headers: { "x-remote": "1" } })).status, 403, `${action} from another device`);
    assert.deepEqual(calls, [], "nothing ran");
    assert.equal(
      (await post("restart-service", { headers: { "x-remote": "1" } })).status,
      200,
      "a restart may be asked from the phone",
    );
  } finally {
    await close();
  }
});

test("with the gateway's real remote test (requestIsRemote), a tunnel's or proxy's header is refused and this computer is not", async () => {
  const home = temp();
  const calls: string[] = [];
  const { service } = control(home);
  const { close, post } = await serveRoutes(service, calls, (req) => requestIsRemote(req));
  try {
    assert.equal((await post("backup-kinbot")).status, 200, "from this computer");
    for (const header of ["cf-connecting-ip", "x-forwarded-for", "tailscale-user-login"])
      assert.equal((await post("trim-kinbot", { headers: { [header]: "100.64.0.9" } })).status, 403, header);
    assert.deepEqual(calls, ["backup"]);
  } finally {
    await close();
  }
});

// --- a change to the service is checked, and put back when any step fails -----------------------------------------------

async function tryFix(over: Partial<ServiceControl>) {
  const home = temp();
  const dir = fnmBin(home);
  plant(dir, "claude");
  const calls: string[] = [];
  const { service, unitFile } = control(home, {
    reload: async () => void calls.push("reload"),
    verify: async (folder) => void calls.push(`verify:${folder}`),
    restart: async () => void calls.push("restart"),
    ...over,
  });
  const before = readFileSync(unitFile, "utf8");
  const wrap =
    (fn?: () => Promise<void>, name = "") =>
    async () => {
      calls.push(name);
      await fn?.();
    };
  const patched: ServiceControl = {
    ...service,
    reload: over.reload ? wrap(over.reload, "reload") : service.reload,
    restart: over.restart ? wrap(over.restart, "restart") : service.restart,
  };
  const served = await serveRoutes(patched, calls);
  try {
    const response = await served.post("fix-path", { param: dir });
    return { response, body: await response.json(), calls, unitFile, before, dir };
  } finally {
    await served.close();
  }
}

test(
  "a PATH fix that works: reload, check what the service manager took, then schedule the restart; it says it is restarting, not 'added'",
  needsPosixService,
  async () => {
    const { response, body, calls, unitFile, before, dir } = await tryFix({});
    assert.equal(response.status, 200);
    assert.equal(body.restarting, true);
    assert.ok(!/added/i.test(body.message), "nothing says 'added' until the new gateway sees the command");
    assert.deepEqual(calls, ["reload", `verify:${dir}`, "restart"]);
    assert.ok(readFileSync(unitFile, "utf8").includes(dir));
    assert.notEqual(readFileSync(unitFile, "utf8"), before);
  },
);

test("when the reload fails the file is put back, the manager is told again, and the answer is an honest error", async () => {
  let first = true;
  const { response, body, calls, unitFile, before } = await tryFix({
    reload: async () => {
      if (first) {
        first = false;
        throw new Error("daemon-reload failed");
      }
    },
  });
  assert.equal(response.status, 409);
  assert.match(body.error, /Couldn't add the folder \(daemon-reload failed\).*put back as it was/);
  assert.equal(readFileSync(unitFile, "utf8"), before, "byte for byte the file it was");
  assert.deepEqual(
    calls.filter((call) => call === "reload" || call === "restart"),
    ["reload", "reload"],
    "reloaded again after putting it back, never restarted",
  );
});

test("when the service manager didn't take the new PATH the file is put back and nothing restarts", async () => {
  const { response, body, calls, unitFile, before } = await tryFix({
    verify: async () => {
      throw new Error("the service manager didn't take the new PATH");
    },
  });
  assert.equal(response.status, 409);
  assert.match(body.error, /didn't take the new PATH.*put back/);
  assert.equal(readFileSync(unitFile, "utf8"), before);
  assert.ok(!calls.includes("restart"));
  assert.equal(calls.filter((call) => call === "reload").length, 2);
});

test("when the restart can't be scheduled the file is put back and the manager reloads it", async () => {
  const { response, body, calls, unitFile, before } = await tryFix({
    restart: async () => {
      throw new Error("systemd-run: not found");
    },
  });
  assert.equal(response.status, 409);
  assert.match(body.error, /systemd-run: not found.*put back/);
  assert.equal(readFileSync(unitFile, "utf8"), before);
  assert.deepEqual(
    calls.filter((call) => call === "reload" || call === "restart"),
    ["reload", "restart", "reload"],
  );
});

// --- the real wiring: the person's home is not Kinbot's folder ---------------------------------------------------------

function gatewayHealth(
  over: Partial<Parameters<typeof createGatewayHealth>[0]> & { userHome: string; dataRoot: string },
) {
  return createGatewayHealth({
    appDir: path.join(over.dataRoot, "bots", ".botapp"),
    releaseDir: over.dataRoot,
    version: "0.2.0",
    t3Dir: null,
    t3Config: async () => ({ environment: { serverVersion: "0.1.27" } }),
    providers: async () => [provider()],
    push: async () => ({ devices: 1 }),
    access: async () => ({}),
    send,
    readBody,
    requireJson: () => {},
    checkOrigin: () => true,
    isRemote: () => false,
    env: { KINBOT_SERVICE: "1", PATH: "/usr/bin:/bin" },
    platform: "linux",
    installed: () => true,
    ...over,
  });
}

async function serveGateway(g: ReturnType<typeof createGatewayHealth>) {
  const served = await serve(g.routes);
  const post = (action: string, param?: string) =>
    fetch(`${served.base}/api/health/actions/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(param ? { param } : {}),
    });
  return { ...served, post };
}

test(
  "through createGatewayHealth, with the person's home different from KINBOT_HOME, the PATH fix finds the folder and edits the unit",
  needsPosixService,
  async () => {
    const userHome = temp();
    const dataRoot = temp(); // Kinbot's own folder: ~/.kinbot in production, a different place from the person's home
    const dir = path.join(userHome, ".bun", "bin");
    plant(dir, "claude");
    const unitFile = path.join(userHome, "kinbot.service");
    writeFileSync(
      unitFile,
      systemdUnit(
        serviceSpec({ cli: "/c.mjs", home: dataRoot, bin: "/usr/bin/bun", pathEnv: "/usr/bin", platform: "linux" }),
      ),
    );
    const ran: string[][] = [];
    const g = gatewayHealth({
      userHome,
      dataRoot,
      unitFile,
      exec: async (command, args = []) => {
        ran.push([command, ...args]);
        return command === "systemctl" && args.includes("show") ? `Environment=PATH=/usr/bin:${dir}` : "";
      },
    });
    const { close, post } = await serveGateway(g);
    try {
      const response = await post("fix-path", dir);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.restarting, true);
      assert.ok(readFileSync(unitFile, "utf8").includes(dir), "the unit got the folder");
      assert.ok(
        existsSyncOf(path.join(dataRoot, "runtime", "backups", "service")),
        "the old file is kept in Kinbot's folder",
      );
      assert.deepEqual(
        ran.map((call) => call.slice(0, 3).join(" ")),
        ["systemctl --user daemon-reload", "systemctl --user show", "systemd-run --user --on-active=2"],
      );
    } finally {
      await close();
    }
  },
);

test("the provider row is built from the person's home too, so the folder it names is one the fix accepts", async () => {
  const userHome = temp();
  const dataRoot = temp();
  const dir = path.join(userHome, ".bun", "bin");
  plant(dir, "claude");
  const g = gatewayHealth({ userHome, dataRoot });
  const report = await g.health.report({ fresh: true });
  const row = report.checks.find((check) => check.id === "provider:claudeAgent")!;
  assert.equal(row.action?.param, dir);
});

test("on a Mac the fix checks the plist, then boots the job out and in from a detached shell, with no systemctl", async () => {
  const userHome = temp();
  const dataRoot = temp();
  const dir = path.join(userHome, ".bun", "bin");
  plant(dir, "claude");
  const plistFile = path.join(userHome, "tools.kinbot.gateway.plist");
  writeFileSync(
    plistFile,
    launchdPlist(
      serviceSpec({
        cli: "/c.mjs",
        home: dataRoot,
        bin: "/usr/local/bin/bun",
        pathEnv: "/usr/bin",
        platform: "darwin",
      }),
    ),
  );
  const ran: string[][] = [];
  const spawned: string[][] = [];
  const g = gatewayHealth({
    userHome,
    dataRoot,
    platform: "darwin",
    unitFile: plistFile,
    exec: async (command, args = []) => (ran.push([command, ...args]), ""),
    spawn: (command, args) => void spawned.push([command, ...args]),
  });
  const { close, post } = await serveGateway(g);
  try {
    const response = await post("fix-path", dir);
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    assert.deepEqual(ran[0], ["plutil", "-lint", plistFile], "the plist is checked");
    assert.ok(!ran.some((call) => call[0] === "systemctl" || call.includes("kickstart")));
    assert.equal(spawned.length, 1);
    assert.match(spawned[0].at(-1)!, /launchctl bootout .*; for i in .*launchctl bootstrap /);
    assert.match(
      readFileSync(plistFile, "utf8"),
      new RegExp(`<string>[^<]*:${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</string>`),
    );
  } finally {
    await close();
  }
});

test("on a Mac a plist that doesn't check out is put back and nothing restarts", async () => {
  const userHome = temp();
  const dataRoot = temp();
  const dir = path.join(userHome, ".bun", "bin");
  plant(dir, "claude");
  const plistFile = path.join(userHome, "tools.kinbot.gateway.plist");
  writeFileSync(
    plistFile,
    launchdPlist(
      serviceSpec({
        cli: "/c.mjs",
        home: dataRoot,
        bin: "/usr/local/bin/bun",
        pathEnv: "/usr/bin",
        platform: "darwin",
      }),
    ),
  );
  const before = readFileSync(plistFile, "utf8");
  const spawned: string[][] = [];
  const g = gatewayHealth({
    userHome,
    dataRoot,
    platform: "darwin",
    unitFile: plistFile,
    exec: async () => {
      throw new Error("plutil: invalid plist");
    },
    spawn: (command, args) => void spawned.push([command, ...args]),
  });
  const { close, post } = await serveGateway(g);
  try {
    const response = await post("fix-path", dir);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /invalid plist.*put back/);
    assert.equal(readFileSync(plistFile, "utf8"), before);
    assert.deepEqual(spawned, []);
  } finally {
    await close();
  }
});

// --- a source that hangs is asked once, not once per poll ---------------------------------------------------------------

test("a hung source isn't asked again while it hangs: later reports wait on the same call and each gets its own 'didn't answer'", async () => {
  let asked = 0;
  const source: Source = {
    owns: (id) => id === "t3",
    title: "T3 Code",
    run: () => (asked++, new Promise<HealthCheck[]>(() => {})),
    fallback: (error) => [unanswered({ id: "t3", group: "kinbot", title: "T3 Code" }, error)],
  };
  const health = createHealth({ sources: [source], checkpoints: () => [], deadlineMs: 30 });
  for (let i = 0; i < 4; i += 1) {
    const report = await health.report({ fresh: true });
    assert.match(report.checks[0].message, /didn't answer in time/);
  }
  assert.equal(await health.check("t3").then((row) => row?.state), "warn");
  assert.equal(asked, 1, "one call in flight, not five");
});

test("once a hung call finishes, the next report asks again", async () => {
  let release!: (rows: HealthCheck[]) => void;
  let asked = 0;
  const source: Source = {
    owns: (id) => id === "t3",
    title: "T3 Code",
    run: () => (asked++, new Promise<HealthCheck[]>((resolve) => (release = resolve))),
    fallback: (error) => [unanswered({ id: "t3", group: "kinbot", title: "T3 Code" }, error)],
  };
  const health = createHealth({ sources: [source], checkpoints: () => [], deadlineMs: 30 });
  await health.report({ fresh: true });
  release([{ id: "t3", group: "kinbot", title: "T3 Code", state: "ok", message: "fine" }]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = health.report({ fresh: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  release([{ id: "t3", group: "kinbot", title: "T3 Code", state: "ok", message: "fine" }]);
  assert.equal((await second).checks[0].state, "ok");
  assert.equal(asked, 2);
});

test("an optional row is never counted: not in the page's count, the brand's, nor Needs you", async () => {
  const home = temp();
  const remote = (await remoteChecks(deps({ home })))[0];
  assert.equal(remote.state, "optional");
  const fine = [{ id: "t3", state: "ok" }, remote] as HealthCheck[];
  assert.equal(issueCount({ checks: fine }), 0);
  assert.equal(summaryLine({ checks: fine }), "Everything looks fine");
  assert.equal(worstState(fine), "ok");
  assert.deepEqual(
    healthNeeds({ checks: [{ ...remote, needsYou: true }] }),
    [],
    "even if something marked it for Needs you",
  );
  const mixed = [...fine, { id: "push", state: "warn" }] as HealthCheck[];
  assert.equal(issueCount({ checks: mixed }), 1, "only the warning counts");
  assert.equal(summaryLine({ checks: mixed }), "1 to look at");
});

test("the backup's row: a warning that waits in Needs you only in the week before the old keys go (#170)", async () => {
  const { backupChecks } = await import("./health.mts");
  const { setOwnerLanguage } = await import("./owner-language.mts");
  const folders = ["/home/a/.kinbot", "/home/a/.config/kinbot/keys/x"];
  assert.deepEqual(backupChecks(null), []);
  assert.equal(backupChecks({ folders, soon: null })[0].state, "ok");
  const soon = Date.parse("2026-12-20T12:00:00Z");
  const [row] = backupChecks({ folders, soon });
  assert.equal(row.state, "warn");
  assert.equal(row.needsYou, true);
  assert.match(row.message, /two folders/);
  assert.ok(folders.every((folder) => row.guide!.some((step) => step.includes(folder))));
  try {
    setOwnerLanguage({ language: "pt-BR" });
    assert.match(backupChecks({ folders, soon })[0].message, /A partir de .*20.* duas pastas/);
  } finally {
    setOwnerLanguage({ language: "en" });
  }
});
