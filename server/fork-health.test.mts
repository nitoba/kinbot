// fork: the Health page's checks, the service PATH diagnosis and fix, the 5-second deadline and the routes over real HTTP
// (issue #69). Nothing here runs a real provider, a real service manager or T3: every program is a file in a temp folder.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { issueCount, summaryLine, worstState, type HealthCheck } from "../shared/fork-health.mts";
import { guardBinaries } from "./fork-binaries.mts";
import { addFolderToService, createHealthRoutes, type ServiceControl } from "./fork-health-routes.mts";
import { candidateDirs, searchCommand, withDirOnPath } from "./fork-health-path.mts";
import {
  createHealth,
  providerChecks,
  pushChecks,
  remoteChecks,
  serviceChecks,
  t3Checks,
  unanswered,
  withDeadline,
  type Source,
  type SourceDeps,
} from "./fork-health.mts";
import type { Provider } from "./fork-providers.mts";
import { launchdPlist, serviceSpec, systemdUnit } from "./service.mts";

const roots: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-health-"));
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
  assert.match(row.message, /command \(claude\) is in ~\/\.bun\/bin/);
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
  const [row] = await providerChecks(deps({ home, servicePath: () => `${bin}:/usr/bin` }));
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
    /Codex's command \(codex\) is in ~\/\.local\/share\/fnm\/node-versions\/v22\.5\.0\/installation\/bin/,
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

test("the systemd unit's frozen PATH loses the fnm and Bun folders, and the fix puts one back first", () => {
  const home = "/home/sample";
  // The shell had fnm's per-shell folder and Bun's on its PATH when the service was installed: the first is dropped for good.
  const spec = serviceSpec({
    cli: "/home/sample/.threebot/cli.mjs",
    home: `${home}/.threebot`,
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
  assert.equal(next.split(":")[0], fnm);
  assert.equal(next, `${fnm}:${line}`);
  assert.equal(withDirOnPath(fixed, fnm, "systemd"), fixed, "asking again changes nothing");
  assert.equal(
    fixed.replace(/^Environment="?PATH=.*$/m, ""),
    unit.replace(/^Environment="?PATH=.*$/m, ""),
    "only the PATH line differs",
  );
});

test("a folder with a space keeps the unit's quoting; a plist and a Windows runner are edited the same way", () => {
  const spec = serviceSpec({ cli: "/c.mjs", home: "/h", bin: "/usr/bin/bun", pathEnv: "/usr/bin", platform: "linux" });
  const unit = withDirOnPath(systemdUnit(spec), "/home/a b/.volta/bin", "systemd")!;
  assert.match(unit, /^Environment="PATH=\/home\/a b\/\.volta\/bin:/m);
  const plist = launchdPlist(
    serviceSpec({ cli: "/c.mjs", home: "/h", bin: "/usr/local/bin/bun", pathEnv: "/usr/bin", platform: "darwin" }),
  );
  const mac = withDirOnPath(plist, "/Users/a/.volta/bin", "launchd")!;
  assert.match(mac, /<key>PATH<\/key><string>\/Users\/a\/\.volta\/bin:/);
  const cmd = '@echo off\r\nset "PATH=C:\\bun;C:\\Windows"\r\nset "X=1"\r\n';
  assert.equal(
    withDirOnPath(cmd, "C:\\fnm\\bin", "windows"),
    '@echo off\r\nset "PATH=C:\\fnm\\bin;C:\\bun;C:\\Windows"\r\nset "X=1"\r\n',
  );
  assert.equal(withDirOnPath("[Service]\nExecStart=/x\n", "/a", "systemd"), null, "no PATH line: the caller says so");
});

function control(home: string, platform: NodeJS.Platform = "linux") {
  const unitFile = path.join(home, "threebot.service");
  const calls: string[] = [];
  const spec = serviceSpec({
    cli: "/c.mjs",
    home: path.join(home, ".threebot"),
    bin: "/usr/bin/bun",
    pathEnv: "/usr/bin",
    platform,
  });
  writeFileSync(unitFile, systemdUnit(spec));
  const service: ServiceControl = {
    home,
    platform,
    env: {},
    file: () => unitFile,
    installed: () => true,
    reload: async () => void calls.push("reload"),
    restart: async () => void calls.push("restart"),
    managed: () => true,
  };
  return { service, unitFile, calls };
}

test("adding the folder rewrites the unit, keeps the old one, reloads, and the command is then found", async () => {
  const home = temp();
  const dir = path.join(home, ".local", "share", "fnm", "node-versions", "v22.5.0", "installation", "bin");
  plant(dir, "claude");
  const { service, unitFile, calls } = control(home);
  const before = readFileSync(unitFile, "utf8");
  const result = await addFolderToService(dir, service);
  assert.deepEqual(result, { changed: true, file: unitFile });
  assert.deepEqual(calls, ["reload"]);
  const after = readFileSync(unitFile, "utf8");
  assert.notEqual(after, before);
  const kept = readdirSync(path.join(home, "runtime", "backups", "service"));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(path.join(home, "runtime", "backups", "service", kept[0]), "utf8"), before);
  // What the service will see after its restart: the PATH line of the new file.
  const nextPath = /^Environment="?PATH=(.*?)"?$/m.exec(after)![1];
  assert.equal(searchCommand("claude", { servicePath: nextPath, home, platform: "linux", env: {} }).kind, "on-path");
  assert.deepEqual(await addFolderToService(dir, service), { changed: false, file: unitFile });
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
  const { DEADLINE_MS } = await import("./fork-health.mts");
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
  assert.equal((await t3Checks(deps({ home })))[0].message, "T3 Code 0.1.27 is connected.");
  const down = (await t3Checks(deps({ home, t3Config: async () => Promise.reject(new Error("ECONNREFUSED")) })))[0];
  assert.equal(down.state, "problem");
  assert.match(down.message, /can't reach T3 Code/);
  assert.ok(down.guide?.some((step) => step.includes("systemctl --user restart t3code")));
  const old = (await t3Checks(deps({ home, t3Range: { min: "0.3.0", before: "0.4.0" }, version: "0.2.0" })))[0];
  assert.equal(old.state, "warn");
  assert.match(old.message, /needs T3 Code 0\.3\.0 or newer/);
});

test("the notifications and access rows", async () => {
  const home = temp();
  assert.equal(
    (await pushChecks(deps({ home, push: async () => ({ devices: 2 }) })))[0].message,
    "2 devices get notifications from your bots.",
  );
  const none = (await pushChecks(deps({ home, push: async () => ({ devices: 0 }) })))[0];
  assert.equal(none.state, "ok");
  assert.equal(none.action?.id, "open-notifications");
  const broken = (await pushChecks(deps({ home, push: async () => Promise.reject(new Error("keys")) })))[0];
  assert.equal(broken.state, "problem");
  const local = (await remoteChecks(deps({ home })))[0];
  assert.match(local.message, /Only this computer can open Kinbot/);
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

test("GET report, GET one check, and POST actions refuse what they should", async () => {
  const home = temp();
  const rows: HealthCheck[] = [
    { id: "provider:claudeAgent", group: "providers", title: "Claude", state: "problem", message: "m" },
  ];
  const health = createHealth({
    sources: [
      { owns: (id) => id.startsWith("provider:"), title: "AI providers", run: async () => rows, fallback: () => [] },
    ],
    checkpoints: () => [],
  });
  const calls: string[] = [];
  const data = {
    checkpoint: async (which: string) => (
      calls.push(`checkpoint:${which}`),
      { at: "t", db: which, by: "person", ok: true, before: 2048, after: 0 }
    ),
    backupKinbot: async () => ({ file: "f", bytes: 10 }),
    trimKinbot: async () => (
      calls.push("trim"),
      { removed: { audit: 1, routines: 2 }, before: 3000, after: 1000, backup: { file: "f", bytes: 1 } }
    ),
  };
  const { service } = control(home);
  const routes = createHealthRoutes({
    health,
    data: data as never,
    service: { ...service, restart: async () => void calls.push("restart") },
    send: (res, status, body, headers) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin !== "https://evil.example",
    isRemote: (req) => req.headers["x-remote"] === "1",
  });
  const { base, close } = await serve(routes);
  try {
    const report = await (await fetch(`${base}/api/health/report?fresh=1`)).json();
    assert.equal(report.checks[0].id, "provider:claudeAgent");
    assert.deepEqual(report.checkpoints, []);
    assert.equal((await fetch(`${base}/api/health/checks/${encodeURIComponent("provider:claudeAgent")}`)).status, 200);
    assert.equal((await fetch(`${base}/api/health/checks/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/health/report`, { method: "POST" })).status, 405);
    const post = (action: string, init: RequestInit = {}) =>
      fetch(`${base}/api/health/actions/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(init.headers as object) },
        body: JSON.stringify({}),
      });
    assert.equal((await post("rm-rf")).status, 404);
    assert.equal((await post("checkpoint-kinbot", { headers: { origin: "https://evil.example" } })).status, 403);
    const shrink = await post("checkpoint-kinbot");
    assert.deepEqual(await shrink.json(), { ok: true, message: "The log went from 2 KB to 0 B." });
    // From another device: the cleanup and the PATH fix are for the person at this computer.
    assert.equal((await post("trim-kinbot", { headers: { "x-remote": "1" } })).status, 403);
    assert.equal((await post("fix-path", { headers: { "x-remote": "1" } })).status, 403);
    assert.ok(!calls.includes("trim"));
    const trimmed = await (await post("trim-kinbot")).json();
    assert.match(trimmed.message, /Removed 3 old entries.*A copy was made first/);
    const restart = await post("restart-service");
    assert.equal((await restart.json()).restarting, true);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.ok(calls.includes("restart"));
  } finally {
    await close();
  }
});
