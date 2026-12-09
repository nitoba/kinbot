// The parts of a guarded update that touch Kinbot's own files, wired to the real ones: the release folders and their
// links (release.mts), the database copy, the T3 range in the unpacked release. What the update has to ask of the
// outside (the service manager and the gateway's answer) comes from the caller, so a test can run all of this
// against a temp THREEBOT_HOME with a stub in their place.
import path from "node:path";
import { backupDatabase, restoreDatabase } from "./fork-update-backup.mts";
import { binary } from "./fork-binaries.mts";
import { guiDomain, loadLaunchAgent } from "./fork-launchd.mts";
import { launchdStatus } from "./fork-service-status.mts";
import type { Readiness } from "./fork-readiness.mts";
import type { GuardDeps, Probe } from "./fork-update-guard.mts";
import { readT3Range } from "./fork-t3-compat.mts";
import { activate, installRelease, prune, readLink, returnTo, run, runtimePaths, type FetchBytes } from "./release.mts";
import { restartService, serviceFile, startWindowsGateway, stopWindowsGateway, type ServiceSpec } from "./service.mts";

export type Outside = Pick<
  GuardDeps,
  | "managed"
  | "baseline"
  | "probe"
  | "stop"
  | "start"
  | "restart"
  | "now"
  | "sleep"
  | "pid"
  | "verifyMs"
  | "backMs"
  | "pollMs"
>;

export function guardDeps({
  home,
  from,
  dbFile,
  log,
  outside,
  fetchImpl,
  bun,
}: {
  home: string;
  from: string;
  /** The gateway's database: THREEBOT_HOME/bots/.botapp/threebot.db unless BOTS_ROOT says otherwise. */
  dbFile: string;
  log: (line: string) => void;
  outside: Outside;
  fetchImpl?: FetchBytes;
  bun?: string;
}): GuardDeps {
  const paths = runtimePaths(home);
  return {
    home,
    from,
    log,
    ...outside,
    install: (release) =>
      installRelease(release, { home, log, ...(fetchImpl ? { fetchImpl } : {}), ...(bun ? { bun } : {}) }),
    readRange: readT3Range,
    backup: () => backupDatabase({ home, dbFile, from, ...(outside.now ? { now: outside.now } : {}) }),
    restore: (backup) => void restoreDatabase({ backup, dbFile, ...(outside.now ? { now: outside.now } : {}) }),
    currentDir: () => readLink(paths.current),
    versionDir: (version) => path.join(paths.versions, version),
    activate: (dir) => activate(dir, home),
    returnTo: (dir) => returnTo(dir, home),
    prune: () => prune(home),
  };
}

/** What `launchctl bootout` says of a job that isn't loaded. */
const NOT_LOADED = /\b3: No such process|Could not find service/;

/** The service stopped, started and restarted the way each platform does it; `stop` and `start` exist because a database is only replaced while nothing runs. */
export function serviceControl(
  spec: ServiceSpec,
  { platform = process.platform, exec = run }: { platform?: NodeJS.Platform; exec?: typeof run } = {},
) {
  return {
    restart: () => restartService(spec, { platform, exec }),
    async stop() {
      if (platform === "linux") await exec(binary("systemctl"), ["--user", "stop", spec.unit]);
      else if (platform === "darwin")
        await exec("launchctl", ["bootout", `${guiDomain()}/${spec.label}`]).catch(async (error: unknown) => {
          // fork (#85): a job that isn't loaded (an update whose restart failed, which is when people roll back) is already stopped.
          if (NOT_LOADED.test(error instanceof Error ? error.message : String(error))) return;
          const state = await launchdStatus({ label: spec.label, exec });
          if (state.loaded || state.reason !== "not-loaded") throw error;
        });
      else await stopWindowsGateway(spec, exec);
    },
    async start() {
      if (platform === "linux") await exec(binary("systemctl"), ["--user", "start", spec.unit]);
      else if (platform === "darwin")
        await loadLaunchAgent({ label: spec.label, file: serviceFile(spec, "darwin")!, exec });
      else await startWindowsGateway(spec);
    },
  };
}

/** The deep check asks T3 for its config (10 s to connect, 10 s to answer) and for the Bots' threads (12 s): 32 s at worst. */
export const READY_TIMEOUT_MS = 40_000;

/**
 * One look at the gateway on `port`: the deep check (/api/health/ready) when it has one, else the plain /api/health of a version
 * too old for it (a 404), which can only say it is up (`ready: null`). A deep check that answers any other way, or not in time, is a
 * gateway that isn't ready (`ready: false`): never the plain check's say-so. Null when nothing answers.
 */
export function gatewayProbe(
  port: number,
  {
    fetchImpl = fetch,
    timeoutMs = READY_TIMEOUT_MS,
    plainTimeoutMs = 15_000,
  }: { fetchImpl?: typeof fetch; timeoutMs?: number; plainTimeoutMs?: number } = {},
): () => Promise<Probe | null> {
  const get = async (route: string, ms: number) => {
    try {
      return await fetchImpl(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(ms) });
    } catch {
      return null;
    }
  };
  return async () => {
    const deep = await get("/api/health/ready", timeoutMs);
    let failure: string | null = null;
    if (deep?.ok) {
      const r = (await deep.json().catch(() => null)) as Readiness | null;
      if (r && typeof r.version === "string")
        return {
          version: r.version,
          ready: r.ok === true,
          problems: Array.isArray(r.problems) ? r.problems : [],
          t3: r.t3 ?? null,
        };
      failure = "answered with something it can't read";
    } else if (deep?.status !== 404)
      failure = deep ? `answered HTTP ${deep.status}` : `didn't answer within ${Math.round(timeoutMs / 1000)} seconds`;
    const plain = await get("/api/health", plainTimeoutMs);
    if (!plain?.ok) return null;
    const h = (await plain.json().catch(() => null)) as { ok?: boolean; version?: string } | null;
    if (!h?.ok || typeof h.version !== "string") return null;
    return failure
      ? { version: h.version, ready: false, problems: [`the readiness check ${failure}`], t3: null }
      : { version: h.version, ready: null, problems: [], t3: null };
  };
}
