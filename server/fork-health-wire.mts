// fork: the gateway's Health page, wired from what the gateway already has (issues #69 and #70). gateway.mts only calls
// this and mounts the routes it returns; every check and action lives in the fork-health*.mts and fork-data-watch.mts files.
import { homedir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { limitsFrom, type HealthCheck } from "../shared/fork-health.mts";
import { binary } from "./fork-binaries.mts";
import { createDataWatch } from "./fork-data-watch.mts";
import {
  createHealth,
  providerChecks,
  pushChecks,
  remoteChecks,
  serviceChecks,
  t3Checks,
  unanswered,
  type AccessReport,
  type ServiceReport,
  type Source,
  type SourceDeps,
} from "./fork-health.mts";
import { createHealthRoutes } from "./fork-health-routes.mts";
import { LAUNCHD_LABEL, restartService, serviceFile, serviceInstalled, serviceSpec } from "./service.mts";
import { describeLaunchd, launchdIfMac } from "./fork-service-status.mts";
import { readT3Range } from "./fork-t3-compat.mts";
import { run } from "./release.mts";
import type { Provider } from "./fork-providers.mts";

const fixed = (id: string, group: HealthCheck["group"], title: string, make: () => Promise<HealthCheck[]>): Source => ({
  owns: (candidate) => candidate === id,
  title,
  run: make,
  fallback: (error) => [unanswered({ id, group, title }, error)],
});

const DATA_IDS = new Set(["data-t3", "data-kinbot", "data-wal", "memory", "disk"]);

export function createGatewayHealth({
  dataRoot,
  appDir,
  releaseDir,
  version,
  db,
  t3Dir,
  t3Config,
  providers,
  push,
  access,
  send,
  readBody,
  requireJson,
  checkOrigin,
  isRemote,
  env = process.env,
  platform = process.platform,
}: {
  dataRoot: string;
  appDir: string;
  releaseDir: string;
  version: string;
  db: { raw: DatabaseSync };
  t3Dir: string;
  t3Config: SourceDeps["t3Config"];
  providers: () => Promise<Provider[]>;
  push: SourceDeps["push"];
  access: () => Promise<AccessReport>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  isRemote: (req: IncomingMessage) => boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}) {
  // Only its label, unit and home are read: the file's place and the service manager's name for it.
  const spec = serviceSpec({ cli: "", home: dataRoot, bin: process.execPath, platform });
  const managed = () => env.THREEBOT_SERVICE === "1";
  const installed = () => serviceInstalled(spec, platform);
  const canRestart = () => managed() && installed() && platform !== "win32";

  const data = createDataWatch({
    t3Dir,
    kinbotDb: path.join(appDir, "threebot.db"),
    kinbot: db,
    home: dataRoot,
    logFile: path.join(appDir, "health-log.json"),
    limits: limitsFrom(env.KINBOT_HEALTH_LIMITS),
    canRestart,
  });

  const service = async (): Promise<ServiceReport> => {
    const isInstalled = installed();
    let linger: boolean | null = null;
    if (platform === "linux" && managed()) {
      try {
        const answer = await run(binary("loginctl"), ["show-user", env.USER ?? "", "-p", "Linger", "--value"], {
          timeout: 2000,
        });
        linger = answer.trim() === "yes" ? true : answer.trim() === "no" ? false : null;
      } catch {
        linger = null;
      }
    }
    const launchd = await launchdIfMac({ platform, installed: isInstalled, label: LAUNCHD_LABEL, exec: run });
    return {
      managed: managed(),
      installed: isInstalled,
      linger,
      detail: launchd ? `launchd: ${describeLaunchd(launchd)}` : "",
    };
  };

  const deps: SourceDeps = {
    home: homedir(),
    platform,
    servicePath: () => env.PATH ?? "",
    env,
    service,
    t3Config,
    t3Range: readT3Range(releaseDir),
    version,
    providers,
    push,
    access,
  };

  const sources: Source[] = [
    fixed("service", "kinbot", "The background service", () => serviceChecks(deps)),
    fixed("t3", "kinbot", "T3 Code", () => t3Checks(deps)),
    {
      owns: (id) => id === "providers" || id.startsWith("provider:"),
      title: "AI providers",
      run: () => providerChecks(deps),
      fallback: (error) => [unanswered({ id: "providers", group: "providers", title: "AI providers" }, error)],
    },
    fixed("push", "reach", "Notifications", () => pushChecks(deps)),
    fixed("remote", "reach", "Away from this computer", () => remoteChecks(deps)),
    {
      owns: (id) => DATA_IDS.has(id),
      title: "Space and memory",
      run: () => data.checks(),
      fallback: (error) => [unanswered({ id: "data-t3", group: "data", title: "Space and memory" }, error)],
    },
  ];

  const health = createHealth({ sources, checkpoints: () => data.checkpoints() });
  const routes = createHealthRoutes({
    health,
    data,
    service: {
      home: dataRoot,
      platform,
      env,
      file: () => serviceFile(spec, platform),
      installed,
      reload: async () => {
        if (platform === "linux") await run(binary("systemctl"), ["--user", "daemon-reload"]);
      },
      restart: async () => {
        await restartService(spec, { platform });
      },
      managed: canRestart,
    },
    send,
    readBody,
    requireJson,
    checkOrigin,
    isRemote,
  });
  return { health, data, routes };
}
