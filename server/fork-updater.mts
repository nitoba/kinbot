// The command that starts the updater (docs/design/BUN.md, slice 5). The gateway runs `kinbot update --yes <version>` on
// the runtime it runs on, so an update never changes it: `process.execPath` is the running binary (the `bun` of a
// Bun gateway), and it gets the flags that runtime's service has (`--no-env-file` on Bun). The service file is not
// touched by an update, so the next start is on the same runtime too.
import { currentRuntime, runtimeArgs, type RuntimeName } from "./fork-runtime.mts";
import { binary } from "./fork-binaries.mts";

export type UpdaterCommandOptions = {
  /** The CLI to run: the one of the version that is running. */
  cli: string;
  preview?: boolean;
  /** Finish an update whose updater died (`kinbot update --resume`) instead of starting one: no version, the run file says which. */
  resume?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The running binary. Default: process.execPath. */
  execPath?: string;
  /** The runtime `execPath` is. Default: whichever this process runs on. */
  runtime?: RuntimeName;
};

const UPDATER_ENV = ["PATH", "HOME", "THREEBOT_HOME", "THREEBOT_RELEASES_URL", "THREEBOT_RELEASE_BASE_URL"];

/**
 * Wraps a command so it outlives the service that starts it. On Linux systemd-run starts it outside the service's cgroup, with
 * only the variables in `keys` (systemd-run starts with a clean environment); elsewhere it runs as it is.
 */
export function detachedCommand(
  args: string[],
  {
    env = process.env,
    platform = process.platform,
    keys = UPDATER_ENV,
  }: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; keys?: string[] } = {},
): string[] {
  const keep = keys.filter((key) => env[key]).map((key) => `--setenv=${key}=${env[key]}`);
  return platform === "linux"
    ? [
        binary("systemd-run") /* fork: never one a bot planted on PATH */,
        "--user",
        "--collect",
        "--quiet",
        ...keep,
        ...args,
      ]
    : args;
}

/** What to spawn, command first. On Linux systemd-run starts it outside the service's cgroup, with the variables the updater needs. */
export function updaterCommand(
  version: string,
  {
    cli,
    preview = false,
    resume = false,
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    runtime = currentRuntime(),
  }: UpdaterCommandOptions,
): string[] {
  const args = resume
    ? [execPath, ...runtimeArgs(runtime), cli, "update", "--yes", "--resume"]
    : [execPath, ...runtimeArgs(runtime), cli, "update", "--yes", ...(preview ? ["--preview"] : []), version];
  return detachedCommand(args, { env, platform });
}
