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
import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { test } from "node:test";
import {
  convertUnit,
  considerRename,
  installedSpec,
  HOME_PIN_FILE,
  parseEnvironmentLine,
  pinLegacyServiceHome,
  renamePending,
  legacyServiceFiles,
  legacyServiceText,
  readRenameState,
  renameDecision,
  renameService,
  retireLegacyService,
} from "./fork-service-rename.mts";
import { serviceSpec, systemdUnit } from "./service.mts";
import { isolationTrustProblem } from "./fork-app-keys.mts";
import { testDir } from "./fork-testdirs.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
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
  const config = path.join(root, "home", ".config"); // inside the HOME, as a unit folder has to be to be looked at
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

const env = (w: ReturnType<typeof world>) => ({
  ...process.env,
  HOME: path.dirname(w.home),
  XDG_CONFIG_HOME: w.config,
});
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
  const previous = { xdg: process.env.XDG_CONFIG_HOME, home: process.env.HOME };
  process.env.XDG_CONFIG_HOME = w.config;
  process.env.HOME = path.dirname(w.home); // both: a unit folder is only looked at inside the HOME it is for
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
    if (previous.xdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous.xdg;
    if (previous.home === undefined) delete process.env.HOME;
    else process.env.HOME = previous.home;
  }
});

// ---- the guard: a swapped HOME never reaches the real user's units ----

test("with HOME swapped and the real user's XDG_CONFIG_HOME kept, the units looked at (and written to) are the swapped HOME's", () => {
  const w = world();
  const decoy = testDir("kb-decoy-"); // stands for the real ~/.config of whoever runs the tests
  const decoyUnits = path.join(decoy, "systemd", "user");
  mkdirSync(decoyUnits, { recursive: true });
  writeFileSync(path.join(decoyUnits, "threebot.service"), OLD_UNIT);
  const swapped = { ...process.env, HOME: path.dirname(w.home), XDG_CONFIG_HOME: decoy } as NodeJS.ProcessEnv;
  const files = legacyServiceFiles("linux", w.home, swapped)!;
  assert.equal(files.file, path.join(path.dirname(w.home), ".config", "systemd", "user", "threebot.service"));
  assert.equal(legacyServiceText("linux", w.home, swapped), null, "the decoy's unit is not seen");
  assert.equal(renamePending("linux", w.home, swapped), false);
  assert.equal(
    pinLegacyServiceHome({
      platform: "linux",
      home: w.home,
      env: swapped,
      reload: () => assert.fail("reached the decoy"),
    }),
    "none",
  );
  assert.deepEqual(readdirSync(decoyUnits), ["threebot.service"], "nothing was added there");
  // The same folder inside the HOME is honoured.
  const inside = { ...swapped, XDG_CONFIG_HOME: path.join(path.dirname(w.home), "cfg") };
  assert.equal(
    legacyServiceFiles("linux", w.home, inside)!.file,
    path.join(path.dirname(w.home), "cfg", "systemd", "user", "threebot.service"),
  );
});

// ---- B6: a line that holds one of ours and the owner's ----

test("an Environment= line is read the way systemd reads it: bare, double-quoted and single-quoted assignments", () => {
  assert.deepEqual(parseEnvironmentLine(`A=1 "B=two words" 'C=3 4' D="x" E=`), [
    ["A", "1"],
    ["B", "two words"],
    ["C", "3 4"],
    ["D", `"x"`],
    ["E", ""],
  ]);
  assert.deepEqual(parseEnvironmentLine(String.raw`"Q=say \"hi\""`), [["Q", 'say "hi"']]);
  assert.deepEqual(parseEnvironmentLine("   "), []);
});

test("an assignment of the owner's that shares a line with THREEBOT_HOME is kept", () => {
  const text = `[Service]\nExecStart=/b/bun x serve\nEnvironment=THREEBOT_HOME=${OLD_HOME} OWNER_SECRET_SETTING=keepme "SPACED=a b" THREEBOT_SERVICE=1\nEnvironment="THREEBOT_HOME=${OLD_HOME}"\nRestart=always\n\n[Install]\nWantedBy=default.target\n`;
  const unit = convertUnit(text, { oldHome: OLD_HOME, newHome: NEW_HOME });
  assert.match(unit, /^Environment=OWNER_SECRET_SETTING=keepme "SPACED=a b"$/m);
  assert.equal((unit.match(/^Environment=KINBOT_HOME=/gm) ?? []).length, 1);
  assert.equal((unit.match(/THREEBOT_HOME=/g) ?? []).length, 1, "ours once, on the new path");
  assert.match(unit, new RegExp(`^Environment=THREEBOT_HOME=${NEW_HOME}$`, "m"));
  assert.equal(convertUnit(unit, { oldHome: OLD_HOME, newHome: NEW_HOME }), unit);
});

// ---- B2: a rollback to 0.2.0 must find the real folder ----

/** What THREEBOT_HOME is for a service that starts from this unit: the last assignment, the drop-ins (in name order) after the unit. */
function effectiveThreebotHome(units: string, name = "threebot.service") {
  const texts = [readFileSync(path.join(units, name), "utf8")];
  const dir = path.join(units, `${name}.d`);
  if (existsSync(dir))
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".conf"))
      .toSorted())
      texts.push(readFileSync(path.join(dir, file), "utf8"));
  return texts
    .flatMap((text) => [...text.matchAll(/^Environment=(.*)$/gm)].flatMap((m) => parseEnvironmentLine(m[1])))
    .findLast(([key]) => key === "THREEBOT_HOME")?.[1];
}

/** The folder as a migrated install has it: ~/.kinbot real, ~/.threebot a link to it, and the unit 0.2.0 wrote, naming the link. */
function migrated() {
  const w = world();
  const osHome = realpathSync(path.dirname(w.home));
  const link = path.join(osHome, ".threebot");
  symlinkSync(".kinbot", link);
  mkdirSync(path.join(osHome, ".config", "kinbot", "keys"), { recursive: true });
  writeFileSync(path.join(w.unitDir, "threebot.service"), OLD_UNIT.replaceAll(OLD_HOME, link));
  return { ...w, osHome, link, env: { ...process.env, HOME: osHome, XDG_CONFIG_HOME: w.config } as NodeJS.ProcessEnv };
}

test("0.2.0 comes back on the old unit and finds the real folder: the link is not on the way to THREEBOT_HOME", () => {
  const m = migrated();
  // Before: what 0.2.0's own check says of the unit as it stands. Isolated bots, a link on the way: the API answers 503.
  const before = effectiveThreebotHome(m.unitDir)!;
  assert.equal(before, m.link);
  assert.match(isolationTrustProblem(m.osHome, before) ?? "", /\.threebot is a link/);
  let reloads = 0;
  const pinned = pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => void reloads++ });
  assert.equal(pinned, "pinned");
  assert.equal(reloads, 1, "systemd is told to read it");
  const after = effectiveThreebotHome(m.unitDir)!;
  assert.equal(after, realpathSync(m.home));
  assert.equal(isolationTrustProblem(m.osHome, after), null, "no link on the way: the gateway trusts its folder");
  // The unit itself is untouched: only a drop-in was added, and the owner's own drop-in is still read.
  assert.equal(readFileSync(path.join(m.unitDir, "threebot.service"), "utf8"), OLD_UNIT.replaceAll(OLD_HOME, m.link));
  assert.ok(existsSync(path.join(m.unitDir, "threebot.service.d", HOME_PIN_FILE)));
  assert.equal(
    pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => assert.fail("nothing changed") }),
    "already",
  );
  assert.equal(pinLegacyServiceHome({ platform: "darwin", home: m.home, env: m.env }), "none", "isolation is Linux's");
});

test("a rename that falls back leaves the old unit on the real folder too", async () => {
  const m = migrated();
  // The drop-in an owner has of their own is there too, and sorts first.
  mkdirSync(path.join(m.unitDir, "threebot.service.d"), { recursive: true });
  writeFileSync(path.join(m.unitDir, "threebot.service.d", "override.conf"), "[Service]\nNice=5\n");
  assert.equal(pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => {} }), "pinned");
  m.active.add("threebot.service");
  m.setAnswering(false);
  const result = await renameService({
    home: m.home,
    oldHome: m.link,
    version: "0.3.0",
    platform: "linux",
    exec: m.exec as never,
    cli: "/x/cli.mjs",
    answers: m.answers,
    log: () => {},
    env: m.env,
    timeoutMs: { new: 1, old: 1 },
  });
  assert.equal(result, "fell-back");
  const home = effectiveThreebotHome(m.unitDir)!;
  assert.equal(home, realpathSync(m.home));
  assert.equal(isolationTrustProblem(m.osHome, home), null);
  assert.equal(
    readFileSync(path.join(m.unitDir, "threebot.service.d", "override.conf"), "utf8"),
    "[Service]\nNice=5\n",
  );
});

test("a unit that names the real folder already, or no Threebot unit at all, gets no drop-in", () => {
  const m = migrated();
  writeFileSync(path.join(m.unitDir, "threebot.service"), OLD_UNIT.replaceAll(OLD_HOME, realpathSync(m.home)));
  assert.equal(
    pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => assert.fail("no") }),
    "already",
  );
  rmSync(path.join(m.unitDir, "threebot.service"));
  assert.equal(
    pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => assert.fail("no") }),
    "none",
  );
  assert.equal(renamePending("linux", m.home, m.env), false);
});

// The same, with the code 0.2.0 really runs: its own `isolationTrustProblem` and `swappableLink`, read from the release's commit
// (bcdd51ea, the merge of 0.2.0). Skipped where that commit isn't in the clone (a shallow checkout).
const release020 = (file: string) =>
  spawnSync("git", ["show", `bcdd51ea:server/${file}`], { cwd: here, encoding: "utf8" });
test(
  "0.2.0's own trust check accepts the migrated layout once the unit names the real folder, and refuses it before",
  { skip: release020("fork-app-keys.mts").status !== 0 && "release 0.2.0 isn't in this clone" },
  async () => {
    const dir = testDir("kb-020-");
    for (const file of ["fork-app-keys.mts", "fork-safe-write.mts"])
      writeFileSync(path.join(dir, file), release020(file).stdout);
    const old = (await import(path.join(dir, "fork-app-keys.mts"))) as {
      isolationTrustProblem: (home: string, threebotHome: string) => string | null;
    };
    const m = migrated();
    assert.match(
      old.isolationTrustProblem(m.osHome, effectiveThreebotHome(m.unitDir)!) ?? "",
      /is a link/,
      "0.2.0 refuses the unit as it stands",
    );
    pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => {} });
    assert.equal(
      old.isolationTrustProblem(m.osHome, effectiveThreebotHome(m.unitDir)!),
      null,
      "and trusts it with the drop-in",
    );
  },
);

test("the pin goes once the rename has worked (the new unit names the real folder itself), and comes back if it falls back", async () => {
  const m = migrated();
  assert.equal(pinLegacyServiceHome({ platform: "linux", home: m.home, env: m.env, reload: () => {} }), "pinned");
  mkdirSync(path.join(m.unitDir, "threebot.service.d"), { recursive: true });
  writeFileSync(path.join(m.unitDir, "threebot.service.d", "override.conf"), "[Service]\nNice=5\n");
  m.active.add("threebot.service");
  const done = await renameService({
    home: m.home,
    oldHome: m.link,
    version: "0.3.0",
    platform: "linux",
    exec: m.exec as never,
    cli: "/x/cli.mjs",
    answers: m.answers,
    log: () => {},
    env: m.env,
  });
  assert.equal(done, "done");
  assert.deepEqual(
    readdirSync(path.join(m.unitDir, "kinbot.service.d")),
    ["override.conf"],
    "the person's drop-in stays, the pin doesn't",
  );
  assert.equal(effectiveThreebotHome(m.unitDir, "kinbot.service"), realpathSync(m.home), "the unit itself carries it");

  // A drop-in folder that held only the pin goes with it.
  const lone = migrated();
  pinLegacyServiceHome({ platform: "linux", home: lone.home, env: lone.env, reload: () => {} });
  lone.active.add("threebot.service");
  await renameService({
    home: lone.home,
    oldHome: lone.link,
    version: "0.3.0",
    platform: "linux",
    exec: lone.exec as never,
    cli: "/x/cli.mjs",
    answers: lone.answers,
    log: () => {},
    env: lone.env,
  });
  assert.equal(existsSync(path.join(lone.unitDir, "kinbot.service.d")), false);

  // Falling back puts the pin back with the old unit, whether or not other drop-ins were there.
  const back = migrated();
  pinLegacyServiceHome({ platform: "linux", home: back.home, env: back.env, reload: () => {} });
  back.active.add("threebot.service");
  back.setAnswering(false);
  const result = await renameService({
    home: back.home,
    oldHome: back.link,
    version: "0.3.0",
    platform: "linux",
    exec: back.exec as never,
    cli: "/x/cli.mjs",
    answers: back.answers,
    log: () => {},
    env: back.env,
    timeoutMs: { new: 1, old: 1 },
  });
  assert.equal(result, "fell-back");
  assert.equal(effectiveThreebotHome(back.unitDir), realpathSync(back.home));
  assert.ok(existsSync(path.join(back.unitDir, "threebot.service.d", HOME_PIN_FILE)));
});
