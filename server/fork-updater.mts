// The command that starts the updater (docs/design/BUN.md, slice 5). The gateway runs `kinbot update --yes <version>` on
// the runtime it runs on, so an update never changes it: `process.execPath` is the running binary (the `bun` of a
// Bun gateway), and it gets the flags that runtime's service has (`--no-env-file` on Bun). The service file is not
// touched by an update, so the next start is on the same runtime too.
import { currentRuntime, runtimeArgs, type RuntimeName } from "./fork-runtime.mts";

export type UpdaterCommandOptions = {
  /** The CLI to run: the one of the version that is running. */
  cli: string;
  preview?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The running binary. Default: process.execPath. */
  execPath?: string;
  /** The runtime `execPath` is. Default: whichever this process runs on. */
  runtime?: RuntimeName;
};

/** What to spawn, command first. On Linux systemd-run starts it outside the service's cgroup, with the variables the updater needs. */
export function updaterCommand(
  version: string,
  {
    cli,
    preview = false,
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    runtime = currentRuntime(),
  }: UpdaterCommandOptions,
): string[] {
  const args = [execPath, ...runtimeArgs(runtime), cli, "update", "--yes", ...(preview ? ["--preview"] : []), version];
  const keep = ["PATH", "HOME", "THREEBOT_HOME", "THREEBOT_RELEASES_URL", "THREEBOT_RELEASE_BASE_URL"]
    .filter((key) => env[key])
    .map((key) => `--setenv=${key}=${env[key]}`);
  return platform === "linux" ? ["systemd-run", "--user", "--collect", "--quiet", ...keep, ...args] : args;
}
