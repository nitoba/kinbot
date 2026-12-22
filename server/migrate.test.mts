// The move of an installed service from Node to Bun (docs/design/BUN.md, slice 7). Nothing here touches a real
// service: the platform, `exec`, the filesystem roots and the helper's start are all injected or in a temp folder.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyService,
  bunIsNewEnough,
  considerMigration,
  decideMigration,
  forgetHelper,
  gatewayAnswers,
  gatewayListening,
  isBundledRuntime,
  type MigrateDeps,
  type MigrationFacts,
  type MigrationState,
  migrateService,
  migrationCommand,
  migrationStateFile,
  moveLaunchersToBun,
  nodeBackupFile,
  readMigrationState,
  reloadService,
  runtimeNote,
  writeMigrationState,
} from "./migrate.mts";
import { type RuntimeName, readRuntimeChoice, stableRuntime } from "./runtime.mts";
import { launchdPlist, serviceSpec, systemdUnit, windowsRunnerScript } from "./service.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end
import { needsPosixService } from "./test-platform.mts";

const home = "/home/me/.kinbot";
const cli = `${home}/runtime/current/server/cli.mjs`;
const pathEnv = "/usr/bin:/bin";
const specFor = (runtime: RuntimeName, h = home) =>
  serviceSpec({ runtime, bin: runtime === "bun" ? "/home/me/.bun/bin/bun" : "/usr/bin/node", cli, home: h, pathEnv });
const textOn = (platform: NodeJS.Platform, runtime: RuntimeName) =>
  platform === "darwin"
    ? launchdPlist(specFor(runtime))
    : platform === "win32"
      ? windowsRunnerScript(specFor(runtime))
      : systemdUnit(specFor(runtime));

// Everything that leads to a move, so each test changes the one thing it is about.
const base: MigrationFacts = {
  underService: true,
  runtime: "node",
  platform: "linux",
  explicit: undefined,
  bundled: false,
  serviceText: textOn("linux", "node"),
  state: null,
  version: "0.3.0",
  findBun: () => ({ path: "/home/me/.bun/bin/bun", version: "1.4.5" }),
};
const state = (status: MigrationState["status"], version = "0.3.0"): MigrationState => ({
  status,
  at: "2026-12-06T10:00:00.000Z",
  version,
  note: `${status} note`,
});
const migrate = { action: "migrate", bun: "/home/me/.bun/bin/bun" };

test("Bun 1.4.4 and newer are enough, a prerelease of 1.4.4 and anything older are not", () => {
  for (const ok of ["1.4.4", "1.4.5", "1.5.0", "2.0.0", "1.4.5-canary.1", "1.10.0"])
    assert.equal(bunIsNewEnough(ok), true, ok);
  for (const old of ["1.4.3", "1.3.9", "0.9.0", "1.4.4-canary.5", "", "bun"])
    assert.equal(bunIsNewEnough(old), false, old);
});

test("decision: a service on Node that started under the service, with Bun and nothing chosen, moves — on every platform", () => {
  for (const platform of ["linux", "darwin", "win32"] as const)
    assert.deepEqual(decideMigration({ ...base, platform, serviceText: textOn(platform, "node") }), migrate, platform);
});

test("decision: not under the service, already on Bun, or no service on this OS: stays and says nothing", () => {
  for (const facts of [{ underService: false }, { runtime: "bun" }, { platform: "freebsd" }] as const)
    assert.deepEqual(decideMigration({ ...base, ...facts }), { action: "stay", status: undefined, note: undefined });
});

test("decision: no service file, a service that already runs Bun and one that runs something else are left alone", () => {
  const silent = { action: "stay", status: undefined, note: undefined };
  assert.deepEqual(decideMigration({ ...base, serviceText: null }), silent);
  assert.deepEqual(decideMigration({ ...base, serviceText: textOn("linux", "bun") }), silent);
  assert.deepEqual(
    decideMigration({ ...base, serviceText: "[Service]\nExecStart=/usr/local/bin/my-wrapper serve\n" }),
    silent,
  );
});

test("decision: KINBOT_RUNTIME=node is a choice, kept even with Bun there and after a move that worked", () => {
  for (const prior of [null, state("done"), state("fell-back")]) {
    const decision = decideMigration({ ...base, explicit: "node", state: prior });
    assert.equal(decision.action, "stay");
    assert.equal((decision as { status: string }).status, "chose-node");
    assert.match((decision as { note: string }).note, /because you chose it/);
    assert.match((decision as { note: string }).note, /service install --runtime bun/);
  }
});

test("decision: KINBOT_RUNTIME=bun asks for the move, so it is one", () => {
  assert.deepEqual(decideMigration({ ...base, explicit: "bun" }), migrate);
});

test("decision: Windows running from the bundle never moves in place, the bundle carries its runtime", () => {
  const decision = decideMigration({ ...base, platform: "win32", serviceText: textOn("win32", "node"), bundled: true });
  assert.equal(decision.action, "stay");
  assert.equal((decision as { status: string }).status, "bundle");
  assert.match((decision as { note: string }).note, /brings its own runtime/);
});

test("decision: it tries once. Done, and trying or fell back on this version, are not tried again", () => {
  const silent = { action: "stay", status: undefined, note: undefined };
  for (const prior of [state("done"), state("done", "0.1.0"), state("trying"), state("fell-back")])
    assert.deepEqual(decideMigration({ ...base, state: prior }), silent, prior.status + prior.version);
});

test("decision: a version that fell back, or never finished, is tried again with the next version, and no-bun waits for Bun", () => {
  assert.deepEqual(decideMigration({ ...base, state: state("fell-back", "0.2.0") }), migrate);
  assert.deepEqual(decideMigration({ ...base, state: state("trying", "0.2.0") }), migrate);
  assert.deepEqual(decideMigration({ ...base, state: state("no-bun") }), migrate);
  assert.deepEqual(decideMigration({ ...base, state: state("chose-node") }), migrate);
});

test("decision: Bun is only looked for (a process is run for its version) once nothing else has decided", () => {
  let looked = 0;
  const findBun = () => (looked++, base.findBun());
  for (const facts of [
    { underService: false },
    { runtime: "bun" },
    { explicit: "node" },
    { bundled: true },
    { serviceText: null },
    { state: state("done") },
  ] as const)
    decideMigration({ ...base, ...facts, findBun });
  assert.equal(looked, 0);
  decideMigration({ ...base, findBun });
  assert.equal(looked, 1);
});

test("decision: without Bun, or with a Bun older than 1.4.4, it stays on Node and says why", () => {
  const missing = decideMigration({ ...base, findBun: () => null }) as { status: string; note: string };
  assert.equal(missing.status, "no-bun");
  assert.match(missing.note, /Bun wasn't found.*https:\/\/bun\.sh/);
  const old = decideMigration({ ...base, findBun: () => ({ path: "/usr/bin/bun", version: "1.3.0" }) }) as {
    status: string;
    note: string;
  };
  assert.equal(old.status, "no-bun");
  assert.match(old.note, /Bun 1\.3\.0 is older than 1\.4\.4/);
});

test("a gateway under a Windows bundle is told apart by Kinbot.exe beside its runtime folder", () => {
  const app = "C:\\Users\\me\\AppData\\Local\\Programs\\Kinbot";
  const files = new Set([`${app}\\Kinbot.exe`]);
  const exists = (file: string) => files.has(file);
  assert.equal(isBundledRuntime(`${app}\\runtime\\node.exe`, "win32", exists), true);
  assert.equal(isBundledRuntime(`${app}\\runtime\\bun.exe`, "win32", exists), true);
  assert.equal(isBundledRuntime("C:\\Program Files\\nodejs\\node.exe", "win32", exists), false);
  assert.equal(isBundledRuntime("C:\\other\\runtime\\node.exe", "win32", exists), false);
  assert.equal(
    isBundledRuntime(`${app}/runtime/node`, "linux", () => true),
    false,
  );
});

test("the helper starts outside the service on Linux, with what it needs, and as a plain process elsewhere", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/me",
    KINBOT_HOME: home,
    XDG_CONFIG_HOME: "/home/me/.cfg",
    OTHER: "no",
  };
  assert.deepEqual(migrationCommand(cli, { env, platform: "linux", execPath: "/usr/bin/node" }), [
    "systemd-run",
    "--user",
    "--collect",
    "--quiet",
    "--setenv=PATH=/usr/bin",
    "--setenv=HOME=/home/me",
    `--setenv=KINBOT_HOME=${home}`,
    "--setenv=XDG_CONFIG_HOME=/home/me/.cfg",
    "/usr/bin/node",
    cli,
    "service",
    "migrate",
  ]);
  for (const platform of ["darwin", "win32"] as const)
    assert.deepEqual(migrationCommand(cli, { env, platform, execPath: "/usr/bin/node" }), [
      "/usr/bin/node",
      cli,
      "service",
      "migrate",
    ]);
});

// ---- considerMigration: what a start does, on a real folder, with the helper's start and the log injected ----

function start(
  overrides: Partial<Parameters<typeof considerMigration>[0]> = {},
  { dirOf = testDir("kb-migrate-") } = {},
) {
  const lines: string[] = [];
  const started: { command: string[]; stateThen: MigrationState | null }[] = [];
  const file = path.join(dirOf, "kinbot.service");
  writeFileSync(file, textOn("linux", "node"));
  const deps = {
    home: path.join(dirOf, "home"),
    version: "0.3.0",
    serviceFile: file,
    cli,
    env: { KINBOT_SERVICE: "1" } as NodeJS.ProcessEnv,
    platform: "linux" as const,
    runtime: "node" as const,
    execPath: "/usr/bin/node",
    findBun: () => ({ path: "/home/me/.bun/bin/bun", version: "1.4.5" }),
    now: () => new Date("2026-12-06T10:00:00Z"),
    log: (line: string) => void lines.push(line),
    start: (command: string[]) =>
      void started.push({ command, stateThen: readMigrationState(path.join(dirOf, "home")) }),
    ready: async () => true,
    ...overrides,
  };
  return { deps, lines, started, dirOf, run: () => considerMigration(deps) };
}

test("a start that moves writes `trying` first, then starts the helper once; the next start does not start it again", async () => {
  const s = start();
  assert.equal((await s.run()).action, "migrate");
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0].stateThen?.status, "trying", "the helper started before `trying` was on disk");
  assert.deepEqual(s.started[0].command.slice(0, 4), ["systemd-run", "--user", "--collect", "--quiet"]);
  assert.deepEqual(s.started[0].command.slice(-3), [cli.replace(home, home), "service", "migrate"].slice(-3));
  assert.equal(s.lines.length, 1);
  assert.match(s.lines[0], /Moving Kinbot's background service from Node\.js to Bun/);
  // The service restarts, or doesn't: either way every later start on Node finds `trying` and leaves it.
  for (let i = 0; i < 5; i++) assert.equal((await s.run()).action, "stay");
  assert.equal(s.started.length, 1);
  assert.equal(s.lines.length, 1);
});

test("a start with no Bun stays on Node and says so once, then moves when Bun shows up", async () => {
  let bun: { path: string; version: string } | null = null;
  const s = start({ findBun: () => bun });
  assert.equal((await s.run()).action, "stay");
  assert.equal(readMigrationState(s.deps.home)?.status, "no-bun");
  assert.equal((await s.run()).action, "stay");
  assert.equal(s.lines.length, 1, "the same status is said once");
  assert.match(s.lines[0], /stays on Node\.js: Bun wasn't found/);
  assert.match(runtimeNote(s.deps.home) ?? "", /Bun wasn't found/);
  assert.equal(s.started.length, 0);
  bun = { path: "/home/me/.bun/bin/bun", version: "1.4.5" };
  assert.equal((await s.run()).action, "migrate");
  assert.equal(s.started.length, 1);
  assert.equal(readMigrationState(s.deps.home)?.status, "trying");
});

test("a start with an old Bun says which version, and does not move", async () => {
  const s = start({ findBun: () => ({ path: "/usr/bin/bun", version: "1.3.0" }) });
  assert.equal((await s.run()).action, "stay");
  assert.match(s.lines[0], /Bun 1\.3\.0 is older than 1\.4\.4/);
  assert.equal(s.started.length, 0);
});

test("KINBOT_RUNTIME=node keeps the service on Node, and the log says it was chosen (once)", async () => {
  const s = start();
  s.deps.env = { KINBOT_SERVICE: "1", KINBOT_RUNTIME: "node" };
  assert.equal((await s.run()).action, "stay");
  assert.equal((await s.run()).action, "stay");
  assert.equal(s.started.length, 0);
  assert.equal(s.lines.length, 1);
  assert.match(s.lines[0], /stays on Node\.js because you chose it/);
  assert.equal(runtimeNote(s.deps.home), null, "a choice is not something to nag about on the updates screen");
});

test("a runtime chosen on purpose is seen the same way when it is only in KINBOT_HOME/runtime-choice", async () => {
  const dir = testDir("kb-choice-");
  writeFileSync(path.join(dir, "runtime-choice"), "node\n");
  assert.equal(readRuntimeChoice(dir), "node"); // cli.mts puts this into KINBOT_RUNTIME before `serve` runs
});

test("a start not under the service, or already on Bun, or with no service installed, writes nothing and starts nothing", async () => {
  for (const change of [
    { env: {} as NodeJS.ProcessEnv },
    { runtime: "bun" as const },
    { serviceFile: null },
    { serviceFile: "/nowhere/kinbot.service" },
  ]) {
    const s = start(change);
    assert.equal((await s.run()).action, "stay");
    assert.equal(existsSync(s.deps.home), false);
    assert.equal(s.started.length, 0);
    assert.deepEqual(s.lines, []);
  }
});

test("a start on the Windows bundle stays on Node and says the bundle carries its runtime", async () => {
  const app = "C:\\Users\\me\\AppData\\Local\\Programs\\Kinbot";
  const s = start({
    platform: "win32",
    execPath: `${app}\\runtime\\node.exe`,
    exists: (file) => file === `${app}\\Kinbot.exe`,
  });
  writeFileSync(s.deps.serviceFile!, textOn("win32", "node"));
  assert.equal((await s.run()).action, "stay");
  assert.equal(readMigrationState(s.deps.home)?.status, "bundle");
  assert.match(s.lines[0], /brings its own runtime/);
  assert.equal(s.started.length, 0);
});

test("a start that can't write down that it tried does not try (a read-only home would otherwise loop)", async () => {
  const dir = testDir("kb-migrate-ro-");
  const blocker = path.join(dir, "file");
  writeFileSync(blocker, "not a folder");
  const s = start({ home: path.join(blocker, "home") }, { dirOf: dir });
  assert.equal((await s.run()).action, "stay");
  assert.equal(s.started.length, 0);
});

test("the helper starts only once the gateway listens: before that, nothing is written or started", async () => {
  let listening: ((value: boolean) => void) | undefined;
  const s = start({ ready: () => new Promise<boolean>((resolve) => (listening = resolve)) });
  const pending = s.run();
  await new Promise((r) => setImmediate(r));
  assert.equal(s.started.length, 0, "the helper started before the gateway listened (Windows stops it by gateway.pid)");
  assert.equal(readMigrationState(s.deps.home), null);
  listening!(true);
  assert.equal((await pending).action, "migrate");
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0].stateThen?.status, "trying");
});

test("a gateway that never listens is not moved, and `trying` is not written, so a later start can still move it", async () => {
  const s = start({ ready: async () => false });
  assert.equal((await s.run()).action, "stay");
  assert.equal(s.started.length, 0);
  assert.equal(readMigrationState(s.deps.home), null);
  assert.match(s.lines.join("\n"), /didn't start listening/);
});

test("the gateway listens once gateway.pid holds this process's pid; another pid, or none, is waited out", async () => {
  let clock = 0;
  const reads = [null, "4242\n", "777\n"];
  const wait = (timeoutMs: number) =>
    gatewayListening("/home/me/.kinbot", {
      pid: 777,
      timeoutMs,
      read: (file) => (assert.equal(file, path.join("/home/me/.kinbot", "gateway.pid")), reads.shift() ?? null),
      sleep: async (ms) => void (clock += ms),
      now: () => clock,
    });
  assert.equal(await wait(10_000), true);
  clock = 0;
  assert.equal(await wait(1000), false, "a pid that never shows up gives up after the time");
});

test(
  "macOS: the helper runs as a launchd job of its own, so booting the gateway's job out can't take it down",
  needsPosixService,
  async () => {
    const r = recorder();
    const s = start({ platform: "darwin", start: undefined, exec: r.exec });
    assert.equal((await s.run()).action, "migrate");
    const plist = path.join(s.deps.home, "runtime-migrate.plist");
    assert.deepEqual(
      r.calls.map((call) => call.replace(/gui\/\d+/, "gui/UID")),
      [
        "launchctl bootout gui/UID/tools.kinbot.gateway.migrate",
        "launchctl print gui/UID/tools.kinbot.gateway.migrate",
        "launchctl enable gui/UID/tools.kinbot.gateway.migrate",
        `launchctl bootstrap gui/UID ${plist}`,
      ],
    );
    const text = readFileSync(plist, "utf8");
    assert.match(
      text,
      /<string>\/usr\/bin\/node<\/string>\s*<string>[^<]*cli\.mjs<\/string>\s*<string>service<\/string>\s*<string>migrate<\/string>/,
    );
    assert.match(text, /<key>KeepAlive<\/key><false\/>/);
    assert.equal(readMigrationState(s.deps.home)?.status, "trying");
  },
);

test("the state file is read back, and anything else in it is no state", () => {
  const dir = testDir("kb-state-");
  assert.equal(readMigrationState(dir), null);
  writeMigrationState(dir, state("done"));
  assert.equal(readMigrationState(dir)?.status, "done");
  writeFileSync(migrationStateFile(dir), "{not json");
  assert.equal(readMigrationState(dir), null);
  writeFileSync(migrationStateFile(dir), JSON.stringify({ status: 3 }));
  assert.equal(readMigrationState(dir), null);
});

test("Settings → Updates shows the note when Kinbot stays on Node for a reason, and nothing otherwise", () => {
  const dir = testDir("kb-note-");
  assert.equal(runtimeNote(dir), null);
  for (const [status, shown] of [
    ["no-bun", true],
    ["refused", true],
    ["fell-back", true],
    ["done", false],
    ["trying", false],
    ["chose-node", false],
    ["bundle", false],
  ] as const) {
    writeMigrationState(dir, state(status));
    assert.equal(runtimeNote(dir), shown ? `${status} note` : null, status);
  }
});

// ---- migrateService: the helper, with the service writes and the health answers injected ----

function helper(answers: Record<string, boolean>, { applyFails = "", reloadFails = false } = {}) {
  const dir = testDir("kb-helper-");
  const file = path.join(dir, "kinbot.service");
  writeFileSync(file, "# the unit the user had\n" + textOn("linux", "node"));
  const calls: string[] = [];
  const lines: string[] = [];
  const deps: MigrateDeps = {
    home: path.join(dir, "home"),
    version: "0.3.0",
    bunSpec: () => specFor("bun"),
    nodeSpec: () => specFor("node"),
    serviceFile: file,
    apply: async (spec) => {
      calls.push(`apply ${spec.runtime}`);
      if (applyFails === spec.runtime) throw new Error(`systemctl failed for ${spec.runtime}`);
      writeFileSync(file, textOn("linux", spec.runtime));
    },
    reload: async () => {
      calls.push("reload");
      if (reloadFails) throw new Error("systemctl failed to reload");
    },
    answers: async (runtime) => (calls.push(`answers ${runtime}`), answers[runtime] ?? false),
    log: (line) => void lines.push(line),
    gatewayLog: path.join(dir, "gateway.log"),
    now: () => new Date("2026-12-06T10:00:00Z"),
  };
  return { deps, calls, lines, file, dir };
}

test("helper: Bun answers, so the service stays on Bun and the state says done", async () => {
  const h = helper({ bun: true });
  assert.equal(await migrateService(h.deps), "done");
  assert.deepEqual(h.calls, ["apply bun", "answers bun"]);
  assert.equal(readMigrationState(h.deps.home)?.status, "done");
  assert.equal(readMigrationState(h.deps.home)?.version, "0.3.0");
  assert.match(h.lines.join("\n"), /now runs on Bun/);
  assert.equal(runtimeNote(h.deps.home), null);
  assert.match(readFileSync(nodeBackupFile(h.deps.home, h.file), "utf8"), /the unit the user had/);
  assert.equal(existsSync(`${h.file}.node-backup`), false, "#84: never beside the service file, with its live Label");
});

test("helper: Bun never answers, so Node is put back, answers, and the state says fell-back", async () => {
  const h = helper({ node: true });
  assert.equal(await migrateService(h.deps), "fell-back");
  assert.deepEqual(h.calls, ["apply bun", "answers bun", "reload", "answers node"]);
  const note = readMigrationState(h.deps.home)?.note ?? "";
  assert.equal(readMigrationState(h.deps.home)?.status, "fell-back");
  assert.match(note, /Bun didn't answer, so Kinbot went back to Node\.js/);
  assert.match(note, new RegExp(`Logs: ${h.deps.gatewayLog.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(note, /node-backup/);
  assert.equal(runtimeNote(h.deps.home), note, "the updates screen shows it");
  assert.match(h.lines.join("\n"), /going back to Node\.js/);
});

test("helper: a service that can't be written for Bun goes straight back to Node without waiting on Bun", async () => {
  const h = helper({ node: true }, { applyFails: "bun" });
  assert.equal(await migrateService(h.deps), "fell-back");
  assert.deepEqual(h.calls, ["apply bun", "reload", "answers node"]);
  assert.match(
    readMigrationState(h.deps.home)?.note ?? "",
    /couldn't write the service for Bun \(systemctl failed for bun\)/,
  );
});

test("helper: when Node can't be put back, it says so loudly, with launchctl's own way to load it", async () => {
  const h = helper({ bun: false });
  const loadIt = "launchctl bootstrap gui/501 '/Users/me/Library/LaunchAgents/tools.kinbot.gateway.plist'";
  h.deps.reload = async () => {
    throw new Error(`Nothing is loaded for tools.kinbot.gateway, so it won't start until you run: ${loadIt}`);
  };
  assert.equal(await migrateService(h.deps), "fell-back");
  assert.ok(
    h.lines.some((line) => line.startsWith("ERROR: couldn't put Node.js back") && line.includes(loadIt)),
    h.lines.join("\n"),
  );
  const note = readMigrationState(h.deps.home)?.note ?? "";
  assert.ok(note.includes(loadIt), note);
});

test("helper: when Node can't be put back, or doesn't answer, it says Kinbot isn't answering and how to fix it", async () => {
  for (const h of [helper({ bun: false }, { reloadFails: true }), helper({ bun: false, node: false })]) {
    assert.equal(await migrateService(h.deps), "fell-back");
    const note = readMigrationState(h.deps.home)?.note ?? "";
    assert.match(note, /isn't answering on Node\.js either/);
    assert.match(note, /service install --runtime node/);
  }
});

test("helper: the way back puts the earlier service file back byte for byte and reloads it, rather than writing a new one", async () => {
  const h = helper({ node: true });
  // What a user may have made of the unit: a comment, their own variables, their own node, no newline at the end.
  const theirs = `# mine, keep it\r\n${textOn("linux", "node").replace("/usr/bin/node", "/opt/my node/bin/node")}Environment=HTTPS_PROXY=http://proxy:3128`;
  writeFileSync(h.file, theirs);
  assert.equal(await migrateService(h.deps), "fell-back");
  assert.equal(readFileSync(h.file, "utf8"), theirs);
  assert.deepEqual(h.calls, ["apply bun", "answers bun", "reload", "answers node"], "no Node spec is written over it");
});

test("helper: without a service file to back up, the way back writes the Node service", async () => {
  const h = helper({ node: true });
  h.deps.serviceFile = null;
  assert.equal(await migrateService(h.deps), "fell-back");
  assert.deepEqual(h.calls, ["apply bun", "answers bun", "apply node", "answers node"]);
});

test("helper: without a Bun, or without a Node to go back to, it writes nothing", async () => {
  const noBun = helper({});
  noBun.deps.bunSpec = () => {
    throw new Error("Bun wasn't found. Install it from https://bun.sh.");
  };
  assert.equal(await migrateService(noBun.deps), "refused");
  assert.deepEqual(noBun.calls, []);
  assert.equal(readMigrationState(noBun.deps.home)?.status, "no-bun");
  assert.equal(existsSync(nodeBackupFile(noBun.deps.home, noBun.file)), false);

  const noNode = helper({});
  noNode.deps.nodeSpec = () => {
    throw new Error("Couldn't find node on PATH.");
  };
  assert.equal(await migrateService(noNode.deps), "refused");
  assert.deepEqual(noNode.calls, []);
  assert.equal(readMigrationState(noNode.deps.home)?.status, "refused");
  assert.match(runtimeNote(noNode.deps.home) ?? "", /without a Node\.js to go back to/);
});

// ---- the real writes, on Linux and macOS, with `exec` faked and the folders in a temp dir ----

function withFolders<T>(fn: (dir: string) => Promise<T>, { needsHome = false } = {}) {
  const dir = testDir("kb-apply-");
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = dir;
  process.env.XDG_CONFIG_HOME = path.join(dir, "config");
  // Bun's os.homedir() ignores a HOME set while it runs, and a plist would land in the real ~/Library: don't write it.
  if (needsHome && homedir() !== dir) {
    process.env.HOME = saved.HOME;
    if (saved.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME;
    return Promise.resolve(undefined as T);
  }
  return fn(dir).finally(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
}
/** Records each command; `launchctl print` finds no job, as after a bootout that is done. */
const recorder = () => {
  const calls: string[] = [];
  return {
    calls,
    exec: async (command: string, args: string[]) => {
      calls.push(`${command} ${args.join(" ")}`);
      if (args[0] === "print") throw new Error(`launchctl print ${args[1]} failed (113): Could not find service`);
      return "";
    },
  };
};

test("Linux: the unit is written, enabled and restarted (enable --now leaves a running unit alone)", () =>
  withFolders(async (dir) => {
    const r = recorder();
    await applyService(specFor("bun", path.join(dir, ".kinbot")), { platform: "linux", exec: r.exec });
    assert.deepEqual(r.calls, [
      "systemctl --user daemon-reload",
      "systemctl --user enable --now kinbot.service",
      "systemctl --user restart kinbot.service",
    ]);
    assert.match(
      readFileSync(path.join(dir, "config", "systemd", "user", "kinbot.service"), "utf8"),
      /^ExecStart=\/home\/me\/\.bun\/bin\/bun --no-env-file /m,
    );
  }));

test(
  "macOS: the old job is booted out and the plist written and bootstrapped, with no extra restart",
  {
    skip:
      process.versions.bun &&
      "Bun's os.homedir() ignores the HOME set here; the plist would be written to the real home",
  },
  () =>
    withFolders(
      async (dir) => {
        const r = recorder();
        await applyService(specFor("bun", path.join(dir, ".kinbot")), { platform: "darwin", exec: r.exec });
        assert.equal(r.calls.length, 4);
        assert.match(r.calls[0], /^launchctl bootout gui\/\d+\/tools\.kinbot\.gateway$/);
        assert.match(r.calls[1], /^launchctl print gui\/\d+\/tools\.kinbot\.gateway$/, "waits until bootout is done");
        assert.match(r.calls[2], /^launchctl enable /);
        assert.match(r.calls[3], /^launchctl bootstrap gui\/\d+ .*tools\.kinbot\.gateway\.plist$/);
        const plist = readFileSync(path.join(dir, "Library", "LaunchAgents", "tools.kinbot.gateway.plist"), "utf8");
        assert.match(plist, /<string>\/home\/me\/\.bun\/bin\/bun<\/string>\s*<string>--no-env-file<\/string>/);
      },
      { needsHome: true },
    ),
);

test(
  "reload: launchd loads the plist on disk the careful way, systemd rereads the unit and restarts",
  needsPosixService,
  async () => {
    const mac = recorder();
    await reloadService(specFor("node"), { platform: "darwin", exec: mac.exec });
    assert.deepEqual(
      mac.calls.map((call) =>
        call.replace(/gui\/\d+/, "gui/UID").replace(/ \S*\/Library\/LaunchAgents\//, " ~/Library/LaunchAgents/"),
      ),
      [
        "launchctl bootout gui/UID/tools.kinbot.gateway",
        "launchctl print gui/UID/tools.kinbot.gateway",
        "launchctl enable gui/UID/tools.kinbot.gateway",
        "launchctl bootstrap gui/UID ~/Library/LaunchAgents/tools.kinbot.gateway.plist",
      ],
    );
    const linux = recorder();
    await reloadService(specFor("node"), { platform: "linux", exec: linux.exec });
    assert.deepEqual(linux.calls, ["systemctl --user daemon-reload", "systemctl --user restart kinbot.service"]);
  },
);

test("Linux, end to end with the real writes: Bun never answers, and the unit is Node again with the service restarted twice", () =>
  withFolders(async (dir) => {
    const r = recorder();
    const where = path.join(dir, ".kinbot");
    const unit = path.join(dir, "config", "systemd", "user", "kinbot.service");
    await applyService(specFor("node", where), { platform: "linux", exec: r.exec });
    const before = readFileSync(unit, "utf8");
    r.calls.length = 0;
    const result = await migrateService({
      home: where,
      version: "0.3.0",
      bunSpec: () => specFor("bun", where),
      nodeSpec: () => specFor("node", where),
      serviceFile: unit,
      apply: (spec) => applyService(spec, { platform: "linux", exec: r.exec }),
      reload: () => reloadService(specFor("node", where), { platform: "linux", exec: r.exec }),
      answers: async (runtime) => runtime === "node",
      log: () => {},
      gatewayLog: path.join(where, "logs", "gateway.log"),
    });
    assert.equal(result, "fell-back");
    assert.equal(readFileSync(unit, "utf8"), before, "the unit is byte for byte the Node one again");
    assert.equal(readFileSync(nodeBackupFile(where, unit), "utf8"), before);
    assert.equal(r.calls.filter((call) => call.endsWith("restart kinbot.service")).length, 2);
    assert.equal(readMigrationState(where)?.status, "fell-back");
  }));

test("health: it answers once the gateway says it is on that runtime, and a gateway on the other one does not count", async () => {
  const waits: number[] = [];
  let clock = 0;
  const run = (replies: ({ ok?: boolean; runtime?: string } | null)[], runtime: RuntimeName, timeoutMs: number) => {
    let i = 0;
    return gatewayAnswers(3780, runtime, timeoutMs, {
      fetchHealth: async () => replies[Math.min(i++, replies.length - 1)],
      sleep: async (ms) => void (waits.push(ms), (clock += ms)),
      now: () => clock,
    });
  };
  assert.equal(await run([null, { ok: true, runtime: "node" }, { ok: true, runtime: "bun" }], "bun", 30000), true);
  clock = 0;
  assert.equal(
    await run([{ ok: true, runtime: "node" }], "bun", 5000),
    false,
    "the old Node gateway is still up, so Bun hasn't answered",
  );
  clock = 0;
  assert.equal(await run([{ ok: false, runtime: "bun" }], "bun", 3000), false);
  clock = 0;
  assert.equal(
    await run([{ ok: true }], "node", 3000),
    false,
    "an older gateway that doesn't say its runtime never counts",
  );
});

// ---- the CLI: `service migrate` by hand, and `serve` on a service that is still on Node ----

const linux = { skip: process.platform !== "linux" && "writes a systemd unit" };
const cliMjs = new URL("./cli.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function machine() {
  const dir = testDir("kb-mig-cli-");
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const script = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  const log = path.join(dir, "calls.log");
  script("bun", "echo 1.4.5");
  script("node", "echo v24.0.0");
  script("systemctl", `echo "systemctl $@" >> "${log}"`);
  const homeDir = path.join(dir, "home");
  // What gateway.pid held when the helper was started: Windows stops the gateway by it.
  script(
    "systemd-run",
    `read -r pid < "${homeDir}/gateway.pid"; echo "$pid" > "${dir}/pid-at-helper"; echo "systemd-run $@" >> "${log}"`,
  );
  const env = {
    PATH: [path.dirname(process.execPath), bin].join(path.delimiter),
    KINBOT_HOME: homeDir,
    XDG_CONFIG_HOME: path.join(dir, "config"),
    HOME: dir,
  };
  const unit = path.join(dir, "config", "systemd", "user", "kinbot.service");
  // The service a Node-era install left: the unit, written the way Node-era code wrote it.
  const nodeUnit = () => {
    mkdirSync(path.dirname(unit), { recursive: true });
    writeFileSync(
      unit,
      systemdUnit(
        serviceSpec({
          runtime: "node",
          bin: path.join(bin, "node"),
          cli: path.join(dir, "cli.mjs"),
          home: homeDir,
          pathEnv: env.PATH,
        }),
      ),
    );
  };
  return {
    dir,
    bin,
    env,
    unit,
    log,
    home: homeDir,
    nodeUnit,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
  };
}

function kinbot(args: string[], env: Record<string, string>) {
  return new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) =>
    execFile(process.execPath, [cliMjs, ...args], { env, timeout: 30000 }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: unknown }).code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

test(
  "`service migrate` writes the service for Bun, restarts it once Bun answers, and keeps the Node unit as a backup",
  linux,
  async () => {
    const m = machine();
    m.nodeUnit();
    const server = http.createServer((_, res) =>
      res
        .setHeader("content-type", "application/json")
        .end(JSON.stringify({ ok: true, runtime: "bun", version: "0.3.0" })),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      mkdirSync(m.home, { recursive: true });
      writeFileSync(path.join(m.home, ".env"), `PORT=${(server.address() as { port: number }).port}\n`);
      const result = await kinbot(["service", "migrate"], m.env);
      assert.equal(result.code, 0, result.stderr + result.stdout);
      const wanted = stableRuntime("bun", { pathEnv: m.env.PATH }); // the fake bun under Node; this very bun when the CLI runs on it
      assert.ok(
        readFileSync(m.unit, "utf8")
          .split("\n")
          .some((line) => line.startsWith(`ExecStart=${wanted} --no-env-file `) && line.endsWith("cli.mjs serve")),
      );
      assert.match(readFileSync(nodeBackupFile(m.home, m.unit), "utf8"), /^ExecStart=\S*node /m);
      assert.deepEqual(m.calls().trim().split("\n"), [
        "systemctl --user daemon-reload",
        "systemctl --user enable --now kinbot.service",
        "systemctl --user restart kinbot.service",
      ]);
      assert.equal(readMigrationState(m.home)?.status, "done");
      assert.match(readFileSync(path.join(m.home, "logs", "update.log"), "utf8"), /now runs on Bun/);
      // Asked again, it has nothing to do.
      assert.match((await kinbot(["service", "migrate"], m.env)).stdout, /already runs on Bun/);
    } finally {
      server.close();
    }
  },
);

test("`service migrate` without a Bun leaves the unit alone and exits with an error", linux, async () => {
  const m = machine();
  m.nodeUnit();
  const before = readFileSync(m.unit, "utf8");
  // A PATH with Node only. Under Bun the CLI under test is Bun itself, which has nothing to move to; skip there.
  if (process.versions.bun) return;
  const result = await kinbot(["service", "migrate"], {
    ...m.env,
    PATH: path.dirname(process.execPath),
    BUN_INSTALL: path.join(m.dir, "none"),
    HOME: path.join(m.dir, "empty"),
  });
  assert.equal(result.code, 1);
  assert.equal(readFileSync(m.unit, "utf8"), before);
  assert.equal(m.calls(), "");
  assert.equal(readMigrationState(m.home)?.status, "no-bun");
});

test(
  "`serve` on a service still on Node starts the gateway, and once it listens records `trying` and starts the helper outside the service",
  { skip: linux.skip || (process.versions.bun && "under Bun the gateway already is on Bun") },
  async () => {
    const m = machine();
    m.nodeUnit();
    mkdirSync(m.home, { recursive: true });
    // The gateway itself is real, so keep it away from anything real: port 0, a T3 that isn't there, a home in the temp dir.
    const child = spawn(process.execPath, [cliMjs, "serve"], {
      env: {
        ...m.env,
        KINBOT_SERVICE: "1",
        PORT: "0",
        HOST: "127.0.0.1",
        T3_URL: "http://127.0.0.1:1",
        T3_TOKEN: "test",
      },
      stdio: "ignore",
    });
    try {
      const end = Date.now() + 20000;
      while (Date.now() < end && !m.calls().includes("systemd-run")) await new Promise((r) => setTimeout(r, 100));
      const [call] = m.calls().trim().split("\n");
      assert.match(call, /^systemd-run --user --collect --quiet /);
      assert.match(call, / service migrate$/);
      assert.equal(
        readFileSync(path.join(m.dir, "pid-at-helper"), "utf8").trim(),
        String(child.pid),
        "the helper started before the gateway listened and wrote gateway.pid",
      );
      assert.equal(readMigrationState(m.home)?.status, "trying");
      assert.match(
        readFileSync(path.join(m.home, "logs", "update.log"), "utf8"),
        /Moving Kinbot's background service from Node\.js to Bun/,
      );
      assert.equal(
        /^ExecStart=\S*bun /m.test(readFileSync(m.unit, "utf8")),
        false,
        "the service file is the helper's to write, not the gateway's",
      );
    } finally {
      child.kill();
    }
  },
);

for (const [how, setUp] of [
  ["KINBOT_RUNTIME=node in the environment", (m: ReturnType<typeof machine>) => ({ ...m.env, KINBOT_RUNTIME: "node" })],
  [
    "KINBOT_RUNTIME=node in KINBOT_HOME/.env",
    (m: ReturnType<typeof machine>) => (writeFileSync(path.join(m.home, ".env"), "KINBOT_RUNTIME=node\n"), m.env),
  ],
  [
    "node in KINBOT_HOME/runtime-choice (what `service install --runtime node` and `install.sh --runtime node` write)",
    (m: ReturnType<typeof machine>) => (writeFileSync(path.join(m.home, "runtime-choice"), "node\n"), m.env),
  ],
] as const) {
  test(
    `\`serve\` never moves a service whose owner chose Node: ${how}`,
    { skip: linux.skip || (process.versions.bun && "under Bun the gateway already is on Bun") },
    async () => {
      const m = machine();
      m.nodeUnit();
      mkdirSync(m.home, { recursive: true });
      const before = readFileSync(m.unit, "utf8");
      const child = spawn(process.execPath, [cliMjs, "serve"], {
        env: { ...setUp(m), KINBOT_SERVICE: "1", PORT: "0", HOST: "127.0.0.1", T3_URL: "http://127.0.0.1:1" },
        stdio: "ignore",
      });
      try {
        // `chose-node` is written before the gateway starts; after it, the helper would already have been started.
        const end = Date.now() + 20000;
        while (Date.now() < end && readMigrationState(m.home)?.status !== "chose-node")
          await new Promise((r) => setTimeout(r, 100));
        assert.equal(readMigrationState(m.home)?.status, "chose-node");
        await new Promise((r) => setTimeout(r, 500));
        assert.equal(m.calls(), "", "nothing was started");
        assert.equal(readFileSync(m.unit, "utf8"), before);
        assert.match(
          readFileSync(path.join(m.home, "logs", "update.log"), "utf8"),
          /stays on Node\.js because you chose it/,
        );
      } finally {
        child.kill();
      }
    },
  );
}

// (#84) What the move left behind on the real Mac: the helper's job stayed loaded, and the `kinbot` command stayed on Node.
test(
  "macOS: once the move is over the helper's job is booted out and its plist removed, never while it is trying",
  needsPosixService,
  async () => {
    const dir = testDir("kb-forget-");
    const plist = path.join(dir, "runtime-migrate.plist");
    writeFileSync(plist, "<plist/>");
    const r = recorder();
    writeMigrationState(dir, { status: "trying", at: "x", version: "0.3.0", note: "" });
    await forgetHelper({ home: dir, platform: "darwin", exec: r.exec });
    assert.deepEqual([r.calls, existsSync(plist)], [[], true], "a helper that is still moving is left alone");
    writeMigrationState(dir, { status: "done", at: "x", version: "0.3.0", note: "" });
    await forgetHelper({ home: dir, platform: "linux", exec: r.exec });
    assert.deepEqual([r.calls, existsSync(plist)], [[], true], "Linux has no such job");
    await forgetHelper({ home: dir, platform: "darwin", exec: r.exec });
    assert.equal(existsSync(plist), false);
    assert.deepEqual(
      r.calls.map((call) => call.replace(/gui\/\d+/, "gui/UID")),
      ["launchctl bootout gui/UID/tools.kinbot.gateway.migrate"],
    );
    // A gateway that starts after an earlier move (here, on Bun) clears what that move left.
    const again = recorder();
    const s = start({ platform: "darwin", runtime: "bun", exec: again.exec }, { dirOf: testDir("kb-forget-start-") });
    writeMigrationState(s.deps.home, { status: "fell-back", at: "x", version: "0.2.0", note: "" });
    writeFileSync(path.join(s.deps.home, "runtime-migrate.plist"), "<plist/>");
    await s.run();
    assert.equal(existsSync(path.join(s.deps.home, "runtime-migrate.plist")), false);
  },
);

const nodeLauncher = (root: string) =>
  `#!/bin/sh\n# Written by the Kinbot installer: runs the installed version.\nKINBOT_HOME="\${KINBOT_HOME:-${root}}" exec "/opt/homebrew/bin/node" "${root}/runtime/current/server/cli.mjs" "$@"\n`;

test("after the move, the installer's Node launcher runs on Bun the way the installer writes it; one that isn't the installer's is left alone", () => {
  const bin = testDir("kb-launchers-");
  writeFileSync(path.join(bin, "kinbot"), nodeLauncher("/Users/me/.kinbot"));
  assert.deepEqual(moveLaunchersToBun({ binDir: bin, bun: "/Users/me/.bun/bin/bun" }), [path.join(bin, "kinbot")]);
  assert.equal(
    readFileSync(path.join(bin, "kinbot"), "utf8"),
    `#!/bin/sh\n# Written by the Kinbot installer: runs the installed version.\nKINBOT_HOME="\${KINBOT_HOME:-/Users/me/.kinbot}" exec "/Users/me/.bun/bin/bun" --no-env-file "/Users/me/.kinbot/runtime/current/server/cli.mjs" "$@"\n`,
  );
  if (process.platform !== "win32") assert.equal(statSync(path.join(bin, "kinbot")).mode & 0o777, 0o755);
  assert.deepEqual(
    moveLaunchersToBun({ binDir: bin, bun: "/Users/me/.bun/bin/bun" }),
    [],
    "a Bun launcher is left as it is",
  );
  const own = testDir("kb-launchers-own-");
  writeFileSync(path.join(own, "kinbot"), '#!/bin/sh\n# the person\'s own\nexec node /x/cli.mjs "$@"\n');
  assert.deepEqual(moveLaunchersToBun({ binDir: own, bun: "/Users/me/.bun/bin/bun" }), []);
  assert.match(readFileSync(path.join(own, "kinbot"), "utf8"), /the person's own/);
});
