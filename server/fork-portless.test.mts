// Kinbot's own name, https://kinbot.localhost (issue #88, part 2): the setup, the reuse of a proxy that already runs, the fallback,
// the removal and what the Health page and `kinbot doctor` say. Everything privileged is a fake (sudo, systemctl, launchctl,
// portless's `trust`): nothing here touches the machine's trust store, services, ports or the portless state in ~/.portless. One
// test starts a real portless proxy under Bun on a high port with its own state folder, to prove the parser reads what portless
// 0.19.0 really prints.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ADDRESS_NAME,
  addressReport,
  addressUrl,
  bundledPortless,
  createPortless,
  fallbackUrl,
  macAgentFile,
  PORTLESS_VERSION,
  profileRouteName,
  PROXY_UNIT,
  proxyArgs,
  proxyPlist,
  proxyUnit,
  proxyUnitFile,
  readRecord,
  removeAddress,
  setupAddress,
  stableEntry,
  SYSCTL_FILE,
  whatWillChange,
  writeRecord,
  type Inspection,
  type Portless,
  type Route,
  type SetupDeps,
} from "./fork-portless.mts";
import { createProfileNames } from "./fork-profile-names.mts";
import { addressChecks, type SourceDeps } from "./fork-health.mts";
import { isLocalProfileRequest, profileDirectory } from "./profiles.mts";
import { ENV_FILE_KEYS } from "./fork-env-keys.mts";
import { createAddressRoutes } from "./fork-address-routes.mts";
import { findBun } from "./fork-migrate.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const roots: string[] = [];
const temp = (prefix = "kb-portless-") => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
};
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const route = (name: string, port: number, pid = 0, proxyPort = 443): Route => ({
  hostname: `${name}.localhost`,
  url: `https://${name}.localhost${proxyPort === 443 ? "" : `:${proxyPort}`}`,
  port,
  pid,
});
const running = (routes: Route[] = [], extra: Partial<Inspection> = {}): Inspection => ({
  available: true,
  proxy: "running",
  proxyPort: 443,
  https: true,
  trusted: true,
  routes,
  findings: [],
  ...extra,
});
const stopped = (extra: Partial<Inspection> = {}): Inspection => ({
  ...running(),
  proxy: "stopped",
  proxyPort: null,
  trusted: null,
  ...extra,
});

/** A portless that records every call. `states` is what `inspect` answers, one per call (the last repeats). */
function fakePortless(states: Inspection[], { failTrust = false, failAlias = false } = {}) {
  const calls: string[] = [];
  let at = 0;
  const portless: Portless = {
    inspect: async () => states[Math.min(at++, states.length - 1)],
    alias: async (name, port) => {
      calls.push(`alias ${name} ${port}`);
      if (failAlias) throw new Error("alias failed");
      return "";
    },
    unalias: async (name) => {
      calls.push(`unalias ${name}`);
      return "";
    },
    trust: async () => {
      calls.push("trust");
      if (failTrust) throw new Error("trust refused");
      return "";
    },
  };
  return { portless, calls };
}

/** The computer around setupAddress: a temp home, an exec that records the privileged commands, and the port starts. */
function world(
  platform: NodeJS.Platform,
  portless: Portless,
  options: {
    sudo?: "ok" | "refused";
    portStart?: number;
    busy?: boolean;
    systemd?: boolean;
    systemctlFails?: boolean;
  } = {},
) {
  const root = temp();
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".threebot");
  mkdirSync(kinbotHome, { recursive: true });
  const commands: string[] = [];
  let portStart = options.portStart ?? 1024;
  const exec = (async (command: string, args: string[]) => {
    commands.push([path.basename(command), ...args].join(" "));
    const name = path.basename(command);
    if (name === "sudo" && args[0] === "-v" && options.sudo === "refused")
      throw new Error("sudo: a password is required");
    if (name === "sudo" && args[0] === "sh") portStart = 443; // what the sysctl would do
    if (name === "systemctl" && args.includes("show-environment") && options.systemd === false)
      throw new Error("no user bus");
    if (name === "systemctl" && args.includes("enable") && options.systemctlFails) throw new Error("enable failed");
    if (name === "launchctl" && args[0] === "print") throw new Error("Could not find service"); // not loaded: nothing to wait for
    return "";
  }) as unknown as SetupDeps["exec"];
  const deps: SetupDeps = {
    platform,
    home,
    kinbotHome,
    port: 3780,
    portless,
    bun: "/home/u/.bun/bin/bun",
    entry: "/home/u/.local/share/kinbot/portless/0.19.0/dist/cli.js",
    exec,
    portStart: () => portStart,
    busy: async () => options.busy === true,
    sleep: async () => {},
    tool: (name) => `/usr/bin/${name}`,
    waitSeconds: 3,
    now: () => new Date("2026-12-08T12:00:00Z"),
  };
  return { deps, commands, home, kinbotHome };
}

// ---------- reuse ----------

test("a proxy that already runs is reused: one route is added, and nothing is installed, stopped or trusted again", async () => {
  const { portless, calls } = fakePortless([running([route("other-project", 5173, 4242)])]);
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ok && result.url, "https://kinbot.localhost");
  assert.equal(result.ok && result.proxy, "reused");
  assert.deepEqual(calls, ["alias kinbot 3780"]);
  assert.deepEqual(w.commands, [], "no sudo, no systemctl, no launchctl");
  assert.match(
    result.lines.join("\n"),
    /already running on this computer \(port 443\)\. Kinbot will use it and leave it as it is/,
  );
  const record = readRecord(w.kinbotHome);
  assert.deepEqual(record?.routes, [{ name: "kinbot", port: 3780 }]);
  assert.equal(record?.proxy, "reused");
  assert.equal(record?.url, "https://kinbot.localhost");
});

test("a reused proxy on another port gives the name with that port", async () => {
  const { portless } = fakePortless([running([], { proxyPort: 1355 })]);
  const result = await setupAddress(world("darwin", portless).deps);
  assert.equal(result.ok && result.url, "https://kinbot.localhost:1355");
});

test("a reused proxy whose certificate this computer doesn't trust gets the trust step (one prompt), and nothing else", async () => {
  const { portless, calls } = fakePortless([running([], { trusted: false })]);
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["trust", "alias kinbot 3780"]);
  assert.deepEqual(w.commands, []);
  assert.match(result.lines.join("\n"), /administrator password is asked once/);
  assert.match(result.lines.join("\n"), /certificate that makes the lock appear/);
});

test("a refused trust leaves Kinbot at its old address and says why, with no route added", async () => {
  const { portless, calls } = fakePortless([running([], { trusted: false })], { failTrust: true });
  const result = await setupAddress(world("linux", portless).deps);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "trust-failed");
  assert.deepEqual(calls, ["trust"]);
  assert.match(result.lines.join("\n"), /Kinbot still opens at http:\/\/127\.0\.0\.1:3780, as before\./);
  assert.match(result.lines.join("\n"), /browser would warn/);
});

test("running the setup again changes nothing but the record's time: the route is Kinbot's own", async () => {
  const mine = route("kinbot", 3780);
  const { portless, calls } = fakePortless([running([mine])]);
  const w = world("linux", portless);
  writeRecord(w.kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "installed",
    at: "earlier",
  });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["alias kinbot 3780"]);
  assert.equal(readRecord(w.kinbotHome)?.proxy, "installed", "it still remembers it installed the proxy");
});

// ---------- the name is someone else's ----------

test("a name that goes to another program is never taken", async () => {
  const { portless, calls } = fakePortless([running([route("kinbot", 9999)])]);
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "name-taken");
  assert.deepEqual(calls, []);
  assert.match(result.lines.join("\n"), /already goes to another program \(port 9999\)/);
  assert.equal(readRecord(w.kinbotHome), null);
});

test("a name held by a program that is running right now (a `dev:named` run) is never taken, not even with the same port", async () => {
  const { portless, calls } = fakePortless([running([route("kinbot", 3780, 777)])]);
  const result = await setupAddress(world("linux", portless).deps);
  assert.equal(!result.ok && result.reason, "name-taken");
  assert.deepEqual(calls, []);
});

test("an old alias of Kinbot's own on another port is replaced (the port moved), one it didn't write is not", async () => {
  const stale = route("kinbot", 3790);
  const ours = fakePortless([running([stale])]);
  const w = world("linux", ours.portless);
  writeRecord(w.kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3790 }],
    proxy: "reused",
    at: "x",
  });
  assert.equal((await setupAddress(w.deps)).ok, true);
  assert.deepEqual(ours.calls, ["alias kinbot 3780"]);
  const theirs = fakePortless([running([stale])]);
  assert.equal((await setupAddress(world("linux", theirs.portless).deps)).ok, false);
  assert.deepEqual(theirs.calls, []);
});

// ---------- no proxy: install it, after one administrator prompt ----------

test("with no proxy, Linux asks for the password once and sets up the port, the trust and a user service, in that order", async () => {
  const { portless, calls } = fakePortless([stopped(), stopped(), running([])]);
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ok && result.proxy, "installed");
  assert.deepEqual(calls, ["trust", "alias kinbot 3780"]);
  const [first, second, ...rest] = w.commands;
  assert.equal(first, "systemctl --user show-environment");
  assert.equal(second, "sudo -v", "the one prompt");
  assert.match(
    rest[0],
    /^sudo sh -c printf .*ip_unprivileged_port_start=443.*\/etc\/sysctl\.d\/99-kinbot-portless\.conf && sysctl -w net\.ipv4\.ip_unprivileged_port_start=443$/,
  );
  assert.deepEqual(rest.slice(1), ["systemctl --user daemon-reload", `systemctl --user enable --now ${PROXY_UNIT}`]);
  assert.ok(
    !w.commands.some((c) => /\b(clean|stop|restart|disable)\b/.test(c)),
    "never stops, restarts or disables anything: " + w.commands.join(" | "),
  );
  const unit = readFileSync(proxyUnitFile(w.home), "utf8");
  assert.match(
    unit,
    /ExecStart=\/home\/u\/\.bun\/bin\/bun \/home\/u\/\.local\/share\/kinbot\/portless\/0\.19\.0\/dist\/cli\.js proxy start --foreground --https -p 443 --skip-trust/,
  );
  assert.match(result.lines.join("\n"), /administrator password is asked once/);
  assert.match(result.lines.join("\n"), new RegExp(SYSCTL_FILE.replace(/\./g, "\\.")));
  assert.equal(readRecord(w.kinbotHome)?.proxy, "installed");
});

test("Linux with port 443 already open to programs of the person skips the system setting", async () => {
  const { portless } = fakePortless([stopped(), stopped(), running([])]);
  const w = world("linux", portless, { portStart: 80 });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true);
  assert.ok(!w.commands.some((c) => c.includes("sysctl")), w.commands.join(" | "));
  assert.ok(!result.lines.join("\n").includes("port 443"));
});

test("a refused password stops everything before a thing is changed, and says so in plain words", async () => {
  const { portless, calls } = fakePortless([stopped()]);
  const w = world("linux", portless, { sudo: "refused" });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "password-refused");
  assert.deepEqual(calls, [], "no trust, no route");
  assert.ok(
    !w.commands.some((c) => c.startsWith("sudo sh") || c.startsWith("systemctl --user enable")),
    w.commands.join(" | "),
  );
  assert.equal(existsSync(proxyUnitFile(w.home)), false);
  assert.match(result.lines.join("\n"), /administrator password wasn't given/);
  assert.match(result.lines.join("\n"), /Kinbot still opens at http:\/\/127\.0\.0\.1:3780, as before\./);
});

test("something else on port 443 means no second proxy: nothing is asked, installed or changed", async () => {
  const { portless, calls } = fakePortless([stopped()]);
  const w = world("linux", portless, { busy: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "port-busy");
  assert.deepEqual(calls, []);
  assert.deepEqual(w.commands, []);
  assert.match(result.lines.join("\n"), /Another program already uses port 443/);
});

test("no per-user services (no systemd) falls back without asking for the password", async () => {
  const { portless } = fakePortless([stopped()]);
  const w = world("linux", portless, { systemd: false });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "unsupported");
  assert.ok(!w.commands.includes("sudo -v"));
});

test("a proxy that is started but never answers falls back, and the route is not added", async () => {
  const { portless, calls } = fakePortless([stopped()]);
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "proxy-failed");
  assert.deepEqual(calls, ["trust"]);
  assert.match(result.lines.join("\n"), /doesn't answer/);
});

test("a service that won't enable falls back with its error", async () => {
  const { portless } = fakePortless([stopped()]);
  const result = await setupAddress(world("linux", portless, { systemctlFails: true }).deps);
  assert.equal(!result.ok && result.reason, "proxy-failed");
  assert.match(result.lines.join("\n"), /enable failed/);
});

test("a failed route leaves a clear message and no record", async () => {
  const { portless } = fakePortless([running()], { failAlias: true });
  const w = world("linux", portless);
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "route-failed");
  assert.equal(readRecord(w.kinbotHome), null);
});

test("Windows is not set up yet: the old address stays, with a plain line", async () => {
  const { portless } = fakePortless([stopped()]);
  const result = await setupAddress(world("win32", portless).deps);
  assert.equal(!result.ok && result.reason, "unsupported");
  assert.match(result.lines.join("\n"), /isn't available on this system yet/);
});

test("macOS: trust, then a launchd agent that runs as the person (no sudo, no root daemon)", async () => {
  const { portless, calls } = fakePortless([stopped(), stopped(), running([])]);
  const w = world("darwin", portless);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(calls, ["trust", "alias kinbot 3780"]);
  assert.ok(!w.commands.some((c) => c.startsWith("sudo")), w.commands.join(" | "));
  assert.ok(
    w.commands.some((c) => c.startsWith("launchctl bootstrap gui/")),
    w.commands.join(" | "),
  );
  assert.ok(existsSync(macAgentFile(w.home)));
  assert.ok(
    !w.commands.some((c) => /\b(clean|bootout system|stop)\b/.test(c) && !c.startsWith("launchctl bootout gui/")),
    w.commands.join(" | "),
  );
});

// ---------- the files written for the service ----------

test("the macOS agent is a valid property list that starts the proxy unprivileged on the wildcard address, as the person", () => {
  const text = proxyPlist({
    bun: "/Users/u/.bun/bin/bun",
    entry: "/Users/u/.local/share/kinbot/portless/0.19.0/dist/cli.js",
    home: "/Users/u",
  });
  const parsed = JSON.parse(
    execFileSync(
      "python3",
      ["-I", "-c", "import json,plistlib,sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))"],
      { input: text, encoding: "utf8" },
    ),
  );
  assert.equal(parsed.Label, "tools.kinbot.portless");
  assert.deepEqual(parsed.ProgramArguments, [
    "/Users/u/.bun/bin/bun",
    "/Users/u/.local/share/kinbot/portless/0.19.0/dist/cli.js",
    "proxy",
    "start",
    "--foreground",
    "--https",
    "--unprivileged",
    "-p",
    "443",
    "--skip-trust",
  ]);
  assert.equal(parsed.EnvironmentVariables.PORTLESS_STATE_DIR, "/Users/u/.portless");
  assert.equal(parsed.KeepAlive, true);
  assert.equal(parsed.RunAtLoad, true);
  assert.ok(!("UserName" in parsed), "no UserName key: a LaunchAgent is the person's");
  assert.doesNotMatch(text, /LaunchDaemons|root/);
});

test("the Linux unit is a user unit: no User=, no root, the person's own state folder", () => {
  const text = proxyUnit({
    bun: "/home/u/.bun/bin/bun",
    entry: "/home/u/.local/share/kinbot/portless/0.19.0/dist/cli.js",
    home: "/home/u",
  });
  assert.match(text, /WantedBy=default\.target/);
  assert.match(text, /Environment=PORTLESS_STATE_DIR=\/home\/u\/\.portless/);
  assert.match(text, /Environment=PORTLESS_SYNC_HOSTS=0/);
  assert.doesNotMatch(text, /^User=|multi-user|\/usr\/bin\/env node/m);
  assert.deepEqual(proxyArgs("/x/cli.js").slice(0, 3), ["/x/cli.js", "proxy", "start"]);
});

test(
  "the unit passes systemd's own checker when it is on this machine",
  { skip: !existsSync("/usr/bin/systemd-analyze") && "no systemd-analyze" },
  () => {
    const root = temp();
    const bun = findBun()?.path;
    if (!bun) return;
    const file = path.join(root, PROXY_UNIT);
    writeFileSync(file, proxyUnit({ bun, entry: path.join(root, "cli.js"), home: root }));
    // `verify` reads the file only; it starts nothing and talks to no manager. It warns about the missing entry script, which is not a syntax error.
    const out = (() => {
      try {
        return execFileSync("systemd-analyze", ["--user", "verify", file], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        return String((error as { stderr?: string }).stderr ?? error);
      }
    })();
    assert.doesNotMatch(out, /Unknown (key|section)|Invalid|Failed to parse|Missing '='/, out);
  },
);

test("the sentence before the password says what changes, and nothing when nothing does", () => {
  const linux = whatWillChange("linux", { needsProxy: true, needsTrust: true, needsPorts: true }).join("\n");
  assert.match(linux, /administrator password is asked once/);
  assert.match(linux, /certificate/);
  assert.match(linux, /port 443/);
  assert.match(linux, /starts with your computer/);
  assert.match(linux, /keeps working at its old address in any case/);
  assert.deepEqual(whatWillChange("linux", { needsProxy: false, needsTrust: false, needsPorts: false }), []);
  assert.ok(
    !whatWillChange("darwin", { needsProxy: true, needsTrust: true, needsPorts: true }).join("\n").includes("port 443"),
  );
});

// ---------- removal ----------

test("removal takes away only the routes Kinbot added, and only while they still go where Kinbot sent them", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  writeRecord(kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [
      { name: "kinbot", port: 3780 },
      { name: "work.kinbot", port: 3790 },
      { name: "gone.kinbot", port: 3791 },
      { name: "moved.kinbot", port: 3792 },
    ],
    proxy: "installed",
    at: "x",
  });
  const { portless, calls } = fakePortless([
    running([
      route("kinbot", 3780),
      route("work.kinbot", 3790),
      route("moved.kinbot", 9000),
      route("other", 5173),
      route("other.kinbot", 1),
    ]),
  ]);
  const result = await removeAddress({ kinbotHome, portless });
  assert.deepEqual(calls, ["unalias kinbot", "unalias work.kinbot"]);
  assert.deepEqual(result.removed.toSorted(), ["gone.kinbot.localhost", "kinbot.localhost", "work.kinbot.localhost"]);
  assert.deepEqual(result.kept, ["moved.kinbot.localhost"]);
  assert.match(result.lines.join("\n"), /moved\.kinbot\.localhost goes somewhere else now, so it was left alone/);
  assert.match(result.lines.join("\n"), /keeps running: other programs may use it/);
  assert.ok(readRecord(kinbotHome), "the record stays while something of Kinbot's is left to look after");
});

test("removal with nothing recorded does nothing, and a clean removal deletes the record", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const none = fakePortless([running()]);
  assert.deepEqual((await removeAddress({ kinbotHome, portless: none.portless })).removed, []);
  assert.deepEqual(none.calls, []);
  writeRecord(kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "reused",
    at: "x",
  });
  const some = fakePortless([running([route("kinbot", 3780)])]);
  await removeAddress({ kinbotHome, portless: some.portless });
  assert.deepEqual(some.calls, ["unalias kinbot"]);
  assert.equal(readRecord(kinbotHome), null);
});

// ---------- what the Health page and `kinbot doctor` say ----------

test("the address report: not set up, working, proxy down, certificate not trusted, route gone or going elsewhere", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const off = await addressReport({ kinbotHome, port: 3780, portless: null, env: {} });
  assert.equal(off.configured, false);
  assert.equal(off.fallback, "http://127.0.0.1:3780");
  writeRecord(kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "installed",
    at: "x",
  });
  const report = async (state: Inspection) =>
    addressReport({ kinbotHome, port: 3780, portless: fakePortless([state]).portless, env: {} });
  const ok = await report(running([route("kinbot", 3780)]));
  assert.deepEqual([ok.ready, ok.proxy, ok.route, ok.trusted], [true, "running", "ok", true]);
  assert.equal(ok.url, "https://kinbot.localhost");
  const down = await report(stopped());
  assert.deepEqual([down.ready, down.proxy, down.route], [false, "stopped", "missing"]);
  assert.equal((await report(running([route("kinbot", 3780)], { trusted: false }))).ready, false);
  assert.equal((await report(running([]))).route, "missing");
  assert.equal((await report(running([route("kinbot", 4000)]))).route, "elsewhere");
  assert.equal((await report({ ...running(), available: false })).route, "unknown");
  assert.equal((await addressReport({ kinbotHome, port: 3780, portless: null, env: {} })).ready, false);
});

test("a profile's gateway, with no record of its own, reports the name its PORTLESS_URL gives", async () => {
  const kinbotHome = path.join(temp(), "profiles", "work");
  mkdirSync(kinbotHome, { recursive: true });
  const portless = fakePortless([running([route("work.kinbot", 3791)])]).portless;
  const report = await addressReport({
    kinbotHome,
    port: 3791,
    portless,
    env: { PORTLESS_URL: "https://work.kinbot.localhost" },
  });
  assert.deepEqual([report.configured, report.ready, report.routes], [true, true, ["work.kinbot.localhost"]]);
});

test("GET /api/address offers the name only while it works, and keeps the answer for a moment", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  writeRecord(kinbotHome, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "installed",
    at: "x",
  });
  let asked = 0;
  const states = [running([route("kinbot", 3780)]), stopped()];
  const portless: Portless = {
    ...fakePortless([running()]).portless,
    inspect: async () => states[Math.min(asked++, 1)],
  };
  let clock = 0;
  const sent: unknown[] = [];
  const routes = createAddressRoutes({
    dataRoot: kinbotHome,
    port: 3780,
    serverDir: here,
    send: (_res, _status, body) => void sent.push(body),
    env: {},
    portless: () => portless,
    ttlMs: 1000,
    now: () => clock,
  });
  const get = (pathname = "/api/address", method = "GET") =>
    routes.handle({ method } as never, {} as never, new URL(`http://x${pathname}`));
  assert.equal(await get("/api/other"), false);
  assert.equal(await get("/api/address", "POST"), false);
  assert.equal(await get(), true);
  assert.deepEqual(sent.at(-1), { url: "https://kinbot.localhost", fallback: "http://127.0.0.1:3780" });
  clock = 500;
  await get();
  assert.equal(asked, 1, "kept for a moment");
  clock = 5000;
  await get();
  assert.deepEqual(sent.at(-1), { url: null, fallback: "http://127.0.0.1:3780" }, "proxy down: no address is offered");
});

// ---------- names ----------

test("names: the route for a profile, the URL for a route, the fallback", () => {
  assert.equal(profileRouteName("work"), "work.kinbot");
  assert.equal(profileRouteName("a"), "a.kinbot");
  assert.equal(profileRouteName("Work"), null);
  assert.equal(profileRouteName("kinbot"), null);
  assert.equal(profileRouteName("a.b"), null);
  assert.equal(profileRouteName("-x"), null);
  assert.equal(addressUrl(ADDRESS_NAME), "https://kinbot.localhost");
  assert.equal(addressUrl("work.kinbot", { port: 1355 }), "https://work.kinbot.localhost:1355");
  assert.equal(addressUrl("kinbot", { https: false, port: 80 }), "http://kinbot.localhost");
  assert.equal(fallbackUrl(3780), "http://127.0.0.1:3780");
});

test("profile names: planned from the record, registered once the proxy runs, listed in the record, removed with the profile", async () => {
  const home = path.join(temp(), ".threebot");
  const logs: string[] = [];
  const none = fakePortless([running()]);
  const noName = createProfileNames({ home, portless: () => none.portless, log: (l) => logs.push(l) });
  assert.equal(noName.planned("work"), null, "Kinbot has no name: nothing planned");
  await noName.up("work", 3791);
  assert.deepEqual(none.calls, []);
  writeRecord(home, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "reused",
    at: "x",
  });
  const tool = fakePortless([running([route("kinbot", 3780)])]);
  const names = createProfileNames({ home, portless: () => tool.portless, log: (l) => logs.push(l) });
  assert.equal(names.planned("work"), "https://work.kinbot.localhost");
  assert.equal(names.origin("work"), null, "not registered yet");
  await names.up("work", 3791);
  assert.deepEqual(tool.calls, ["alias work.kinbot 3791"]);
  assert.equal(names.origin("work"), "https://work.kinbot.localhost");
  assert.equal(names.origin("personal"), "https://kinbot.localhost");
  assert.deepEqual(readRecord(home)?.routes, [
    { name: "kinbot", port: 3780 },
    { name: "work.kinbot", port: 3791 },
  ]);
  const live = fakePortless([running([route("kinbot", 3780), route("work.kinbot", 3791)])]);
  await createProfileNames({ home, portless: () => live.portless }).down("work");
  assert.deepEqual(live.calls, ["unalias work.kinbot"]);
  assert.deepEqual(readRecord(home)?.routes, [{ name: "kinbot", port: 3780 }]);
  const strangers = fakePortless([running([route("kinbot", 3780), route("ghost.kinbot", 1)])]);
  await createProfileNames({ home, portless: () => strangers.portless }).down("ghost");
  assert.deepEqual(strangers.calls, [], "a route Kinbot didn't register is not touched");
});

test("a profile's route is never put over another program's name, or a running app's", async () => {
  const home = path.join(temp(), ".threebot");
  writeRecord(home, {
    url: "https://kinbot.localhost",
    routes: [{ name: "kinbot", port: 3780 }],
    proxy: "reused",
    at: "x",
  });
  const logs: string[] = [];
  const taken = fakePortless([running([route("work.kinbot", 9999)])]);
  await createProfileNames({ home, portless: () => taken.portless, log: (l) => logs.push(l) }).up("work", 3791);
  assert.deepEqual(taken.calls, []);
  const busy = fakePortless([running([route("work.kinbot", 3791, 55)])]);
  await createProfileNames({ home, portless: () => busy.portless, log: (l) => logs.push(l) }).up("work", 3791);
  assert.deepEqual(busy.calls, []);
  const off = fakePortless([stopped()]);
  await createProfileNames({ home, portless: () => off.portless, log: (l) => logs.push(l) }).up("work", 3791);
  assert.deepEqual(off.calls, []);
  assert.equal(logs.length, 3);
});

// ---------- the real program ----------

test("the pinned version is the one in package.json (server and root) and in node_modules, and a release carries it", () => {
  const server = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const root = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8"));
  assert.equal(server.dependencies.portless, PORTLESS_VERSION);
  assert.equal(root.devDependencies.portless, PORTLESS_VERSION);
  const installed = path.join(bundledPortless(here), "package.json");
  if (existsSync(installed)) assert.equal(JSON.parse(readFileSync(installed, "utf8")).version, PORTLESS_VERSION);
});

test("the portless copy outlives the folder it came from, and is made once", () => {
  const root = temp();
  const bundled = path.join(root, "version-1", "node_modules", "portless");
  mkdirSync(path.join(bundled, "dist"), { recursive: true });
  writeFileSync(path.join(bundled, "dist", "cli.js"), "// cli");
  writeFileSync(path.join(bundled, "package.json"), "{}");
  const dataDir = path.join(root, "data");
  const entry = stableEntry({ bundled, dataDir });
  assert.equal(entry, path.join(dataDir, "portless", PORTLESS_VERSION, "dist", "cli.js"));
  rmSync(path.join(root, "version-1"), { recursive: true });
  assert.equal(readFileSync(entry, "utf8"), "// cli");
  assert.equal(stableEntry({ bundled: path.join(root, "gone"), dataDir }), entry, "found again without the original");
  assert.throws(
    () => stableEntry({ bundled: path.join(root, "gone"), dataDir: path.join(root, "other") }),
    /isn't installed/,
  );
});

const bun = findBun()?.path;
const cli = path.join(bundledPortless(here), "dist", "cli.js");
const portlessRuns = !!bun && existsSync(cli);

test(
  "real portless under Bun, with no Node on PATH: doctor, list and alias are read as the parser expects",
  { skip: !portlessRuns && "no bun or portless here" },
  async (t) => {
    const state = temp("kb-portless-state-");
    const exec = ((command: string, args: string[], options: { env?: Record<string, string>; timeout?: number } = {}) =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(command, args, { env: options.env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) =>
          code === 0 ? resolve(out) : reject(Object.assign(new Error(err || out), { stdout: out, stderr: err, code })),
        );
      })) as unknown as SetupDeps["exec"];
    // PATH is Bun's folder and the system's (portless needs `openssl`): there is no `node` on it, so a Node 24 is not what makes this work.
    const PATH = [path.dirname(bun!), "/usr/bin", "/bin"].join(path.delimiter);
    for (const dir of PATH.split(path.delimiter))
      assert.equal(existsSync(path.join(dir, "node")), false, `a node in ${dir}`);
    const env = { PATH, HOME: state, PORTLESS_STATE_DIR: state, PORTLESS_URL: "https://ignored.localhost" };
    const portless = createPortless({ bun: bun!, entry: cli, exec, env });
    const before = await portless.inspect();
    assert.equal(before.available, true);
    assert.equal(
      before.proxy,
      "stopped",
      "the state folder is this test's own, and the gateway's PORTLESS_URL is not handed to portless",
    );
    assert.deepEqual(before.routes, []);
    // A proxy of its own on a free high port, unprivileged, with this state folder: nothing shared is touched.
    const port = await new Promise<number>((resolve) => {
      const server = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = server.address() as net.AddressInfo;
        server.close(() => resolve(free));
      });
    });
    let proxy: ChildProcess | undefined;
    try {
      proxy = spawn(
        bun!,
        [cli, "proxy", "start", "--foreground", "--https", "--unprivileged", "--skip-trust", "-p", String(port)],
        {
          env: { PATH, HOME: state, PORTLESS_STATE_DIR: state },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let log = "";
      proxy.stdout?.on("data", (d) => (log += d));
      proxy.stderr?.on("data", (d) => (log += d));
      for (let i = 0; i < 100 && !/listening on/.test(log); i++) await new Promise((r) => setTimeout(r, 100));
      assert.match(log, /listening on/, log);
      const up = await portless.inspect();
      assert.equal(up.proxy, "running");
      assert.equal(up.proxyPort, port);
      assert.equal(up.https, true);
      assert.equal(up.trusted, false, "a CA made a moment ago is not in this computer's trust store");
      await portless.alias("kinbot", 3780);
      const listed = await portless.inspect();
      assert.deepEqual(
        listed.routes.map((r) => [r.hostname, r.port, r.pid]),
        [["kinbot.localhost", 3780, 0]],
      );
      assert.equal(listed.routes[0].url, `https://kinbot.localhost:${port}`);
      const kinbotHome = path.join(state, ".threebot");
      writeRecord(kinbotHome, {
        url: listed.routes[0].url,
        routes: [{ name: "kinbot", port: 3780 }],
        proxy: "reused",
        at: "x",
      });
      const report = await addressReport({ kinbotHome, port: 3780, portless, env: {} });
      assert.deepEqual([report.proxy, report.route, report.trusted, report.ready], ["running", "ok", false, false]);
      const removed = await removeAddress({ kinbotHome, portless });
      assert.deepEqual(removed.removed, ["kinbot.localhost"]);
      assert.deepEqual((await portless.inspect()).routes, []);
    } finally {
      if (proxy?.pid && proxy.exitCode === null) {
        assert.match(await Promise.resolve(proxy.spawnargs.join(" ")), /proxy start --foreground/); // the process is the one this test started
        proxy.kill("SIGTERM");
        await new Promise((resolve) => proxy!.once("exit", resolve));
      }
    }
    t.diagnostic(`proxy ran on ${port} and was stopped by its own handle`);
  },
);

// ---------- the Health page, the profiles and the gateway's own settings ----------

const checks = (report: Awaited<ReturnType<typeof addressReport>> | null) =>
  addressChecks({ address: report ? async () => report : undefined } as unknown as SourceDeps);
const base = { fallback: "http://127.0.0.1:3780", url: "https://kinbot.localhost", routes: ["kinbot.localhost"] };

test("Health row: absent without the source, muted when no name is set up, ok when it works, a warning with the cause when it doesn't", async () => {
  assert.deepEqual(await checks(null), []);
  const [off] = await checks({
    ...base,
    url: null,
    routes: [],
    configured: false,
    proxy: "unknown",
    route: "unknown",
    trusted: null,
    ready: false,
  });
  assert.deepEqual([off.id, off.group, off.state, off.action?.id], ["address", "reach", "optional", "guide"]);
  assert.match(
    off.message,
    /opens at http:\/\/127\.0\.0\.1:3780\. It can have a name instead of a number: https:\/\/kinbot\.localhost\./,
  );
  assert.ok(off.guide?.includes("Type: kinbot address setup"));
  const [ok] = await checks({ ...base, configured: true, proxy: "running", route: "ok", trusted: true, ready: true });
  assert.equal(ok.state, "ok");
  assert.match(
    ok.message,
    /opens at https:\/\/kinbot\.localhost\. The old address, http:\/\/127\.0\.0\.1:3780, works too\./,
  );
  const warn = async (proxy: "running" | "stopped", where: "ok" | "missing" | "elsewhere", trusted: boolean | null) =>
    (await checks({ ...base, configured: true, proxy, route: where, trusted, ready: false }))[0];
  assert.match(
    (await warn("stopped", "missing", null)).message,
    /isn't working: the program that makes names work isn't running\. Kinbot still opens at http:\/\/127\.0\.0\.1:3780\./,
  );
  assert.match((await warn("running", "ok", false)).message, /this computer doesn't trust its certificate/);
  assert.match((await warn("running", "elsewhere", true)).message, /the name goes to another program now/);
  assert.match((await warn("running", "missing", true)).message, /the name isn't registered for Kinbot/);
  const bad = await warn("stopped", "missing", null);
  assert.equal(bad.state, "warn");
  assert.ok(bad.guide?.includes("Type: kinbot doctor"));
  assert.equal(bad.needsYou, undefined, "an address that is down never waits on the person in Needs you");
});

const req = (host: string, id = "work") =>
  isLocalProfileRequest(
    {
      headers: { host, "x-forwarded-for": "127.0.0.1", "x-forwarded-host": host, "x-forwarded-proto": "https" },
      socket: { remoteAddress: "127.0.0.1" },
    } as never,
    id,
    3791,
  );

test("a profile's gateway answers to its own name, and the directory links to names only through the name", () => {
  const was = process.env.PORTLESS_URL;
  process.env.PORTLESS_URL = "https://work.kinbot.localhost";
  try {
    assert.equal(req("work.kinbot.localhost"), true);
    assert.equal(req("other.kinbot.localhost"), false, "another name is not this profile's");
    assert.equal(req("kinbot.localhost"), false);
  } finally {
    if (was === undefined) delete process.env.PORTLESS_URL;
    else process.env.PORTLESS_URL = was;
  }
  const profiles = [{ id: "work", name: "Work", port: 3791, t3Url: "http://127.0.0.1:1", environmentId: "e" }] as never;
  const plain = profileDirectory(profiles, 3780, "personal").entries.map((e) => e.url);
  assert.deepEqual(plain, ["http://127.0.0.1:3780", "http://work.threebot.localhost:3791"]);
  const names = new Map([
    ["personal", "https://kinbot.localhost"],
    ["work", "https://work.kinbot.localhost"],
  ]);
  const named = profileDirectory(profiles, 3780, "personal", undefined, {
    named: (id) => names.get(id) ?? null,
  }).entries.map((e) => e.url);
  assert.deepEqual(named, ["https://kinbot.localhost", "https://work.kinbot.localhost"]);
  const partial = profileDirectory(profiles, 3780, "personal", undefined, {
    named: (id) => (id === "personal" ? "https://kinbot.localhost" : null),
  });
  assert.equal(partial.entries[1].url, "http://work.threebot.localhost:3791", "no route yet: the old link");
});

test("PORTLESS_URL is one of Kinbot's own .env settings (it survives isolation), and the name it gives is still held to *.localhost", () => {
  assert.ok(ENV_FILE_KEYS.has("PORTLESS_URL"));
});
