// The parts of a guarded update that touch Kinbot's own files, wired to the real ones: the release folders and their
// links (release.mts), the database copy, the T3 range in the unpacked release. What the update has to ask of the
// outside (the service manager and the gateway's answer) comes from the caller, so a test can run all of this
// against a temp THREEBOT_HOME with a stub in their place.
import path from "node:path";
import { backupDatabase, restoreDatabase } from "./fork-update-backup.mts";
import { binary } from "./fork-binaries.mts";
import { guiDomain, loadLaunchAgent } from "./fork-launchd.mts";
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

/** The service stopped, started and restarted the way each platform does it; `stop` and `start` exist because a database is only replaced while nothing runs. */
export function serviceControl(
  spec: ServiceSpec,
  { platform = process.platform, exec = run }: { platform?: NodeJS.Platform; exec?: typeof run } = {},
) {
  return {
    restart: () => restartService(spec, { platform, exec }),
    async stop() {
      if (platform === "linux") await exec(binary("systemctl"), ["--user", "stop", spec.unit]);
      else if (platform === "darwin") await exec("launchctl", ["bootout", `${guiDomain()}/${spec.label}`]);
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

/**
 * One look at the gateway on `port`: the deep check (/api/health/ready) when it has one, else the plain /api/health
 * of a version too old for it, which can only say it is up (`ready: null`). Null when nothing answers.
 */
export function gatewayProbe(
  port: number,
  { fetchImpl = fetch, timeoutMs = 15_000 }: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): () => Promise<Probe | null> {
  const get = async (route: string) => {
    try {
      return await fetchImpl(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      return null;
    }
  };
  return async () => {
    const deep = await get("/api/health/ready");
    if (deep?.ok) {
      const r = (await deep.json().catch(() => null)) as Readiness | null;
      if (r && typeof r.version === "string")
        return {
          version: r.version,
          ready: r.ok === true,
          problems: Array.isArray(r.problems) ? r.problems : [],
          t3: r.t3 ?? null,
        };
    }
    const plain = await get("/api/health");
    if (!plain?.ok) return null;
    const h = (await plain.json().catch(() => null)) as { ok?: boolean; version?: string } | null;
    return h?.ok && typeof h.version === "string" ? { version: h.version, ready: null, problems: [], t3: null } : null;
  };
}
