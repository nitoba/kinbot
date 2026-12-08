// Kinbot's own name, https://kinbot.localhost (issue #88, part 2): the setup, the reuse of a proxy that already runs, the fallback and
// the undoing of every step when one fails, the removal, and what the Health page and `kinbot doctor` say. Everything privileged is a
// fake (the root commands, systemctl, launchctl): nothing here touches the machine's trust store, services, ports or the portless
// state in ~/.portless. A computer is modelled (`world`) so that a test can see what a failed setup left behind. One test runs a real
// portless proxy under Bun on a high port with its own state folder, to prove the parser reads what portless 0.19.0 really prints.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  ownRouteName,
  PORTLESS_VERSION,
  profileRouteName,
  PROXY_UNIT,
  proxyArgs,
  proxyPlist,
  proxyUnit,
  proxyUnitFile,
  readRecord,
  recordFile,
  recordUrl,
  removeAddress,
  safeAddress,
  setupAddress,
  SYSCTL_FILE,
  SYSCTL_KEY,
  whatWillChange,
  writeRecord,
  type Inspection,
  type Portless,
  type Route,
  type SetupDeps,
} from "./fork-portless.mts";
import {
  assertElevatedArgv,
  createConstrainedCa,
  readVerifiedCa,
  verifyCa,
  type Elevate,
} from "./fork-portless-ca.mts";
import { createProfileNames } from "./fork-profile-names.mts";
import { createAddressSource } from "./fork-address-source.mts";
import { addressChecks, type SourceDeps } from "./fork-health.mts";
import { isLocalProfileRequest, profileDirectory } from "./profiles.mts";
import { ENV_FILE_KEYS } from "./fork-env-keys.mts";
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

// ---------- a computer, modelled ----------

type Options = {
  /** A portless proxy is already running. */
  proxy?: boolean;
  /** The system trusts the proxy's CA. */
  trusted?: boolean;
  routes?: Route[];
  portStart?: number;
  /** Something other than a proxy holds port 443. */
  busy?: boolean;
  /** No per-user service manager. */
  noSystemd?: boolean;
  sudo?: "ok" | "refused";
  /** A root command whose text matches this fails (its effect doesn't happen). */
  failRoot?: RegExp;
  systemctlEnableFails?: boolean;
  proxyNeverAnswers?: boolean;
  /** The update program runs but the CA still isn't trusted. */
  trustNeverTakes?: boolean;
  aliasFails?: boolean;
  proxyPort?: number;
};

const ANCHOR = "/etc/pki/ca-trust/source/anchors/kinbot-portless-ca.crt";

function world(platform: NodeJS.Platform, options: Options = {}) {
  const root = temp();
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".threebot");
  const stateDir = path.join(home, ".portless");
  mkdirSync(kinbotHome, { recursive: true });
  const s = {
    proxyUp: options.proxy === true,
    trusted: options.trusted ?? false,
    routes: [...(options.routes ?? [])],
    portStart: options.portStart ?? 1024,
    anchors: new Set<string>(),
    sysctlFile: null as string | null,
    caMade: 0,
    nss: false,
  };
  const exec: string[] = [];
  const rootCalls: { argv: string[]; input?: string }[] = [];
  const state = { asked: 0, dropped: 0 };
  const inspection = (): Inspection => ({
    available: true,
    proxy: s.proxyUp ? "running" : "stopped",
    proxyPort: s.proxyUp ? (options.proxyPort ?? 443) : null,
    https: true,
    trusted: s.proxyUp ? s.trusted : null,
    routes: s.routes,
    findings: [],
  });
  const portless: Portless = {
    inspect: async () => inspection(),
    alias: async (name, port) => {
      if (options.aliasFails) throw new Error("alias failed");
      s.routes = s.routes.filter((r) => r.hostname !== `${name}.localhost`);
      s.routes.push(route(name, port, 0, options.proxyPort ?? 443));
      return "";
    },
    unalias: async (name) => {
      s.routes = s.routes.filter((r) => r.hostname !== `${name}.localhost` || r.pid > 0);
      return "";
    },
  };
  const elevate: Elevate = {
    ask: async () => {
      state.asked++;
      return options.sudo !== "refused";
    },
    run: async (argv, input) => {
      assertElevatedArgv(argv);
      rootCalls.push({ argv: [...argv], input });
      const text = argv.map((a) => path.basename(a)).join(" ");
      if (options.failRoot?.test(argv.join(" "))) throw new Error("denied");
      const [program, ...rest] = argv.map((a) => path.basename(a));
      if (program === "tee" && argv[1] === SYSCTL_FILE) s.sysctlFile = input ?? "";
      if (program === "tee" && argv[1] === ANCHOR) s.anchors.add(argv[1]);
      if (program === "rm" && argv[2] === SYSCTL_FILE) s.sysctlFile = null;
      if (program === "rm" && argv[2] === ANCHOR) s.anchors.delete(ANCHOR);
      if (program === "sysctl") s.portStart = Number(rest[1].split("=")[1]);
      if (program === "update-ca-trust") s.trusted = s.anchors.has(ANCHOR) && !options.trustNeverTakes;
      void text;
    },
    drop: async () => void state.dropped++,
  };
  const execFake = (async (command: string, args: string[]) => {
    const name = path.basename(command);
    exec.push([name, ...args].join(" "));
    if (name === "systemctl" && args.includes("show-environment") && options.noSystemd) throw new Error("no user bus");
    if (name === "systemctl" && args.includes("enable")) {
      if (options.systemctlEnableFails) throw new Error("enable failed");
      if (!options.proxyNeverAnswers) s.proxyUp = true;
    }
    if (name === "systemctl" && args.includes("disable")) s.proxyUp = false;
    if (name === "launchctl" && args[0] === "print") throw new Error("Could not find service"); // not loaded: nothing to wait for
    if (name === "launchctl" && args[0] === "bootstrap") s.proxyUp = !options.proxyNeverAnswers;
    if (name === "launchctl" && args[0] === "bootout") s.proxyUp = false;
    if (name === "security" && args[0] === "add-trusted-cert") s.trusted = !options.trustNeverTakes;
    if (name === "security" && args[0] === "remove-trusted-cert") s.trusted = false;
    if (name === "certutil" && args.includes("-A")) s.nss = true;
    if (name === "certutil" && args.includes("-D")) s.nss = false;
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
    cli: "/home/u/.threebot/runtime/current/server/cli.mjs",
    stateDir,
    exec: execFake,
    elevate,
    portStart: () => s.portStart,
    busy: async () => options.busy === true,
    sleep: async () => {},
    tool: (name) => (name === "certutil" ? null : `/usr/bin/${name}`),
    waitSeconds: 3,
    makeCa: (dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "ca.pem"), "ca");
      writeFileSync(path.join(dir, "ca-key.pem"), "key");
      s.caMade++;
      return true;
    },
    readCa: () => ({ pem: "-----PEM-----", info: { fingerprint: "AA:BB" } }),
    trustStore: () => ({ kind: "linux", file: ANCHOR, update: "/usr/bin/update-ca-trust" }),
    now: () => new Date("2026-12-08T12:00:00Z"),
  };
  return { deps, s, exec, root: rootCalls, home, kinbotHome, stateDir, ...state, state, portless };
}

const lines = (r: { lines: string[] }) => r.lines.join("\n");
const tool = (routes: Route[], proxy: "running" | "stopped" = "running") => {
  const calls: string[] = [];
  const portless: Portless = {
    inspect: async () => inspectionWith(routes, proxy),
    alias: async (n, p) => (calls.push(`alias ${n} ${p}`), ""),
    unalias: async (n) => (calls.push(`unalias ${n}`), ""),
  };
  return { calls, portless };
};
const fakeWith = (state: Inspection): Portless => ({
  inspect: async () => state,
  alias: async () => "",
  unalias: async () => "",
});
const inspectionWith = (routes: Route[], proxy: "running" | "stopped" = "running"): Inspection => ({
  available: true,
  proxy,
  proxyPort: 443,
  https: true,
  trusted: true,
  routes,
  findings: [],
});

// ---------- reuse ----------

test("a proxy that already runs is reused: one route is added, and nothing is installed, stopped, trusted or asked", async () => {
  const w = world("linux", { proxy: true, trusted: true, routes: [route("other-project", 5173, 4242)] });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.equal(result.ok && result.url, "https://kinbot.localhost");
  assert.equal(result.ok && result.proxy, "reused");
  assert.deepEqual(w.s.routes.map((r) => r.hostname).toSorted(), ["kinbot.localhost", "other-project.localhost"]);
  assert.deepEqual(w.root, [], "no root command");
  assert.deepEqual(w.exec, [], "no systemctl, no launchctl");
  assert.equal(w.state.asked, 0, "the password was never asked");
  assert.equal(w.s.caMade, 0, "the CA of a proxy that runs is never remade");
  assert.match(
    lines(result),
    /already running on this computer \(port 443\)\. Kinbot will use it and leave it as it is/,
  );
  const record = readRecord(w.kinbotHome, w.home)!;
  assert.deepEqual(record.routes, [{ name: "kinbot", port: 3780 }]);
  assert.equal(record.proxy, "reused");
  assert.deepEqual(record.changes, {});
});

test("a reused proxy on another port gives the name with that port", async () => {
  const w = world("darwin", { proxy: true, trusted: true, proxyPort: 1355 });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok && result.url, "https://kinbot.localhost:1355");
});

test("a reused proxy whose certificate isn't trusted gets only the trust step: one prompt, fixed root commands, then the route", async () => {
  const w = world("linux", { proxy: true, trusted: false });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.equal(w.state.asked, 1);
  assert.deepEqual(
    w.root.map((c) => c.argv),
    [["/usr/bin/tee", ANCHOR], ["/usr/bin/update-ca-trust"]],
  );
  assert.equal(w.root[0].input, "-----PEM-----", "root gets the checked certificate on stdin, not a path");
  assert.deepEqual(w.exec, []);
  assert.equal(w.state.dropped, 1, "sudo -k at the end");
  assert.match(lines(result), /administrator password is asked once/);
  assert.equal(readRecord(w.kinbotHome, w.home)?.changes.trust?.file, ANCHOR);
});

test("a refused trust leaves Kinbot at its old address, says why, and undoes what it started (no route)", async () => {
  const w = world("linux", { proxy: true, trusted: false, trustNeverTakes: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "trust-failed");
  assert.deepEqual(w.s.routes, []);
  assert.equal(w.s.anchors.size, 0, "the certificate that was put in is taken out again");
  assert.equal(w.state.dropped, 1);
  assert.match(lines(result), /still doesn't trust it/);
  assert.match(lines(result), /Undone: the certificate among the trusted ones\./);
  assert.match(result.lines.at(-1)!, /Kinbot still opens at http:\/\/127\.0\.0\.1:3780, as before\./);
  assert.equal(readRecord(w.kinbotHome, w.home), null);
});

test("running the setup again keeps what the first run recorded (it installed the proxy)", async () => {
  const w = world("linux", { proxy: true, trusted: true, routes: [route("kinbot", 3780)] });
  writeRecord(
    w.kinbotHome,
    {
      proxy: "installed",
      proxyPort: 443,
      https: true,
      routes: [{ name: "kinbot", port: 3780 }],
      changes: { unit: { kind: "systemd", file: "/x" } },
      at: "earlier",
    },
    w.home,
  );
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true);
  const record = readRecord(w.kinbotHome, w.home)!;
  assert.equal(record.proxy, "installed");
  assert.deepEqual(record.changes.unit, { kind: "systemd", file: "/x" });
});

// ---------- the name is someone else's ----------

test("a name that goes to another program is never taken", async () => {
  const w = world("linux", { proxy: true, trusted: true, routes: [route("kinbot", 9999)] });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "name-taken");
  assert.match(lines(result), /already goes to another program \(port 9999\)/);
  assert.equal(readRecord(w.kinbotHome, w.home), null);
  assert.equal(w.s.routes.length, 1);
});

test("a name held by a program that is running right now (a `dev:named` run) is never taken, not even with the same port", async () => {
  const w = world("linux", { proxy: true, trusted: true, routes: [route("kinbot", 3780, 777)] });
  assert.equal((await setupAddress(w.deps)).ok, false);
});

test("an old alias of Kinbot's own on another port is replaced (the port moved), one it didn't write is not", async () => {
  const ours = world("linux", { proxy: true, trusted: true, routes: [route("kinbot", 3790)] });
  writeRecord(
    ours.kinbotHome,
    { proxy: "reused", proxyPort: 443, https: true, routes: [{ name: "kinbot", port: 3790 }], changes: {}, at: "x" },
    ours.home,
  );
  assert.equal((await setupAddress(ours.deps)).ok, true);
  assert.deepEqual(
    ours.s.routes.map((r) => r.port),
    [3780],
  );
  const theirs = world("linux", { proxy: true, trusted: true, routes: [route("kinbot", 3790)] });
  assert.equal((await setupAddress(theirs.deps)).ok, false);
});

// ---------- no proxy: install it, after one administrator prompt ----------

test("with no proxy, Linux asks the password once and does the setting, the trust and a user service, in that order, through fixed root commands", async () => {
  const w = world("linux");
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.equal(result.ok && result.proxy, "installed");
  assert.equal(w.state.asked, 1, "one password prompt");
  assert.equal(w.state.dropped, 1, "and sudo -k after it");
  assert.deepEqual(
    w.root.map((c) => c.argv.join(" ")),
    [
      `/usr/bin/tee ${SYSCTL_FILE}`,
      `/usr/bin/sysctl -w ${SYSCTL_KEY}=443`,
      `/usr/bin/tee ${ANCHOR}`,
      "/usr/bin/update-ca-trust",
    ],
  );
  assert.match(w.root[0].input!, new RegExp(`${SYSCTL_KEY}=443`));
  assert.equal(w.root[2].input, "-----PEM-----");
  assert.deepEqual(w.exec, [
    "systemctl --user show-environment",
    "systemctl --user daemon-reload",
    `systemctl --user enable --now ${PROXY_UNIT}`,
  ]);
  assert.ok(w.s.caMade === 1 && w.s.proxyUp && w.s.trusted);
  const record = readRecord(w.kinbotHome, w.home)!;
  assert.deepEqual(record.changes, {
    ca: { created: true },
    sysctl: { file: SYSCTL_FILE, previous: 1024 },
    unit: { kind: "systemd", file: proxyUnitFile(w.home) },
    trust: { kind: "linux", file: ANCHOR, fingerprint: "AA:BB", nss: false },
  });
  assert.equal(record.proxy, "installed");
  const unit = readFileSync(proxyUnitFile(w.home), "utf8");
  assert.match(
    unit,
    /ExecStart=\/home\/u\/\.bun\/bin\/bun \/home\/u\/\.local\/share\/kinbot\/portless\/0\.19\.0\/dist\/cli\.js proxy start --foreground --https -p 443 --skip-trust/,
  );
  assert.match(
    unit,
    /ExecStartPre=\/home\/u\/\.bun\/bin\/bun --no-env-file \/home\/u\/\.threebot\/runtime\/current\/server\/cli\.mjs address verify-copy/,
  );
  assert.match(lines(result), /administrator password is asked once/);
});

test("nothing run as root names a path the person can write: not the home, not the copy of portless, not Bun, not a temp file", async () => {
  const w = world("linux");
  await setupAddress(w.deps);
  assert.ok(w.root.length >= 4);
  for (const { argv } of w.root) {
    assertElevatedArgv(argv);
    for (const arg of argv) {
      assert.ok(!arg.startsWith(w.home), arg);
      assert.ok(!arg.startsWith(tmpdir()), arg);
      assert.ok(!arg.includes("portless/"), arg);
      assert.ok(!arg.includes(".bun"), arg);
    }
    assert.ok(argv[0].startsWith("/usr/"), argv[0]);
  }
  // The guard itself.
  assert.throws(
    () => assertElevatedArgv([`/usr/bin/tee`, path.join(w.home, ".portless", "ca.pem")]),
    /not in a system folder/,
  );
  assert.throws(() => assertElevatedArgv(["/home/u/.bun/bin/bun", "x"]), /not in a system folder|absolute/);
  assert.throws(() => assertElevatedArgv(["tee", "/etc/x"]), /not an absolute path/);
  assert.throws(() => assertElevatedArgv(["/usr/bin/tee", "/etc/../home/u/x"]), /relative part/);
  assert.doesNotThrow(() => assertElevatedArgv(["/usr/bin/tee", "/etc/sysctl.d/x.conf"]));
});

test("Linux with port 443 already open to the person's programs skips the system setting", async () => {
  const w = world("linux", { portStart: 80 });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.ok(!w.root.some((c) => c.argv.join(" ").includes("sysctl")), JSON.stringify(w.root));
  assert.ok(!lines(result).includes("port 443"));
  assert.equal(readRecord(w.kinbotHome, w.home)?.changes.sysctl, undefined);
});

test("Chrome's own store gets the certificate too when there is one, and the record says so", async () => {
  const w = world("linux");
  w.deps.tool = (name) => `/usr/bin/${name}`;
  mkdirSync(path.join(w.home, ".pki", "nssdb"), { recursive: true });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.ok(
    w.exec.some((c) => c.startsWith("certutil -d sql:") && c.includes("-A")),
    w.exec.join(" | "),
  );
  assert.equal(readRecord(w.kinbotHome, w.home)?.changes.trust?.nss, true);
});

// ---------- every failure puts back what it did ----------

/** What a computer looks like after a failed setup: as it was. */
function assertUntouched(w: ReturnType<typeof world>, { sysctlWas = 1024 } = {}) {
  assert.equal(w.s.proxyUp, false, "the proxy isn't left running");
  assert.equal(existsSync(proxyUnitFile(w.home)), false, "its unit file is gone");
  assert.equal(w.s.sysctlFile, null, "the sysctl file is gone");
  assert.equal(w.s.portStart, sysctlWas, "the setting is back to what it was");
  assert.equal(w.s.anchors.size, 0, "no certificate left among the trusted ones");
  assert.equal(w.s.trusted, false);
  assert.deepEqual(w.s.routes, [], "no route");
  assert.equal(existsSync(path.join(w.stateDir, "ca.pem")), false, "the certificate Kinbot made is gone");
  assert.equal(existsSync(path.join(w.stateDir, "ca-key.pem")), false);
  assert.equal(readRecord(w.kinbotHome, w.home), null, "nothing is written down");
  assert.equal(w.state.dropped, 1, "sudo -k ran");
}

test("rollback: the trust never takes -> the service, the setting and the certificate are put back", async () => {
  const w = world("linux", { trustNeverTakes: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "trust-failed");
  assertUntouched(w);
  assert.ok(w.exec.includes(`systemctl --user disable --now ${PROXY_UNIT}`), w.exec.join(" | "));
  assert.ok(w.root.some((c) => c.argv.join(" ") === `/usr/bin/rm -f ${SYSCTL_FILE}`));
  assert.ok(w.root.some((c) => c.argv.join(" ") === `/usr/bin/sysctl -w ${SYSCTL_KEY}=1024`));
  assert.ok(w.root.some((c) => c.argv.join(" ") === `/usr/bin/rm -f ${ANCHOR}`));
  for (const label of [
    "the proxy's background service",
    "the setting for port 443",
    "the certificate among the trusted ones",
    "the certificate made for the proxy",
  ])
    assert.ok(lines(result).includes(`Undone: ${label}.`), `${label}\n${lines(result)}`);
  assert.match(result.lines.at(-1)!, /still opens at http:\/\/127\.0\.0\.1:3780/);
});

test("rollback: the service won't enable -> the unit file, the setting and the certificate are put back", async () => {
  const w = world("linux", { systemctlEnableFails: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "proxy-failed");
  assert.match(lines(result), /enable failed/);
  assertUntouched(w);
});

test("rollback: a proxy that starts and never answers (a restart loop) is stopped, reset and removed", async () => {
  const w = world("linux", { proxyNeverAnswers: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "proxy-failed");
  assert.match(lines(result), /doesn't answer/);
  assertUntouched(w);
  assert.ok(w.exec.includes(`systemctl --user disable --now ${PROXY_UNIT}`));
  assert.ok(w.exec.includes(`systemctl --user reset-failed ${PROXY_UNIT}`));
});

test("rollback: a failed route takes the trust, the service, the setting and the certificate back out", async () => {
  const w = world("linux", { aliasFails: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "route-failed");
  assertUntouched(w);
});

test("rollback: a setting that fails to write stops before anything else is done, and what was tried is undone", async () => {
  const w = world("linux", { failRoot: /sysctl -w/ });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "proxy-failed");
  assert.match(lines(result), /port 443 couldn't be changed/);
  assert.equal(
    w.exec.some((c) => c.includes("enable")),
    false,
    "no service was started",
  );
  assert.equal(w.s.sysctlFile, null);
  assert.equal(w.state.dropped, 1);
});

test("rollback: an undo step that fails is said, and the others still run", async () => {
  const w = world("linux", {
    trustNeverTakes: true,
    failRoot: new RegExp(`rm -f ${SYSCTL_FILE.replace(/\./g, "\\.")}`),
  });
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, false);
  assert.match(lines(result), /Couldn't undo the setting for port 443 \(denied\); you may need to do it by hand\./);
  assert.match(lines(result), /Undone: the proxy's background service\./);
  assert.equal(w.s.anchors.size, 0);
});

test("a refused password stops before a thing is changed: no certificate made, no file, no service", async () => {
  const w = world("linux", { sudo: "refused" });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "password-refused");
  assert.equal(w.s.caMade, 0);
  assert.deepEqual(w.root, []);
  assert.equal(existsSync(proxyUnitFile(w.home)), false);
  assert.equal(w.state.dropped, 1);
  assert.match(lines(result), /administrator password wasn't given/);
  assert.match(result.lines.at(-1)!, /Kinbot still opens at http:\/\/127\.0\.0\.1:3780, as before\./);
});

test("something else on port 443 means no second proxy: nothing is asked, installed or changed", async () => {
  const w = world("linux", { busy: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "port-busy");
  assert.deepEqual([w.root, w.exec, w.state.asked], [[], [], 0]);
  assert.match(lines(result), /Another program already uses port 443/);
});

test("no per-user services (no systemd) falls back without asking for the password", async () => {
  const w = world("linux", { noSystemd: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "unsupported");
  assert.equal(w.state.asked, 0);
});

test("Windows is not set up yet: the old address stays, with a plain line", async () => {
  const result = await setupAddress(world("win32").deps);
  assert.equal(!result.ok && result.reason, "unsupported");
  assert.match(lines(result), /isn't available on this system yet/);
});

test("macOS: the certificate goes into the person's own keychain, a launchd agent runs the proxy: no root command at all", async () => {
  const w = world("darwin");
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  assert.deepEqual([w.root, w.state.asked], [[], 0], "no sudo");
  assert.ok(
    w.exec.some((c) => c.startsWith("security add-trusted-cert -r trustRoot -k") && c.includes("login.keychain-db")),
    w.exec.join(" | "),
  );
  assert.ok(w.exec.some((c) => c.startsWith("launchctl bootstrap gui/")));
  assert.ok(existsSync(macAgentFile(w.home)));
  assert.equal(readRecord(w.kinbotHome, w.home)?.changes.trust?.kind, "mac");
});

test("macOS rollback: a refused keychain dialog removes the agent again", async () => {
  const w = world("darwin", { trustNeverTakes: true });
  const result = await setupAddress(w.deps);
  assert.equal(!result.ok && result.reason, "trust-failed");
  assert.equal(existsSync(macAgentFile(w.home)), false);
  assert.ok(w.exec.some((c) => c.startsWith("launchctl bootout gui/")));
  assert.equal(w.s.proxyUp, false);
});

// ---------- the files written for the service ----------

test("the macOS agent is a valid property list that starts the proxy unprivileged, as the person", () => {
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
  assert.deepEqual([parsed.KeepAlive, parsed.RunAtLoad, "UserName" in parsed], [true, true, false]);
  assert.doesNotMatch(text, /LaunchDaemons|root/);
});

test("the Linux unit is a user unit: no User=, no root, the person's own state folder", () => {
  const text = proxyUnit({
    bun: "/home/u/.bun/bin/bun",
    entry: "/home/u/.local/share/kinbot/portless/0.19.0/dist/cli.js",
    home: "/home/u",
    cli: "/home/u/.threebot/runtime/current/server/cli.mjs",
    kinbotHome: "/home/u/.threebot",
  });
  assert.match(text, /WantedBy=default\.target/);
  assert.match(text, /Environment=PORTLESS_STATE_DIR=\/home\/u\/\.portless/);
  assert.match(text, /Environment=THREEBOT_HOME=\/home\/u\/\.threebot/);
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
    writeFileSync(
      file,
      proxyUnit({
        bun,
        entry: path.join(root, "cli.js"),
        home: root,
        cli: path.join(root, "cli.mjs"),
        kinbotHome: path.join(root, ".threebot"),
      }),
    );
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
  assert.match(linux, /ending in \.localhost/);
  assert.match(linux, /port 443/);
  assert.match(linux, /taken out again when you remove the address/);
  assert.match(linux, /starts with your computer, as you/);
  assert.match(linux, /keeps working at its old address in any case/);
  assert.deepEqual(whatWillChange("linux", { needsProxy: false, needsTrust: false, needsPorts: false }), []);
  assert.ok(
    !whatWillChange("darwin", { needsProxy: true, needsTrust: true, needsPorts: true }).join("\n").includes("port 443"),
  );
});

// ---------- removal ----------

/** A setup that installed everything, then the computer as it is: the proxy up, the routes in it. */
async function installedWorld(options: Options = {}) {
  const w = world("linux", options);
  const result = await setupAddress(w.deps);
  assert.equal(result.ok, true, lines(result));
  w.root.length = 0;
  w.exec.length = 0;
  w.state.asked = 0;
  w.state.dropped = 0;
  const removeDeps = (ports = [3780]) => ({
    kinbotHome: w.kinbotHome,
    userHome: w.home,
    portless: w.portless,
    ports,
    undoChanges: {
      elevate: w.deps.elevate,
      exec: w.deps.exec,
      stateDir: w.stateDir,
      dataDir: path.join(w.home, ".local", "share", "kinbot"),
      platform: "linux" as const,
      tool: w.deps.tool!,
      trustStore: w.deps.trustStore,
      portStart: () => w.s.portStart,
    },
  });
  return { w, removeDeps };
}

test("removal undoes what Kinbot installed when nothing else uses the proxy: the route, the service, the certificate and the setting", async () => {
  const { w, removeDeps } = await installedWorld();
  const result = await removeAddress(removeDeps());
  assert.deepEqual(result.removed, ["kinbot.localhost"]);
  assert.deepEqual(w.s.routes, []);
  assert.equal(w.s.proxyUp, false);
  assert.equal(existsSync(proxyUnitFile(w.home)), false);
  assert.equal(w.s.anchors.size, 0);
  assert.equal(w.s.sysctlFile, null);
  assert.equal(w.s.portStart, 1024, "the value it was");
  assert.equal(existsSync(path.join(w.stateDir, "ca.pem")), false, "the certificate Kinbot made");
  assert.equal(readRecord(w.kinbotHome, w.home), null);
  assert.equal(w.state.asked, 1, "one password");
  assert.equal(w.state.dropped, 1);
  for (const { argv } of w.root) assertElevatedArgv(argv);
  assert.match(lines(result), /Stopped the proxy Kinbot started/);
  assert.match(lines(result), /Put the setting for port 443 back as it was\./);
});

test("removal leaves the proxy and its setup when another name still uses it, and remembers what to put back", async () => {
  const { w, removeDeps } = await installedWorld({});
  w.s.routes.push(route("other-project", 5173, 4242));
  const result = await removeAddress(removeDeps());
  assert.deepEqual(result.removed, ["kinbot.localhost"]);
  assert.equal(w.s.proxyUp, true);
  assert.deepEqual(w.root, []);
  assert.match(lines(result), /The proxy keeps running, with the setup Kinbot made for it: 1 other name uses it\./);
  const record = readRecord(w.kinbotHome, w.home)!;
  assert.deepEqual(record.routes, []);
  assert.ok(
    record.changes.unit && record.changes.sysctl && record.changes.trust,
    "kept for the day the others are gone",
  );
  // The others go: the next removal finishes the job.
  w.s.routes = [];
  const again = await removeAddress(removeDeps());
  assert.equal(w.s.proxyUp, false);
  assert.equal(readRecord(w.kinbotHome, w.home), null);
  assert.match(lines(again), /Stopped the proxy/);
});

test("removal does not put a setting back that someone else changed since", async () => {
  const { w, removeDeps } = await installedWorld();
  w.s.portStart = 80; // changed by hand after Kinbot wrote 443
  await removeAddress(removeDeps());
  assert.equal(w.s.sysctlFile, null, "Kinbot's own file goes");
  assert.equal(w.s.portStart, 80, "the value somebody else set is not forced back");
  assert.ok(!w.root.some((c) => c.argv[0].endsWith("sysctl")));
});

test("removal with no password given keeps what needs it, and says to run it again", async () => {
  const { w, removeDeps } = await installedWorld();
  w.deps.elevate.ask = async () => false;
  const result = await removeAddress(removeDeps());
  assert.equal(w.s.proxyUp, false, "the user service goes: it needs no password");
  assert.ok(w.s.anchors.size === 1 && w.s.sysctlFile, "the root parts stay");
  assert.match(lines(result), /password wasn't given, so the changes that need it were left/);
  const record = readRecord(w.kinbotHome, w.home)!;
  assert.ok(record.changes.sysctl && record.changes.trust);
  assert.equal(record.changes.unit, undefined);
});

test("removal only touches routes whose name is Kinbot's and whose port is one of this install's gateways", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const home = path.dirname(kinbotHome);
  // A record somebody edited: a foreign name, a path-like name, and a route for a port that isn't a gateway of this install.
  mkdirSync(path.dirname(recordFile(kinbotHome, home)), { recursive: true });
  writeFileSync(
    recordFile(kinbotHome, home),
    JSON.stringify({
      proxy: "reused",
      proxyPort: 443,
      https: true,
      at: "x",
      changes: {},
      routes: [
        { name: "kinbot", port: 3780 },
        { name: "work.kinbot", port: 3790 },
        { name: "moved.kinbot", port: 3792 },
        { name: "other-project", port: 5173 },
        { name: "evil.com", port: 3780 },
        { name: "../x.kinbot", port: 3780 },
        { name: "a.b.kinbot", port: 3780 },
        { name: "kinbot", port: "3780" },
      ],
    }),
  );
  assert.deepEqual(
    readRecord(kinbotHome, home)!.routes.map((r) => r.name),
    ["kinbot", "work.kinbot", "moved.kinbot"],
  );
  const calls: string[] = [];
  const portless: Portless = {
    inspect: async () => ({
      available: true,
      proxy: "running",
      proxyPort: 443,
      https: true,
      trusted: true,
      routes: [
        route("kinbot", 3780),
        route("work.kinbot", 3790),
        route("moved.kinbot", 9000),
        route("other-project", 5173, 4242),
      ],
      findings: [],
    }),
    alias: async () => "",
    unalias: async (name) => (calls.push(`unalias ${name}`), ""),
  };
  const result = await removeAddress({ kinbotHome, userHome: home, portless, ports: [3780] }); // 3790 is not a gateway port here
  assert.deepEqual(calls, ["unalias kinbot"]);
  assert.deepEqual(result.kept.toSorted(), ["moved.kinbot.localhost", "work.kinbot.localhost"]);
  assert.match(lines(result), /work\.kinbot\.localhost goes somewhere else now, so it was left alone/);
  const again = await removeAddress({ kinbotHome, userHome: home, portless, ports: [3780, 3790] });
  assert.deepEqual(calls, ["unalias kinbot", "unalias work.kinbot"]);
  assert.deepEqual(again.kept, ["moved.kinbot.localhost"]);
});

test("removal for a proxy Kinbot only reused leaves the proxy and the certificate alone", async () => {
  const w = world("linux", { proxy: true, trusted: false });
  await setupAddress(w.deps);
  w.root.length = 0;
  const result = await removeAddress({
    kinbotHome: w.kinbotHome,
    userHome: w.home,
    portless: w.portless,
    ports: [3780],
    undoChanges: {
      elevate: w.deps.elevate,
      exec: w.deps.exec,
      stateDir: w.stateDir,
      dataDir: w.home,
      platform: "linux",
      tool: w.deps.tool!,
      trustStore: w.deps.trustStore,
    },
  });
  assert.deepEqual(w.root, []);
  assert.equal(w.s.proxyUp, true);
  assert.deepEqual(w.s.routes, []);
  assert.match(lines(result), /The certificate it added stays: it is the proxy's/);
});

test("removal with nothing recorded does nothing", async () => {
  const w = world("linux", { proxy: true, trusted: true });
  const result = await removeAddress({
    kinbotHome: w.kinbotHome,
    userHome: w.home,
    portless: w.portless,
    ports: [3780],
  });
  assert.deepEqual(result.removed, []);
  assert.match(lines(result), /had no name of its own set up/);
});

// ---------- where the record is, and what is believed from it ----------

test("the record lives in the keys' folder bots can't reach, and the address is never read from it", () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const home = path.dirname(kinbotHome);
  mkdirSync(kinbotHome, { recursive: true });
  const file = recordFile(kinbotHome, home);
  assert.ok(file.startsWith(path.join(home, ".config", "kinbot", "keys") + path.sep), file);
  assert.ok(!file.startsWith(kinbotHome), "not in THREEBOT_HOME or the bots' folder");
  writeRecord(
    kinbotHome,
    { proxy: "installed", proxyPort: 443, https: true, routes: [{ name: "kinbot", port: 3780 }], changes: {}, at: "x" },
    home,
  );
  // A file edited by hand: a made-up url, a hostile port, a scheme: only the port and the scheme are taken, and only when valid.
  writeFileSync(
    file,
    JSON.stringify({
      url: "https://evil.example/login",
      proxy: "installed",
      proxyPort: 8443,
      https: true,
      routes: [{ name: "kinbot", port: 3780 }],
      changes: {
        sysctl: { file: "/etc/passwd", previous: 5 },
        unit: { kind: "systemd", file: "/etc/cron.d/x" },
        trust: { kind: "linux", file: "/etc/shadow", fingerprint: "x", nss: false },
      },
      at: "x",
    }),
  );
  const record = readRecord(kinbotHome, home)!;
  assert.equal(recordUrl(record), "https://kinbot.localhost:8443");
  assert.equal(record.changes.sysctl, undefined, "a sysctl file that isn't Kinbot's is dropped");
  assert.equal(recordUrl(record, "work.kinbot"), "https://work.kinbot.localhost:8443");
  writeFileSync(file, JSON.stringify({ proxyPort: "443; rm -rf", https: true, routes: [] }));
  assert.equal(readRecord(kinbotHome, home), null);
});

test("safeAddress and ownRouteName: Kinbot's own names and nothing else", () => {
  for (const ok of [
    "https://kinbot.localhost",
    "https://kinbot.localhost:8443",
    "http://work.kinbot.localhost/",
    "https://a1-b.kinbot.localhost",
  ])
    assert.ok(safeAddress(ok), ok);
  for (const bad of [
    "https://evil.example",
    "https://kinbot.localhost.evil.com",
    "https://x.localhost",
    "https://a.b.kinbot.localhost",
    "https://u:p@kinbot.localhost",
    "https://kinbot.localhost/path",
    "https://kinbot.localhost/?a=1",
    "javascript:alert(1)",
    "",
    null,
    7,
  ])
    assert.equal(safeAddress(bad), null, String(bad));
  assert.equal(safeAddress("https://kinbot.localhost:8443/"), "https://kinbot.localhost:8443");
  assert.deepEqual(["kinbot", "work.kinbot", "a-b.kinbot"].map(ownRouteName), [true, true, true]);
  assert.deepEqual(
    ["", "x", "kinbot.kinbot", ".kinbot", "a.b.kinbot", "-a.kinbot", "kinbot.localhost", 3].map(ownRouteName),
    [false, false, false, false, false, false, false, false],
  );
});

// ---------- what the Health page and `kinbot doctor` say ----------

test("the address report: not set up, working, proxy down, certificate not trusted, route gone or going elsewhere", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const home = path.dirname(kinbotHome);
  const base = { available: true, https: true, findings: [] };
  const off = await addressReport({ kinbotHome, userHome: home, port: 3780, portless: null, env: {} });
  assert.equal(off.configured, false);
  assert.equal(off.fallback, "http://127.0.0.1:3780");
  writeRecord(
    kinbotHome,
    { proxy: "installed", proxyPort: 443, https: true, routes: [{ name: "kinbot", port: 3780 }], changes: {}, at: "x" },
    home,
  );
  const report = (state: Partial<Inspection>) =>
    addressReport({
      kinbotHome,
      userHome: home,
      port: 3780,
      portless: fakeWith({ ...base, proxy: "running", proxyPort: 443, trusted: true, routes: [], ...state }),
      env: {},
    });
  const ok = await report({ routes: [route("kinbot", 3780)] });
  assert.deepEqual([ok.ready, ok.proxy, ok.route, ok.trusted], [true, "running", "ok", true]);
  assert.equal(ok.url, "https://kinbot.localhost");
  const down = await report({ proxy: "stopped", proxyPort: null, trusted: null });
  assert.deepEqual([down.ready, down.proxy, down.route], [false, "stopped", "missing"]);
  assert.equal((await report({ routes: [route("kinbot", 3780)], trusted: false })).ready, false);
  assert.equal((await report({})).route, "missing");
  assert.equal((await report({ routes: [route("kinbot", 4000)] })).route, "elsewhere");
  assert.equal((await report({ available: false })).route, "unknown");
  assert.equal((await addressReport({ kinbotHome, userHome: home, port: 3780, portless: null, env: {} })).ready, false);
  // A record with no routes only remembers what to put back: no name is configured.
  writeRecord(
    kinbotHome,
    { proxy: "installed", proxyPort: 443, https: true, routes: [], changes: { ca: { created: true } }, at: "x" },
    home,
  );
  assert.equal(
    (await addressReport({ kinbotHome, userHome: home, port: 3780, portless: null, env: {} })).configured,
    false,
  );
});

test("the report never shows an address from a made-up PORTLESS_URL or record, only Kinbot's own name", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const home = path.dirname(kinbotHome);
  const portless: Portless = {
    inspect: async () => ({
      available: true,
      proxy: "running",
      proxyPort: 443,
      https: true,
      trusted: true,
      routes: [route("kinbot", 3780)],
      findings: [],
    }),
    alias: async () => "",
    unalias: async () => "",
  };
  const hostile = await addressReport({
    kinbotHome,
    userHome: home,
    port: 3780,
    portless,
    env: { PORTLESS_URL: "https://evil.example/login" },
  });
  assert.deepEqual([hostile.configured, hostile.url], [false, null]);
  const profile = await addressReport({
    kinbotHome,
    userHome: home,
    port: 3791,
    portless: {
      ...portless,
      inspect: async () => ({
        available: true,
        proxy: "running",
        proxyPort: 443,
        https: true,
        trusted: true,
        routes: [route("work.kinbot", 3791)],
        findings: [],
      }),
    },
    env: { PORTLESS_URL: "https://work.kinbot.localhost" },
  });
  assert.deepEqual(
    [profile.configured, profile.ready, profile.url, profile.routes],
    [true, true, "https://work.kinbot.localhost", ["work.kinbot.localhost"]],
  );
});

test("the address source keeps its answer for a moment and never rejects", async () => {
  const kinbotHome = path.join(temp(), ".threebot");
  const home = path.dirname(kinbotHome);
  const prior = process.env.HOME;
  process.env.HOME = home; // the source reads the record where the gateway would: under the person's home
  try {
    writeRecord(
      kinbotHome,
      {
        proxy: "installed",
        proxyPort: 443,
        https: true,
        routes: [{ name: "kinbot", port: 3780 }],
        changes: {},
        at: "x",
      },
      home,
    );
    let asked = 0;
    const portless: Portless = {
      inspect: async () => (
        asked++,
        {
          available: true,
          proxy: "running",
          proxyPort: 443,
          https: true,
          trusted: true,
          routes: [route("kinbot", 3780)],
          findings: [],
        }
      ),
      alias: async () => "",
      unalias: async () => "",
    };
    let clock = 0;
    const source = createAddressSource({
      dataRoot: kinbotHome,
      port: 3780,
      serverDir: here,
      env: {},
      portless: () => portless,
      ttlMs: 1000,
      now: () => clock,
    });
    assert.equal((await source.report()).ready, true);
    clock = 500;
    await source.report();
    assert.equal(asked, 1, "kept for a moment");
    clock = 5000;
    await source.report();
    assert.equal(asked, 2);
    const broken = createAddressSource({
      dataRoot: kinbotHome,
      port: 3780,
      serverDir: here,
      env: {},
      portless: () => ({ ...portless, inspect: async () => Promise.reject(new Error("boom")) }),
    });
    assert.equal((await broken.report()).ready, false);
  } finally {
    if (prior === undefined) delete process.env.HOME;
    else process.env.HOME = prior;
  }
});

// ---------- names ----------

test("names: the route for a profile, the URL for a route, the fallback", () => {
  assert.equal(profileRouteName("work"), "work.kinbot");
  assert.equal(profileRouteName("a"), "a.kinbot");
  for (const bad of ["Work", "kinbot", "a.b", "-x", "", "x".repeat(41)]) assert.equal(profileRouteName(bad), null, bad);
  assert.equal(addressUrl(ADDRESS_NAME), "https://kinbot.localhost");
  assert.equal(addressUrl("work.kinbot", { port: 1355 }), "https://work.kinbot.localhost:1355");
  assert.equal(addressUrl("kinbot", { https: false, port: 80 }), "http://kinbot.localhost");
  assert.equal(fallbackUrl(3780), "http://127.0.0.1:3780");
});

test("profile names: planned from the record, registered once the proxy runs, listed in the record, removed with the profile", async () => {
  const home = path.join(temp(), ".threebot");
  const userHome = path.dirname(home);
  const logs: string[] = [];
  const none = tool([]);
  const noName = createProfileNames({ home, userHome, portless: () => none.portless, log: (l) => logs.push(l) });
  assert.equal(noName.planned("work"), null, "Kinbot has no name: nothing planned");
  await noName.up("work", 3791);
  assert.deepEqual(none.calls, []);
  writeRecord(
    home,
    { proxy: "reused", proxyPort: 443, https: true, routes: [{ name: "kinbot", port: 3780 }], changes: {}, at: "x" },
    userHome,
  );
  const live = tool([route("kinbot", 3780)]);
  const names = createProfileNames({ home, userHome, portless: () => live.portless, log: (l) => logs.push(l) });
  assert.equal(names.planned("work"), "https://work.kinbot.localhost");
  assert.equal(names.origin("work"), null, "not registered yet");
  await names.up("work", 3791);
  assert.deepEqual(live.calls, ["alias work.kinbot 3791"]);
  assert.equal(names.origin("work"), "https://work.kinbot.localhost");
  assert.equal(names.origin("personal"), "https://kinbot.localhost");
  assert.deepEqual(readRecord(home, userHome)?.routes, [
    { name: "kinbot", port: 3780 },
    { name: "work.kinbot", port: 3791 },
  ]);
  const both = tool([route("kinbot", 3780), route("work.kinbot", 3791)]);
  const down = createProfileNames({ home, userHome, portless: () => both.portless });
  await down.down("work", 3000); // not the port it was registered for: left alone
  assert.deepEqual(both.calls, []);
  await down.down("work", 3791);
  assert.deepEqual(both.calls, ["unalias work.kinbot"]);
  assert.deepEqual(readRecord(home, userHome)?.routes, [{ name: "kinbot", port: 3780 }]);
  const strangers = tool([route("kinbot", 3780), route("ghost.kinbot", 1)]);
  await createProfileNames({ home, userHome, portless: () => strangers.portless }).down("ghost", 1);
  assert.deepEqual(strangers.calls, [], "a route Kinbot didn't register is not touched");
});

test("a profile's route is never put over another program's name or a running app's, nor for a port below 1024", async () => {
  const home = path.join(temp(), ".threebot");
  const userHome = path.dirname(home);
  writeRecord(
    home,
    { proxy: "reused", proxyPort: 443, https: true, routes: [{ name: "kinbot", port: 3780 }], changes: {}, at: "x" },
    userHome,
  );
  const logs: string[] = [];
  const make = (routes: Route[], proxy: "running" | "stopped" = "running") => {
    const calls: string[] = [];
    const portless: Portless = {
      inspect: async () => ({
        available: true,
        proxy,
        proxyPort: 443,
        https: true,
        trusted: true,
        routes,
        findings: [],
      }),
      alias: async (n, p) => (calls.push(`alias ${n} ${p}`), ""),
      unalias: async () => "",
    };
    return { calls, names: createProfileNames({ home, userHome, portless: () => portless, log: (l) => logs.push(l) }) };
  };
  const taken = make([route("work.kinbot", 9999)]);
  await taken.names.up("work", 3791);
  const busy = make([route("work.kinbot", 3791, 55)]);
  await busy.names.up("work", 3791);
  const off = make([], "stopped");
  await off.names.up("work", 3791);
  const low = make([]);
  await low.names.up("work", 22);
  assert.deepEqual([taken.calls, busy.calls, off.calls, low.calls], [[], [], [], []]);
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

const bun = findBun()?.path;
const cli = path.join(bundledPortless(here), "dist", "cli.js");
const portlessRuns = !!bun && existsSync(cli);
const hasOpenssl = spawnSync("/usr/bin/openssl", ["version"]).status === 0;

test(
  "real portless under Bun, with no Node on PATH, run with a CA Kinbot made: the name constraint holds and doctor, list and alias are read as expected",
  { skip: (!portlessRuns && "no bun or portless here") || (!hasOpenssl && "no openssl") },
  async (t) => {
    const state = temp("kb-portless-state-");
    const stateDir = path.join(state, ".portless");
    const exec = ((command: string, args: string[], options: { env?: Record<string, string> } = {}) =>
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
    // The environment is the scrubbed one portless is run with: system folders only, so there is no `node` on it.
    for (const dir of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
      assert.equal(existsSync(path.join(dir, "node")), false, `a node in ${dir}`);
    const env = { HOME: state, PORTLESS_STATE_DIR: stateDir, PORTLESS_URL: "https://ignored.localhost" };
    const portless = createPortless({ bun: bun!, entry: cli, exec, env });
    assert.equal((await portless.inspect()).proxy, "stopped");
    // The CA Kinbot makes itself, with a name constraint: portless keeps it, and its certificates are signed by it.
    assert.equal(createConstrainedCa(stateDir), true);
    assert.equal(createConstrainedCa(stateDir), false, "a CA that is there is never remade");
    const caBefore = readFileSync(path.join(stateDir, "ca.pem"), "utf8");
    const info = verifyCa(caBefore);
    assert.match(info.fingerprint, /^[0-9A-F:]{95}$/);
    assert.match(
      execFileSync("/usr/bin/openssl", ["x509", "-in", path.join(stateDir, "ca.pem"), "-noout", "-text"], {
        encoding: "utf8",
      }),
      /Name Constraints: critical\s+Permitted:\s+DNS:localhost\s+DNS:\.localhost/,
    );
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
          env: { PATH: "/usr/bin:/bin", HOME: state, PORTLESS_STATE_DIR: stateDir },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let log = "";
      proxy.stdout?.on("data", (d) => (log += d));
      proxy.stderr?.on("data", (d) => (log += d));
      for (let i = 0; i < 100 && !/listening on/.test(log); i++) await new Promise((r) => setTimeout(r, 100));
      assert.match(log, /listening on/, log);
      assert.equal(readFileSync(path.join(stateDir, "ca.pem"), "utf8"), caBefore, "portless kept the CA Kinbot made");
      assert.doesNotThrow(() => readVerifiedCa(stateDir), "the proxy's own certificate was signed by it");
      const up = await portless.inspect();
      assert.equal(up.proxy, "running");
      assert.equal(up.proxyPort, port);
      assert.equal(up.https, true);
      assert.equal(up.trusted, false, "a CA made a moment ago is not in this computer's trust store");
      await portless.alias("kinbot", 3780);
      await portless.alias("work.kinbot", 3790);
      const listed = await portless.inspect();
      assert.deepEqual(listed.routes.map((r) => [r.hostname, r.port, r.pid]).toSorted(), [
        ["kinbot.localhost", 3780, 0],
        ["work.kinbot.localhost", 3790, 0],
      ]);
      // The certificates for both names verify against the CA, with the constraint on: a browser would accept them.
      if (spawnSync("/usr/bin/curl", ["--version"]).status === 0) {
        for (const host of ["kinbot.localhost", "work.kinbot.localhost"]) {
          const answer = spawnSync(
            "/usr/bin/curl",
            [
              "-sS",
              "-o",
              "/dev/null",
              "-w",
              "%{ssl_verify_result}",
              "--cacert",
              path.join(stateDir, "ca.pem"),
              "--resolve",
              `${host}:${port}:127.0.0.1`,
              `https://${host}:${port}/`,
            ],
            { encoding: "utf8" },
          );
          assert.equal(answer.stdout, "0", `${host}: ${answer.stderr}`);
        }
      }
      const kinbotHome = path.join(state, ".threebot");
      writeRecord(
        kinbotHome,
        {
          proxy: "reused",
          proxyPort: port,
          https: true,
          routes: [{ name: "kinbot", port: 3780 }],
          changes: {},
          at: "x",
        },
        state,
      );
      const report = await addressReport({ kinbotHome, userHome: state, port: 3780, portless, env: {} });
      assert.deepEqual(
        [report.proxy, report.route, report.trusted, report.ready, report.url],
        ["running", "ok", false, false, `https://kinbot.localhost:${port}`],
      );
      const removed = await removeAddress({ kinbotHome, userHome: state, portless, ports: [3780] });
      assert.deepEqual(removed.removed, ["kinbot.localhost"]);
      assert.deepEqual(
        (await portless.inspect()).routes.map((r) => r.hostname),
        ["work.kinbot.localhost"],
        "only Kinbot's own route went",
      );
    } finally {
      if (proxy?.pid && proxy.exitCode === null) {
        assert.match(proxy.spawnargs.join(" "), /proxy start --foreground/); // the process is the one this test started
        proxy.kill("SIGTERM");
        await new Promise((resolve) => proxy!.once("exit", resolve));
      }
    }
    t.diagnostic(`proxy ran on ${port} and was stopped by its own handle`);
  },
);

test(
  "a CA with a name constraint is useless for any other name: openssl refuses a certificate for example.com it signed",
  { skip: !hasOpenssl && "no openssl" },
  () => {
    const dir = temp("kb-ca-");
    const stateDir = path.join(dir, "state");
    assert.equal(createConstrainedCa(stateDir), true);
    const openssl = (...args: string[]) => spawnSync("/usr/bin/openssl", args, { cwd: dir, encoding: "utf8" });
    const leaf = (name: string) => {
      assert.equal(openssl("ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", `${name}.key`).status, 0);
      assert.equal(
        openssl("req", "-new", "-key", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${name}`).status,
        0,
      );
      writeFileSync(path.join(dir, `${name}.ext`), `basicConstraints=CA:FALSE\nsubjectAltName=DNS:${name}\n`);
      assert.equal(
        openssl(
          "x509",
          "-req",
          "-in",
          `${name}.csr`,
          "-CA",
          path.join(stateDir, "ca.pem"),
          "-CAkey",
          path.join(stateDir, "ca-key.pem"),
          "-CAcreateserial",
          "-out",
          `${name}.pem`,
          "-days",
          "5",
          "-extfile",
          `${name}.ext`,
        ).status,
        0,
      );
      return openssl("verify", "-CAfile", path.join(stateDir, "ca.pem"), `${name}.pem`);
    };
    const good = leaf("kinbot.localhost");
    assert.equal(good.status, 0, good.stdout + good.stderr);
    const bad = leaf("example.com");
    assert.notEqual(bad.status, 0, "the key of this CA can't sign a certificate for another site");
    assert.match(bad.stdout + bad.stderr, /permitted subtree violation/);
    assert.equal(
      readdirSync(stateDir).some((f) => f.endsWith(".cnf")),
      false,
      "no request file left behind",
    );
    assert.equal(
      spawnSync("stat", ["-c", "%a", path.join(stateDir, "ca-key.pem")], { encoding: "utf8" }).stdout.trim(),
      "600",
    );
  },
);

test(
  "verifyCa accepts the CA portless makes and refuses anything else: a leaf, another name, two certificates, a foreign server certificate",
  { skip: !hasOpenssl && "no openssl" },
  () => {
    const dir = temp("kb-ca-");
    const make = (name: string, args: string[]) => {
      assert.equal(
        spawnSync("/usr/bin/openssl", [
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-nodes",
          "-keyout",
          path.join(dir, `${name}.key`),
          "-out",
          path.join(dir, `${name}.pem`),
          "-days",
          "5",
          ...args,
        ]).status,
        0,
      );
      return readFileSync(path.join(dir, `${name}.pem`), "utf8");
    };
    const ca = make("ca", ["-subj", "/CN=portless Local CA", "-addext", "basicConstraints=critical,CA:TRUE"]);
    assert.match(verifyCa(ca).fingerprint, /^[0-9A-F:]+$/);
    const leaf = make("leaf", ["-subj", "/CN=portless Local CA", "-addext", "basicConstraints=CA:FALSE"]);
    assert.throws(() => verifyCa(leaf), /isn't a certificate authority/);
    const other = make("other", ["-subj", "/CN=Some Other CA", "-addext", "basicConstraints=critical,CA:TRUE"]);
    assert.throws(() => verifyCa(other), /isn't named as portless names its own/);
    assert.throws(() => verifyCa(ca + other), /isn't a single certificate/);
    assert.throws(() => verifyCa("not a certificate"), /isn't a single certificate/);
    assert.throws(() => verifyCa(ca, { serverPem: other }), /wasn't made by this CA/);
    assert.throws(() => verifyCa(ca, { now: new Date("2100-01-01") }), /out of date/);
    assert.throws(() => verifyCa(ca, { now: new Date("2000-01-01") }), /out of date/);
    assert.throws(() => readVerifiedCa(path.join(dir, "nothing")), /hasn't made its certificate yet/);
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

function profileRequest(host: string, id = "work") {
  return isLocalProfileRequest(
    {
      headers: { host, "x-forwarded-for": "127.0.0.1", "x-forwarded-host": host, "x-forwarded-proto": "https" },
      socket: { remoteAddress: "127.0.0.1" },
    } as never,
    id,
    3791,
  );
}

test("a profile's gateway answers to its own name only, and the directory links to names only through the name", () => {
  const was = process.env.PORTLESS_URL;
  process.env.PORTLESS_URL = "https://work.kinbot.localhost";
  try {
    assert.equal(profileRequest("work.kinbot.localhost"), true);
    assert.equal(profileRequest("other.kinbot.localhost"), false, "another name is not this profile's");
    assert.equal(profileRequest("kinbot.localhost"), false);
    process.env.PORTLESS_URL = "https://kinbot.localhost"; // the default's name, given to a profile's process by mistake
    assert.equal(profileRequest("kinbot.localhost"), false);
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
