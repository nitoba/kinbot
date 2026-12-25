// The gateway's Health page, wired from what the gateway already has (issues #69 and #70). gateway.mts only calls
// this and mounts the routes it returns; every check and action lives in the health*.mts and data-watch.mts files.
import { homedir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { limitsFrom, type HealthCheck } from "../shared/health.mts";
import { binary } from "./binaries.mts";
import { createDataWatch } from "./data-watch.mts";
import {
  addressChecks,
  localhostChecks,
  backupChecks,
  createHealth,
  foldersChecks,
  providerChecks,
  pushChecks,
  remoteChecks,
  serviceChecks,
  t3Checks,
  unanswered,
  type AccessReport,
  type BackupReport,
  type FoldersReport,
  type ServiceReport,
  type Source,
  type SourceDeps,
} from "./health.mts";
import { createHealthRoutes } from "./health-routes.mts";
import { ASIDE_CHECK } from "./health-aside.mts";
import { guiDomain } from "./launchd.mts";
import { MEMORY_SEARCH_CHECK, memorySearchCheck } from "./memory-health.mts"; // issue #112
import type { MemorySearchStatus } from "../shared/memory.mts";
import { scheduleRestart, systemdEnvironment, type SpawnDetached } from "./health-service.mts";
import { LAUNCHD_LABEL, serviceFile, serviceInstalled, serviceSpec } from "./service.mts";
import { describeLaunchd, launchdIfMac } from "./service-status.mts";
import { readT3Range } from "./t3-compat.mts";
import { run } from "./release.mts";
import type { Provider } from "./providers.mts";
import { LEFT_CHECK } from "./left-cleanup.mts";
import { isRepoCheck, REPO_RUNS_CHECK, type createRepoNotices } from "./repo-notices.mts";
import { tr } from "./owner-language.mts";

const fixed = (
  id: string,
  group: HealthCheck["group"],
  title: () => string,
  make: () => Promise<HealthCheck[]>,
): Source => ({
  owns: (candidate) => candidate === id,
  get title() {
    return title();
  },
  run: make,
  fallback: (error) => [unanswered({ id, group, title: title() }, error)],
});

/**
 * Where T3's data is, for measuring it: `T3_STATE_DIR` when it is set, else T3's usual folder but only while T3 is on this
 * computer. With T3 on another machine an old local `~/.t3/userdata` (from an earlier install) isn't T3's data, so null.
 */
export function t3DirFor({
  stateDir,
  t3Url,
  userHome,
}: {
  stateDir?: string;
  t3Url: string;
  userHome: string;
}): string | null {
  if (stateDir) return stateDir;
  let host = "";
  try {
    host = new URL(t3Url).hostname;
  } catch {
    return null;
  }
  return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(host) ? path.join(userHome, ".t3", "userdata") : null;
}

const DATA_IDS = new Set(["data-t3", "data-kinbot", "data-wal", "memory", "disk"]);

export function createGatewayHealth({
  dataRoot,
  appDir,
  releaseDir,
  version,
  userHome = homedir(),
  t3Dir,
  t3Config,
  providers,
  push,
  access,
  memorySearch,
  address,
  localhost,
  backup,
  folders,
  routineSleep,
  leftChats,
  repos,
  send,
  readBody,
  requireJson,
  checkOrigin,
  isRemote,
  env = process.env,
  platform = process.platform,
  exec = run,
  spawn,
  unitFile,
  installed: installedOverride,
}: {
  dataRoot: string;
  appDir: string;
  releaseDir: string;
  version: string;
  /** The person's own home (`homedir()`), where their tools are: not `dataRoot`, the gateway's `KINBOT_HOME`. */
  userHome?: string;
  /** T3's `userdata` folder, or null when T3 runs on another computer: nothing of it is measured then. */
  t3Dir: string | null;
  t3Config: SourceDeps["t3Config"];
  providers: () => Promise<Provider[]>;
  push: SourceDeps["push"];
  access: () => Promise<AccessReport>;
  /** Memory search's state (issue #112): whether it runs, which ai-memory, how big the store is. */
  memorySearch?: () => Promise<MemorySearchStatus>;
  /** The name https://kinbot.localhost (issue #88). */
  address?: SourceDeps["address"];
  localhost?: SourceDeps["localhost"];
  /** (#170) The folders a backup needs, and when one stops being enough. Null: no row. */
  backup?: () => BackupReport | null;
  /** (#162, #175) The keys' folder that started again, and copies of hidden folders. Null: no rows. */
  folders?: () => Promise<FoldersReport | null>;
  /** (#299) This computer usually sleeps when routines are due, or couldn't be kept awake: a notice, else no row. */
  routineSleep?: () => Promise<HealthCheck[]>;
  /** What deleted rooms left working and Kinbot couldn't end: a row, else none (left-cleanup.mts). */
  /** (#279) What the repositories in the bots' folders would run (repo-notices.mts). */
  repos?: ReturnType<typeof createRepoNotices>;
  leftChats?: {
    checks: () => HealthCheck[];
    clear: (shown: unknown) => Promise<"deleted" | "kept" | "failed" | "changed">;
  };
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  isRemote: (req: IncomingMessage) => boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Seams for a test: how commands run, how a detached shell starts, which service file and whether it is installed. */
  exec?: typeof run;
  spawn?: SpawnDetached;
  unitFile?: string | null;
  installed?: () => boolean;
}) {
  // Only its label, unit and home are read: the file's place and the service manager's name for it.
  const spec = serviceSpec({ cli: "", home: dataRoot, bin: process.execPath, platform });
  const managed = () => env.KINBOT_SERVICE === "1";
  const installed = installedOverride ?? (() => serviceInstalled(spec, platform));
  const fileOfService = () => (unitFile === undefined ? serviceFile(spec, platform) : unitFile);
  const canRestart = () => managed() && installed() && platform !== "win32";

  const data = createDataWatch({
    t3Dir,
    kinbotDb: path.join(appDir, "kinbot.db"),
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
        const answer = await exec(binary("loginctl"), ["show-user", env.USER ?? "", "-p", "Linger", "--value"], {
          timeout: 2000,
        });
        linger = answer.trim() === "yes" ? true : answer.trim() === "no" ? false : null;
      } catch {
        linger = null;
      }
    }
    const launchd = await launchdIfMac({ platform, installed: isInstalled, label: LAUNCHD_LABEL, exec });
    return {
      managed: managed(),
      installed: isInstalled,
      linger,
      detail: launchd ? `launchd: ${describeLaunchd(launchd)}` : "",
    };
  };

  const deps: SourceDeps = {
    home: userHome,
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
    address,
    localhost,
  };

  const sources: Source[] = [
    fixed(
      "service",
      "kinbot",
      () => tr("hl.srcService"),
      () => serviceChecks(deps),
    ),
    fixed(
      "t3",
      "kinbot",
      () => tr("words.engine"),
      () => t3Checks(deps),
    ),
    {
      owns: (id) => id === "providers" || id.startsWith("provider:"),
      get title() {
        return tr("healthPage.providers");
      },
      run: () => providerChecks(deps),
      fallback: (error) => [
        unanswered({ id: "providers", group: "providers", title: tr("healthPage.providers") }, error),
      ],
    },
    fixed(
      "address",
      "reach",
      () => tr("hl.srcAddress"),
      () => addressChecks(deps),
    ),
    fixed(
      "localhost",
      "reach",
      () => "localhost",
      () => localhostChecks(deps),
    ),
    fixed(
      "push",
      "reach",
      () => tr("words.notifications"),
      () => pushChecks(deps),
    ),
    fixed(
      "remote",
      "reach",
      () => tr("hl.srcAway"),
      () => remoteChecks(deps),
    ),
    ...(memorySearch
      ? [
          fixed(
            MEMORY_SEARCH_CHECK,
            "data",
            () => tr("healthPage.memorySearch"),
            async () => [memorySearchCheck(await memorySearch())],
          ),
        ]
      : []),
    ...(backup
      ? [
          fixed(
            "backup",
            "data",
            () => tr("health.backup.title"),
            async () => backupChecks(backup()),
          ),
        ]
      : []),
    ...(folders
      ? [
          {
            owns: (id: string) =>
              id.startsWith(ASIDE_CHECK) ||
              ["keys-lost", "hidden-copies", "files-above", "files-above-yours", "home-bots"].includes(id),
            get title() {
              return tr("hl.srcFolders");
            },
            run: async () => foldersChecks(await folders()),
            fallback: () => [],
          } satisfies Source,
        ]
      : []),
    ...(routineSleep
      ? [
          {
            owns: (id: string) => id === "routine-sleep",
            get title() {
              return tr("gate.health.source");
            },
            run: routineSleep,
            fallback: () => [],
          } satisfies Source,
        ]
      : []),
    ...(leftChats
      ? [
          {
            owns: (id: string) => id === LEFT_CHECK,
            get title() {
              return tr("hd.leftTitle");
            },
            run: async () => leftChats.checks(),
            fallback: () => [],
          } satisfies Source,
        ]
      : []),
    ...(repos
      ? [
          {
            owns: isRepoCheck,
            get title() {
              return tr("repos.source");
            },
            run: repos.checks,
            fallback: (error) => [
              unanswered({ id: `${REPO_RUNS_CHECK}all`, group: "data", title: tr("repos.source") }, error),
            ],
          } satisfies Source,
        ]
      : []),
    {
      owns: (id) => DATA_IDS.has(id),
      get title() {
        return tr("hl.g.data");
      },
      run: () => data.checks(),
      fallback: (error) => [unanswered({ id: "data-t3", group: "data", title: tr("hl.g.data") }, error)],
    },
  ];

  const health = createHealth({ sources, checkpoints: () => data.checkpoints() });
  const routes = createHealthRoutes({
    clearLeft: leftChats?.clear,
    acceptRepo: repos?.accept,
    health,
    data,
    service: {
      home: dataRoot,
      userHome,
      platform,
      env,
      file: fileOfService,
      installed,
      reload: async () => {
        if (platform === "linux") await exec(binary("systemctl"), ["--user", "daemon-reload"]);
        // A Mac has no reload: the plist is read again at the restart (bootout, bootstrap). Here it is only checked to be a plist.
        if (platform === "darwin") await exec("plutil", ["-lint", fileOfService() ?? ""]);
      },
      verify: async (dir) => {
        if (platform !== "linux") return;
        const seen = await systemdEnvironment(spec.unit, exec);
        if (!seen.includes(dir)) throw new Error("the service manager didn't take the new PATH");
      },
      restart: () =>
        scheduleRestart({
          platform,
          unit: spec.unit,
          label: spec.label,
          file: fileOfService(),
          domain: guiDomain(),
          exec,
          spawn,
        }),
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
