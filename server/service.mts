// The gateway as a background service, like T3 Code's: a launchd agent on macOS and a systemd user
// unit on Linux. It runs `kinbot serve` from the `current` runtime link (or a source checkout),
// so an update only swaps the link and restarts the service.
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { run } from "./release.mts";
import { binary } from "./binaries.mts"; // Never a systemctl a bot planted on PATH
import { PRODUCT_NAME } from "../shared/brand.mts";
import {
  DEFAULT_RUNTIME,
  isVanishingDir,
  isVersionedDir,
  type RuntimeName,
  runtimeArgs,
  stableRuntime,
} from "./runtime.mts";
import { loadLaunchAgent } from "./launchd.mts";

export const LAUNCHD_LABEL = "tools.kinbot.gateway";
export const SYSTEMD_UNIT = "kinbot.service";

const xml = (value: string) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Everything a service needs to know: what to run, with which environment, and where logs go. */
export function serviceSpec({
  runtime = DEFAULT_RUNTIME,
  bin = stableRuntime(runtime),
  cli,
  home,
  pathEnv = process.env.PATH ?? "",
  label = LAUNCHD_LABEL,
  unit = SYSTEMD_UNIT,
  platform = process.platform,
  extraEnv = [],
}: {
  runtime?: RuntimeName;
  bin?: string;
  cli: string;
  home: string;
  pathEnv?: string;
  label?: string;
  unit?: string;
  platform?: NodeJS.Platform;
  /** The person's own `Environment=` assignments, taken from the unit that is installed. */ extraEnv?: [
    string,
    string,
  ][];
}) {
  // `runtime` (Bun unless asked) and `bin`, the runtime's path, replace `node`; `platform`, so macOS gets Homebrew's folder
  // A service starts with a bare PATH; keep the user's, so `t3`, `tailscale` and `cloudflared` are found.
  // On a Mac, Homebrew (Apple Silicon) keeps its programs in /opt/homebrew/bin, which a launchd job's bare PATH lacks.
  const baseDirs =
    platform === "win32"
      ? []
      : platform === "darwin"
        ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
        : ["/usr/local/bin", "/usr/bin", "/bin"];
  const dirs = [
    ...new Set([
      path.dirname(bin),
      ...pathEnv.split(path.delimiter).filter((dir) => dir && !isVanishingDir(dir) && !isVersionedDir(dir)),
      ...baseDirs,
    ]),
  ];
  return {
    runtime,
    bin,
    args: runtimeArgs(runtime),
    cli,
    home,
    label,
    unit,
    env: { PATH: dirs.join(path.delimiter), KINBOT_HOME: home, KINBOT_SERVICE: "1" },
    extraEnv,
    log: path.join(home, "logs", "gateway.log"),
  };
}

export type ServiceSpec = ReturnType<typeof serviceSpec>;
type ServiceOptions = {
  platform?: NodeJS.Platform;
  exec?: typeof run;
  /** The user's home, when it isn't `os.homedir()` (a test's temp HOME). */ osHome?: string;
};

export function launchdPlist(spec: ServiceSpec): string {
  const env = [...Object.entries(spec.env), ...spec.extraEnv]
    .map(([k, v]) => `      <key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${xml(spec.label)}</string>
    <key>ProgramArguments</key>
    <array>
${[spec.bin, ...spec.args, spec.cli, "serve"].map((arg) => `      <string>${xml(arg)}</string>`).join("\n")}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${env}
    </dict>
    <key>WorkingDirectory</key><string>${xml(spec.home)}</string>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>5</integer>
    <key>ProcessType</key><string>Interactive</string>
    <key>StandardOutPath</key><string>${xml(spec.log)}</string>
    <key>StandardErrorPath</key><string>${xml(spec.log)}</string>
  </dict>
</plist>
`;
}

// A value with white space, a quote, a backslash or a control character is wrapped in quotes with C escapes, so it reads back as it was.
const quoteUnit = (value: string) =>
  /[\s"\\]/.test(value)
    ? `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r")}"`
    : value;
export function systemdUnit(spec: ServiceSpec): string {
  return `[Unit]
Description=${PRODUCT_NAME}
After=network-online.target

[Service]
ExecStart=${[spec.bin, ...spec.args, spec.cli, "serve"].map(quoteUnit).join(" ")}
WorkingDirectory=${quoteUnit(spec.home)}
${[...Object.entries(spec.env), ...spec.extraEnv].map(([k, v]) => `Environment=${quoteUnit(`${k}=${v}`)}`).join("\n")}
Restart=always
RestartSec=5
StandardOutput=append:${spec.log}
StandardError=append:${spec.log}

[Install]
WantedBy=default.target
`;
}

export function serviceFile(
  spec: ServiceSpec,
  platform: NodeJS.Platform = process.platform,
  osHome: string = homedir(),
): string | null {
  if (platform === "darwin") return path.join(osHome, "Library", "LaunchAgents", `${spec.label}.plist`);
  if (platform === "linux")
    return path.join(process.env.XDG_CONFIG_HOME || path.join(osHome, ".config"), "systemd", "user", spec.unit);
  if (platform === "win32") return path.join(spec.home, ".service-installed");
  return null;
}

export const serviceSupported = (platform = process.platform) =>
  platform === "darwin" || platform === "linux" || platform === "win32";
const domain = () => `gui/${userInfo().uid}`;

/** The task name older Windows installs used; `up` removes it so the two never fight over the port. */
export const WINDOWS_TASK_NAME = "KinbotGateway";

/**
 * Windows starts the gateway from the per-user Startup folder, not Task Scheduler: creating a task
 * needs an elevated token on locked-down machines, and a portable app must never ask for that.
 */
export function windowsRunnerPath(spec: ServiceSpec): string {
  return path.join(spec.home, "kinbot-serve.cmd");
}

export function windowsRunnerScript(spec: ServiceSpec): string {
  const env = [...Object.entries(spec.env), ...spec.extraEnv].map(([k, v]) => `set "${k}=${v}"`);
  return [
    "@echo off",
    "setlocal",
    ...env,
    `"${spec.bin}"${spec.args.map((arg) => ` "${arg}"`).join("")} "${spec.cli}" serve >> "${spec.log}" 2>&1`,
    "endlocal",
    "",
  ].join("\r\n");
}

export const windowsPidPath = (spec: ServiceSpec) => path.join(spec.home, "gateway.pid");
const comspecPath = () =>
  process.env.ComSpec || path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");

/** `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`, where Windows runs a shortcut at logon. */
export function windowsStartupDir(env: NodeJS.ProcessEnv = process.env): string {
  const appData = env.APPDATA || path.join(homedir(), "AppData", "Roaming");
  return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
}

export const windowsStartupShortcut = (spec: ServiceSpec) => path.join(windowsStartupDir(), "Kinbot Gateway.lnk");

/** A .lnk pointing at a command, written through WScript.Shell (no extra dependency, no elevation). */
export async function createWindowsShortcut(
  {
    lnk,
    target,
    args = "",
    workdir,
    icon,
    description,
  }: { lnk: string; target: string; args?: string; workdir?: string; icon?: string; description?: string },
  exec: typeof run = run,
): Promise<string> {
  const q = (value: string) => `'${String(value).replace(/'/g, "''")}'`;
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)})`,
    `$s.TargetPath = ${q(target)}`,
    `$s.Arguments = ${q(args)}`,
    ...(workdir ? [`$s.WorkingDirectory = ${q(workdir)}`] : []),
    ...(icon ? [`$s.IconLocation = ${q(icon)}`] : []),
    ...(description ? [`$s.Description = ${q(description)}`] : []),
    "$s.WindowStyle = 7",
    "$s.Save()",
  ];
  await fs.mkdir(path.dirname(lnk), { recursive: true });
  const script = path.join(path.dirname(lnk), `.kinbot-shortcut-${process.pid}.ps1`);
  await fs.writeFile(script, lines.join("\r\n") + "\r\n");
  try {
    await exec("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script]);
  } finally {
    await fs.rm(script, { force: true });
  }
  return lnk;
}

/** Start the runner detached, with no console window, so `up` can return and the app keeps running. */
export async function startWindowsGateway(spec: ServiceSpec): Promise<void> {
  const runner = windowsRunnerPath(spec);
  if (!existsSync(runner)) throw new Error(`${PRODUCT_NAME}'s runner script is missing: ${runner}`);
  const { spawn } = await import("node:child_process");
  const child = spawn(comspecPath(), ["/d", "/s", "/c", `""${runner}""`], {
    cwd: spec.home,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    windowsVerbatimArguments: true,
    env: { ...process.env, ...spec.env },
  });
  child.unref();
}

export async function stopWindowsGateway(spec: ServiceSpec, exec: typeof run = run): Promise<void> {
  let pid = NaN;
  try {
    pid = Number((await fs.readFile(windowsPidPath(spec), "utf8")).trim());
  } catch {
    /* never started */
  }
  if (Number.isFinite(pid) && pid > 0) await exec("taskkill", ["/PID", String(pid), "/F"]).catch(() => {});
  await fs.rm(windowsPidPath(spec), { force: true });
}

export async function installService(
  spec: ServiceSpec,
  { platform = process.platform, exec = run, osHome }: ServiceOptions = {},
): Promise<string> {
  if (!serviceSupported(platform)) throw new Error("Background services are supported on macOS and Linux.");
  const file = serviceFile(spec, platform, osHome)!;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.mkdir(path.dirname(spec.log), { recursive: true });
  if (platform === "darwin") {
    await fs.writeFile(file, launchdPlist(spec));
    await loadLaunchAgent({ domain: domain(), label: spec.label, file, exec }); // Bootout, wait until it's gone, bootstrap with retries
  } else if (platform === "linux") {
    await fs.writeFile(file, systemdUnit(spec));
    await exec(binary("systemctl"), ["--user", "daemon-reload"]);
    await exec(binary("systemctl"), ["--user", "enable", "--now", spec.unit]);
  } else if (platform === "win32") {
    await fs.writeFile(windowsRunnerPath(spec), windowsRunnerScript(spec));
    await exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"]).catch(() => {});
    await createWindowsShortcut(
      {
        lnk: windowsStartupShortcut(spec),
        target: comspecPath(),
        args: `/d /s /c ""${windowsRunnerPath(spec)}""`,
        workdir: spec.home,
        description: `${PRODUCT_NAME} gateway`,
      },
      exec,
    );
    await fs.writeFile(file, "");
    await stopWindowsGateway(spec, exec);
    await new Promise((r) => setTimeout(r, 500)); // Let the killed gateway free its port first, as restartService does
    await startWindowsGateway(spec);
  }
  return file;
}

export async function uninstallService(
  spec: ServiceSpec,
  { platform = process.platform, exec = run }: ServiceOptions = {},
): Promise<void> {
  const file = serviceFile(spec, platform);
  if (platform === "darwin") await exec("launchctl", ["bootout", `${domain()}/${spec.label}`]).catch(() => {});
  if (platform === "linux") await exec(binary("systemctl"), ["--user", "disable", "--now", spec.unit]).catch(() => {});
  if (platform === "win32") {
    await stopWindowsGateway(spec, exec);
    await exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"]).catch(() => {});
    await fs.rm(windowsStartupShortcut(spec), { force: true });
    await fs.rm(windowsRunnerPath(spec), { force: true });
  }
  if (file) await fs.rm(file, { force: true });
  if (platform === "linux") await exec(binary("systemctl"), ["--user", "daemon-reload"]).catch(() => {});
}

export async function restartService(
  spec: ServiceSpec,
  { platform = process.platform, exec = run, osHome }: ServiceOptions = {},
): Promise<string> {
  if (platform === "darwin") {
    const target = `${domain()}/${spec.label}`;
    // After `service stop` the job is unloaded, and kickstart can't find it: load it again first, as `start` does.
    const loaded = await exec("launchctl", ["print", target]).then(
      () => true,
      () => false,
    );
    if (!loaded)
      await loadLaunchAgent({ domain: domain(), label: spec.label, file: serviceFile(spec, platform, osHome)!, exec });
    return exec("launchctl", ["kickstart", "-k", target]);
  }
  if (platform === "linux") return exec(binary("systemctl"), ["--user", "restart", spec.unit]);
  if (platform === "win32") {
    await stopWindowsGateway(spec, exec);
    await new Promise((r) => setTimeout(r, 500));
    await startWindowsGateway(spec);
    return "Restarted";
  }
  throw new Error("Background services are not supported on this platform.");
}

/** Starts the installed service. On macOS the job is loaded again, since `stopService` unloads it (launchd's KeepAlive restarts a killed job). */
export async function startService(
  spec: ServiceSpec,
  { platform = process.platform, exec = run, osHome }: ServiceOptions = {},
): Promise<void> {
  if (platform === "darwin")
    return loadLaunchAgent({ domain: domain(), label: spec.label, file: serviceFile(spec, platform, osHome)!, exec });
  if (platform === "linux") {
    await exec(binary("systemctl"), ["--user", "start", spec.unit]);
    return;
  }
  if (platform === "win32") return startWindowsGateway(spec);
  throw new Error("Background services are not supported on this platform.");
}

/** Stops the service until `startService`, `restartService` or the next login; it stays installed. */
export async function stopService(
  spec: ServiceSpec,
  { platform = process.platform, exec = run }: ServiceOptions = {},
): Promise<void> {
  if (platform === "darwin") {
    await exec("launchctl", ["bootout", `${domain()}/${spec.label}`]).catch(() => {});
    return;
  } // not loaded is stopped already
  if (platform === "linux") {
    await exec(binary("systemctl"), ["--user", "stop", spec.unit]);
    return;
  }
  if (platform === "win32") return stopWindowsGateway(spec, exec);
  throw new Error("Background services are not supported on this platform.");
}

/** Whether the installed service's gateway process is running now: a unit that is starting or restart-looping is not. */
export async function serviceRunning(
  spec: ServiceSpec,
  { platform = process.platform, exec = run }: ServiceOptions = {},
): Promise<boolean> {
  try {
    if (platform === "darwin")
      return /^\s*state = running$/m.test(await exec("launchctl", ["print", `${domain()}/${spec.label}`]));
    if (platform === "linux")
      return (await exec(binary("systemctl"), ["--user", "is-active", spec.unit])).trim() === "active";
    if (platform === "win32") {
      const pid = Number((await fs.readFile(windowsPidPath(spec), "utf8")).trim());
      if (!Number.isInteger(pid) || pid <= 0) return false;
      process.kill(pid, 0);
      return true;
    }
  } catch {
    /* not loaded, not active, no pid, or the process is gone */
  }
  return false;
}

export function serviceInstalled(spec: ServiceSpec, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return existsSync(windowsStartupShortcut(spec));
  const file = serviceFile(spec, platform);
  return Boolean(file && existsSync(file));
}
