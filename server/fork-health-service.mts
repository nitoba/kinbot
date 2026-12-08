// fork: what the Health page does to the service manager (issue #69): tell it a service file changed, ask what PATH it will
// give the service, and restart the gateway a moment AFTER the answer has gone out (a restart that ran first would kill the
// request that asked for it). Each step reports a failure to the caller, which puts the service file back.
import { spawn as nodeSpawn } from "node:child_process";
import { binary } from "./fork-binaries.mts";
import { shellQuote } from "./fork-launchd.mts";
import type { run } from "./release.mts";

type Exec = typeof run;

/** How long after the answer the restart happens, in seconds. */
export const RESTART_DELAY_S = 2;

/**
 * The shell a Mac restart runs, detached from the gateway: launchd's `kickstart -k` does NOT read the plist again, so a
 * changed PATH needs `bootout`, then `bootstrap` of the file. It sleeps first so the gateway's answer has gone out, and
 * retries the bootstrap while launchd is still tearing the old job down.
 */
export function macReloadScript({ domain, label, file }: { domain: string; label: string; file: string }): string {
  return [
    `sleep ${RESTART_DELAY_S}`,
    `launchctl bootout ${shellQuote(`${domain}/${label}`)}`,
    `for i in 1 2 3 4 5 6 7 8; do launchctl bootstrap ${shellQuote(domain)} ${shellQuote(file)} && exit 0; sleep 1; done`,
    "exit 1",
  ].join("; ");
}

export type SpawnDetached = (command: string, args: string[]) => void;
const defaultSpawn: SpawnDetached = (command, args) => {
  const child = nodeSpawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
};

/**
 * Schedules the gateway's restart through the service manager and returns once it is scheduled, or throws when it couldn't be
 * (so the caller can put the service file back). Linux: a transient systemd timer runs `systemctl --user restart`.
 * macOS: a detached shell boots the job out and in again.
 */
export async function scheduleRestart({
  platform,
  unit,
  label,
  file,
  domain,
  exec,
  spawn = defaultSpawn,
}: {
  platform: NodeJS.Platform;
  unit: string;
  label: string;
  file: string | null;
  domain: string;
  exec: Exec;
  spawn?: SpawnDetached;
}): Promise<void> {
  if (platform === "linux") {
    await exec(binary("systemd-run"), [
      "--user",
      `--on-active=${RESTART_DELAY_S}`,
      "--quiet",
      "--collect",
      binary("systemctl"),
      "--user",
      "restart",
      unit,
    ]);
    return;
  }
  if (platform === "darwin") {
    if (!file) throw new Error("The service's file wasn't found.");
    spawn("/bin/sh", ["-c", macReloadScript({ domain, label, file })]);
    return;
  }
  throw new Error("Restarting from here isn't supported on this system.");
}

/** What the service manager says the unit's environment is, so a PATH it didn't take is noticed before the restart. */
export async function systemdEnvironment(unit: string, exec: Exec): Promise<string> {
  return exec(binary("systemctl"), ["--user", "show", "-p", "Environment", unit]);
}
