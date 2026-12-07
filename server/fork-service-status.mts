// fork: what the background service is doing, not only whether its file exists (macOS). A launchd job whose plist is in
// ~/Library/LaunchAgents may still be unloaded (after a logout, a failed bootstrap, an ssh session with no screen); only
// `launchctl print gui/<uid>/<label>` says. Read by `kinbot service status` and `kinbot status`.
import { CLI_NAME } from "../shared/brand.mts";
import { guiDomain } from "./fork-launchd.mts";
import type { run } from "./release.mts";

type Exec = typeof run;

export type LaunchdState =
  | { loaded: true; state: string; pid: number | null; lastExit: string | null }
  | { loaded: false; reason: "not-loaded" | "unreachable"; detail: string };

/** The fields of `launchctl print`'s own level: one tab in. The nested blocks (arguments, environment, endpoints) are deeper. */
const field = (text: string, name: string) => new RegExp(`^\\t${name} = (.+)$`, "m").exec(text)?.[1]?.trim() ?? null;

/** Reads `launchctl print <domain>/<label>`: loaded (its state and pid), not loaded, or launchd can't be asked. */
export async function launchdStatus({
  label,
  domain = guiDomain(),
  exec,
}: {
  label: string;
  domain?: string;
  exec: Exec;
}): Promise<LaunchdState> {
  let text: string;
  try {
    text = await exec("launchctl", ["print", `${domain}/${label}`]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // 113: "Could not find service ... in domain": the job is not loaded.
    const code = (error as { code?: unknown })?.code;
    return {
      loaded: false,
      reason: code === 113 || /Could not find service/.test(detail) ? "not-loaded" : "unreachable",
      detail,
    };
  }
  const pid = Number(field(text, "pid"));
  return {
    loaded: true,
    state: field(text, "state") ?? "unknown",
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    lastExit: field(text, "last exit status"),
  };
}

/** The job's state on a Mac with the service installed; null anywhere else (systemd and Windows have their own, and are not asked). */
export async function launchdIfMac({
  platform,
  installed,
  label,
  exec,
}: {
  platform: NodeJS.Platform;
  installed: boolean;
  label: string;
  exec: Exec;
}): Promise<LaunchdState | null> {
  return platform === "darwin" && installed ? launchdStatus({ label, exec }) : null;
}

/** One short phrase for a person: "running (pid 412)", "not running (last exit status 78)", "not loaded by launchd ...". */
export function describeLaunchd(status: LaunchdState): string {
  if (!status.loaded) {
    return status.reason === "not-loaded"
      ? `not loaded by launchd; run \`${CLI_NAME} service install\` to load it`
      : `launchd did not answer (${status.detail.split("\n")[0]})`;
  }
  const exit = status.lastExit && status.lastExit !== "0" ? ` (last exit status ${status.lastExit})` : "";
  return `${status.state}${status.pid ? ` (pid ${status.pid})` : ""}${status.state === "running" ? "" : exit}`;
}

/**
 * What `kinbot up` says about the service surviving a logout. Linux can be told to linger; a Mac's LaunchAgent runs only
 * while the user is logged in (and `claude` keeps its login in that user's Keychain), so there it says how to keep it on.
 */
export function loginNote(platform: NodeJS.Platform): string | null {
  if (platform === "linux")
    return "On a server, run `loginctl enable-linger $USER` so it keeps running after you log out.";
  if (platform === "darwin") {
    return "On a Mac, Kinbot runs while you are logged in. For round-the-clock use, stay logged in and keep the Mac awake (System Settings > Battery or Energy).";
  }
  return null;
}
