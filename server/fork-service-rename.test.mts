// The background service changes name (threebot.service → kinbot.service), with a fake systemctl and launchctl that only write
// down what they were asked, in a temp HOME and XDG_CONFIG_HOME. Never the real unit, never a real service.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  convertUnit,
  considerRename,
  installedSpec,
  legacyServiceFiles,
  legacyServiceText,
  readRenameState,
  renameDecision,
  renameService,
  retireLegacyService,
} from "./fork-service-rename.mts";
import { serviceSpec, systemdUnit } from "./service.mts";
import { testDir } from "./fork-testdirs.mts";

const OLD_HOME = "/home/u/.threebot";
const NEW_HOME = "/home/u/.kinbot";

const OLD_UNIT = `[Unit]
Description=Kinbot
After=network-online.target

[Service]
ExecStart=/home/u/.bun/bin/bun --no-env-file ${OLD_HOME}/runtime/current/server/cli.mjs serve
WorkingDirectory=${OLD_HOME}
Environment=PATH=/home/u/.bun/bin:/usr/bin
Environment=THREEBOT_HOME=${OLD_HOME}
Environment=THREEBOT_SERVICE=1
Environment=MY_OWN_SETTING=yes
Restart=always
RestartSec=5
StandardOutput=append:${OLD_HOME}/logs/gateway.log
StandardError=append:${OLD_HOME}/logs/gateway.log

[Install]
WantedBy=default.target
`;

test("the unit becomes Kinbot's with its own lines kept: new paths and variables, the old name as an alias", () => {
  const unit = convertUnit(OLD_UNIT, { oldHome: OLD_HOME, newHome: NEW_HOME });
  assert.match(
    unit,
    new RegExp(`^ExecStart=/home/u/.bun/bin/bun --no-env-file ${NEW_HOME}/runtime/current/server/cli.mjs serve$`, "m"),
  );
  assert.match(unit, new RegExp(`^WorkingDirectory=${NEW_HOME}$`, "m"));
  assert.match(unit, new RegExp(`^StandardOutput=append:${NEW_HOME}/logs/gateway.log$`, "m"));
  assert.match(unit, /^Environment=PATH=\/home\/u\/.bun\/bin:\/usr\/bin$/m);
  assert.match(unit, /^Environment=MY_OWN_SETTING=yes$/m, "the person's own setting stays");
  assert.match(unit, new RegExp(`^Environment=KINBOT_HOME=${NEW_HOME}$`, "m"));
  assert.match(unit, /^Environment=KINBOT_SERVICE=1$/m);
  assert.match(
    unit,
    new RegExp(`^Environment=THREEBOT_HOME=${NEW_HOME}$`, "m"),
    "a rollback to a Threebot release finds what it reads",
  );
  assert.match(unit, /^Environment=THREEBOT_SERVICE=1$/m);
  assert.equal((unit.match(/THREEBOT_HOME/g) ?? []).length, 1);
  assert.match(unit, /\[Install\]\nAlias=threebot\.service\nWantedBy=default.target/);
  assert.doesNotMatch(unit, /\/\.threebot/);
  assert.equal(convertUnit(unit, { oldHome: OLD_HOME, newHome: NEW_HOME }), unit, "converting twice changes nothing");
});

test("a unit written for a service that took over keeps its alias and old variables when it is written again", () => {
  const spec = serviceSpec({
    cli: `${NEW_HOME}/runtime/current/server/cli.mjs`,
    home: NEW_HOME,
    runtime: "bun",
    bin: "/home/u/.bun/bin/bun",
    legacy: true,
  });
  const text = systemdUnit(spec);
  assert.match(text, /^Alias=threebot\.service$/m);
  assert.match(text, /^Environment=THREEBOT_SERVICE=1$/m);
  const fresh = systemdUnit(serviceSpec({ cli: "/x/cli.mjs", home: NEW_HOME, runtime: "bun", bin: "/b/bun" }));
  assert.doesNotMatch(fresh, /threebot/i, "a new install has no trace of the old name");
});

type Calls = string[];
/** A systemctl that keeps which units are active and which files exist, the way the real one would answer. */
function world(extra: { dependents?: string[]; failEnable?: boolean } = {}) {
  const root = testDir("kb-svc-");
  const config = path.join(root, "config");
  const unitDir = path.join(config, "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const home = path.join(root, "home", ".kinbot");
  mkdirSync(path.join(home, "runtime"), { recursive: true });
  const active = new Set<string>(["threebot.service", ...(extra.dependents ?? [])]);
  const calls: Calls = [];
  let answering = true;
  const unit = (name: string) => path.join(unitDir, name);
  const exec = async (command: string, args: string[]) => {
    calls.push([path.basename(command), ...args].join(" "));
    const [, verb, a, b] = args;
    if (verb === "list-dependencies")
      return ["threebot.service", ...(extra.dependents ?? []).map((d) => `  ${d}`), "  default.target"].join("\n");
    if (verb === "is-active") {
      if (active.has(b)) return "active";
      throw Object.assign(new Error("inactive"), { code: 3 });
    }
    if (verb === "disable") {
      const name = a === "--now" ? b : a;
      if (name === "kinbot.service") rmSync(unit("threebot.service"), { force: true }); // its Alias= link goes with it
      if (a === "--now") {
        active.delete(name);
        if (name === "threebot.service") for (const d of extra.dependents ?? []) active.delete(d); // stopping a unit stops those that require it
      }
      return "";
    }
    if (verb === "enable") {
      if (extra.failEnable && b === "kinbot.service") throw new Error("enable failed: boom");
      active.add(b);
      if (b === "kinbot.service" && /^Alias=threebot\.service$/m.test(readFileSync(unit("kinbot.service"), "utf8")))
        symlinkSync("kinbot.service", unit("threebot.service")); // the Alias= link
      return "";
    }
    if (verb === "start") {
      active.add(a);
      return "";
    }
    return "";
  };
  return {
    root,
    config,
    unitDir,
    home,
    calls,
    active,
    exec,
    answers: async () => (active.has("kinbot.service") ? answering : active.has("threebot.service")),
    setAnswering: (v: boolean) => (answering = v),
  };
}

const env = (w: ReturnType<typeof world>) => ({ ...process.env, XDG_CONFIG_HOME: w.config });
const install = (w: ReturnType<typeof world>) => {
  writeFileSync(path.join(w.unitDir, "threebot.service"), OLD_UNIT);
  mkdirSync(path.join(w.unitDir, "threebot.service.d"));
  writeFileSync(path.join(w.unitDir, "threebot.service.d", "override.conf"), "[Service]\nNice=5\n");
};

test("linux: the unit is written under the new name, the old one removed, dependents started again, the drop-in follows", async () => {
  const w = world({ dependents: ["threebot-discord-financeiro.service", "threebot-financeiro-planilha.service"] });
  install(w);
  const result = await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: w.exec as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: () => {},
    env: env(w),
  });
  assert.equal(result, "done");
  const kinbot = path.join(w.unitDir, "kinbot.service");
  assert.match(readFileSync(kinbot, "utf8"), /^Environment=MY_OWN_SETTING=yes$/m);
  assert.equal(
    lstatSync(path.join(w.unitDir, "threebot.service")).isSymbolicLink(),
    true,
    "the old name is an alias now",
  );
  assert.equal(readlinkSync(path.join(w.unitDir, "threebot.service")), "kinbot.service");
  assert.equal(readFileSync(path.join(w.unitDir, "kinbot.service.d", "override.conf"), "utf8"), "[Service]\nNice=5\n");
  assert.equal(existsSync(path.join(w.unitDir, "threebot.service.d")), false);
  assert.ok(w.active.has("kinbot.service") && !w.active.has("threebot.service"));
  // The owner's own units went down with the old one and came back; none was written, renamed or edited.
  assert.ok(
    w.active.has("threebot-discord-financeiro.service") && w.active.has("threebot-financeiro-planilha.service"),
  );
  assert.equal(existsSync(path.join(w.unitDir, "threebot-discord-financeiro.service")), false);
  assert.ok(
    w.calls.indexOf("systemctl --user disable --now threebot.service") <
      w.calls.indexOf("systemctl --user enable --now kinbot.service"),
  );
  assert.equal(readRenameState(w.home)?.status, "done");
  assert.match(
    readFileSync(path.join(w.home, "runtime", "threebot.service.pre-kinbot"), "utf8"),
    /THREEBOT_HOME/,
    "a copy of the old unit is kept",
  );
  assert.equal(legacyServiceText("linux", w.home, env(w)), null, "an alias is not a Threebot service file");
});

test("linux: when the gateway doesn't answer, the old unit is back and running, and the move is not tried again for this version", async () => {
  const w = world({ dependents: ["threebot-discord-financeiro.service"] });
  install(w);
  w.setAnswering(false);
  const lines: string[] = [];
  const result = await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: w.exec as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: (l) => lines.push(l),
    env: env(w),
    timeoutMs: { new: 1, old: 1 },
  });
  assert.equal(result, "fell-back");
  assert.equal(readFileSync(path.join(w.unitDir, "threebot.service"), "utf8"), OLD_UNIT, "byte for byte");
  assert.equal(existsSync(path.join(w.unitDir, "kinbot.service")), false);
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot.service.d", "override.conf"), "utf8"),
    "[Service]\nNice=5\n",
  );
  assert.ok(w.active.has("threebot.service") && w.active.has("threebot-discord-financeiro.service"));
  const state = readRenameState(w.home)!;
  assert.equal(state.status, "fell-back");
  assert.match(state.note, /kept its old name/);
  assert.equal(renameDecision({ state, version: "0.3.0", serviceText: OLD_UNIT }), "stay");
  assert.equal(
    renameDecision({ state, version: "0.3.1", serviceText: OLD_UNIT }),
    "move",
    "the next version tries again",
  );
});

test("linux: a unit that can't be enabled is put back the same way", async () => {
  const w = world();
  install(w);
  const result = await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: (async (...a: Parameters<typeof w.exec>) => w.exec(...a)) as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: () => {},
    env: env(w),
  });
  assert.equal(result, "done"); // control: enabling works
  const bad = world({ failEnable: true });
  install(bad);
  const failed = await renameService({
    home: bad.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: bad.exec as never,
    cli: "/x/cli.mjs",
    answers: bad.answers,
    log: () => {},
    env: env(bad),
  });
  assert.equal(failed, "fell-back");
  assert.equal(readFileSync(path.join(bad.unitDir, "threebot.service"), "utf8"), OLD_UNIT);
  assert.ok(bad.active.has("threebot.service"));
});

test("nothing to do once it has the new name, and running the helper again is harmless", async () => {
  const w = world();
  install(w);
  const first = await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: w.exec as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: () => {},
    env: env(w),
  });
  const calls = w.calls.length;
  const again = await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: w.exec as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: () => {},
    env: env(w),
  });
  assert.deepEqual([first, again], ["done", "nothing"]);
  assert.equal(w.calls.length, calls, "no systemctl call the second time");
});

test("the gateway waits for an update in flight, then starts the helper outside the service", async () => {
  const w = world();
  install(w);
  let busy = 2;
  const started: string[][] = [];
  const slept: number[] = [];
  const decision = await considerRename({
    home: w.home,
    version: "0.3.0",
    cli: "/x/cli.mjs",
    platform: "linux",
    env: { ...env(w), PATH: "/usr/bin" },
    execPath: "/home/u/.bun/bin/bun",
    ready: async () => true,
    updateBusy: () => busy-- > 0,
    sleep: async (ms) => void slept.push(ms),
    start: (command) => void started.push(command),
  });
  assert.equal(decision, "move");
  assert.deepEqual(slept, [5000, 5000]);
  assert.equal(started.length, 1);
  assert.match(
    started[0].join(" "),
    /systemd-run --user --collect --quiet .*--setenv=PATH=\/usr\/bin .*\/bun \/x\/cli\.mjs service rename$/,
  );
  // Once the unit has its new name, there is nothing to look at.
  await renameService({
    home: w.home,
    oldHome: OLD_HOME,
    version: "0.3.0",
    platform: "linux",
    exec: w.exec as never,
    cli: "/x/cli.mjs",
    answers: w.answers,
    log: () => {},
    env: env(w),
  });
  assert.equal(
    await considerRename({
      home: w.home,
      version: "0.3.0",
      cli: "/x/cli.mjs",
      platform: "linux",
      env: env(w),
      ready: async () => true,
      start: () => assert.fail("no helper"),
    }),
    "stay",
  );
});

test("macOS: the job is booted out under the old label, the plist is written under the new one", async () => {
  const root = testDir("kb-mac-");
  const osHome = path.join(root, "home");
  const macEnv = { ...process.env, HOME: osHome };
  {
    const home = path.join(osHome, ".kinbot");
    const agents = path.join(osHome, "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    mkdirSync(path.join(home, "runtime"), { recursive: true });
    const plist = `<?xml version="1.0"?><plist><dict><key>Label</key><string>tools.threebot.gateway</string><key>ProgramArguments</key><array><string>/home/u/.bun/bin/bun</string><string>--no-env-file</string><string>/x/cli.mjs</string><string>serve</string></array><key>EnvironmentVariables</key><dict><key>THREEBOT_HOME</key><string>${OLD_HOME}</string></dict></dict></plist>`;
    writeFileSync(path.join(agents, "tools.threebot.gateway.plist"), plist);
    const calls: string[] = [];
    const exec = async (command: string, args: string[]) => {
      calls.push([command, ...args].join(" "));
      if (args[0] === "print") throw Object.assign(new Error("Could not find service"), { code: 113 });
      return "";
    };
    const result = await renameService({
      home,
      oldHome: OLD_HOME,
      version: "0.3.0",
      platform: "darwin",
      exec: exec as never,
      cli: "/x/cli.mjs",
      answers: async () => true,
      log: () => {},
      env: macEnv,
    });
    assert.equal(result, "done");
    assert.equal(existsSync(path.join(agents, "tools.threebot.gateway.plist")), false);
    const next = readFileSync(path.join(agents, "tools.kinbot.gateway.plist"), "utf8");
    assert.match(next, /<key>Label<\/key><string>tools\.kinbot\.gateway<\/string>/);
    assert.match(next, /<key>KINBOT_SERVICE<\/key><string>1<\/string>/);
    assert.ok(
      calls.findIndex((c) => /bootout .*\/tools\.threebot\.gateway$/.test(c)) <
        calls.findIndex((c) => /bootstrap .*tools\.kinbot\.gateway\.plist/.test(c)),
      calls.join("\n"),
    );
  }
});

test("uninstall takes a Threebot-named service away too, and leaves the owner's own units alone", async () => {
  const w = world();
  install(w);
  writeFileSync(path.join(w.unitDir, "threebot-discord-financeiro.service"), "[Unit]\nRequires=threebot.service\n");
  await retireLegacyService({ platform: "linux", home: w.home, exec: w.exec as never, env: env(w) });
  assert.equal(existsSync(path.join(w.unitDir, "threebot.service")), false);
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot-discord-financeiro.service"), "utf8"),
    "[Unit]\nRequires=threebot.service\n",
  );
  assert.deepEqual(legacyServiceFiles("linux", w.home, env(w))?.extra, [path.join(w.unitDir, "threebot.service.d")]);
});

test("the service to ask about is the new one, or the old one while the move hasn't happened", () => {
  const w = world();
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = w.config;
  try {
    const spec = serviceSpec({ cli: "/x/cli.mjs", home: w.home, runtime: "bun", bin: "/b/bun" });
    assert.equal(installedSpec(spec, { platform: "linux" }).unit, "kinbot.service", "nothing installed: the new name");
    install(w);
    assert.equal(
      installedSpec(spec, { platform: "linux" }).unit,
      "threebot.service",
      "only the old unit is there: that one",
    );
    writeFileSync(path.join(w.unitDir, "kinbot.service"), "[Unit]\n");
    assert.equal(installedSpec(spec, { platform: "linux" }).unit, "kinbot.service");
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  }
});
