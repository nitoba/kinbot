// The background service changes name: systemd `threebot.service` → `kinbot.service`, launchd `tools.threebot.gateway` →
// `tools.kinbot.gateway`, Windows `threebot-serve.cmd` + `Threebot Gateway.lnk` → `kinbot-serve.cmd` + `Kinbot Gateway.lnk`.
//
// An update from a Threebot release runs the OLD updater, which restarts the OLD unit; so the first start of a Kinbot with
// the new name is under the old name, and it is that start that moves the service (the same shape as the move from Node to
// Bun in fork-migrate.mts):
//
//  - `considerRename` runs at `serve`. It only looks, and when the old service file is there it waits until no update is in
//    flight, then starts the helper outside the service (systemd-run on Linux, a launchd job of its own on a Mac).
//  - `renameService` is the helper (`kinbot service rename`). It writes the new service, stops the old one, starts the new
//    one and waits for the gateway to answer. When it doesn't, the old service file is put back and started again.
//
// The rename is a text conversion of the unit the person has, not a new one made from scratch: their own `Environment=` lines,
// `After=`, a drop-in folder (`threebot.service.d`) all come along. The new unit also answers to the old name (`Alias=`), so a
// unit of their own that says `After=threebot.service` or `Requires=threebot.service` keeps working; those units are never
// edited. Stopping a unit stops the ones that `Requires=` it, so the helper starts again those that were running.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { binary } from "./fork-binaries.mts";
import { guiDomain, loadLaunchAgent, startLaunchdJob } from "./fork-launchd.mts";
import { detachedCommand } from "./fork-updater.mts";
import {
  executableInServiceFile,
  keptNode,
  runtimeInServiceFile,
  stableRuntime,
  DEFAULT_RUNTIME,
} from "./fork-runtime.mts";
import {
  LEGACY_HOME_DIR_NAME,
  LEGACY_LAUNCHD_LABEL,
  LEGACY_SYSTEMD_UNIT,
  LEGACY_WINDOWS_RUNNER,
  LEGACY_WINDOWS_TASK,
} from "./fork-legacy.mts";
import { replaceFileSync } from "./fork-safe-write.mts";
import type { run } from "./release.mts";
import {
  installService,
  LAUNCHD_LABEL,
  serviceInstalled,
  type ServiceSpec,
  serviceSpec,
  stopWindowsGateway,
  SYSTEMD_UNIT,
  windowsStartupDir,
} from "./service.mts";

type Exec = typeof run;
export type RenameStatus = "trying" | "done" | "fell-back";
export type RenameState = { status: RenameStatus; at: string; version: string; note: string };

/** home/runtime/service-rename.json: what the move did last, so a start never repeats one that settled. */
export const renameStateFile = (home: string) => path.join(home, "runtime", "service-rename.json");

export function readRenameState(home: string): RenameState | null {
  try {
    const state = JSON.parse(readFileSync(renameStateFile(home), "utf8")) as Partial<RenameState>;
    return typeof state.status === "string" && typeof state.version === "string" ? (state as RenameState) : null;
  } catch {
    return null;
  }
}

function writeRenameState(home: string, state: RenameState) {
  mkdirSync(path.dirname(renameStateFile(home)), { recursive: true });
  replaceFileSync(renameStateFile(home), `${JSON.stringify(state, null, 2)}\n`);
}

const lstatOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};
const isRegularFile = (file: string) => Boolean(lstatOrNull(file)?.isFile());
const readTextOrNull = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** The user's home: HOME as the environment says it (a test's temp one), else the system's. */
const osHomeOf = (env: NodeJS.ProcessEnv = process.env) => env.HOME || homedir();

const inside = (parent: string, file: string) => {
  const relative = path.relative(path.resolve(parent), path.resolve(file));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/**
 * The folder systemd reads user units from, for the user whose HOME it is: `$XDG_CONFIG_HOME` only when that is inside that HOME, else
 * `~/.config`. A shell that has swapped HOME and kept an XDG_CONFIG_HOME of the real user's (a test, a `HOME=/tmp/x kinbot …`) must
 * never reach the real user's units. A config folder kept outside the home is the price: such a unit isn't found here, and nothing is
 * written for it.
 */
const unitDir = (env: NodeJS.ProcessEnv = process.env) => {
  const home = osHomeOf(env);
  const xdg = env.XDG_CONFIG_HOME;
  return path.join(
    xdg && path.isAbsolute(xdg) && inside(home, xdg) ? xdg : path.join(home, ".config"),
    "systemd",
    "user",
  );
};

/** Where the Threebot service is kept on this system, and the files that go with it. */
export function legacyServiceFiles(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv = process.env) {
  if (platform === "linux") {
    const file = path.join(unitDir(env), LEGACY_SYSTEMD_UNIT);
    return { file, extra: [`${file}.d`] };
  }
  if (platform === "darwin") {
    return { file: path.join(osHomeOf(env), "Library", "LaunchAgents", `${LEGACY_LAUNCHD_LABEL}.plist`), extra: [] };
  }
  if (platform === "win32") {
    return {
      file: path.join(home, LEGACY_WINDOWS_RUNNER),
      extra: [path.join(windowsStartupDir(env), "Threebot Gateway.lnk")],
    };
  }
  return null;
}

/** The Threebot service file, when it is there as a file of its own (the alias link of an earlier move is not one). */
export function legacyServiceText(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const files = legacyServiceFiles(platform, home, env);
  return files && isRegularFile(files.file) ? readTextOrNull(files.file) : null;
}

// ---------- the new service file, from the old one ----------

const quoteUnit = (value: string) =>
  /[\s"\\]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;

/**
 * The assignments of one `Environment=` line, as systemd reads them: separated by white space, each one either bare or
 * wrapped whole in double or single quotes (`Environment="A=1 2" B=3 'C=4'`). Inside double quotes `\"` and `\\` are escapes.
 */
export function parseEnvironmentLine(value: string): [string, string][] {
  const out: [string, string][] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /\s/.test(value[i])) i++;
    if (i >= value.length) break;
    let token = "";
    const quote = value[i] === '"' || value[i] === "'" ? value[i] : "";
    if (quote) i++;
    while (i < value.length && (quote ? value[i] !== quote : !/\s/.test(value[i]))) {
      if (quote === '"' && value[i] === "\\" && i + 1 < value.length) i++;
      token += value[i++];
    }
    if (quote) i++; // the closing quote
    const eq = token.indexOf("=");
    if (eq > 0) out.push([token.slice(0, eq), token.slice(eq + 1)]);
  }
  return out;
}

/** The settings Kinbot writes into every unit itself: what an installed unit says about them is replaced, never carried over. */
const OWN_ENV = new Set(["PATH", "KINBOT_HOME", "KINBOT_SERVICE", "THREEBOT_HOME", "THREEBOT_SERVICE"]);

/** What the person put in the installed unit that a regenerated one has to keep: their own `Environment=` assignments. */
export function ownerEnvironment(text: string): [string, string][] {
  const found: [string, string][] = [];
  for (const line of text.split("\n")) {
    const m = /^Environment=(.*)$/.exec(line);
    if (m) for (const pair of parseEnvironmentLine(m[1])) if (!OWN_ENV.has(pair[0])) found.push(pair);
  }
  return found;
}

/** Whether the installed unit took over from a Threebot one (it answers to the old name, or carries the old variables). */
export const hasLegacyMarks = (text: string) => /^Alias=threebot\.service$|THREEBOT_SERVICE\b/m.test(text);

/**
 * The unit as it would be had it always been Kinbot's: the data folder's path, the variables and `Alias=` changed, and
 * nothing else. The person's own assignments stay, even on a line that also holds one of ours.
 */
export function convertUnit(text: string, { oldHome, newHome }: { oldHome: string; newHome: string }): string {
  const out: string[] = [];
  let inserted = false;
  const mine = `Environment=${quoteUnit(`KINBOT_HOME=${newHome}`)}\nEnvironment=KINBOT_SERVICE=1\nEnvironment=${quoteUnit(`THREEBOT_HOME=${newHome}`)}\nEnvironment=THREEBOT_SERVICE=1`;
  const ours = new Set(["KINBOT_HOME", "KINBOT_SERVICE", "THREEBOT_HOME", "THREEBOT_SERVICE"]);
  for (const line of text.split("\n")) {
    const env = /^Environment=(.*)$/.exec(line);
    if (env) {
      const pairs = parseEnvironmentLine(env[1]);
      const keep = pairs.filter(([key]) => !ours.has(key));
      if (keep.length < pairs.length && !inserted) {
        out.push(mine);
        inserted = true;
      }
      if (keep.length)
        out.push(
          `Environment=${keep.map(([key, value]) => quoteUnit(`${key}=${value.split(oldHome).join(newHome)}`)).join(" ")}`,
        );
      continue;
    }
    out.push(line.split(oldHome).join(newHome));
  }
  let result = out.join("\n");
  if (!inserted) result = result.replace(/^Restart=/m, `${mine}\nRestart=`);
  if (!/^Alias=threebot\.service$/m.test(result)) {
    result = /^\[Install\]\s*$/m.test(result)
      ? result.replace(/^(\[Install\][^\n]*\n)/m, `$1Alias=${LEGACY_SYSTEMD_UNIT}\n`)
      : `${result.replace(/\n*$/, "\n")}\n[Install]\nAlias=${LEGACY_SYSTEMD_UNIT}\n`;
  }
  return result;
}

/** The service as Kinbot would write it, with the runtime and program the old file runs (macOS and Windows). */
export function specFromLegacy(
  text: string,
  { cli, home, platform }: { cli: string; home: string; platform: NodeJS.Platform },
): ServiceSpec {
  const runtime = runtimeInServiceFile(text) ?? DEFAULT_RUNTIME;
  const kept = runtime === "node" ? keptNode(text) : undefined;
  const exec = executableInServiceFile(text);
  const bin = kept ?? (exec && existsSync(exec) ? exec : stableRuntime(runtime));
  return serviceSpec({ cli, home, runtime, bin, platform, legacy: true });
}

// ---------- the helper ----------

export type RenameDeps = {
  home: string;
  /** The folder the old unit named: `~/.threebot`. */
  oldHome: string;
  version: string;
  platform?: NodeJS.Platform;
  exec: Exec;
  /** The CLI the new service runs (`current/server/cli.mjs`). */
  cli: string;
  /** True once the gateway answers /api/health, within the time. */
  answers: (timeoutMs: number) => Promise<boolean>;
  log: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  timeoutMs?: { new: number; old: number };
};

export type RenameResult = "done" | "fell-back" | "nothing";

const DEPENDENT = /[A-Za-z0-9:_.@\\-]+\.service/;

/** The units that `Requires=` this one and are running: stopping it stops them too, so they are started again after. */
async function activeDependents(exec: Exec, unit: string): Promise<string[]> {
  const systemctl = binary("systemctl");
  let listing = "";
  try {
    listing = await exec(systemctl, ["--user", "list-dependencies", "--reverse", "--plain", "--no-pager", unit]);
  } catch {
    return [];
  }
  const names = new Set<string>();
  for (const line of listing.split("\n")) {
    const name = DEPENDENT.exec(line)?.[0];
    if (name && name !== unit) names.add(name);
  }
  const running: string[] = [];
  for (const name of names) {
    try {
      await exec(systemctl, ["--user", "is-active", "--quiet", name]);
      running.push(name);
    } catch {
      /* not running: nothing to bring back */
    }
  }
  return running;
}

/** The helper. Leaves the service under its new name, or the old one written back; either way it records which. */
export async function renameService(d: RenameDeps): Promise<RenameResult> {
  const platform = d.platform ?? process.platform;
  const env = d.env ?? process.env;
  const now = d.now ?? (() => new Date());
  const timeouts = d.timeoutMs ?? { new: 90_000, old: 60_000 };
  const files = legacyServiceFiles(platform, d.home, env);
  const text = files ? legacyServiceText(platform, d.home, env) : null;
  if (!files || text === null) return "nothing";
  const record = (status: RenameStatus, note: string) => {
    writeRenameState(d.home, { status, at: now().toISOString(), version: d.version, note });
    d.log(note);
  };
  record(
    "trying",
    `Moving ${PRODUCT_NAME}'s background service to its new name. It restarts once; if it doesn't answer, the old service is put back.`,
  );
  const backup = path.join(d.home, "runtime", `${path.basename(files.file)}.pre-kinbot`);
  mkdirSync(path.dirname(backup), { recursive: true });
  copyFileSync(files.file, backup);
  const systemctl = binary("systemctl");
  const dependents = platform === "linux" ? await activeDependents(d.exec, LEGACY_SYSTEMD_UNIT) : [];
  const dropIn = platform === "linux" ? files.extra[0] : null;
  const newDropIn = dropIn ? path.join(path.dirname(dropIn), `${SYSTEMD_UNIT}.d`) : null;
  const newUnit = platform === "linux" ? path.join(path.dirname(files.file), SYSTEMD_UNIT) : null;
  let failure = "";
  let pinText: string | null = null;
  try {
    if (platform === "linux") {
      writeFileSync(newUnit!, convertUnit(text, { oldHome: d.oldHome, newHome: d.home }));
      await d.exec(systemctl, ["--user", "disable", "--now", LEGACY_SYSTEMD_UNIT]);
      rmSync(files.file, { force: true });
      if (dropIn && existsSync(dropIn) && !existsSync(newDropIn!)) renameSync(dropIn, newDropIn!);
      // The converted unit names the real folder itself, so the pin (HOME_PIN_FILE) has done its job: it doesn't stay for good.
      if (newDropIn && existsSync(path.join(newDropIn, HOME_PIN_FILE))) {
        pinText = readTextOrNull(path.join(newDropIn, HOME_PIN_FILE));
        rmSync(path.join(newDropIn, HOME_PIN_FILE), { force: true });
        try {
          rmdirSync(newDropIn); // only when nothing else is in it
        } catch {
          /* the person's own drop-ins stay */
        }
      }
      await d.exec(systemctl, ["--user", "daemon-reload"]);
      await d.exec(systemctl, ["--user", "enable", "--now", SYSTEMD_UNIT]);
    } else {
      const spec = specFromLegacy(text, { cli: d.cli, home: d.home, platform });
      if (platform === "darwin") {
        await d.exec("launchctl", ["bootout", `${guiDomain()}/${LEGACY_LAUNCHD_LABEL}`]).catch(() => {});
        rmSync(files.file, { force: true });
      } else {
        await stopWindowsGateway(spec, d.exec);
        await d.exec("schtasks", ["/Delete", "/TN", LEGACY_WINDOWS_TASK, "/F"]).catch(() => {});
        for (const file of [files.file, ...files.extra]) rmSync(file, { force: true });
      }
      await installService(spec, { platform, exec: d.exec, osHome: osHomeOf(env) });
    }
  } catch (error) {
    failure = `couldn't write the service under its new name (${error instanceof Error ? error.message : String(error)})`;
  }
  if (!failure && !(await d.answers(timeouts.new))) failure = `${PRODUCT_NAME} didn't answer under the new service`;
  if (!failure) {
    for (const unit of dependents) await d.exec(systemctl, ["--user", "start", unit]).catch(() => {});
    record(
      "done",
      `${PRODUCT_NAME}'s background service now has its new name (${platform === "linux" ? SYSTEMD_UNIT : platform === "darwin" ? LAUNCHD_LABEL : "kinbot-serve.cmd"}).`,
    );
    return "done";
  }
  d.log(`${failure}; putting the old service back`);
  let restored = true;
  try {
    if (platform === "linux") {
      await d.exec(systemctl, ["--user", "disable", "--now", SYSTEMD_UNIT]).catch(() => {});
      rmSync(newUnit!, { force: true });
      if (newDropIn && existsSync(newDropIn) && dropIn && !existsSync(dropIn)) renameSync(newDropIn, dropIn);
      if (pinText !== null && dropIn) {
        // the old unit is what runs again: it gets its pin back
        mkdirSync(dropIn, { recursive: true });
        writeFileSync(path.join(dropIn, HOME_PIN_FILE), pinText);
      }
      rmSync(files.file, { force: true }); // an alias link left at the old name would be written through
      copyFileSync(backup, files.file);
      await d.exec(systemctl, ["--user", "daemon-reload"]);
      await d.exec(systemctl, ["--user", "enable", "--now", LEGACY_SYSTEMD_UNIT]);
    } else if (platform === "darwin") {
      await d.exec("launchctl", ["bootout", `${guiDomain()}/${LAUNCHD_LABEL}`]).catch(() => {});
      rmSync(path.join(path.dirname(files.file), `${LAUNCHD_LABEL}.plist`), { force: true });
      copyFileSync(backup, files.file);
      await loadLaunchAgent({ label: LEGACY_LAUNCHD_LABEL, file: files.file, exec: d.exec });
    } else {
      copyFileSync(backup, files.file);
    }
    restored = await d.answers(timeouts.old);
    for (const unit of dependents) await d.exec(systemctl, ["--user", "start", unit]).catch(() => {});
  } catch (error) {
    d.log(
      `ERROR: couldn't put the old service back, so ${PRODUCT_NAME} may not be running at all: ${error instanceof Error ? error.message : String(error)}`,
    );
    restored = false;
  }
  record(
    "fell-back",
    restored
      ? `${failure}, so the service kept its old name. It tries again with the next version, or now with \`${CLI_NAME} service rename\`. The old service file is at ${backup}.`
      : `${failure}, and ${PRODUCT_NAME} isn't answering under the old service either. \`${CLI_NAME} service rename\` tries again. The old service file is at ${backup}.`,
  );
  return "fell-back";
}

// ---------- the decision ----------

export type ConsiderDeps = {
  home: string;
  version: string;
  cli: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  log?: (line: string) => void;
  /** True while an update is in flight: the rename waits for it to settle. */
  updateBusy?: () => boolean;
  /** True once the gateway listens (gateway.pid holds this process). */
  ready?: () => Promise<boolean>;
  start?: (command: string[]) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  exec?: Exec;
  now?: () => Date;
  waitMs?: number;
};

/** HELPER_ENV: what the helper needs from the gateway's environment (systemd-run starts with an empty one). */
const HELPER_ENV = ["PATH", "HOME", "KINBOT_HOME", "XDG_CONFIG_HOME", "BUN_INSTALL"];
export const RENAME_HELPER_LABEL = `${LAUNCHD_LABEL}.migrate`;

/** Why the old service stays for now, or null when it should move. A move that fell back is tried again with the next version. */
export function renameDecision({
  state,
  version,
  serviceText,
}: {
  state: RenameState | null;
  version: string;
  serviceText: string | null;
}): "move" | "stay" {
  if (serviceText === null) return "stay";
  if (state?.status === "fell-back" && state.version === version) return "stay";
  if (state?.status === "trying" && state.version === version && Date.now() - Date.parse(state.at) < 15 * 60_000)
    return "stay";
  return "move";
}

/**
 * Called when the gateway starts, and not awaited. A service still under its Threebot name moves once the gateway listens and
 * no update is in flight (the old updater is still checking this version: moving the service under it would look like a crash).
 */
export async function considerRename(d: ConsiderDeps): Promise<"move" | "stay"> {
  const platform = d.platform ?? process.platform;
  const env = d.env ?? process.env;
  const log = d.log ?? (() => {});
  const text = legacyServiceText(platform, d.home, env);
  const decision = renameDecision({ state: readRenameState(d.home), version: d.version, serviceText: text });
  if (decision === "stay") return "stay";
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!(await (d.ready ?? (() => Promise.resolve(true)))())) {
    log(`${PRODUCT_NAME} didn't start listening, so its service keeps the old name for now.`);
    return "stay";
  }
  const end = Date.now() + (d.waitMs ?? 10 * 60_000);
  while (d.updateBusy?.() && Date.now() < end) await sleep(5_000);
  const command = detachedCommand([d.execPath ?? process.execPath, d.cli, "service", "rename"], {
    env,
    platform,
    keys: HELPER_ENV,
  });
  const start = d.start ?? ((cmd: string[]) => defaultStart(cmd, d, platform, env));
  await start(command);
  return "move";
}

async function defaultStart(command: string[], d: ConsiderDeps, platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  if (platform === "darwin") {
    await startLaunchdJob({
      label: RENAME_HELPER_LABEL,
      file: path.join(d.home, "runtime-migrate.plist"),
      args: command,
      env: Object.fromEntries(HELPER_ENV.flatMap((key) => (env[key] ? [[key, env[key]!]] : []))),
      workdir: d.home,
      log: path.join(d.home, "logs", "runtime-migrate.log"),
      exec: d.exec ?? (await import("./release.mts")).run,
    });
    return;
  }
  const { spawn } = await import("node:child_process");
  const child = spawn(command[0], command.slice(1), { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

/** The folder name the old unit used for the data folder, for callers that only know the user's home. */
export const legacyHomeOf = (osHome: string = homedir()) => path.join(osHome, LEGACY_HOME_DIR_NAME);

/** `kinbot uninstall`: the Threebot-named service goes too, when a move never happened. Nothing else is touched. */
export async function retireLegacyService({
  platform,
  home,
  exec,
  env = process.env,
}: {
  platform: NodeJS.Platform;
  home: string;
  exec: Exec;
  env?: NodeJS.ProcessEnv;
}) {
  const files = legacyServiceFiles(platform, home, env);
  if (!files || legacyServiceText(platform, home, env) === null) return;
  if (platform === "linux")
    await exec(binary("systemctl"), ["--user", "disable", "--now", LEGACY_SYSTEMD_UNIT]).catch(() => {});
  if (platform === "darwin")
    await exec("launchctl", ["bootout", `${guiDomain()}/${LEGACY_LAUNCHD_LABEL}`]).catch(() => {});
  if (platform === "win32") {
    await stopWindowsGateway(serviceSpec({ cli: "", home, platform }), exec);
    await exec("schtasks", ["/Delete", "/TN", LEGACY_WINDOWS_TASK, "/F"]).catch(() => {});
  }
  for (const file of [files.file, ...(platform === "win32" ? files.extra : [])]) rmSync(file, { force: true });
  if (platform === "linux") await exec(binary("systemctl"), ["--user", "daemon-reload"]).catch(() => {});
}

/**
 * The service to ask about and to restart: the one under the new name, or, while the move to it hasn't happened (or fell back),
 * the one under the old name, so `kinbot status`, an update and Health still find the service that is running.
 */
export function installedSpec(
  spec: ServiceSpec,
  { platform = process.platform, env = process.env }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): ServiceSpec {
  if (platform === "win32" || serviceInstalled(spec, platform) || legacyServiceText(platform, spec.home, env) === null)
    return spec;
  return { ...spec, unit: LEGACY_SYSTEMD_UNIT, label: LEGACY_LAUNCHD_LABEL };
}

/** True while the service still has its Threebot name: the move to the new one comes first, and nothing else rewrites the service until it has. */
export const renamePending = (platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv = process.env) =>
  legacyServiceText(platform, home, env) !== null;

/** The drop-in that holds the old unit's THREEBOT_HOME on the real folder: it sorts after the person's own drop-ins. */
export const HOME_PIN_FILE = "zz-kinbot-home.conf";

/**
 * Release 0.2.0 refuses to trust a data folder with a link on the way to it while bots are isolated (its whole API answers 503 and
 * every bot's session is refused). An old unit says `THREEBOT_HOME=~/.threebot`, which is that link now, and 0.2.0 comes back
 * on that unit whenever an update is rolled back before the move of the service has run, or the move fell back. So until the unit
 * is rewritten, a drop-in gives it the real folder: `Environment=THREEBOT_HOME=<~/.kinbot>`, and systemd is told to read it. Linux
 * only (isolation is). A unit that already names the real folder, or no Threebot unit, is left alone.
 */
export function pinLegacyServiceHome({
  platform = process.platform,
  home,
  env = process.env,
  reload = () =>
    void execFileSync(binary("systemctl"), ["--user", "daemon-reload"], { stdio: "ignore", timeout: 15_000 }),
}: {
  platform?: NodeJS.Platform;
  home: string;
  env?: NodeJS.ProcessEnv;
  reload?: () => void;
}): "pinned" | "already" | "none" {
  if (platform !== "linux") return "none";
  const text = legacyServiceText(platform, home, env);
  const files = legacyServiceFiles(platform, home, env);
  if (text === null || !files) return "none";
  const realHome = realpathSync(home);
  const named = [...text.matchAll(/^Environment=(.*)$/gm)]
    .flatMap((m) => parseEnvironmentLine(m[1]))
    .findLast(([key]) => key === "THREEBOT_HOME")?.[1];
  const pin = path.join(files.extra[0], HOME_PIN_FILE);
  const wanted = `[Service]\nEnvironment=${quoteUnit(`THREEBOT_HOME=${realHome}`)}\n`;
  if (readTextOrNull(pin) === wanted) return "already";
  if (named === realHome) return "already"; // the unit itself names the real folder (a unit the move wrote)
  mkdirSync(files.extra[0], { recursive: true });
  writeFileSync(pin, wanted);
  try {
    reload();
  } catch {
    /* the drop-in is read at the next daemon-reload (any restart by the person does one) */
  }
  return "pinned";
}
