// Moving an installed service from Node to Bun, once (docs/design/BUN.md, slice 7).
//
// `kinbot update` runs the OLD code: it swaps `current` and restarts the service with the old unit, plist or
// .cmd, which name Node. So the first start of a version with the flip is on Node, and it is that start which moves
// the service. Two halves:
//
//  - `considerMigration` runs at `serve`, before the gateway starts. It only looks (service file, choice, state,
//    Bun) and either records why it stays or, once the gateway listens and has written gateway.pid, records `trying`
//    and starts the helper. Not before: on Windows the helper stops the gateway by that pid.
//  - `migrateService` is the helper (`kinbot service migrate`). It runs outside the service (systemd-run on Linux,
//    a launchd job of its own on macOS, a detached process on Windows), so it survives the restart it causes: writes
//    the service for Bun, waits for the gateway to answer on Bun, and if it never does, puts the Node service file
//    back. Bun itself can't do that: a gateway that crashes at start can't put anything right.
//
// It tries once: `trying` is written before anything else, and nothing starts it again for the same version.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { detachedCommand } from "./fork-updater.mts";
import {
  bunIsNewEnough,
  currentRuntime,
  MIN_BUN,
  RUNTIME_ENV,
  type RuntimeName,
  runtimeInServiceFile,
  stableRuntime,
} from "./fork-runtime.mts";
export { bunIsNewEnough, MIN_BUN } from "./fork-runtime.mts";
import { run } from "./release.mts";
import { binary, mayRun } from "./fork-binaries.mts";
import { guiDomain, loadLaunchAgent, startLaunchdJob } from "./fork-launchd.mts";
import {
  installService,
  LAUNCHD_LABEL,
  restartService,
  type ServiceSpec,
  serviceFile,
  serviceSupported,
} from "./service.mts";
import { replaceFileSync } from "./fork-safe-write.mts"; // fork: never through a link a bot put at a fixed name
import { LEGACY_LAUNCHD_LABEL, LEGACY_LAUNCHER } from "./fork-legacy.mts";

export type MigrationStatus = "trying" | "done" | "fell-back" | "no-bun" | "refused" | "chose-node" | "bundle";
export type MigrationState = { status: MigrationStatus; at: string; version: string; note: string };

/** KINBOT_HOME/runtime-migration.json: what was last decided, so a start never decides it again. */
export const migrationStateFile = (home: string) => path.join(home, "runtime-migration.json");

export function readMigrationState(home: string): MigrationState | null {
  try {
    const state = JSON.parse(readFileSync(migrationStateFile(home), "utf8")) as Partial<MigrationState>;
    return typeof state.status === "string" && typeof state.version === "string" ? (state as MigrationState) : null;
  } catch {
    return null;
  }
}

export function writeMigrationState(home: string, state: MigrationState): void {
  mkdirSync(home, { recursive: true });
  replaceFileSync(migrationStateFile(home), `${JSON.stringify(state, null, 2)}\n`);
}

/** The statuses whose note someone may want to act on: Settings → Updates shows these. */
const SHOWN: MigrationStatus[] = ["no-bun", "refused", "fell-back"];

/** The sentence Settings → Updates shows about the runtime, or null when there is nothing to act on. */
export function runtimeNote(home: string): string | null {
  const state = readMigrationState(home);
  return state && SHOWN.includes(state.status) ? state.note : null;
}

const NOTES = {
  trying: `Moving ${PRODUCT_NAME}'s background service from Node.js to Bun. It restarts once; if Bun doesn't answer, it goes back to Node.js.`,
  done: `${PRODUCT_NAME} now runs on Bun.`,
  chose: `${PRODUCT_NAME} stays on Node.js because you chose it. \`${CLI_NAME} service install --runtime bun\` moves it to Bun.`,
  bundle: `This copy brings its own runtime with the app, so it moves to Bun with the next ${PRODUCT_NAME} for Windows you install.`,
  noBun: `${PRODUCT_NAME} stays on Node.js: Bun wasn't found. Install it from https://bun.sh and restart ${PRODUCT_NAME} to move to Bun.`,
  oldBun: (version: string) =>
    `${PRODUCT_NAME} stays on Node.js: Bun ${version} is older than ${MIN_BUN.join(".")}. Run \`bun upgrade\` and restart ${PRODUCT_NAME} to move to Bun.`,
};

export type BunFound = { path: string; version: string };

export type MigrationFacts = {
  /** KINBOT_SERVICE=1: the gateway was started by the service. */
  underService: boolean;
  /** The runtime this process runs on. */
  runtime: RuntimeName;
  platform: NodeJS.Platform;
  /** KINBOT_RUNTIME (the environment, or KINBOT_HOME/.env and runtime-choice through it), when it names a runtime. */
  explicit?: RuntimeName;
  /** Windows: this gateway runs from a bundle's `runtime\` folder, beside Kinbot.exe. */
  bundled: boolean;
  /** What the installed unit, plist or .cmd says; null when there is none. */
  serviceText: string | null;
  state: MigrationState | null;
  /** This version of Kinbot. */
  version: string;
  /** Looks for the `bun` on PATH or in ~/.bun; null when there is none. Only asked once nothing else decided (it runs `bun --version`). */
  findBun: () => BunFound | null;
};

export type Decision = { action: "migrate"; bun: string } | { action: "stay"; status?: MigrationStatus; note?: string };

const stay = (status?: MigrationStatus, note?: string): Decision => ({ action: "stay", status, note });

/** Tried already: it worked, or it started for this version. A version that fell back is tried again on the next one. */
const tried = (state: MigrationState | null, version: string) =>
  state?.status === "done" ||
  ((state?.status === "trying" || state?.status === "fell-back") && state.version === version);

/**
 * What a start of the gateway on Node does about moving to Bun. The rows, in order:
 *
 *   not under the service, or already on Bun, or no service on this OS      stay, say nothing
 *   KINBOT_RUNTIME=node (env, .env or runtime-choice)                       stay: chose Node
 *   Windows, running from a bundle                                          stay: the bundle carries its runtime
 *   no service file, or one that doesn't run Node                           stay, say nothing
 *   tried already (done, or trying/fell back on this version)               stay, say nothing new
 *   no Bun, or one older than MIN_BUN                                       stay on Node, say why; look again next start
 *   otherwise                                                               move
 */
export function decideMigration(f: MigrationFacts): Decision {
  if (!f.underService || f.runtime !== "node" || !serviceSupported(f.platform)) return stay();
  if (f.explicit === "node") return stay("chose-node", NOTES.chose);
  if (f.bundled) return stay("bundle", NOTES.bundle);
  if (f.serviceText === null || runtimeInServiceFile(f.serviceText) !== "node") return stay();
  if (tried(f.state, f.version)) return stay();
  const bun = f.findBun();
  if (!bun) return stay("no-bun", NOTES.noBun);
  if (!bunIsNewEnough(bun.version)) return stay("no-bun", NOTES.oldBun(bun.version));
  return { action: "migrate", bun: bun.path };
}

/** A gateway run from `<app>\runtime\node.exe` with `<app>\Kinbot.exe` beside the folder is the Windows bundle's. */
export function isBundledRuntime(
  execPath: string,
  platform: NodeJS.Platform,
  exists: (file: string) => boolean = existsSync,
): boolean {
  if (platform !== "win32") return false;
  const dir = path.win32.dirname(execPath);
  return (
    path.win32.basename(dir).toLowerCase() === "runtime" &&
    exists(path.win32.join(path.win32.dirname(dir), "Kinbot.exe"))
  );
}

/** The command that starts the helper: this CLI's `service migrate`, on the runtime running now, outside the service on Linux. */
export function migrationCommand(
  cli: string,
  {
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
  }: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; execPath?: string } = {},
): string[] {
  return detachedCommand([execPath, cli, "service", "migrate"], { env, platform, keys: HELPER_ENV });
}

/** What the helper needs from the gateway's environment. */
const HELPER_ENV = ["PATH", "HOME", "KINBOT_HOME", "XDG_CONFIG_HOME", "BUN_INSTALL"];
/** The helper's launchd job on macOS, beside the gateway's. */
export const HELPER_LABEL = `${LAUNCHD_LABEL}.migrate`;

const readTextOrNull = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export type ConsiderDeps = {
  home: string;
  version: string;
  /** The unit, plist or .cmd, or null where there is no service. */
  serviceFile: string | null;
  /** The CLI the helper runs. */
  cli: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  runtime?: RuntimeName;
  execPath?: string;
  readText?: (file: string) => string | null;
  exists?: (file: string) => boolean;
  findBun?: () => BunFound | null;
  now?: () => Date;
  /** One line for gateway.log and logs/update.log. */
  log?: (line: string) => void;
  /** Starts the helper. Default: a launchd job of its own on macOS, a detached process elsewhere. */
  start?: (command: string[]) => void | Promise<void>;
  /** Runs launchctl for the macOS default `start`. */
  exec?: typeof run;
  /** Resolves true once this gateway listens (default: gateway.pid holds this process's pid); false gives up. */
  ready?: () => Promise<boolean>;
};

/**
 * True once KINBOT_HOME/gateway.pid holds `pid`: the gateway writes it when it listens, and Windows stops the
 * gateway by it. False when that hasn't happened within the time (a gateway that never listens isn't moved).
 */
export async function gatewayListening(
  home: string,
  {
    pid = process.pid,
    timeoutMs = 120_000,
    read = readTextOrNull,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    now = Date.now,
  }: {
    pid?: number;
    timeoutMs?: number;
    read?: (file: string) => string | null;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<boolean> {
  const end = now() + timeoutMs;
  for (;;) {
    if (read(path.join(home, "gateway.pid"))?.trim() === String(pid)) return true;
    if (now() >= end) return false;
    await sleep(250);
  }
}

/** The `bun` Kinbot would use, with the version it prints; null when there is none or it can't run. */
export function findBun(): BunFound | null {
  try {
    const bin = stableRuntime("bun");
    // A bun a bot planted on PATH would run here, then become the service's runtime.
    if (!mayRun(bin)) return null;
    const version = execFileSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { path: bin, version };
  } catch {
    return null;
  }
}

const explicitRuntime = (env: NodeJS.ProcessEnv): RuntimeName | undefined => {
  const value = env[RUNTIME_ENV]?.trim().toLowerCase();
  return value === "node" || value === "bun" ? value : undefined;
};

/**
 * macOS: launchd kills what is left of a job when it boots the job out. The documented rule is the job's process group
 * (launchd.plist(5), AbandonProcessGroup), which a detached (setsid) child leaves; but that rule isn't checked here on
 * a real Mac, and the helper must outlive the bootout it does. So it runs as a launchd job of its own, outside the
 * gateway's job altogether.
 */
function startHelper(deps: ConsiderDeps, platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  return (command: string[]) =>
    platform === "darwin"
      ? startLaunchdJob({
          label: HELPER_LABEL,
          file: path.join(deps.home, "runtime-migrate.plist"),
          args: command,
          env: Object.fromEntries(HELPER_ENV.flatMap((key) => (env[key] ? [[key, env[key]]] : []))),
          workdir: deps.home,
          log: path.join(deps.home, "logs", "runtime-migrate.log"),
          exec: deps.exec ?? run,
        })
      : detach(command);
}

function detach(command: string[]): void {
  const child = spawn(command[0], command.slice(1), { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {}); // a helper that can't start leaves `trying` behind; the gateway keeps running on Node
  child.unref();
}

/**
 * Called when the gateway starts, and not awaited by it. Decides at once and writes down a reason to stay (once per
 * status); a move waits until the gateway listens, then starts the helper only after `trying` is on disk. Whatever
 * goes wrong here leaves Kinbot on Node.
 */
export async function considerMigration(deps: ConsiderDeps): Promise<Decision> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  await forgetHelper({ home: deps.home, platform, exec: deps.exec }).catch(() => {}); // fork (#84): a helper job an earlier move left loaded
  const execPath = deps.execPath ?? process.execPath;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const state = readMigrationState(deps.home);
  const decision = decideMigration({
    underService: env.KINBOT_SERVICE === "1",
    runtime: deps.runtime ?? currentRuntime(),
    platform,
    explicit: explicitRuntime(env),
    bundled: isBundledRuntime(execPath, platform, deps.exists),
    serviceText: deps.serviceFile ? (deps.readText ?? readTextOrNull)(deps.serviceFile) : null,
    state,
    version: deps.version,
    findBun: deps.findBun ?? findBun,
  });
  const record = (status: MigrationStatus, note: string) => {
    writeMigrationState(deps.home, { status, at: now().toISOString(), version: deps.version, note });
    log(note);
  };
  if (decision.action === "stay") {
    if (decision.status && decision.note && state?.status !== decision.status) record(decision.status, decision.note);
    return decision;
  }
  if (!(await (deps.ready ?? (() => gatewayListening(deps.home)))())) {
    log(`${PRODUCT_NAME} didn't start listening, so it stays on Node.js for now.`);
    return stay();
  }
  try {
    record("trying", NOTES.trying); // before the helper starts, so a start that fails can never start it twice
  } catch {
    return stay(); // can't write down that it tried, so it doesn't try
  }
  await (deps.start ?? startHelper(deps, platform, env))(migrationCommand(deps.cli, { env, platform, execPath }));
  return decision;
}

export type MigrateDeps = {
  home: string;
  version: string;
  /** The service as it would be written for each runtime. Throws when the runtime can't be found. */
  bunSpec: () => ServiceSpec;
  nodeSpec: () => ServiceSpec;
  /** The installed unit, plist or .cmd, which a copy is kept of. */
  serviceFile: string | null;
  /** Writes the service file and restarts the service on it. */
  apply: (spec: ServiceSpec) => Promise<unknown>;
  /** Restarts the service on its file as it is now: the way back, once the backup is copied over it. */
  reload: () => Promise<unknown>;
  /** True once the gateway answers /api/health on that runtime, within the time. */
  answers: (runtime: RuntimeName, timeoutMs: number) => Promise<boolean>;
  log: (line: string) => void;
  gatewayLog: string;
  now?: () => Date;
  timeoutMs?: { bun: number; node: number };
};

export type MigrateResult = "done" | "fell-back" | "refused";

/**
 * fork (#84): where the copy of the Node service file is kept while the helper runs: KINBOT_HOME/runtime, which a bot can't write,
 * never beside the plist in ~/Library/LaunchAgents, where it would hold the live Label and launchd could load it at login.
 */
export const nodeBackupFile = (home: string, service: string) =>
  path.join(home, "runtime", `${path.basename(service)}.node-backup`);

/**
 * fork (#84): macOS. The helper's launchd job, once the move is over (done or fell back): its plist is removed and the job booted
 * out, so it doesn't stay loaded. Run by the helper as its very last step (the bootout ends it), and at the gateway's start for
 * one that a helper before this fix left behind. Never while a move is `trying`: that would stop the helper halfway.
 */
export async function forgetHelper({
  home,
  platform = process.platform,
  exec = run,
}: {
  home: string;
  platform?: NodeJS.Platform;
  exec?: typeof run;
}): Promise<void> {
  if (platform !== "darwin" || readMigrationState(home)?.status === "trying") return;
  const file = path.join(home, "runtime-migrate.plist");
  if (!existsSync(file)) return;
  rmSync(file, { force: true });
  for (const label of [HELPER_LABEL, `${LEGACY_LAUNCHD_LABEL}.migrate`])
    // the Threebot-named job of an earlier move too
    await exec("launchctl", ["bootout", `${guiDomain()}/${label}`]).catch(() => {}); // not loaded: nothing to do
}

/** The line the installer writes into the `kinbot` launcher for Node (install.sh, step 4). */
const NODE_LAUNCHER =
  /^((?:KINBOT|THREEBOT)_HOME="\$\{(?:KINBOT|THREEBOT)_HOME:-[^"\n]*\}") exec "[^"\n]+" ("[^"\n]*\/current\/server\/cli\.mjs" "\$@")$/m;
const LAUNCHER_HEADER = "# Written by the Kinbot installer: runs the installed version.";

/**
 * fork (#84): after the service moved to Bun, the `kinbot` and `kinbot` launchers the installer wrote for Node run on Bun too, the
 * way the installer writes them for Bun (`--no-env-file`). Only a launcher that is exactly the installer's Node one is rewritten; any
 * other is left as it is. Returns the files it changed.
 */
export function moveLaunchersToBun({ binDir, bun }: { binDir: string; bun: string }): string[] {
  const changed: string[] = [];
  for (const name of ["kinbot", LEGACY_LAUNCHER]) {
    const file = path.join(binDir, name);
    const text = readTextOrNull(file);
    if (!text?.includes(LAUNCHER_HEADER) || text.includes("--no-env-file") || !NODE_LAUNCHER.test(text)) continue;
    replaceFileSync(
      file,
      text.replace(NODE_LAUNCHER, (_, homeLine, cli) => `${homeLine} exec "${bun}" --no-env-file ${cli}`),
      0o755,
    );
    changed.push(file);
  }
  return changed;
}

/** The helper. Leaves Bun running, or Node written back; either way it records which. */
export async function migrateService(d: MigrateDeps): Promise<MigrateResult> {
  const now = d.now ?? (() => new Date());
  const timeouts = d.timeoutMs ?? { bun: 90_000, node: 60_000 };
  const record = (status: MigrationStatus, note: string) => {
    writeMigrationState(d.home, { status, at: now().toISOString(), version: d.version, note });
    d.log(note);
  };
  let bun: ServiceSpec, node: ServiceSpec;
  try {
    bun = d.bunSpec();
  } catch (error) {
    record("no-bun", `${PRODUCT_NAME} stays on Node.js: ${error instanceof Error ? error.message : String(error)}`);
    return "refused";
  }
  try {
    node = d.nodeSpec(); // the way back has to exist before anything is written
  } catch (error) {
    record(
      "refused",
      `${PRODUCT_NAME} stays on Node.js: it can't move to Bun without a Node.js to go back to (${error instanceof Error ? error.message : String(error)}).`,
    );
    return "refused";
  }
  record("trying", NOTES.trying);
  let backup = "";
  if (d.serviceFile && existsSync(d.serviceFile)) {
    backup = nodeBackupFile(d.home, d.serviceFile);
    try {
      mkdirSync(path.dirname(backup), { recursive: true });
      copyFileSync(d.serviceFile, backup);
    } catch {
      backup = "";
    }
  }
  let failure = "";
  try {
    await d.apply(bun);
  } catch (error) {
    failure = `couldn't write the service for Bun (${error instanceof Error ? error.message : String(error)})`;
  }
  if (!failure && !(await d.answers("bun", timeouts.bun))) failure = "Bun didn't answer";
  if (!failure) {
    record("done", NOTES.done);
    return "done";
  }
  d.log(`${failure}; going back to Node.js`);
  let restored = true;
  let backError = "";
  try {
    // The backup is what the user had, byte for byte (their Environment= lines, their node, their comments); the
    // Node spec is only for when there is none.
    if (backup && d.serviceFile) {
      copyFileSync(backup, d.serviceFile);
      await d.reload();
    } else await d.apply(node);
    restored = await d.answers("node", timeouts.node);
  } catch (error) {
    backError = error instanceof Error ? error.message : String(error);
    d.log(`ERROR: couldn't put Node.js back, so ${PRODUCT_NAME} may not be running at all: ${backError}`);
    restored = false;
  }
  record(
    "fell-back",
    restored
      ? `${failure}, so ${PRODUCT_NAME} went back to Node.js. Logs: ${d.gatewayLog}. It tries Bun again with the next version; \`${CLI_NAME} service install --runtime bun\` tries now.${backup ? ` Your earlier service file is at ${backup}.` : ""}`
      : `${failure}, and ${PRODUCT_NAME} isn't answering on Node.js either.${backError ? ` Putting Node.js back failed: ${backError}` : ""} Logs: ${d.gatewayLog}. \`${CLI_NAME} service install --runtime node\` writes the service for Node.js again.${backup ? ` Your earlier service file is at ${backup}.` : ""}`,
  );
  return "fell-back";
}

/**
 * Writes the service for `spec` and has the service running on it. Linux needs the restart: `enable --now` leaves a
 * unit that is already running alone. macOS boots the old job out and the new one in; Windows stops and starts.
 */
export async function applyService(
  spec: ServiceSpec,
  options: { platform?: NodeJS.Platform; exec?: typeof run } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  await installService(spec, { ...options, platform });
  if (platform === "linux") await restartService(spec, { ...options, platform });
}

/** Has the service run what its file says now: launchd loads the plist again, systemd rereads the unit, Windows restarts the .cmd. */
export async function reloadService(
  spec: ServiceSpec,
  options: { platform?: NodeJS.Platform; exec?: typeof run } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const exec = options.exec ?? run;
  if (platform === "darwin") return loadLaunchAgent({ label: spec.label, file: serviceFile(spec, platform)!, exec });
  if (platform === "linux") await exec(binary("systemctl"), ["--user", "daemon-reload"]);
  await restartService(spec, { platform, exec });
}

/** Polls /api/health until it says the gateway is on `runtime`, or the time is up. */
export async function gatewayAnswers(
  port: number,
  runtime: RuntimeName,
  timeoutMs: number,
  {
    fetchHealth = defaultFetch,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    now = Date.now,
  }: {
    fetchHealth?: (port: number) => Promise<{ ok?: boolean; runtime?: string } | null>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<boolean> {
  const end = now() + timeoutMs;
  for (;;) {
    const health = await fetchHealth(port);
    if (health?.ok && health.runtime === runtime) return true;
    if (now() >= end) return false;
    await sleep(1000);
  }
}

async function defaultFetch(port: number): Promise<{ ok?: boolean; runtime?: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
